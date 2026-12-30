package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/atotto/clipboard"
	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/transfer"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
	"github.com/quic-go/quic-go"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/audit"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/darkprince558/jend/internal/signaling"
)

// RunReceiver handles the main receiving logic
// RunReceiver starts the receiver process. It handles:
// 1. Discovery (mDNS, Cloud, P2P)
// 2. Native code authentication
// 3. Secure Stream Upgrade (AES-256-GCM)
// 4. File Download (Sequential or Parallel)
// 5. Checksum Verification
func RunReceiver(parent context.Context, p *tea.Program, code string, host string, port string, outputDir string, autoUnzip bool, noClipboard bool, noHistory bool, concurrency int, turnCfg *transport.CustomTurnConfig, autoApprove bool, pair *transport.DirectPair) (finalErr error) {
	sendMsg := func(msg tea.Msg) {
		if _, ok := msg.(ui.ProgressMsg); ok {
			markActive(parent)
		}
		if p != nil {
			p.Send(msg)
		} else {
			switch m := msg.(type) {
			case ui.DetailedErrorMsg:
				fmt.Printf("Error (%v): %v\n", m.Level, m.Err)
				if m.Level == ui.LevelFatal {
					return
				}
			case ui.ErrorMsg:
				fmt.Println("Error:", m)
			case ui.StatusMsg:
				fmt.Println("Status:", m)
			case ui.TextReceivedMsg:
				fmt.Printf("\nReceived Text:\n%s\n", m.Content)
				if m.ClipboardOk {
					fmt.Println("Text copied to clipboard!")
				} else if noClipboard {
					fmt.Println("Clipboard copy skipped (--no-clipboard)")
				}
			case ui.ProgressMsg:
				if m.TotalBytes >= 0 && m.SentBytes == m.TotalBytes {
					fmt.Println("Done!")
				}
			}
		}
	}

	startTime := time.Now()

	// Keep mailbox secrets out of history, mDNS, signaling and registry URLs.
	if strings.HasPrefix(strings.ToLower(code), transfer.Prefix) {
		if host != "" || pair != nil || autoUnzip {
			return errors.New("S3 codes cannot be used with direct host or automatic extraction")
		}
		store, err := transfer.Client(parent)
		if err != nil {
			return err
		}
		sendMsg(ui.StatusMsg("Downloading and verifying the S3 transfer…"))
		name, err := transfer.Receive(parent, store, code, outputDir, func(name string, size int64, _ string) bool {
			if autoApprove || p == nil {
				return true
			}
			reply := make(chan bool, 1)
			p.Send(ui.RequestApprovalMsg{Name: name, Size: size, Resp: reply})
			select {
			case ok := <-reply:
				return ok
			case <-parent.Done():
				return false
			}
		})
		if name != "" {
			sendMsg(ui.StatusMsg("Saved " + name))
		}
		if err != nil {
			return err
		}
		sendMsg(ui.ProgressMsg{})
		return nil
	}
	// Keep transfer details and raw errors out of local history.
	defer func() {
		if noHistory {
			return
		}
		status := "failed"
		if finalErr == nil {
			status = "success"
		}
		_ = audit.WriteEntry(audit.LogEntry{Timestamp: startTime, Role: "receiver", Status: status})
	}()

	// Context to cancel QUIC dialer if WebRTC finishes first
	ctx, cancelAll := context.WithCancel(parent)
	defer cancelAll()

	// Create a transport early
	tr := transport.NewQUICTransport()

	// A bounded native fallback can finish while the parallel browser
	// transfer is still making progress. Don't cut off an active download.
	webActivity := make(chan struct{}, 1)
	webResult := make(chan error, 1)
	markWebActivity := func() {
		select {
		case webActivity <- struct{}{}:
		default:
		}
	}
	var lookup string
	var legacy bool
	if host == "" && pair == nil {
		var err error
		lookup, legacy, err = nativeLookup(code, transferPrefix, true)
		if err != nil {
			return err
		}
	}
	if legacy {
		sendMsg(ui.StatusMsg("Legacy services may see the code. Prefer an updated sender and a fresh n1- code."))
		// Only legacy codes may race the old browser transport.
		go func() {
			sigClientWeb, err := signaling.NewIoTClient(ctx, "receiver-web-"+lookup)
			if err != nil {
				return
			}
			defer sigClientWeb.Disconnect()

			var webTotal int64
			webReceiver := transport.NewWebRTCReceiver(sigClientWeb, lookup)
			err = webReceiver.Receive(ctx, outputDir, func(sent, total int64) {
				markWebActivity()
				if sent >= total {
					return
				} // Wait for verified EOF before reporting completion.
				var speed float64
				elapsed := time.Since(startTime).Seconds()
				if elapsed > 0 {
					speed = float64(sent) / elapsed
				}
				sendMsg(ui.ProgressMsg{
					SentBytes:  sent,
					TotalBytes: total,
					Speed:      speed,
					Protocol:   "WebRTC (Browser)",
				})
			}, func(name string, size int64, hash string) bool {
				markWebActivity()
				webTotal = size
				if !autoApprove && p != nil {
					respChan := make(chan bool, 1)
					p.Send(ui.RequestApprovalMsg{
						Name: name,
						Size: size,
						Resp: respChan,
					})
					select {
					case ok := <-respChan:
						return ok
					case <-ctx.Done():
						return false
					}
				}
				return true
			})

			if err == nil {
				sendMsg(ui.StatusMsg("WebRTC stream completed via DataChannel!"))
				sendMsg(ui.ProgressMsg{SentBytes: webTotal, TotalBytes: webTotal, Protocol: "WebRTC (Browser)"})
				cancelAll()
			}
			webResult <- err
		}()
	}

	routes := receiverRoutes{
		local: func(ctx context.Context) ([]string, error) {
			return discovery.FindSenders(ctx, lookup, port, config.DefaultLocalDiscoveryTimeout)
		},
		registry: func(ctx context.Context) (*discovery.RegistryItem, error) {
			return discovery.NewRegistryClient().LookupContext(ctx, lookup)
		},
		dial: tr.DialContext,
		ice: func(ctx context.Context) (*quic.Conn, error) {
			pc, err := transport.NativeICE(ctx, code, lookup, "receiver", true, legacy, turnCfg, func(msg string) { sendMsg(ui.StatusMsg(msg)) })
			if err != nil {
				return nil, err
			}
			conn, err := tr.DialPacketContext(ctx, pc, nil)
			if err != nil {
				_ = pc.Close()
				return nil, err
			}
			context.AfterFunc(conn.Context(), func() { _ = pc.Close() })
			return conn, nil
		},
		status: func(msg string) { sendMsg(ui.StatusMsg(msg)) },
	}

	if !legacy || !discovery.RegistryEnabled() {
		routes.registry = nil
	}
	if os.Getenv("JEND_RELAY_ONLY") == "true" {
		routes.local = nil
		routes.registry = nil
	}
	if pair != nil {
		if host == "" {
			return fmt.Errorf("explicit peer required")
		}
		routes.dial = pair.Dial
	}
	for retry := 0; ; retry++ {
		if retry > config.MaxConnectionRetries {
			finalErr = fmt.Errorf("session retry limit reached")
			sendMsg(ui.DetailedErrorMsg{Err: finalErr, Level: ui.LevelFatal})
			return
		}
		conn, meta, err := routes.connect(ctx, host, port)
		if ctx.Err() != nil { // Browser completion cancels only the child context.
			if conn != nil {
				_ = conn.CloseWithError(0, "session ended")
			}
			return parent.Err()
		}
		if err != nil {
			select {
			case <-webActivity:
				err = awaitBrowser(parent, webActivity, webResult)
				if err == nil {
					return
				}
			default:
			}
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}
		if meta != nil {
			return errors.New("legacy S3 offer cannot confirm delivery. Ask the sender to upgrade and create a fresh code")
		}
		sendMsg(ui.StatusMsg("Connected! Opening stream..."))

		stopClose := context.AfterFunc(ctx, func() { _ = conn.CloseWithError(1, "session ended") })
		stream, err := conn.OpenStreamSync(ctx)
		if err != nil {
			stopClose()
			if ctx.Err() != nil {
				_ = conn.CloseWithError(1, "session ended")
				return parent.Err()
			}
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to open stream: %v", err), Level: ui.LevelWarning})
			conn.CloseWithError(0, "stream open failed") //nolint:errcheck
			select {
			case <-ctx.Done():
				return parent.Err()
			case <-time.After(time.Second):
			}
			continue
		}

		// Handle Session
		done, _, _, err := handleReceiveSession(conn, stream, code, outputDir, autoUnzip, noClipboard, sendMsg, concurrency, autoApprove, p, pair != nil, ctx)
		stopClose()
		if !done && ctx.Err() != nil {
			_ = conn.CloseWithError(1, "session ended")
			return parent.Err()
		}

		if done {
			if pair != nil {
				_ = conn.CloseWithError(0, "complete")
			}
			return err
		}

		if err != nil {
			if errors.Is(err, errReceive) {
				_ = stream.Close()
				_ = conn.CloseWithError(0, "transfer failed")
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("transfer interrupted (%v). retrying", err), Level: ui.LevelWarning})
			stream.Close()                        //nolint:errcheck
			conn.CloseWithError(0, "interrupted") //nolint:errcheck
			select {
			case <-ctx.Done():
				return parent.Err()
			case <-time.After(time.Second):
			}
			continue
		}
	}
}

