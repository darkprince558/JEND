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
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/quic-go/quic-go"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/transfer"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/audit"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/darkprince558/jend/internal/signaling"
	"github.com/gofrs/flock"
)

// RunSender starts the sender process. It handles:
// 1. Signaling (MQTT)
// 2. Accepting Connections (P2P/Direct)
// 3. PAKE Authentication
// 4. Secure File Transfer (Zipping/Tarring if needed)
func RunSender(ctx context.Context, p *tea.Program, role ui.Role, filePath, textContent string, isText bool, code string, port string, timeout time.Duration, forceTar, forceZip bool, noHistory bool, turnCfg *transport.CustomTurnConfig, useS3 bool, pair *transport.DirectPair) (finalErr error) {
	startTime := time.Now()
	ctx, endSession := context.WithTimeout(ctx, timeout)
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
			case ui.StatusMsg:
				fmt.Println("Status:", m)
			case ui.ProgressMsg:
				if m.SentBytes == m.TotalBytes && m.TotalBytes > 0 {
					fmt.Println("Done!")
				}
			}
		}
	}

	// Audit Log Defer
	defer func() {
		status := "failed"
		errMsg := ""
		if finalErr == nil {
			status = "success"
		} else {
			errMsg = finalErr.Error()
		}

		if !noHistory {
			_ = audit.WriteEntry(audit.LogEntry{
				Timestamp: startTime,
				Role:      "sender",
				Code:      code,
				FileName:  filepath.Base(filePath),
				FileSize:  fileSize,
				FileHash:  fileHash,
				Status:    status,
				Error:     errMsg,
				Duration:  time.Since(startTime).Seconds(),
			})
		}
	}()

	// 1. S3 Transfer Mode
	if useS3 {

		identityPoolID := config.IdentityPoolID()
		region := config.DefaultRegion

		sendMsg(ui.StatusMsg("Uploading to S3 (max 200MB)..."))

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

		key, err := transfer.UploadToS3(ctx, filePath, code, identityPoolID, region)
		if err != nil {
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("S3 Upload Failed: %w", err), Level: ui.LevelFatal})
			return
		}

		sendMsg(ui.StatusMsg("Upload Complete! Registering code..."))

		// Register with S3 Metadata
		regClient := discovery.NewRegistryClient()

		// Parse Port
		portInt, _ := strconv.Atoi(port)

		// Metadata (marshal to PublicKey)
		meta := map[string]string{
			"type": "s3",
			"key":  key,
		}
		metaBytes, _ := json.Marshal(meta)

		err = regClient.RegisterContext(ctx, code, "", portInt, metaBytes)
		if err != nil {
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("registry registration failed: %w", err), Level: ui.LevelFatal})
			return
		}

		sendMsg(ui.StatusMsg("File is ready for pickup. Waiting for receiver..."))

		return waitForPickup(ctx, code, 5*time.Second, regClient.LookupContext)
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
		fileSize = info.Size()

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
		if _, err := io.Copy(hasher, file); err != nil {
			finalErr = err
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to hash file: %w", err), Level: ui.LevelFatal})
			return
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
	if pair != nil {
		directListener, err = pair.Listen(port)
	} else {
		directListener, err = tr.Listen(port)
	}
	if err != nil {
		finalErr = err
		sendMsg(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
		return
	}
	multiListener.Add(directListener)

	var webDone chan struct{}
	if pair == nil {
		// Start Advertising
		portInt := 9000
		_, _ = fmt.Sscanf(port, "%d", &portInt)
		stopAdvertising, err := discovery.StartAdvertisingContext(ctx, portInt, code)
		if err != nil {
			sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to advertise on local network: %v", err), Level: ui.LevelWarning})
		} else {
			defer stopAdvertising()
			// StartAdvertising has already registered the direct address.
			sendMsg(ui.StatusMsg("Broadcasting on local network..."))
		}

		// Keep the signaling client and any selected ICE socket scoped to this sender.
		iceCtx, stopICE := context.WithCancel(ctx)
		defer stopICE()
		go func() {
			sendMsg(ui.StatusMsg("Connecting to Signaling Network..."))
			sigClient, err := signaling.NewIoTClient(iceCtx, "sender-"+code)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("cloud signaling unavailable (%v). Using local network only", err), Level: ui.LevelWarning})
				return
			}
			defer sigClient.Disconnect()

			p2p := transport.NewP2PManager(sigClient, code, turnCfg)

			pc, err := p2p.EstablishConnection(iceCtx, false)
			if err != nil {
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("P2P Signaling failed: %v", err), Level: ui.LevelWarning})
				return
			}
			context.AfterFunc(iceCtx, func() { _ = pc.Close() })
			sendMsg(ui.StatusMsg(p2p.SelectedRoute()))

			iceListener, err := tr.ListenPacket(pc)
			if err != nil {
				_ = pc.Close()
				sendMsg(ui.DetailedErrorMsg{Err: fmt.Errorf("failed to listen on ICE: %v", err), Level: ui.LevelWarning})
				return
			}

			multiListener.Add(iceListener)
		}()

		sendMsg(ui.StatusMsg(fmt.Sprintf("Waiting for receiver (timeout: %s)...", timeout)))

		// Start WebRTC DataChannel Server (for Browser Receivers)
		webDone = make(chan struct{})
		var webDoneOnce sync.Once
		go func() {
			sigClientWeb, err := signaling.NewIoTClient(ctx, "sender-web-"+code)
			if err != nil {
				return
			}
			defer sigClientWeb.Disconnect()

			webSender := transport.NewWebRTCSender(sigClientWeb, transport.WebRTCSenderConfig{
				Token:       code,
				FilePath:    filePath,
				FileName:    fileName,
				FileSize:    fileSize,
				FileHash:    fileHash,
				IsText:      isText,
				TextContent: textContent,
				OnProgress: func(sent, total int64) {
					if sent >= total {
						return
					}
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
				},
				OnComplete: func(downloadCount int) {
					webDoneOnce.Do(func() { close(webDone) })
				},
			})
			_ = webSender.Run(ctx)
		}()

	} else {
		sendMsg(ui.StatusMsg("Direct-only listener ready. Waiting for the selected peer."))
	}
	var currentOffset int64 = 0

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		acceptCtx, cancel := context.WithCancel(ctx)

		// Run Accept in a goroutine so we can preempt it with webDone
		type acceptResult struct {
			conn *quic.Conn
			err  error
		}
		accChan := make(chan acceptResult, 1)
		go func() {
			c, e := multiListener.Accept(acceptCtx)
			accChan <- acceptResult{c, e}
		}()

		var conn *quic.Conn
		var err error
		select {
		case <-webDone:
			sendMsg(ui.StatusMsg("Sent via WebRTC. Check the receiving device."))
			sendMsg(ui.ProgressMsg{SentBytes: fileSize, TotalBytes: fileSize, Protocol: "WebRTC (Browser)"})
			cancel()
			return
		case res := <-accChan:
			conn = res.conn
			err = res.err
		}
		cancel()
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

				done, sendErr := handleConnection(ctx, s, file, isText, fileName, code, fileHash, currentOffset, fileSize, startTime, startModTime, sendMsg, false, pair != nil && first)
				// A range stream completes only its own slice. The original
				// stream signals completion after the receiver verifies the file.
				if first && sendErr != nil && (pair != nil || errors.Is(sendErr, errPeerDeclined)) {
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

var errPeerDeclined = errors.New("receiver declined transfer")

// The registry has no pickup receipt. An absent record may simply have
// expired. Never turn disappearance or a failed lookup into an audit success.
func waitForPickup(ctx context.Context, code string, interval time.Duration, lookup func(context.Context, string) (*discovery.RegistryItem, error)) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("S3 upload succeeded, pickup unconfirmed: %w", ctx.Err())
		case <-ticker.C:
			item, err := lookup(ctx, code)
			if ctx.Err() != nil {
				return fmt.Errorf("S3 upload succeeded, pickup unconfirmed: %w", ctx.Err())
			}
			if err != nil || item == nil || (item.ExpiresAt != 0 && item.ExpiresAt <= time.Now().Unix()) {
				// Don't leak registry URLs, transfer codes or response bodies to history.
				return errors.New("S3 upload succeeded, pickup unconfirmed: registry entry unavailable or expired")
			}
		}
	}
}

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

	// PAKE Authentication
	if !skipAuth {
		sendMsg(ui.StatusMsg("Authenticating..."))
		key, err := PerformPAKE(stream, code, 0)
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

	// File hash is pre-computed in RunSender before accepting connections
	// to avoid QUIC idle timeout during hashing of large files

	meta := map[string]interface{}{
		"name": fileName,
		"size": fileSize,
		"code": code,
		"hash": fileHash,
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

	for bytesRemaining > 0 {
		select {
		case <-ctx.Done():
			_ = protocol.EncodeHeader(stream, protocol.TypeCancel, 0)
			return false, ctx.Err()
		default:
		}

		// TEST HOOK: Slow down transfer for cancellation testing
		if delay := os.Getenv("JEND_TEST_DELAY"); delay != "" {
			d, _ := time.ParseDuration(delay)
			time.Sleep(d)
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
		kind, n, err := protocol.DecodeHeader(stream)
		if err != nil {
			return false, fmt.Errorf("missing delivery receipt: %w", err)
		}
		var count int64
		if kind != protocol.TypeAck || n != 8 || binary.Read(stream, binary.LittleEndian, &count) != nil || count != fileSize {
			return false, fmt.Errorf("invalid delivery receipt")
		}
	}
	return true, nil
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
