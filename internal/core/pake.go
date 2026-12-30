// Package core implements the sender, receiver and native transfer protocol.
package core

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"io"

	"github.com/darkprince558/jend/pkg/protocol"
	"golang.org/x/crypto/argon2"
)

const (
	ArgonTime    = 3
	ArgonMemory  = 64 * 1024 // KiB
	ArgonThreads = 4
	ArgonKeyLen  = 32
)

// PerformPAKE is a historical name retained for existing callers.
//
// Deprecated: the v1 wire protocol uses mutual HMAC challenges, not SPAKE2.
func PerformPAKE(stream io.ReadWriter, password string, role int) ([]byte, error) {
	return authenticateNative(stream, password, role)
}

// authenticateNative performs the v1 Argon2id and HMAC-SHA256 exchange.
// Role 0 sends the file and role 1 receives it.
func authenticateNative(stream io.ReadWriter, password string, role int) ([]byte, error) {
	if role != 0 && role != 1 {
		return nil, fmt.Errorf("invalid authentication role")
	}
	if password == "" {
		return nil, fmt.Errorf("empty transfer code")
	}

	var salt [16]byte
	var nonce [32]byte
	var proof [sha256.Size]byte
	if role == 0 {
		if err := readAuthField(stream, "hello", nil); err != nil {
			return nil, err
		}
		for _, field := range [][]byte{salt[:], nonce[:]} {
			if _, err := io.ReadFull(rand.Reader, field); err != nil {
				return nil, err
			}
			if err := writeAuthField(stream, field); err != nil {
				return nil, err
			}
		}
		// Wait for a complete, correctly framed proof before spending 64 MiB.
		if err := readAuthField(stream, "client proof", proof[:]); err != nil {
			return nil, err
		}
	} else {
		// The receiver writes first to trigger AcceptStream on the sender.
		if err := writeAuthField(stream, nil); err != nil {
			return nil, err
		}
		if err := readAuthField(stream, "salt", salt[:]); err != nil {
			return nil, err
		}
		if err := readAuthField(stream, "nonce", nonce[:]); err != nil {
			return nil, err
		}
	}

	key := argon2.IDKey([]byte(password), salt[:], ArgonTime, ArgonMemory, ArgonThreads, ArgonKeyLen)
	clientTag := computeHMAC(key, append([]byte("client"), nonce[:]...))
	serverTag := computeHMAC(key, append([]byte("server"), nonce[:]...))
	if role == 0 {
		if !hmac.Equal(proof[:], clientTag) {
			return nil, fmt.Errorf("authentication failed: wrong password")
		}
		if err := writeAuthField(stream, serverTag); err != nil {
			return nil, err
		}
	} else {
		if err := writeAuthField(stream, clientTag); err != nil {
			return nil, err
		}
		if err := readAuthField(stream, "server proof", proof[:]); err != nil {
			return nil, err
		}
		if !hmac.Equal(proof[:], serverTag) {
			return nil, fmt.Errorf("server authentication failed")
		}
	}
	return key, nil
}

// All authentication fields have fixed sizes. Never allocate from the peer's
// length or consume part of the next field to satisfy a malformed header.
func readAuthField(r io.Reader, name string, dst []byte) error {
	kind, length, err := protocol.DecodeHeader(r)
	if err != nil {
		return err
	}
	if kind != protocol.TypeNativeAuth || length != uint32(len(dst)) {
		return fmt.Errorf("invalid %s header: type %d, length %d", name, kind, length)
	}
	_, err = io.ReadFull(r, dst)
	return err
}

func writeAuthField(w io.Writer, field []byte) error {
	var frame bytes.Buffer
	if err := protocol.EncodeHeader(&frame, protocol.TypeNativeAuth, uint32(len(field))); err != nil {
		return err
	}
	frame.Write(field)
	_, err := frame.WriteTo(w)
	return err
}

func computeHMAC(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write(data)
	return h.Sum(nil)
}