// handleReceiveSession encapsulates the logic for a single resume attempt
func handleReceiveSession(
	conn *quic.Conn,
	stream io.ReadWriter,
	code string,
	outputDir string,
	autoUnzip bool,
	noClipboard bool,
	sendMsg func(tea.Msg),
	concurrency int,
	autoApprove bool,
	p *tea.Program, requireReceipt bool, ctx context.Context,
) (bool, int64, string, error) {
	var fileSize int64
	var fileHash string

	// Native code authentication
	sendMsg(ui.StatusMsg("Authenticating..."))
	key, err := authenticateNative(stream, code, 1)
	if err != nil {
		return false, 0, "", fmt.Errorf("authentication failed: %v", err)
	}

	secureStream, err := NewSecureStream(stream, key)
	if err != nil {
		return false, 0, "", fmt.Errorf("failed to create secure stream: %v", err)
	}
	stream = secureStream

	// Handshake
	sendMsg(ui.StatusMsg("Authenticated! Waiting for handshake..."))

	meta, err := readOffer(stream)
	if err != nil {
		return false, 0, "", err
	}
	if requireReceipt && meta.Type != "file" {
		return false, 0, "", fmt.Errorf("%w: only a file is allowed", errReceive)
	}
	fileSize = meta.Size
	requireReceipt = requireReceipt || meta.Receipt

	// ---- CONFIRMATION PROMPT ----
	if !autoApprove {
		if p != nil {
			respChan := make(chan bool, 1)
			p.Send(ui.RequestApprovalMsg{
				Name: meta.Name,
				Size: meta.Size,
				Resp: respChan,
			})

			var accepted bool
			select {
			case accepted = <-respChan:
			case <-conn.Context().Done():
				return false, 0, "", fmt.Errorf("%w: connection ended during approval", errReceive)
			}
			if !accepted {
				// QUIC connection close can discard queued stream data. Let
				// the authenticated peer consume the refusal before closing.
				if err := protocol.EncodeHeader(stream, protocol.TypeCancel, 0); err == nil {
					if control, ok := secureStream.rw.(*quic.Stream); ok {
						if err := control.SetReadDeadline(time.Now().Add(750 * time.Millisecond)); err == nil {
							_, _ = control.Read(make([]byte, 1))
						}
					}
				}
				return false, 0, "", fmt.Errorf("%w: transfer cancelled by user", errReceive)
			}
		}
	}
	// -----------------------------

	if meta.Type == "text" {
		if meta.Size > config.MaxTextSize {
			return false, meta.Size, "", fmt.Errorf("%w: text content too large (>1MB)", errReceive)
		}
		if err := sendOffset(stream, 0); err != nil {
			return false, fileSize, "", err
		}
		var text bytes.Buffer
		if err := receiveRange(stream, &text, meta.Size, func(int64) {}); err != nil {
			return false, fileSize, "", err
		}
		if fmt.Sprintf("%x", sha256.Sum256(text.Bytes())) != meta.Hash {
			return false, fileSize, "", fmt.Errorf("%w: text integrity check failed", errReceive)
		}
		if requireReceipt {
			if err := sendReceipt(secureStream, fileSize); err != nil {
				return true, fileSize, meta.Hash, fmt.Errorf("verified text but receipt failed: %w", err)
			}
		}
		content := text.String()
		clipOK := !noClipboard && clipboard.WriteAll(content) == nil
		sendMsg(ui.TextReceivedMsg{Content: content, ClipboardOk: clipOK})
		sendMsg(ui.ProgressMsg{SentBytes: meta.Size, TotalBytes: meta.Size})
		return true, fileSize, meta.Hash, nil
	}

	if err := os.MkdirAll(outputDir, 0755); err != nil {
		return false, fileSize, "", fmt.Errorf("%w: create output directory: %w", errReceive, err)
	}
	f, err := stageFile(outputDir, meta)
	if err != nil {
		return false, fileSize, "", fmt.Errorf("%w: stage download: %w", errReceive, err)
	}
	defer f.release()
	lastReport := time.Now()
	f.onHash = func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		markActive(ctx)
		if meta.VerifyProgress && time.Since(lastReport) >= 30*time.Second {
			lastReport = time.Now()
			return protocol.EncodeHeader(stream, protocol.TypeVerifying, 0)
		}
		return nil
	}
	parallel := meta.Size > config.ParallelThreshold
	if parallel {
		err = downloadParallel(conn, f, meta, sendMsg, code, concurrency)
	} else {
		err = downloadSequential(stream, f, meta, sendMsg)
	}
	if err != nil {
		return false, fileSize, "", err
	}

	// Progress at 100% terminates the TUI. Only report it after publication.
	sendMsg(ui.StatusMsg("Verifying downloaded file..."))
	finalPath, err := f.verifyAndPublish(outputDir, meta)
	if err != nil {
		return false, fileSize, "", fmt.Errorf("%w: %w", errReceive, err)
	}
	if parallel || requireReceipt {
		// Complete the original control stream only after all ranges verify.
		if err := sendReceipt(secureStream, meta.Size); err != nil {
			if requireReceipt {
				return true, fileSize, meta.Hash, fmt.Errorf("saved locally but receipt failed: %w", err)
			}
			sendMsg(ui.StatusMsg("Saved locally but could not notify sender"))
		}
	}
	fileHash = meta.Hash
	sendMsg(ui.StatusMsg("Integrity Check: PASSED"))
	sendMsg(ui.StatusMsg("Saved to: " + filepath.Base(finalPath)))
	if autoUnzip {
		if err := extractArchive(finalPath, meta.Name, outputDir); err != nil {
			return true, fileSize, fileHash, fmt.Errorf("archive saved but extraction failed: %w", err)
		}
	}
	sendMsg(ui.ProgressMsg{SentBytes: meta.Size, TotalBytes: meta.Size})
	return true, fileSize, fileHash, nil
}

