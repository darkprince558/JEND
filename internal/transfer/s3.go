// Package transfer implements the opt-in S3 mailbox. The code is a bearer
// secret. Only opaque object names and authenticated ciphertext reach storage.
package transfer

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/darkprince558/jend/internal/auth"
	cfg "github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/osutils"
)

const Prefix = "s3v1-"
const maxObject = cfg.MaxS3FileSize + 4096

func NewCode() string { return Prefix + strings.ToLower(rand.Text()) }

type store interface {
	put(context.Context, string, []byte) error
	get(context.Context, string, int64) ([]byte, error)
}
type objects struct {
	client *s3.Client
	bucket string
}

func Client(ctx context.Context) (*objects, error) {
	// The former public mailbox has been retired. Never mix a private
	// identity pool with a fallback bucket (or vice versa).
	pool := strings.TrimSpace(os.Getenv("JEND_IDENTITY_POOL_ID"))
	bucket := strings.TrimSpace(os.Getenv("JEND_S3_BUCKET"))
	if pool == "" || bucket == "" {
		return nil, errors.New("S3 requires JEND_IDENTITY_POOL_ID and JEND_S3_BUCKET for your deployment. For a browser transfer, use jend send --web")
	}
	c, err := config.LoadDefaultConfig(ctx, config.WithDefaultRegion(cfg.DefaultRegion))
	if err != nil {
		return nil, err
	}
	c.Credentials = aws.NewCredentialsCache(auth.NewCognitoProvider(c, pool))
	// Surface pool problems before reading a file or masking them as
	// generic S3 object access failures.
	if _, err := c.Credentials.Retrieve(ctx); err != nil {
		return nil, fmt.Errorf("S3 authentication failed: %w", err)
	}
	return &objects{s3.NewFromConfig(c), bucket}, nil
}
func (o *objects) put(ctx context.Context, key string, data []byte) error {
	_, err := o.client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(o.bucket), Key: &key, Body: bytes.NewReader(data), IfNoneMatch: aws.String("*")})
	return err
}

var errMissing = errors.New("object unavailable")

// Expose configuration errors without including AWS request URLs, object
// names, or the backend response in command output.
func storageError(err error, fallback string) error {
	var api smithy.APIError
	if errors.As(err, &api) {
		switch api.ErrorCode() {
		case "NoSuchBucket":
			return errors.New("S3 bucket not found. Check JEND_S3_BUCKET")
		case "PermanentRedirect", "AuthorizationHeaderMalformed", "IncorrectEndpoint":
			return errors.New("S3 endpoint or signing region mismatch. Check AWS_REGION for JEND_S3_BUCKET")
		}
	}
	return errors.New(fallback)
}

func (o *objects) get(ctx context.Context, key string, max int64) ([]byte, error) {
	out, err := o.client.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(o.bucket), Key: &key})
	if err != nil {
		var api smithy.APIError
		// Buckets without ListBucket permission can return AccessDenied for a missing key.
		if errors.As(err, &api) && (api.ErrorCode() == "NoSuchKey" || api.ErrorCode() == "AccessDenied") {
			return nil, errMissing
		}
		return nil, err
	}
	defer out.Body.Close()
	if out.ContentLength == nil || *out.ContentLength < 0 || *out.ContentLength > max {
		return nil, errors.New("invalid object size")
	}
	buf := make([]byte, *out.ContentLength)
	_, err = io.ReadFull(out.Body, buf)
	return buf, err
}

type mailbox struct {
	key      string
	aead     cipher.AEAD
	proofKey []byte
}

func mac(key []byte, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return m.Sum(nil)
}
func open(code string) (mailbox, error) {
	if !strings.HasPrefix(code, Prefix) || len(code) != len(Prefix)+26 || strings.Trim(code[len(Prefix):], "abcdefghijklmnopqrstuvwxyz234567") != "" {
		return mailbox{}, errors.New("invalid S3 code")
	}
	derive := func(label string) []byte { return mac([]byte(code), []byte("jend/s3/v1/"+label)) }
	b, err := aes.NewCipher(derive("content"))
	if err != nil {
		return mailbox{}, err
	}
	a, err := cipher.NewGCMWithRandomNonce(b)
	if err != nil {
		return mailbox{}, err
	}
	return mailbox{"transfers/" + hex.EncodeToString(derive("address")), a, derive("receipt")}, nil
}
func (m mailbox) proof(data []byte) []byte {
	digest := sha256.Sum256(data)
	return mac(m.proofKey, digest[:])
}

