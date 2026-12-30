package core

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"testing"

	"github.com/darkprince558/jend/pkg/protocol"
)

type authFixture struct {
	io.Reader
	io.Writer
}

func nativeHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Fixed v1 bytes generated independently with Argon2id, HMAC-SHA256 and
// AES-256-GCM. A round trip alone would miss a coordinated wire format change.
func TestNativeReceiverCompatibility(t *testing.T) {
	const challenge = "0010000000" + "000102030405060708090a0b0c0d0e0f" +
		"0020000000" + "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
	const serverProof = "0020000000" + "6d98839c3810d7ab188180aecaac16390e0e2ebeaa1ad793b704a1d778de1a56"
	const response = "0000000000" + "0020000000" + "35a334b50df3089748f2d4bccbf15d2797293410a24e2e4234bb80a1d24128cb"
	const record = "17000000000102030405060708090a0bfe06989a65cbd8226c17ed16f3fac37bfbe3455f78d9dd"

	var sent bytes.Buffer
	wire := authFixture{bytes.NewReader(nativeHex(t, challenge+serverProof+record)), &sent}
	key, err := PerformPAKE(wire, "fixture-code", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(sent.Bytes(), nativeHex(t, response)) {
		t.Fatal("receiver handshake deviates from the native wire format")
	}
	stream, err := NewSecureStream(wire, key)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(stream)
	if err != nil || string(got) != "fixture" {
		t.Fatalf("read %q, %v", got, err)
	}

	bad := nativeHex(t, challenge+serverProof)
	bad[len(bad)-1] ^= 1
	key, err = PerformPAKE(authFixture{bytes.NewReader(bad), io.Discard}, "fixture-code", 1)
	if key != nil || err == nil {
		t.Fatal("accepted an invalid server proof")
	}
}

func TestNativeInvalidFields(t *testing.T) {
	for _, tc := range []struct {
		name   string
		role   int
		prefix string
		kind   byte
		length uint32
	}{
		{"hello", 0, "", protocol.TypeNativeAuth, 1},
		{"salt", 1, "", protocol.TypeNativeAuth, 15},
		{"wrong type", 1, "", protocol.TypeData, 16},
		{"nonce", 1, "0010000000000102030405060708090a0b0c0d0e0f", protocol.TypeNativeAuth, 33},
		{"client proof", 0, "0000000000", protocol.TypeNativeAuth, 31},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := bytes.NewBuffer(nativeHex(t, tc.prefix))
			if err := protocol.EncodeHeader(input, tc.kind, tc.length); err != nil {
				t.Fatal(err)
			}
			input.WriteByte(42)
			key, err := PerformPAKE(authFixture{input, io.Discard}, "fixture-code", tc.role)
			if key != nil || err == nil || input.Len() != 1 {
				t.Fatal("invalid header must fail before reading any payload")
			}
		})
	}
}

func TestNativeRecordFailures(t *testing.T) {
	var wire bytes.Buffer
	stream, err := NewSecureStream(&wire, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := stream.Write([]byte("message")); err != nil {
		t.Fatal(err)
	}
	record := wire.Bytes()
	for i := 1; i < len(record); i++ {
		reader, err := NewSecureStream(bytes.NewBuffer(record[:i]), make([]byte, 32))
		if err != nil {
			t.Fatal(err)
		}
		if n, err := reader.Read(make([]byte, 16)); n != 0 || !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatalf("truncated after %d bytes: n=%d err=%v", i, n, err)
		}
	}

	for _, length := range []uint32{0, TagSize - 1, TagSize, maxCiphertextSize + 1, ^uint32(0)} {
		b := bytes.NewBuffer(binary.LittleEndian.AppendUint32(nil, length))
		b.WriteByte(42)
		reader, err := NewSecureStream(b, make([]byte, 32))
		if err != nil {
			t.Fatal(err)
		}
		if n, err := reader.Read(make([]byte, 1)); n != 0 || err == nil || b.Len() != 1 {
			t.Fatalf("invalid length %d consumed body or returned data", length)
		}
	}

	for _, i := range []int{4, HeaderSize, len(record) - 1} {
		b := bytes.NewBuffer(bytes.Clone(record))
		b.Bytes()[i] ^= 1
		b.Write(record)
		reader, err := NewSecureStream(b, make([]byte, 32))
		if err != nil {
			t.Fatal(err)
		}
		for attempt := 0; attempt < 2; attempt++ {
			if n, err := reader.Read(make([]byte, 16)); n != 0 || err == nil || b.Len() != len(record) {
				t.Fatalf("tampering at %d did not stop the stream", i)
			}
		}
	}
}

type shortNativeWriter struct{}

func (shortNativeWriter) Write(b []byte) (int, error) { return len(b) - 1, nil }

func TestNativeWriteLimits(t *testing.T) {
	var wire bytes.Buffer
	for _, size := range []int{16, 24} {
		if _, err := NewSecureStream(&wire, make([]byte, size)); err == nil {
			t.Fatalf("accepted %d-byte key", size)
		}
	}
	stream, err := NewSecureStream(&wire, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if n, err := stream.Write(make([]byte, maxCiphertextSize-TagSize+1)); n != 0 || err == nil || wire.Len() != 0 {
		t.Fatal("wrote a frame too large for the receiver")
	}
	stream.framesWritten = maxFramesPerWriter
	if n, err := stream.Write([]byte("data")); n != 0 || err == nil || wire.Len() != 0 {
		t.Fatal("exceeded the per-writer nonce budget")
	}
	short := authFixture{&wire, shortNativeWriter{}}
	if _, err := PerformPAKE(short, "fixture-code", 1); !errors.Is(err, io.ErrShortWrite) {
		t.Fatalf("short hello: %v", err)
	}
	stream, err = NewSecureStream(short, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if n, err := stream.Write([]byte("data")); n != 0 || !errors.Is(err, io.ErrShortWrite) {
		t.Fatalf("short frame: n=%d err=%v", n, err)
	}
}
