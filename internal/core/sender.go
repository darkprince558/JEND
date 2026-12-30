package core

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"strings"
	"sync"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/transfer"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/audit"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/gofrs/flock"
)

type s3ReadyKey struct{}

// WithS3Ready defers copying a mailbox code until the upload has succeeded.
func WithS3Ready(ctx context.Context, ready func()) context.Context {
	return context.WithValue(ctx, s3ReadyKey{}, ready)
}

type loopbackKey struct{}
type approveKey struct{}
type approvedPeerKey struct{}

var errSenderDeclined = errors.New("sender declined transfer")

// WithSenderApproval requests one decision for each authenticated QUIC
// connection. Parallel streams on the same connection share that decision.
func WithSenderApproval(ctx context.Context, ask func(context.Context) bool) context.Context {
	return context.WithValue(ctx, approveKey{}, ask)
}

// Loopback restricts a native sender to this computer and disables advertising.
func Loopback(ctx context.Context) context.Context {
	return context.WithValue(ctx, loopbackKey{}, true)
}

// RunSender starts the sender process. It handles:
// 1. Signaling (MQTT)
// 2. Accepting Connections (P2P/Direct)
// 3. Native code authentication
// 4. Secure File Transfer (Zipping/Tarring if needed)
func RunSender(ctx context.Context, p *tea.Program, role ui.Role, filePath, textContent string, isText bool, code string, port string, timeout time.Duration, forceTar, forceZip bool, noHistory bool, turnCfg *transport.CustomTurnConfig, useS3 bool, pair *transport.DirectPair) (finalErr error) {
	startTime := time.Now()
	var endSession context.CancelFunc
	if ctx.Value(activityKey{}) != nil && !useS3 {
		ctx, endSession = context.WithCancel(ctx)
	} else {
		ctx, endSession = context.WithTimeout(ctx, timeout)
	}
	defer endSession()
	var fileSize int64
	var fileHash string

	// Helper for sending messages to UI or stdout
	sendMsg := func(msg tea.Msg) {
		if p != nil {
			p.Send(msg)
		} else {
			// Headless fallback
			switch m := msg.(type) {
			case ui.DetailedErrorMsg:
				fmt.Printf("Error (%v): %v\n", m.Level, m.Err)
			case ui.ErrorMsg:
				fmt.Println("Error:", m)
			case ui.CodeReadyMsg:
				fmt.Printf("Code: %s\n", m)
			case ui.StatusMsg:
				fmt.Println("Status:", m)
			case ui.ProgressMsg:
				if m.SentBytes == m.TotalBytes && m.TotalBytes > 0 {
					fmt.Println("Done!")
				}
			}
		}
	}

	// Keep transfer details and raw errors out of local history.
	defer func() {
		if noHistory || useS3 {
			return
		}
		status := "failed"
		if finalErr == nil {
			status = "success"
		}
		_ = audit.WriteEntry(audit.LogEntry{Timestamp: startTime, Role: "sender", Status: status})
	}()

	// 1. S3 Transfer Mode
	if useS3 {
		store, err := transfer.Client(ctx)
		if err != nil {
			return err
		}
		sendMsg(ui.StatusMsg("Uploading to S3 (max 200 MiB)..."))

		if isText {
			tmpFile, err := os.CreateTemp("", "jend-text-*.txt")
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			defer func() { _ = os.Remove(tmpFile.Name()) }()
			if _, err := tmpFile.WriteString(textContent); err != nil {
				_ = tmpFile.Close()
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			if err := tmpFile.Close(); err != nil {
				return err
			}
			filePath = tmpFile.Name()
		}

		err = transfer.Send(ctx, store, code, filePath, 3*time.Second, func() {
			if ready, _ := ctx.Value(s3ReadyKey{}).(func()); ready != nil {
				ready()
			}
			sendMsg(ui.CodeReadyMsg(code))
			sendMsg(ui.StatusMsg("Uploaded. Waiting for the receiver to save the file…"))
		})
		if err != nil {
			return err
		}
		sendMsg(ui.StatusMsg("Receiver confirmed delivery."))
		sendMsg(ui.ProgressMsg{})
		return nil
	}

	var file io.Reader
	var fileName string
	var cleanup func()
	var err error
	var startModTime time.Time
	var info os.FileInfo

	if isText {
		// handle text mode
		fileSize = int64(len(textContent))
		file = strings.NewReader(textContent)
		fileName = "clipboard" // Special name for text mode
		cleanup = func() {}
		// No modtime for text
	} else {
		// Check if path is a directory
		info, err = os.Stat(filePath)
		if err != nil {
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
			return
		}

		var fileObj *os.File

		// Compression Logic
		if info.IsDir() || forceTar {
			sendMsg(ui.StatusMsg("Compressing to .tar.gz..."))
			tempPath, err := CompressPath(filePath, "tar.gz")
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}

			fileObj, err = os.Open(tempPath)
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			fileName = filepath.Base(filePath) + ".tar.gz"
			cleanup = func() {
				_ = fileObj.Close()
				_ = os.Remove(tempPath)
			}
			info, err = fileObj.Stat()
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to stat file: %w", err), Level: ui.LevelFatal})
				return
			}
		} else if forceZip {
			sendMsg(ui.StatusMsg("Compressing to .zip..."))
			tempPath, err := CompressPath(filePath, "zip")
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}

			fileObj, err = os.Open(tempPath)
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}
			fileName = filepath.Base(filePath) + ".zip"
			cleanup = func() {
				_ = fileObj.Close()
				_ = os.Remove(tempPath)
			}
			info, err = fileObj.Stat()
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to stat file: %w", err), Level: ui.LevelFatal})
				return
			}
		} else {
			// Normal File
			fileObj, err = os.Open(filePath)
			if err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
				return
			}

			// The file is read through another handle. An exclusive Windows
			// LockFileEx would block our own hashing and range reads.
			fileLock := flock.New(filePath)
			locked, err := fileLock.TryRLock()
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("could not enable file lock: %v", err), Level: ui.LevelWarning})
			} else if !locked {
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("file is currently in use by another process. Changes during transfer may corrupt data"), Level: ui.LevelWarning})
			}

			fileName = info.Name()
			cleanup = func() {
				if locked {
					_ = fileLock.Unlock()
				}
				_ = fileObj.Close()
			}
		}
		file = fileObj
		fileSize = info.Size() // The compressed payload can differ from the original source.
		startModTime = info.ModTime()
	}
	defer cleanup()

	// Pre-compute file hash before accepting connections.
	// This MUST happen here (not inside handleConnection) because:
	// 1. Hashing a large file can take >10s, which exceeds QUIC MaxIdleTimeout
	// 2. Inside handleConnection, the stream is already open and idle during hashing
	// 3. This also avoids a race condition with the shared file reader across goroutines
	sendMsg(ui.StatusMsg("Calculating checksum..."))
	{
		hasher := sha256.New()
		if seeker, ok := file.(io.Seeker); ok {
			if _, err := seeker.Seek(0, 0); err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to seek file for hashing: %w", err), Level: ui.LevelFatal})
				return
			}
		}
		n, err := copyForHash(hasher, file, func() error {
			markActive(ctx)
			return ctx.Err()
		})
		if err == nil && n != fileSize {
			err = errors.New("file size changed during hashing")
		}
		if err != nil {
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to hash file: %w", err), Level: ui.LevelFatal})
			return
		}
		if src, ok := file.(*os.File); ok {
			after, err := src.Stat()
			if err != nil {
				return err
			}
			if !after.ModTime().Equal(startModTime) || after.Size() != fileSize {
				return errors.New("source changed during hashing")
			}
		}
		fileHash = fmt.Sprintf("%x", hasher.Sum(nil))
		// Reset file position for transfer
		if seeker, ok := file.(io.Seeker); ok {
			if _, err := seeker.Seek(0, 0); err != nil {
				finalErr = err
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to reset file position: %w", err), Level: ui.LevelFatal})
				return
			}
		}
	}

	if err := ctx.Err(); err != nil {
		return err
	}

	// Start Listener
	tr := transport.NewQUICTransport()

	// Create MultiListener to handle Direct + P2P
	multiListener := transport.NewMultiListener()
	defer func() { _ = multiListener.Close() }()

	// 1. Direct Listener
	var directListener transport.QUICListener
	localOnly, _ := ctx.Value(loopbackKey{}).(bool)
	relayOnly := !localOnly && pair == nil && os.Getenv("JEND_RELAY_ONLY") == "true"
	if localOnly {
		local, _ := transport.NewDirectPair("127.0.0.1", "127.0.0.1")
		directListener, err = local.Listen(port)
	} else if pair != nil {
		directListener, err = pair.Listen(port)
	} else if !relayOnly {
		directListener, err = tr.Listen(port)
	}
	if err != nil {
		finalErr = err
		sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
		return
	}
	if directListener != nil {
		multiListener.Add(directListener)
	}

	if pair == nil && !localOnly {
		// Only a public lookup ID is allowed outside the native session.
		lookup, _, err := nativeLookup(code, transferPrefix, false)
		if err != nil {
			return err
		}
		if !relayOnly {
			portInt := 9000
			_, _ = fmt.Sscanf(port, "%d", &portInt)
			stopAdvertising, err := discovery.AdvertiseLAN(portInt, lookup)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to advertise on local network: %v", err), Level: ui.LevelWarning})
			} else {
				defer stopAdvertising()

				sendMsg(ui.StatusMsg("Broadcasting on local network..."))
			}

		}
		sendMsg(ui.StatusMsg(fmt.Sprintf("Waiting for receiver (timeout: %s)...", timeout)))
		// Keep the signaling client and any selected ICE socket scoped to this sender.
		iceCtx, stopICE := context.WithCancel(ctx)
		defer stopICE()
		go func() {
			sendMsg(ui.StatusMsg("Connecting to Signaling Network..."))
			pc, err := transport.NativeICE(iceCtx, code, lookup, "sender", false, false, turnCfg, func(msg string) { sendMsg(ui.StatusMsg(msg)) })
			if err != nil {
				if iceCtx.Err() == nil {
					if relayOnly {
						multiListener.Fail(err)
					} else {
						sendMsg(ui.StatusMsg(fmt.Sprintf("Online unavailable (%v). Still listening locally.", err)))
					}
				}
				return
			}
			context.AfterFunc(iceCtx, func() { _ = pc.Close() })

			iceListener, err := tr.ListenPacket(pc)
			if err != nil {
				_ = pc.Close()
				if relayOnly {
					multiListener.Fail(err)
					return
				}
				sendMsg(ui.StatusMsg(fmt.Sprintf("Online unavailable (%v). Still listening locally.", err)))
				return
			}

			multiListener.AddRoute(iceListener, transport.HostedICE(false))
		}()

	} else {
		sendMsg(ui.StatusMsg("Direct-only listener ready. Waiting for the selected peer."))
	}
	var currentOffset int64 = 0

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		// Browser sends have a separate explicit --web / --qr flow. A native
		// invite never starts a browser listener or shares its secret with one.
		conn, hosted, err := multiListener.AcceptRoute(ctx)
		if err != nil {
			finalErr = fmt.Errorf("waiting for receiver: %w", err)
			sendMsg(ui.DetailedErrorMsg{Err: finalErr, Level: ui.LevelFatal})
			return
		}
		if pair != nil && !pair.Allows(conn.RemoteAddr()) {
			_ = conn.CloseWithError(1, "unexpected peer")
			continue
		}

		sendMsg(ui.StatusMsg(fmt.Sprintf("Receiver connected (%s)! Opening stream...", conn.RemoteAddr())))

		var wg sync.WaitGroup
		var streamID = 0
		var transferDone bool
		acceptCtx, cancelAccept := context.WithCancel(ctx)
		var firstErr error
		peerCtx := ctx
		if ask, ok := ctx.Value(approveKey{}).(func(context.Context) bool); ok {
			decision := sync.OnceValue(func() bool {
				wait, cancel := context.WithTimeout(ctx, time.Minute)
				defer cancel()
				stop := context.AfterFunc(conn.Context(), cancel)
				defer stop()
				if p == nil {
					return ask != nil && ask(wait) && wait.Err() == nil
				}
				response := make(chan bool, 1)
				p.Send(ui.RequestApprovalMsg{Name: filepath.Base(fileName), Size: fileSize, Resp: response})
				select {
				case yes := <-response:
					return yes && wait.Err() == nil
				case <-wait.Done():
					return false
				}
			})
			peerCtx = context.WithValue(ctx, approvedPeerKey{}, decision)
		}
		stopConn := context.AfterFunc(ctx, func() { _ = conn.CloseWithError(1, "transfer cancelled") })

		for {
			stream, err := conn.AcceptStream(acceptCtx)
			if err != nil {
				break
			}

			deadline, _ := ctx.Deadline()
			_ = stream.SetDeadline(deadline)
			isFirst := (streamID == 0)
			streamID++

			wg.Add(1)
			go func(s io.ReadWriter, first bool) {
				defer wg.Done()
				defer func() {
					if c, ok := s.(io.Closer); ok {
						_ = c.Close()
					}
				}()

				done, sendErr := handleConnection(peerCtx, s, file, isText, fileName, code, fileHash, currentOffset, fileSize, startTime, startModTime, sendMsg, false, first)
				// A range stream completes only its own slice. The original
				// stream signals completion after the receiver verifies the file.
				if first && sendErr != nil && (hosted || pair != nil || errors.Is(sendErr, errUnconfirmedDelivery) || errors.Is(sendErr, errPeerDeclined) || errors.Is(sendErr, errSenderDeclined)) {
					firstErr = sendErr
					cancelAccept()
					_ = conn.CloseWithError(1, "transfer failed")
				}
				if first && done {
					cancelAccept()
					transferDone = true
				}
			}(stream, isFirst)
		}
		wg.Wait()
		cancelAccept()
		stopConn()
		if firstErr != nil {
			return firstErr
		}

		if transferDone {
			sendMsg(ui.ProgressMsg{SentBytes: fileSize, TotalBytes: fileSize})
			sendMsg(ui.StatusMsg("Transfer complete!"))
			return
		}

		if ctx.Err() != nil {
			return ctx.Err()
		}
		sendMsg(ui.StatusMsg("Session finished or disconnected."))
	}
}

