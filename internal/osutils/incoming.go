package osutils

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// IncomingFile has a single owner. Call Abort on all exits. The caller must
// serialize chunks and Finish and must not report success before Finish.
type IncomingFile struct {
	file     *os.File
	stamp    os.FileInfo
	want     int64
	received int64
	digest   hash.Hash
	expected string
}

func BeginIncoming(dir, name string, size int64, checksum string, approve func(string, int64, string) bool) (*IncomingFile, error) {
	if name == "." || !filepath.IsLocal(name) || filepath.Base(name) != name || strings.ContainsAny(name, "/\\:\x00\r\n") || size < 0 {
		return nil, errors.New("invalid file metadata")
	}
	if checksum != "" {
		if b, err := hex.DecodeString(checksum); err != nil || len(b) != sha256.Size {
			return nil, errors.New("invalid SHA-256")
		}
	}
	if approve != nil && !approve(name, size, checksum) {
		return nil, errors.New("transfer rejected by receiver")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	ext := filepath.Ext(name)
	for n := 0; n < 10000; n++ {
		candidate := name
		if n > 0 {
			candidate = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), n, ext)
		}
		f, err := os.OpenFile(filepath.Join(dir, candidate), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		stamp, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		r := &IncomingFile{file: f, stamp: stamp, want: size, expected: strings.ToLower(checksum)}
		if checksum != "" {
			r.digest = sha256.New()
		}
		return r, nil
	}
	return nil, errors.New("too many file name collisions")
}

func (r *IncomingFile) Name() string { return r.stamp.Name() }

func (r *IncomingFile) Write(p []byte) (int, error) {
	if r.file == nil {
		return 0, os.ErrClosed
	}
	if int64(len(p)) > r.want-r.received {
		r.Abort()
		return 0, errors.New("incoming data exceeds declared size")
	}
	n, err := r.file.Write(p)
	if err == nil && n != len(p) {
		err = io.ErrShortWrite
	}
	if err != nil {
		r.Abort()
		return n, err
	}
	if r.digest != nil {
		_, _ = r.digest.Write(p)
	}
	r.received += int64(n)
	return n, nil
}

func (r *IncomingFile) Finish() error {
	if r.file == nil {
		return os.ErrClosed
	}
	defer r.Abort()
	if r.received != r.want {
		return io.ErrUnexpectedEOF
	}
	if r.digest != nil && hex.EncodeToString(r.digest.Sum(nil)) != r.expected {
		return errors.New("SHA-256 mismatch")
	}
	if err := r.file.Close(); err != nil {
		return err
	}
	r.file = nil
	return nil
}

func (r *IncomingFile) Abort() {
	if r == nil || r.file == nil {
		return
	}
	path := r.file.Name()
	_ = r.file.Close()
	r.file = nil
	if info, err := os.Lstat(path); err == nil && os.SameFile(info, r.stamp) {
		_ = os.Remove(path)
	}
}
