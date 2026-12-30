package core

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/pkg/protocol"
	"github.com/gofrs/flock"
)

// A retry cannot repair an invalid offer, failed verification or local I/O error.
var errReceive = errors.New("cannot complete transfer")

func readOffer(stream io.Reader) (FileMeta, error) {
	var meta FileMeta
	kind, n, err := protocol.DecodeHeader(stream)
	if err != nil {
		return meta, err
	}
	if kind == protocol.TypeCancel && n == 0 {
		return meta, fmt.Errorf("%w: %w", errReceive, errSenderDeclined)
	}
	if kind != protocol.TypeHandshake || n == 0 || n > config.ChunkSize {
		return meta, fmt.Errorf("%w: invalid handshake", errReceive)
	}
	data := make([]byte, n)
	if _, err := io.ReadFull(stream, data); err != nil {
		return meta, err
	}
	if err := json.Unmarshal(data, &meta); err != nil {
		return meta, fmt.Errorf("%w: invalid metadata", errReceive)
	}
	digest, err := hex.DecodeString(meta.Hash)
	if err != nil || len(digest) != sha256.Size || meta.Size < 0 {
		return meta, fmt.Errorf("%w: invalid size or missing SHA-256 checksum", errReceive)
	}
	meta.Hash = strings.ToLower(meta.Hash)
	if meta.Type != "text" && (!filepath.IsLocal(meta.Name) || filepath.Base(meta.Name) != meta.Name ||
		meta.Name == "." || strings.ContainsAny(meta.Name, "\\\x00")) {
		return meta, fmt.Errorf("%w: invalid file name", errReceive)
	}
	return meta, nil
}

func sendOffset(stream io.Writer, offset int64) error {
	if err := protocol.EncodeHeader(stream, protocol.TypeAck, 8); err != nil {
		return err
	}
	return binary.Write(stream, binary.LittleEndian, offset)
}

// receiveRange never writes a frame until it fits in the remaining range.
// The sender can close the connection immediately after its last data frame.
func receiveRange(stream io.Reader, dst io.Writer, remaining int64, progress func(int64)) error {
	buf := make([]byte, config.ChunkSize)
	for remaining > 0 {
		kind, n, err := protocol.DecodeHeader(stream)
		if err == io.EOF {
			return io.ErrUnexpectedEOF
		}
		if err != nil {
			return err
		}
		if kind == protocol.TypeCancel {
			return fmt.Errorf("%w: transfer cancelled by sender", errReceive)
		}
		if kind != protocol.TypeData || n == 0 || n > config.ChunkSize || int64(n) > remaining {
			return fmt.Errorf("%w: invalid data frame (type %d, length %d, remaining %d)", errReceive, kind, n, remaining)
		}
		if _, err := io.ReadFull(stream, buf[:n]); err != nil {
			return err
		}
		written, err := dst.Write(buf[:n])
		if err != nil {
			return fmt.Errorf("%w: %w", errReceive, err)
		}
		if written != int(n) {
			return fmt.Errorf("%w: %w", errReceive, io.ErrShortWrite)
		}
		remaining -= int64(n)
		progress(int64(n))
	}
	return nil
}

// Keep resumable state out of the peer-controlled filename namespace.
// Older .partial files have no content identity and are left untouched.
type stagedFile struct {
	*os.File
	dir    string
	lock   *flock.Flock
	onHash func() error
}

func stageFile(outputDir string, meta FileMeta) (*stagedFile, error) {
	id := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%s", meta.Name, meta.Size, meta.Hash)))
	dir := filepath.Join(outputDir, fmt.Sprintf(".jend-%x", id))
	if err := os.Mkdir(dir, 0700); err != nil && !os.IsExist(err) {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("unsafe staging directory %q", dir)
	}
	lock := flock.New(filepath.Join(dir, "lock"))
	if info, err := os.Lstat(lock.Path()); err == nil && !info.Mode().IsRegular() {
		return nil, errors.New("unsafe download lock")
	}
	locked, err := lock.TryLock()
	if err != nil {
		return nil, err
	}
	if !locked {
		return nil, errors.New("another receiver is downloading this file")
	}
	path := filepath.Join(dir, "data.partial")
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if os.IsExist(err) {
		f, err = openRegular(path, os.O_RDWR)
		if err == nil && !singleLink(f) {
			_ = f.Close()
			err = errors.New("cannot safely resume a multiply linked file")
		}
	}
	if err != nil {
		_ = lock.Unlock()
		return nil, err
	}
	return &stagedFile{File: f, dir: dir, lock: lock}, nil
}

func openRegular(path string, flags int) (*os.File, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("unsafe staging path %q", path)
	}
	f, err := os.OpenFile(path, flags, 0)
	if err != nil {
		return nil, err
	}
	if actual, err := f.Stat(); err != nil || !os.SameFile(info, actual) {
		_ = f.Close()
		return nil, fmt.Errorf("staging path changed %q", path)
	}
	return f, nil
}

func (f *stagedFile) release() {
	_ = f.Close()
	if _, err := os.Lstat(f.Name()); os.IsNotExist(err) {
		_ = os.Remove(filepath.Join(f.dir, "ranges.json"))
		// Windows cannot unlink an open lock. If a new receiver has
		// acquired it by the time Remove runs, its open handle protects it.
		if runtime.GOOS == "windows" {
			_ = f.lock.Unlock()
		}
		_ = os.Remove(f.lock.Path())
		_ = os.Remove(f.dir)
	}
	_ = f.lock.Unlock()
}

func digestRange(file io.ReaderAt, start, size int64, tick func() error) (string, error) {
	h := sha256.New()
	if n, err := copyForHash(h, io.NewSectionReader(file, start, size), tick); err != nil {
		return "", err
	} else if n != size {
		return "", io.ErrUnexpectedEOF
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (f *stagedFile) verifyAndPublish(outputDir string, meta FileMeta) (string, error) {
	if err := f.Sync(); err != nil {
		return "", err
	}
	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	got, err := digestRange(f, 0, info.Size(), f.onHash)
	if err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	current, err := os.Lstat(f.Name())
	if err != nil || !os.SameFile(info, current) {
		return "", errors.New("staging file changed during verification")
	}
	if info.Size() != meta.Size || got != meta.Hash {
		// Do not keep reusing a bad prefix or a fully marked but corrupt payload.
		if err := os.Remove(f.Name()); err != nil {
			return "", fmt.Errorf("integrity check failed, cannot discard bad partial: %w", err)
		}
		return "", errors.New("integrity check failed")
	}

	// Link is an atomic no-replace operation, including for dangling symlinks.
	// On filesystems without hard links leave the verified partial for recovery.
	ext := filepath.Ext(meta.Name)
	for i := 0; ; i++ {
		name := meta.Name
		if i != 0 {
			name = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(meta.Name, ext), i, ext)
		}
		final := filepath.Join(outputDir, name)
		if err := os.Link(f.Name(), final); os.IsExist(err) {
			continue
		} else if err != nil {
			return "", fmt.Errorf("cannot publish verified file %q: %w", f.Name(), err)
		}
		_ = os.Remove(f.Name())
		return final, nil
	}
}