var errUnconfirmedDelivery = errors.New("delivery unconfirmed. Check the receiving device and update both clients before retrying")

var errPeerDeclined = errors.New("receiver declined transfer")

// handleConnection encapsulates the logic for a single connection attempt
// Returns (done bool, err error).
func handleConnection(
	ctx context.Context,
	stream io.ReadWriter,
	file io.Reader,
	isText bool,
	fileName string,
	code string,
	fileHash string,
	currentOffset int64,
	fileSize int64,
	startTime time.Time,
	startModTime time.Time,
	sendMsg func(tea.Msg),
	skipAuth bool, requireReceipt bool,
) (bool, error) {

	// Native code authentication
	if !skipAuth {
		sendMsg(ui.StatusMsg("Authenticating..."))
		key, err := authenticateNative(stream, code, 0)
		if err != nil {
			return false, fmt.Errorf("authentication failed: %v", err)
		}

		secureStream, err := NewSecureStream(stream, key)
		if err != nil {
			return false, fmt.Errorf("failed to create secure stream: %v", err)
		}
		stream = secureStream

		sendMsg(ui.StatusMsg("Authenticated! Connection Encrypted."))
	}

	if allow, ok := ctx.Value(approvedPeerKey{}).(func() bool); ok && !allow() {
		// An unannounced close looks like a network outage and starts retries.
		// Give the peer time to read our authenticated refusal before QUIC teardown.
		if secure, ok := stream.(*SecureStream); ok {
			if control, ok := secure.rw.(interface{ SetDeadline(time.Time) error }); ok && control.SetDeadline(time.Now().Add(750*time.Millisecond)) == nil {
				if protocol.EncodeHeader(stream, protocol.TypeCancel, 0) == nil {
					_, _ = secure.rw.Read(make([]byte, 1))
				}
			}
		}
		return false, errSenderDeclined
	}
	// File hash is pre-computed in RunSender before accepting connections
	// to avoid QUIC idle timeout during hashing of large files

	meta := map[string]interface{}{
		"name":            fileName,
		"size":            fileSize,
		"hash":            fileHash,
		"verify_progress": fileSize > config.ParallelThreshold,
	}
	if requireReceipt {
		meta["receipt"] = true
	}
	if isText {
		meta["type"] = "text"
	} else {
		meta["type"] = "file"
	}

	metaBytes, _ := json.Marshal(meta)

	if err := protocol.EncodeHeader(stream, protocol.TypeHandshake, uint32(len(metaBytes))); err != nil {
		return false, err
	}
	if _, err := stream.Write(metaBytes); err != nil {
		return false, err
	}

	// Wait for Ack OR Range Request
	sendMsg(ui.StatusMsg("Handshake sent. Waiting for response..."))
	pType, length, err := protocol.DecodeHeader(stream)
	// A receiver checks resumed prefixes before requesting ranges and re-reads
	// the final file before acknowledging. Neither phase implies delivery.
	for err == nil && pType == protocol.TypeVerifying && length == 0 && fileSize > config.ParallelThreshold {
		markActive(ctx)
		pType, length, err = protocol.DecodeHeader(stream)
	}
	if err != nil {
		return false, fmt.Errorf("handshake failed: %v", err)
	}

	var offset int64 = 0
	var byteLimit int64 = -1 // -1 means until EOF

	switch pType {
	case protocol.TypeCancel:
		if length != 0 {
			return false, errors.New("invalid refusal frame")
		}
		return false, errPeerDeclined
	case protocol.TypeAck:
		if length != 0 && length != 8 {
			return false, fmt.Errorf("invalid acknowledgement length")
		}
		if length == 8 {
			if err := binary.Read(stream, binary.LittleEndian, &offset); err != nil {
				return false, err
			}
			if offset < 0 || offset > fileSize {
				return false, fmt.Errorf("invalid resume offset")
			}
			if offset > 0 {
				sendMsg(ui.StatusMsg(fmt.Sprintf("Resuming transfer from %d bytes...", offset)))
			}
		}
	case protocol.TypeRangeReq:
		if length != 16 {
			return false, fmt.Errorf("invalid range request length")
		}
		var startOff int64
		var lenReq int64
		if err := binary.Read(stream, binary.LittleEndian, &startOff); err != nil {
			return false, err
		}
		if err := binary.Read(stream, binary.LittleEndian, &lenReq); err != nil {
			return false, err
		}
		if startOff < 0 || startOff > fileSize || lenReq <= 0 || lenReq > fileSize-startOff {
			return false, fmt.Errorf("invalid requested range")
		}
		offset = startOff
		byteLimit = lenReq
		sendMsg(ui.StatusMsg(fmt.Sprintf("Parallel worker sending bytes %d-%d", offset, offset+byteLimit)))
	default:
		return false, fmt.Errorf("unexpected packet type: %d", pType)
	}

	if requireReceipt && (pType != protocol.TypeAck || (fileSize > config.ParallelThreshold && offset != fileSize)) {
		return false, fmt.Errorf("missing control stream acknowledgement")
	}
	var dataReader io.Reader
	if readerAt, ok := file.(io.ReaderAt); ok {
		limit := fileSize - offset
		if byteLimit > 0 {
			limit = byteLimit
		}
		dataReader = io.NewSectionReader(readerAt, offset, limit)
	} else {
		if offset > 0 {
			if seeker, ok := file.(io.Seeker); ok {
				if _, err := seeker.Seek(offset, 0); err != nil {
					return false, err
				}
			} else {
				return false, fmt.Errorf("cannot seek in non-seekable source")
			}
		}
		dataReader = file
	}

	buf := make([]byte, config.ChunkSize)

	bytesRemaining := fileSize - offset
	if byteLimit > 0 {
		bytesRemaining = byteLimit
	}

	// Cancellation tests may throttle a stream. Read the hook once per stream.
	testDelay, _ := time.ParseDuration(os.Getenv("JEND_TEST_DELAY"))
	for bytesRemaining > 0 {
		select {
		case <-ctx.Done():
			_ = protocol.EncodeHeader(stream, protocol.TypeCancel, 0)
			return false, ctx.Err()
		default:
		}

		if testDelay > 0 {
			time.Sleep(testDelay)
		}

		readSize := config.ChunkSize
		if int64(readSize) > bytesRemaining {
			readSize = int(bytesRemaining)
		}

		n, err := dataReader.Read(buf[:readSize])
		if n > 0 {
			if err := protocol.EncodeHeader(stream, protocol.TypeData, uint32(n)); err != nil {
				return false, err
			}
			if _, err := stream.Write(buf[:n]); err != nil {
				return false, err
			}

			markActive(ctx)
			bytesRemaining -= int64(n)
		}
		if bytesRemaining == 0 {
			break
		}
		if err == io.EOF {
			return false, io.ErrUnexpectedEOF
		}
		if err != nil {
			return false, err
		}
	}
	// Strict single-file mode waits for the receiver to verify and publish.
	// Parallel transfers already acknowledge the entire file on this stream.
	if requireReceipt && fileSize <= config.ParallelThreshold {
		if err := readDeliveryReceipt(stream, fileSize); err != nil {
			return false, fmt.Errorf("%w: %w", errUnconfirmedDelivery, err)
		}
	}
	return true, nil
}

