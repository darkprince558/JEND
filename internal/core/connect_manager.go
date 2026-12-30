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
	"github.com/darkprince558/jend/internal/signaling"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
	"github.com/quic-go/quic-go"
)

// RunConnectCLI handles the main connection logic for `jend connect`
func RunConnectCLI(ctx context.Context, p *tea.Program, isHost bool, code string, portStr string, timeout time.Duration, turnCfg *transport.CustomTurnConfig) {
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
		sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
		return
	}
	if legacy {
		sendMsg(ui.StatusMsg("Legacy discovery shares the code with infrastructure. Prefer an updated host and a fresh c1- code."))
	}

	tr := transport.NewQUICTransport()
	port, _ := strconv.Atoi(portStr)

	var conn *quic.Conn

	if isHost {
		// Host setup: Advertise, Start Signaling, Listen
		sendMsg(ui.StatusMsg("Starting Host..."))

		multiListener := transport.NewMultiListener()
		defer multiListener.Close()

		directListener, err := tr.Listen(portStr)
		if err != nil {
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}
		multiListener.Add(directListener)

		stopAdvertising, err := discovery.StartAdvertising(port, lookup)
		if err == nil {
			defer stopAdvertising()
		}

		go func() {
			sigClient, err := signaling.NewIoTClient(ctx, "host-"+lookup)
			if err != nil {
				return
			}
			defer sigClient.Disconnect()
			p2p := transport.NewP2PManager(sigClient, lookup, turnCfg)
			if pc, err := p2p.EstablishConnection(ctx, false); err == nil {
				if iceListener, err := tr.ListenPacket(pc); err == nil {
					multiListener.Add(iceListener)
				}
			}
		}()

		sendMsg(ui.StatusMsg("Waiting for peer to connect..."))
		c, err := multiListener.Accept(ctx)
		if err != nil {
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}
		conn = c
	} else {
		// Client setup: Discover, Start Signaling, Dial
		sendMsg(ui.StatusMsg("Searching for Host..."))

		var dialAddr string
		if candidates, err := discovery.FindSenders(ctx, lookup, portStr, 2*time.Second); err == nil && len(candidates) > 0 {
			dialAddr = candidates[0]
		} else if item, err := discovery.LookupCloud(lookup); err == nil {
			dialAddr, _ = item.DirectAddress()
		}

		if dialAddr != "" {
			sendMsg(ui.StatusMsg("Found host! Connecting..."))
			c, err := tr.DialContext(ctx, dialAddr)
			if err == nil {
				conn = c
			}
		}

		if conn == nil {
			sendMsg(ui.StatusMsg("Initiating P2P Signaling..."))
			sigClient, err := signaling.NewIoTClient(ctx, "client-"+lookup)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			defer sigClient.Disconnect()

			p2p := transport.NewP2PManager(sigClient, lookup, turnCfg)
			pc, err := p2p.EstablishConnection(ctx, true)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			sendMsg(ui.StatusMsg(p2p.SelectedRoute()))
			c, err := tr.DialPacketContext(ctx, pc, nil)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			conn = c
		}
	}

	sendMsg(ui.StatusMsg("Connected! Performing Authentication..."))

	// Reserve a dedicated stream for the native authentication challenge.
	var authStream io.ReadWriter
	if isHost {
		s, err := conn.AcceptStream(ctx)
		if err != nil {
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}
		authStream = s
	} else {
		s, err := conn.OpenStreamSync(ctx)
		if err != nil {
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}
		authStream = s
	}

	roleID := 0
	if !isHost {
		roleID = 1
	}

	key, err := authenticateNative(authStream, code, roleID)
	if err != nil {
		sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("authentication failed: %v", err), Level: ui.LevelFatal})
		// Fast-fail connection
		_ = conn.CloseWithError(1, "auth failed")
		return
	}

	// The `key` is now shared between Host and Client, securely.
	// In the Connect Manager, we don't just wrap one stream, we wrap the whole
	// communication paradigm. We'll listen for incoming streams continuously,
	// and allow sending via new streams.
	sendMsg(ui.StatusMsg("Authenticated! Connection Ready."))

	manager := &ConnectSession{
		conn:    conn,
		key:     key,
		ctx:     ctx,
		sendMsg: sendMsg,
		p:       p,
		approve: func(name string, size int64) bool { return ui.ConfirmConnectFile(ctx, p, name, size) },
	}

	if p != nil {
		p.Send(ui.ConnectReadyMsg{Send: manager.SendMessage})
	}

	// Start accepting incoming streams
	go manager.acceptLoop()

	// Wait until context done
	<-ctx.Done()
	_ = conn.CloseWithError(0, "disconnected")
}

// ConnectSession manages the bidirectional multiplexed transfer streams.
type ConnectSession struct {
	conn      *quic.Conn
	key       []byte
	ctx       context.Context
	sendMsg   func(tea.Msg)
	p         *tea.Program
	approve   func(string, int64) bool
	outputDir string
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
	progress := func(int64) {}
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
		if _, err := io.Copy(h, file); err != nil {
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
	}
	return nil
}
