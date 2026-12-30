package httpsdrop

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
	"unicode/utf8"
)

const (
	MaxSize       = 8 << 20
	chunkSize     = 256 << 10
	metadataLimit = 4096
	lifetime      = 5 * time.Minute
)

var encoding = base64.RawURLEncoding.Strict()

type metadata struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Mime string `json:"mime"`
	Size int    `json:"size"`
	Hash string `json:"sha256"`
}

type parcel struct {
	id  string
	key []byte
	gcm cipher.AEAD
}

func random(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic("secure randomness unavailable")
	}
	return b
}

func newParcel(id string, key []byte) (parcel, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return parcel{}, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	return parcel{id, key, aead}, err
}

func (p parcel) aad(i int) []byte {
	return []byte(fmt.Sprintf("jend-drop-v1:%s:%d", p.id, i))
}

func (p parcel) encrypt(i int, data []byte) string {
	return encoding.EncodeToString(p.gcm.Seal(nil, nil, data, p.aad(i)))
}

func (p parcel) decrypt(i int, body string, maxSize int) ([]byte, error) {
	b, err := encoding.DecodeString(body)
	if err == nil && len(b) <= maxSize+p.gcm.Overhead() {
		if data, err := p.gcm.Open(nil, nil, b, p.aad(i)); err == nil {
			return data, nil
		}
	}
	return nil, errors.New("invalid link or damaged encrypted transfer")
}

func digest(data []byte) string {
	h := sha256.Sum256(data)
	return encoding.EncodeToString(h[:])
}

func (p parcel) receipt(hash string) string {
	h := hmac.New(sha256.New, p.key)
	h.Write([]byte("jend-drop-received-v1:" + p.id + ":" + hash))
	return encoding.EncodeToString(h.Sum(nil))
}

// Send announces a sealed transfer once, then waits for the key holder's receipt.
func (c *Client) Send(ctx context.Context, name string, isText bool, data []byte, announce func(string) error) error {
	if len(data) > MaxSize {
		return errors.New("HTTPS transfers support up to 8 MiB")
	}
	meta := metadata{Name: name, Kind: "file", Mime: http.DetectContentType(data), Size: len(data), Hash: digest(data)}
	if isText {
		if !utf8.Valid(data) {
			return errors.New("send binary data as a file")
		}
		meta.Name, meta.Kind, meta.Mime = "message.txt", "text", "text/plain"
	}
	header, err := json.Marshal(meta)
	if err != nil || len(header) > metadataLimit {
		return errors.New("filename too long")
	}
	p, err := newParcel(encoding.EncodeToString(random(16)), random(32))
	if err != nil {
		return err
	}
	owner := encoding.EncodeToString(random(32))
	ctx, stop := context.WithTimeout(ctx, lifetime)
	defer stop()
	if _, err = c.post(ctx, "create", p.id, fields{"owner": owner, "size": len(data)}); err != nil {
		return err
	}
	received := false
	defer func() {
		if !received {
			cleanup, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_, _ = c.post(cleanup, "cancel", p.id, fields{"owner": owner})
		}
	}()
	put := func(i int, b []byte) error {
		_, err := c.post(ctx, "put", p.id, fields{"owner": owner, "index": i, "body": p.encrypt(i, b)})
		return err
	}
	if err = put(0, header); err != nil {
		return err
	}
	for offset := 0; offset < len(data); offset += chunkSize {
		if err = put(1+offset/chunkSize, data[offset:min(offset+chunkSize, len(data))]); err != nil {
			return err
		}
	}
	if _, err = c.post(ctx, "seal", p.id, fields{"owner": owner}); err != nil {
		return err
	}
	if err = announce(c.origin + "/receive#drop=" + p.id + "." + encoding.EncodeToString(p.key)); err != nil {
		return err
	}
	for {
		if err = wait(ctx, 2500*time.Millisecond); err != nil {
			return err
		}
		r, err := c.post(ctx, "status", p.id, fields{"owner": owner})
		if err != nil {
			return err
		}
		switch r.State {
		case "ready", "claimed":
			continue
		case "received":
			if !hmac.Equal([]byte(r.Receipt), []byte(p.receipt(meta.Hash))) {
				return errors.New("could not verify delivery receipt")
			}
			received = true
			return nil
		default:
			return errors.New("unknown HTTPS transfer status")
		}
	}
}

// Receive only acknowledges bytes after authenticated decryption, whole-file
// verification and a successful save. save must treat name as untrusted input.
func (c *Client) Receive(ctx context.Context, link string, save func(name string, data []byte) error) error {
	p, err := c.parse(link)
	if err != nil {
		return err
	}
	claim := encoding.EncodeToString(random(32))
	r, err := c.post(ctx, "claim", p.id, fields{"claim": claim})
	if err != nil {
		return err
	}
	header, err := p.decrypt(0, r.Body, metadataLimit)
	if err != nil {
		return err
	}
	meta := metadata{Size: -1}
	if json.Unmarshal(header, &meta) != nil || r.Size == nil || meta.Size != *r.Size || meta.Size < 0 || meta.Size > MaxSize ||
		(meta.Kind != "file" && meta.Kind != "text") || meta.Name == "" {
		return errors.New("invalid HTTPS transfer details")
	}
	data := make([]byte, 0, meta.Size)
	for i := 1; len(data) < meta.Size; i++ {
		r, err := c.post(ctx, "get", p.id, fields{"claim": claim, "index": i})
		if err != nil {
			return err
		}
		n := min(chunkSize, meta.Size-len(data))
		chunk, err := p.decrypt(i, r.Body, n)
		if err != nil || len(chunk) != n {
			return errors.New("invalid encrypted chunk")
		}
		data = append(data, chunk...)
	}
	if digest(data) != meta.Hash {
		return errors.New("file verification failed")
	}
	if meta.Kind == "text" {
		if !utf8.Valid(data) {
			return errors.New("invalid text")
		}
		meta.Name = "message.txt"
	}
	if err = save(meta.Name, data); err != nil {
		return err
	}
	if _, err = c.post(ctx, "ack", p.id, fields{"claim": claim, "receipt": p.receipt(meta.Hash)}); err != nil {
		return fmt.Errorf("saved, but delivery confirmation failed: %w", err)
	}
	return nil
}
