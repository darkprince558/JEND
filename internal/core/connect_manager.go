package core

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
	"github.com/quic-go/quic-go"
)

// RunConnectCLI handles the main connection logic for `jend connect`
func RunConnectCLI(ctx context.Context, p *tea.Program, isHost bool, code string, portStr string, timeout time.Duration, turnCfg *transport.CustomTurnConfig) error {
	sendMsg := func(msg tea.Msg) {
		if p != nil {
			p.Send(msg)
		} else {
			switch m := msg.(type) {
			case ui.DetailedErrorMsg:
				fmt.Printf("Error: %v\n", m.Err)
			case ui.StatusMsg:
				fmt.Println(m)
			case ui.TextReceivedMsg:
				fmt.Printf("\nReceived Text: %s\n", m.Content)
				if m.ClipboardOk {
					fmt.Println("(Copied to clipboard)")
				}
			}
		}
	}

	lookup, legacy, err := nativeLookup(code, connectPrefix, !isHost)
	if err != nil {
		return err
	}
	if legacy {
		sendMsg(ui.StatusMsg("Legacy services may see the code. Prefer an updated host and a fresh c1- code."))
	}

	tr := transport.NewQUICTransport()
	port, _ := strconv.Atoi(portStr)

	var conn *quic.Conn
	relayOnly := os.Getenv("JEND_RELAY_ONLY") == "true"
	status := func(msg string) { sendMsg(ui.StatusMsg(msg)) }
	var hosted bool
	if ctx.Value(activityKey{}) == nil {
		var stop context.CancelFunc
		ctx, stop = context.WithTimeout(ctx, timeout)
		defer stop()
	}

	if isHost {
		// Host setup: Advertise, Start Signaling, Listen
		sendMsg(ui.StatusMsg("Starting Host..."))

		multiListener := transport.NewMultiListener()
		defer multiListener.Close()

		if !relayOnly {
			directListener, err := tr.Listen(portStr)
			if err != nil {
				return err
			}
			multiListener.Add(directListener)
			stopAdvertising, err := discovery.AdvertiseLAN(port, lookup)
			if err == nil {
				defer stopAdvertising()
			}
		}
		sendMsg(ui.StatusMsg("Waiting for peer to connect..."))
		go func() {
			pc, err := transport.NativeICE(ctx, code, lookup, "host", false, false, turnCfg, status)
			if err == nil {
				context.AfterFunc(ctx, func() { _ = pc.Close() })
				var listener transport.QUICListener
				listener, err = tr.ListenPacket(pc)
				if err == nil {
					multiListener.AddRoute(listener, transport.HostedICE(false))
					return
				}
				_ = pc.Close()
			}
			if ctx.Err() == nil {
				if relayOnly {
					multiListener.Fail(err)
				} else {
					sendMsg(ui.StatusMsg(fmt.Sprintf("Online unavailable (%v). Still listening locally.", err)))
				}
			}
		}()

		c, viaHost, err := multiListener.AcceptRoute(ctx)
		if err != nil {
			return err
		}
		conn = c
		hosted = viaHost
	} else {
		routes := receiverRoutes{dial: tr.DialContext, status: status,
			ice: func(setup context.Context) (*quic.Conn, error) {
				pc, err := transport.NativeICE(setup, code, lookup, "client", true, legacy, turnCfg, status)
				if err != nil {
					return nil, err
				}
				c, err := tr.DialPacketContext(setup, pc, nil)
				if err != nil {
					_ = pc.Close()
					return nil, err
				}
				context.AfterFunc(c.Context(), func() { _ = pc.Close() })
				hosted = transport.HostedICE(legacy)
				return c, nil
			},
		}
		if !relayOnly {
			routes.local = func(search context.Context) ([]string, error) {
				return discovery.FindSenders(search, lookup, portStr, 2*time.Second)
			}
			if legacy && discovery.RegistryEnabled() {
				routes.registry = func(search context.Context) (*discovery.RegistryItem, error) {
					return discovery.NewRegistryClient().LookupContext(search, lookup)
				}
			}
		}
		conn, _, err = routes.connect(ctx, "", portStr)
		if err != nil || conn == nil {
			if err == nil {
				err = fmt.Errorf("invalid chat invitation")
			}
			return err
		}
	}
	stopConn := context.AfterFunc(ctx, func() { _ = conn.CloseWithError(0, "session ended") })
	defer stopConn()
	defer func() { _ = conn.CloseWithError(0, "session ended") }()
	sendMsg(ui.StatusMsg("Connected! Performing Authentication..."))

	// Reserve a dedicated stream for the native authentication challenge.
	var authStream io.ReadWriter
	if isHost {
		s, err := conn.AcceptStream(ctx)
		if err != nil {
			return err
		}
		authStream = s
	} else {
		s, err := conn.OpenStreamSync(ctx)
		if err != nil {
			return err
		}
		authStream = s
	}

	roleID := 0
	if !isHost {
		roleID = 1
	}

	key, err := authenticateNative(authStream, code, roleID)
	if err != nil {

		// Fast-fail connection
		_ = conn.CloseWithError(1, "auth failed")
		return fmt.Errorf("authentication failed: %w", err)
	}

	// The `key` is now shared between Host and Client, securely.
	// In the Connect Manager, we don't just wrap one stream, we wrap the whole
	// communication paradigm. We'll listen for incoming streams continuously,
	// and allow sending via new streams.
	sendMsg(ui.StatusMsg("Authenticated! Connection Ready."))

	markActive(ctx)
	manager := &ConnectSession{
		requireReceipt: hosted,
		conn:           conn,
		key:            key,
		ctx:            ctx,
		sendMsg:        sendMsg,
		p:              p,
		approve:        func(name string, size int64) bool { return ui.ConfirmConnectFile(ctx, p, name, size) },
	}

	if p != nil {
		p.Send(ui.ConnectReadyMsg{Send: manager.SendMessage})
	}

	// Start accepting incoming streams
	go manager.acceptLoop()

	// An idle terminal must observe a disconnected peer too.
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-conn.Context().Done():
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("peer disconnected. Start a new session to reconnect")
	}
}