func readDeliveryReceipt(stream io.Reader, fileSize int64) error {
	kind, n, err := protocol.DecodeHeader(stream)
	if err != nil {
		return fmt.Errorf("missing delivery receipt: %w", err)
	}
	var count int64
	if kind != protocol.TypeAck || n != 8 || binary.Read(stream, binary.LittleEndian, &count) != nil || count != fileSize {
		return fmt.Errorf("invalid delivery receipt")
	}
	return nil
}

// BundleFiles creates a temporary zip archive containing all the given paths.
// Each file is stored at its base name; directories are stored recursively
// under a folder named after the directory. Returns the path to the temp zip.
func BundleFiles(paths []string) (string, error) {
	tempFile, err := os.CreateTemp("", "jend-bundle-*.zip")
	if err != nil {
		return "", fmt.Errorf("could not create temp bundle: %w", err)
	}
	defer tempFile.Close()

	zw := zip.NewWriter(tempFile)
	defer zw.Close()

	for _, p := range paths {
		info, err := os.Stat(p)
		if err != nil {
			return "", fmt.Errorf("could not stat %q: %w", p, err)
		}

		base := filepath.Base(p)

		if info.IsDir() {
			// Walk the directory, prefix entries with the dir's base name
			err = filepath.Walk(p, func(path string, fi os.FileInfo, err error) error {
				if err != nil {
					return err
				}
				rel, err := filepath.Rel(filepath.Dir(p), path)
				if err != nil {
					return err
				}

				hdr, err := zip.FileInfoHeader(fi)
				if err != nil {
					return err
				}
				hdr.Name = filepath.ToSlash(rel)
				if fi.IsDir() {
					hdr.Name += "/"
				} else {
					hdr.Method = zip.Deflate
				}
				w, err := zw.CreateHeader(hdr)
				if err != nil {
					return err
				}
				if !fi.IsDir() {
					f, err := os.Open(path)
					if err != nil {
						return err
					}
					defer f.Close()
					_, err = io.Copy(w, f)
					return err
				}
				return nil
			})
		} else {
			// Single file — store at its base name
			hdr, err := zip.FileInfoHeader(info)
			if err != nil {
				return "", err
			}
			hdr.Name = base
			hdr.Method = zip.Deflate
			w, err := zw.CreateHeader(hdr)
			if err != nil {
				return "", err
			}
			f, err := os.Open(p)
			if err != nil {
				return "", err
			}
			_, err = io.Copy(w, f)
			f.Close()
			if err != nil {
				return "", err
			}
		}

		if err != nil {
			_ = os.Remove(tempFile.Name())
			return "", fmt.Errorf("error adding %q to bundle: %w", p, err)
		}
	}

	return tempFile.Name(), nil
}

