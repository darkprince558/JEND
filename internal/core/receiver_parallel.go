package core

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
	"github.com/quic-go/quic-go"

	tea "github.com/charmbracelet/bubbletea"
)

type FileMeta struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Code string `json:"code"`
	Hash string `json:"hash"`
	Type string `json:"type"`
}

// Each worker performs its own memory-intensive authentication.
const maxParallelWorkers = 16

func downloadParallel(conn *quic.Conn, f *stagedFile, meta FileMeta, sendMsg func(tea.Msg), password string, concurrency int) error {
	state, err := loadOrInitState(f, meta, concurrency)
	if err != nil {
		return fmt.Errorf("%w: resume state: %w", errReceive, err)
	}
	concurrency = len(state.Hashes)
	var completed int64
	for i, digest := range state.Hashes {
		if digest != "" {
			_, size := state.bounds(i)
			completed += size
		}
	}
	sendMsg(ui.StatusMsg(fmt.Sprintf("Parallel download (%d streams, %d bytes already verified locally)", concurrency, completed)))
	if completed == meta.Size {
		return nil
	}

	var wg sync.WaitGroup
	var once sync.Once
	var workerErr error
	progress := make(chan int64, 100)
	for i, digest := range state.Hashes {
		if digest != "" {
			continue
		}
		start, size := state.bounds(i)
		wg.Add(1)
		go func() {
			defer wg.Done()
			sum, err := downloadChunk(conn, password, meta, f, start, size, func(n int64) { progress <- n })
			if err == nil {
				err = state.checkpoint(f, i, sum)
			}
			if err != nil {
				once.Do(func() {
					workerErr = fmt.Errorf("range %d: %w", i, err)
					// Unblock sibling streams before waiting for them to exit.
					_ = conn.CloseWithError(0, "range failed")
				})
			}
		}()
	}
	go func() {
		wg.Wait()
		close(progress)
	}()
	start := time.Now()
	total := completed
	for n := range progress {
		total += n
		if total < meta.Size {
			speed := float64(total-completed) / time.Since(start).Seconds()
			sendMsg(ui.ProgressMsg{
				SentBytes: total, TotalBytes: meta.Size, Speed: speed,
				ETA:      time.Duration(float64(meta.Size-total)/speed) * time.Second,
				Protocol: fmt.Sprintf("QUIC (%dx Parallel)", concurrency),
			})
		}
	}
	return workerErr
}

func downloadChunk(conn *quic.Conn, password string, meta FileMeta, f io.WriterAt, start, size int64, progress func(int64)) (string, error) {
	ns, err := conn.OpenStreamSync(conn.Context())
	if err != nil {
		return "", err
	}
	defer func() { _ = ns.Close() }()
	key, err := PerformPAKE(ns, password, 1)
	if err != nil {
		return "", err
	}
	stream, err := NewSecureStream(ns, key)
	if err != nil {
		return "", err
	}
	return receiveChunk(stream, meta, f, start, size, progress)
}

func receiveChunk(stream io.ReadWriter, meta FileMeta, f io.WriterAt, start, size int64, progress func(int64)) (string, error) {
	offer, err := readOffer(stream)
	if err != nil {
		return "", err
	}
	if offer != meta {
		return "", fmt.Errorf("%w: range handshake differs from control stream", errReceive)
	}
	if err := protocol.EncodeHeader(stream, protocol.TypeRangeReq, 16); err != nil {
		return "", err
	}
	if err := binary.Write(stream, binary.LittleEndian, [2]int64{start, size}); err != nil {
		return "", err
	}
	h := sha256.New()
	dst := io.MultiWriter(io.NewOffsetWriter(f, start), h)
	if err := receiveRange(stream, dst, size, progress); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Offsets and lengths are always derived from the authenticated size and a
// bounded worker count, never from mutable checkpoint data.
type DownloadState struct {
	mu        sync.Mutex
	TotalSize int64    `json:"total_size"`
	Hash      string   `json:"hash"`
	Hashes    []string `json:"chunk_hashes"`
}

func (s *DownloadState) bounds(i int) (start, size int64) {
	size = s.TotalSize / int64(len(s.Hashes))
	start = int64(i) * size
	if i == len(s.Hashes)-1 {
		size = s.TotalSize - start
	}
	return start, size
}

func loadOrInitState(f *stagedFile, meta FileMeta, workers int) (*DownloadState, error) {
	if workers < 1 || workers > maxParallelWorkers || int64(workers) > meta.Size {
		return nil, fmt.Errorf("parallel stream count must be between 1 and %d and no larger than file size", maxParallelWorkers)
	}
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.Size() == meta.Size {
		src, err := openRegular(filepath.Join(f.dir, "ranges.json"), os.O_RDONLY)
		if err != nil && !os.IsNotExist(err) {
			return nil, err
		}
		if err == nil {
			defer func() { _ = src.Close() }()
			data, err := io.ReadAll(io.LimitReader(src, 4097))
			if err != nil {
				return nil, err
			}
			var saved DownloadState
			if len(data) <= 4096 && json.Unmarshal(data, &saved) == nil &&
				saved.TotalSize == meta.Size && saved.Hash == meta.Hash &&
				len(saved.Hashes) > 0 && len(saved.Hashes) <= maxParallelWorkers && int64(len(saved.Hashes)) <= meta.Size {
				for i, digest := range saved.Hashes {
					if digest == "" {
						continue
					}
					start, size := saved.bounds(i)
					got, err := digestRange(f, start, size)
					if err != nil {
						return nil, err
					}
					if got != digest {
						saved.Hashes[i] = ""
					}
				}
				return &saved, nil
			}
		}
	}
	if err := f.Truncate(meta.Size); err != nil {
		return nil, err
	}
	return &DownloadState{TotalSize: meta.Size, Hash: meta.Hash, Hashes: make([]string, workers)}, nil
}

func (s *DownloadState) checkpoint(f *stagedFile, i int, digest string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Hashes[i] = digest
	if err := s.save(f); err != nil {
		return fmt.Errorf("%w: save resume state: %w", errReceive, err)
	}
	return nil
}

func (s *DownloadState) save(f *stagedFile) error {
	if err := f.Sync(); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(f.dir, "ranges-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if err := json.NewEncoder(tmp).Encode(s); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(f.dir, "ranges.json"))
}