func Send(ctx context.Context, s store, code, path string, interval time.Duration, ready func()) error {
	m, err := open(code)
	if err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	name := filepath.Base(path)
	if !st.Mode().IsRegular() || st.Size() > cfg.MaxS3FileSize || len(name) > 1024 || strings.ContainsAny(name, "/\\:\x00\r\n") {
		return errors.New("S3 requires one regular file up to 200 MiB with a portable name")
	}
	plain := make([]byte, 10+len(name)+int(st.Size()), 10+len(name)+int(st.Size())+m.aead.Overhead())
	expires := time.Now().Add(10 * time.Minute).Truncate(time.Second)
	binary.BigEndian.PutUint64(plain, uint64(expires.Unix()))
	binary.BigEndian.PutUint16(plain[8:], uint16(len(name)))
	copy(plain[10:], name)
	if _, err = io.ReadFull(f, plain[10+len(name):]); err != nil {
		return err
	}
	if after, e := f.Stat(); e != nil || after.Size() != st.Size() || !after.ModTime().Equal(st.ModTime()) {
		return errors.New("source changed while reading")
	}
	proof := m.proof(plain)
	sealed := m.aead.Seal(plain[:0], nil, plain, []byte(m.key))
	// Never issue a code for an expired upload or poll long after expiry
	// when the caller selected a longer timeout. Allow one last receipt check.
	ctx, cancel := context.WithDeadline(ctx, expires.Add(interval))
	defer cancel()
	if err = s.put(ctx, m.key, sealed); err != nil {
		return storageError(err, "S3 upload failed. Check bucket access and network connectivity")
	}
	if ctx.Err() != nil || !time.Now().Before(expires) {
		return errors.New("S3 pickup window closed during upload. Send again for a new code")
	}
	ready()
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("S3 upload succeeded, pickup unconfirmed: %w", ctx.Err())
		case <-tick.C:
			got, e := s.get(ctx, m.key+".receipt", sha256.Size)
			if errors.Is(e, errMissing) {
				continue
			}
			if ctx.Err() != nil {
				return fmt.Errorf("pickup unconfirmed: %w", ctx.Err())
			}
			if e != nil || !hmac.Equal(proof, got) {
				return errors.New("pickup unconfirmed: receipt unavailable or invalid")
			}
			return nil
		}
	}
}

func Receive(ctx context.Context, s store, code, dir string, approve func(string, int64, string) bool) (string, error) {
	m, err := open(code)
	if err != nil {
		return "", err
	}
	data, err := s.get(ctx, m.key, maxObject)
	if err != nil {
		return "", storageError(err, "S3 item unavailable. Check the code, connection and sender status")
	}
	plain, err := m.aead.Open(data[:0], nil, data, []byte(m.key))
	if err != nil || len(plain) < 10 {
		return "", errors.New("invalid S3 transfer")
	}
	expiry := int64(binary.BigEndian.Uint64(plain))
	n := int(binary.BigEndian.Uint16(plain[8:]))
	if n == 0 || n > 1024 || len(plain) < 10+n || len(plain)-10-n > cfg.MaxS3FileSize || time.Now().Unix() >= expiry {
		return "", errors.New("expired or invalid S3 transfer")
	}
	body := plain[10+n:]
	hash := sha256.Sum256(body)
	dst, err := osutils.BeginIncoming(dir, string(plain[10:10+n]), int64(len(body)), hex.EncodeToString(hash[:]), approve)
	if err != nil {
		return "", err
	}
	defer dst.Abort()
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if time.Now().Unix() >= expiry {
		return "", errors.New("transfer expired")
	}
	if _, err = dst.Write(body); err != nil {
		return "", err
	}
	if err = dst.Finish(); err != nil {
		return "", err
	}
	if err = s.put(ctx, m.key+".receipt", m.proof(plain)); err != nil {
		return dst.Name(), errors.New("file saved but delivery confirmation failed")
	}
	return dst.Name(), nil
}
