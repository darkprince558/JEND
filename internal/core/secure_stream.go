package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"io"
)

const (
	NonceSize  = 12
	TagSize    = 16
	HeaderSize = 4 + NonceSize // Length (4) + Nonce (12)

	maxCiphertextSize = 10 * 1024 * 1024 // Includes the authentication tag.
	// Reserve half the 2^32 random-nonce budget for each direction.
	maxFramesPerWriter = 1 << 31
)

// SecureStream wraps one ordered, bidirectional stream with AES-GCM.
// Use a fresh key per stream and at most one reader and one writer at a time.
type SecureStream struct {
	rw   io.ReadWriter
	aead cipher.AEAD

	readBuf []byte
	readErr error

	framesWritten uint64
	writeErr      error
}

// NewSecureStream creates a new authenticated encryption stream using AES-256.
func NewSecureStream(rw io.ReadWriter, key []byte) (*SecureStream, error) {
	if len(key) != 32 {
		return nil, fmt.Errorf("AES-256 requires a 32-byte key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &SecureStream{rw: rw, aead: gcm}, nil
}

// Write encrypts one frame: [Length][Nonce][Ciphertext+Tag].
func (s *SecureStream) Write(p []byte) (int, error) {
	if s.writeErr != nil {
		return 0, s.writeErr
	}
	if len(p) == 0 {
		return 0, nil
	}
	if len(p) > maxCiphertextSize-TagSize {
		return 0, fmt.Errorf("oversized plaintext: %d", len(p))
	}
	if s.framesWritten >= maxFramesPerWriter {
		return 0, fmt.Errorf("secure stream frame limit reached")
	}

	frame := make([]byte, HeaderSize, HeaderSize+len(p)+TagSize)
	binary.LittleEndian.PutUint32(frame, uint32(len(p)+TagSize))
	nonce := frame[4:HeaderSize]
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return 0, err
	}
	frame = s.aead.Seal(frame, nonce, p, nil)
	s.framesWritten++

	// A partial write leaves the peer inside this frame. Never append another.
	n, err := s.rw.Write(frame)
	if err == nil && n != len(frame) {
		err = io.ErrShortWrite
	}
	if err != nil {
		s.writeErr = err
		return 0, err
	}
	return len(p), nil
}

// Read returns plaintext only from complete, authenticated frames.
func (s *SecureStream) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if s.readErr != nil {
		return 0, s.readErr
	}
	if len(s.readBuf) == 0 {
		s.readBuf, s.readErr = s.readFrame()
		if s.readErr != nil {
			return 0, s.readErr
		}
	}
	n := copy(p, s.readBuf)
	s.readBuf = s.readBuf[n:]
	if len(s.readBuf) == 0 {
		s.readBuf = nil
	}
	return n, nil
}

func (s *SecureStream) readFrame() ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(s.rw, header[:]); err != nil {
		return nil, err
	}
	length := binary.LittleEndian.Uint32(header[:])
	// Empty writes produce no frame. Reject tag-only frames to ensure progress.
	if length <= TagSize || length > maxCiphertextSize {
		return nil, fmt.Errorf("invalid encrypted frame length: %d", length)
	}

	var nonce [NonceSize]byte
	if err := readFramePart(s.rw, nonce[:]); err != nil {
		return nil, err
	}
	ciphertext := make([]byte, length)
	if err := readFramePart(s.rw, ciphertext); err != nil {
		return nil, err
	}
	plaintext, err := s.aead.Open(ciphertext[:0], nonce[:], ciphertext, nil)
	if err != nil {
		return nil, fmt.Errorf("decryption failed: %w", err)
	}
	return plaintext, nil
}

// Only EOF before the next header is a frame boundary.
func readFramePart(r io.Reader, dst []byte) error {
	_, err := io.ReadFull(r, dst)
	if err == io.EOF {
		return io.ErrUnexpectedEOF
	}
	return err
}