func CompressPath(filePath string, format string) (string, error) {
	switch format {
	case "tar.gz":
		tempFile, err := os.CreateTemp("", "jend-*.tar.gz")
		if err != nil {
			return "", err
		}

		gw := gzip.NewWriter(tempFile)
		tw := tar.NewWriter(gw)

		err = filepath.Walk(filePath, func(path string, info os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			header, err := tar.FileInfoHeader(info, info.Name())
			if err != nil {
				return err
			}

			base := filepath.Dir(filePath)
			if base == "." {
				base = ""
			}
			relPath, err := filepath.Rel(base, path)
			if err != nil {
				return err
			}
			header.Name = filepath.ToSlash(relPath)

			if err := tw.WriteHeader(header); err != nil {
				return err
			}

			if !info.IsDir() {
				f, err := os.Open(path)
				if err != nil {
					return err
				}
				defer func() { _ = f.Close() }()
				if _, err := io.Copy(tw, f); err != nil {
					return err
				}
			}
			return nil
		})

		_ = tw.Close()
		_ = gw.Close()
		_ = tempFile.Close()

		if err != nil {
			_ = os.Remove(tempFile.Name())
			return "", err
		}
		return tempFile.Name(), nil
	case "zip":
		tempFile, err := os.CreateTemp("", "jend-*.zip")
		if err != nil {
			return "", err
		}

		zw := zip.NewWriter(tempFile)

		err = filepath.Walk(filePath, func(path string, info os.FileInfo, err error) error {
			if err != nil {
				return err
			}

			header, err := zip.FileInfoHeader(info)
			if err != nil {
				return err
			}
			base := filepath.Dir(filePath)
			if base == "." {
				base = ""
			}
			relPath, err := filepath.Rel(base, path)
			if err != nil {
				return err
			}
			header.Name = filepath.ToSlash(relPath)

			if info.IsDir() {
				header.Name += "/"
			} else {
				header.Method = zip.Deflate
			}

			writer, err := zw.CreateHeader(header)
			if err != nil {
				return err
			}

			if !info.IsDir() {
				f, err := os.Open(path)
				if err != nil {
					return err
				}
				defer func() { _ = f.Close() }()
				if _, err := io.Copy(writer, f); err != nil {
					return err
				}
			}
			return nil
		})

		_ = zw.Close()
		_ = tempFile.Close()

		if err != nil {
			_ = os.Remove(tempFile.Name())
			return "", err
		}
		return tempFile.Name(), nil
	}
	return "", fmt.Errorf("unsupported format")
}