// Keep the process alive until the peer closes the control stream or the
// grace period expires. Closing the ICE socket immediately can drop the ACK.
func sendReceipt(stream *SecureStream, size int64) error {
	if err := sendOffset(stream, size); err != nil {
		return err
	}
	if control, ok := stream.rw.(*quic.Stream); ok {
		if err := control.SetReadDeadline(time.Now().Add(2 * time.Second)); err == nil {
			_, _ = control.Read(make([]byte, 1))
		}
	}
	return nil
}

func downloadSequential(stream io.ReadWriter, f *stagedFile, meta FileMeta, sendMsg func(tea.Msg)) error {
	offset, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return fmt.Errorf("%w: %w", errReceive, err)
	}
	if offset > meta.Size {
		return fmt.Errorf("%w: oversized partial file %q", errReceive, f.Name())
	}
	if offset > 0 {
		sendMsg(ui.StatusMsg(fmt.Sprintf("Resuming from %d bytes...", offset)))
	}
	if err := sendOffset(stream, offset); err != nil {
		return err
	}
	start := time.Now()
	total := offset
	return receiveRange(stream, f, meta.Size-offset, func(n int64) {
		total += n
		if total < meta.Size {
			speed := float64(total-offset) / time.Since(start).Seconds()
			sendMsg(ui.ProgressMsg{
				SentBytes: total, TotalBytes: meta.Size, Speed: speed,
				ETA:      time.Duration(float64(meta.Size-total)/speed) * time.Second,
				Protocol: "QUIC",
			})
		}
	})
}