// ConnectSession manages the bidirectional multiplexed transfer streams.
type ConnectSession struct {
	requireReceipt bool
	conn           *quic.Conn
	key            []byte
	ctx            context.Context
	sendMsg        func(tea.Msg)
	p              *tea.Program
	approve        func(string, int64) bool
	outputDir      string
}

func (s *ConnectSession) acceptLoop() {
	for {
		stream, err := s.conn.AcceptStream(s.ctx)
		if err != nil {
			break
		}

		go func() { defer stream.Close(); s.handleIncomingStream(stream) }()
	}
}

func (s *ConnectSession) handleIncomingStream(rawStream io.ReadWriter) {
	// Wrap stream in authenticated encryption
	stream, err := NewSecureStream(rawStream, s.key)
	if err != nil {
		return
	}

	meta, err := readOffer(stream)
	if err != nil || (meta.Type != "text" && meta.Type != "file") {
		_ = protocol.EncodeHeader(stream, protocol.TypeCancel, 0)
		return
	}
	progress := func(int64) { markActive(s.ctx) }
	if meta.Type == "text" {
		if meta.Size > config.MaxTextSize {
			_ = protocol.EncodeHeader(stream, protocol.TypeCancel, 0)
			return
		}
		var text strings.Builder
		if sendOffset(stream, 0) != nil || receiveRange(stream, &text, meta.Size, progress) != nil {
			return
		}
		if fmt.Sprintf("%x", sha256.Sum256([]byte(text.String()))) != meta.Hash {
			return
		}
		content := strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
				return '�'
			}
			return r
		}, text.String())
		s.sendMsg(ui.TextReceivedMsg{Content: content})
		if meta.Receipt {
			_ = sendOffset(stream, meta.Size)
		}
		return
	}
	dir := s.outputDir
	if dir == "" {
		dir = "jend_received"
	}
	file, err := osutils.BeginIncoming(dir, sanitizeFilename(meta.Name), meta.Size, meta.Hash,
		func(name string, size int64, _ string) bool {
			return s.approve != nil && s.approve(name, size) && s.ctx.Err() == nil
		})
	if err != nil {
		_ = protocol.EncodeHeader(stream, protocol.TypeCancel, 0)
		return
	}
	defer file.Abort()
	if sendOffset(stream, 0) != nil || receiveRange(stream, file, meta.Size, progress) != nil || s.ctx.Err() != nil || file.Finish() != nil {
		return
	}
	if meta.Receipt {
		_ = sendOffset(stream, meta.Size)
	}
	s.sendMsg(ui.StatusMsg(fmt.Sprintf("Received file: %q", file.Name())))
}

// SendMessage sends a text message or file to the peer.
func (s *ConnectSession) SendMessage(content string, isFile bool) error {
	rawStream, err := s.conn.OpenStreamSync(s.ctx)
	if err != nil {
		return err
	}

	defer rawStream.Close()
	stream, err := NewSecureStream(rawStream, s.key)
	if err != nil {
		return err
	}
	var src io.Reader
	var meta FileMeta
	if isFile {
		file, err := os.Open(content)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("choose a regular file")
		}
		h := sha256.New()
		if _, err := copyForHash(h, file, func() error { markActive(s.ctx); return s.ctx.Err() }); err != nil {
			return err
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return err
		}
		meta = FileMeta{Type: "file", Name: info.Name(), Size: info.Size(), Hash: fmt.Sprintf("%x", h.Sum(nil))}
		src = file
	} else {
		if len(content) > config.MaxTextSize {
			return fmt.Errorf("message too long")
		}
		meta = FileMeta{Type: "text", Name: "text", Size: int64(len(content)), Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(content)))}
		src = strings.NewReader(content)
	}
	meta.Receipt = s.requireReceipt
	encoded, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	if err := protocol.EncodeHeader(stream, protocol.TypeHandshake, uint32(len(encoded))); err != nil {
		return err
	}
	if _, err := stream.Write(encoded); err != nil {
		return err
	}
	kind, n, err := protocol.DecodeHeader(stream)
	if err != nil {
		return err
	}
	if kind != protocol.TypeAck || n != 8 {
		return fmt.Errorf("peer did not accept this transfer")
	}
	var offset int64
	if err := binary.Read(stream, binary.LittleEndian, &offset); err != nil {
		return err
	}
	if offset != 0 {
		return fmt.Errorf("unexpected Connect offset")
	}
	buf := make([]byte, 32*1024)
	for remaining := meta.Size; remaining > 0; {
		n, err := io.ReadFull(src, buf[:min(int64(len(buf)), remaining)])
		if err != nil {
			return err
		}
		if err := protocol.EncodeHeader(stream, protocol.TypeData, uint32(n)); err != nil {
			return err
		}
		if _, err := stream.Write(buf[:n]); err != nil {
			return err
		}
		remaining -= int64(n)
		markActive(s.ctx)
	}
	if meta.Receipt {
		return readDeliveryReceipt(stream, meta.Size)
	}
	return nil
}
