package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/pkg/protocol"
)

// A virtual source/sink rejects any attempted I/O outside the tiny window.
// This exercises both sides' real range framing without allocating a TiB.
type boundaryWindow struct {
	*bytes.Reader
	base int64
	out  bytes.Buffer
}

func (w *boundaryWindow) ReadAt(p []byte, off int64) (int, error) {
	return w.Reader.ReadAt(p, off-w.base)
}
func (w *boundaryWindow) WriteAt(p []byte, off int64) (int, error) {
	if off != w.base+int64(w.out.Len()) {
		return 0, errors.New("wrong destination offset")
	}
	return w.out.Write(p)
}
func TestNativeRangeBeyondTiB(t *testing.T) {
	const start int64 = (1 << 40) + 321
	data := bytes.Repeat([]byte("range"), 20000)
	size := int64(len(data))
	src := &boundaryWindow{Reader: bytes.NewReader(data), base: start}
	meta := testOffer("fixture")
	meta.Size = start + size
	code := NewNativeCode()
	meta.VerifyProgress = true
	var req, wire, answer bytes.Buffer
	if err := protocol.EncodeHeader(&req, protocol.TypeVerifying, 0); err != nil {
		t.Fatal(err)
	}
	if err := protocol.EncodeHeader(&req, protocol.TypeRangeReq, 16); err != nil {
		t.Fatal(err)
	}
	if err := binary.Write(&req, binary.LittleEndian, [2]int64{start, size}); err != nil {
		t.Fatal(err)
	}
	done, err := handleConnection(context.Background(), testStream{&req, &wire}, src, false, meta.Name, code, meta.Hash, 0, meta.Size, time.Time{}, time.Time{}, func(tea.Msg) {}, true, false)
	if err != nil || !done {
		t.Fatalf("send range: done=%v err=%v", done, err)
	}
	if bytes.Contains(wire.Bytes(), []byte(code)) {
		t.Fatal("offer included the private transfer code")
	}
	hash, err := receiveChunk(testStream{&wire, &answer}, meta, src, start, size, func(int64) {})
	if err != nil || hash != testOffer(string(data)).Hash || !bytes.Equal(src.out.Bytes(), data) {
		t.Fatalf("receive range: %v", err)
	}
	kind, n, err := protocol.DecodeHeader(&answer)
	var bounds [2]int64
	if err != nil || kind != protocol.TypeRangeReq || n != 16 || binary.Read(&answer, binary.LittleEndian, &bounds) != nil || bounds != [2]int64{start, size} {
		t.Fatal("wrong requested range", bounds)
	}
}
func TestRangePrefixRecovery(t *testing.T) {
	const payload = "data1234another!"
	meta := testOffer(payload)
	f := stageTestFile(t, t.TempDir(), meta)
	s, err := loadOrInitState(f, meta, 2)
	if err != nil {
		t.Fatal(err)
	}
	for i := range s.Hashes {
		offset, size := s.bounds(i)
		w := rangeWriter{dst: io.NewOffsetWriter(f, offset), h: sha256.New(), size: size, interval: 4, persist: func(n int64, digest string) error { return s.savePrefix(f, i, n, digest) }}
		if _, err = w.Write([]byte(payload[offset : offset+4])); err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte("?")); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = f.WriteAt([]byte("!"), 1); err != nil {
		t.Fatal(err)
	}
	s, err = loadOrInitState(f, meta, 4)
	if err != nil {
		t.Fatal(err)
	}
	if s.Prefixes[0].Bytes != 0 || s.Prefixes[1].Bytes != 4 || s.running[1] == nil {
		t.Fatalf("bad restart: %+v", s.Prefixes)
	}
	if _, err = s.running[1].Write([]byte(payload[12:])); err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(s.running[1].Sum(nil)) != testOffer(payload[8:]).Hash {
		t.Fatal("reconstructed hash mismatch")
	}
	if err = s.savePrefix(f, 1, meta.Size, s.Prefixes[1].Hash); err != nil {
		t.Fatal(err)
	}
	s, err = loadOrInitState(f, meta, 2)
	if err != nil || s.Prefixes[1].Bytes != 0 {
		t.Fatal("out-of-bounds prefix reused", err)
	}
}
func TestIdleTimeoutTracksWorkAndHonorsCancellation(t *testing.T) {
	ctx, cancel := WithNativeIdleTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	for i := 0; i < 8; i++ {
		time.Sleep(60 * time.Millisecond)
		markActive(ctx)
		if ctx.Err() != nil {
			t.Fatal("timeout during activity")
		}
	}
	select {
	case <-ctx.Done():
		if !errors.Is(context.Cause(ctx), context.DeadlineExceeded) {
			t.Fatal(context.Cause(ctx))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("idle timeout never fired")
	}
	parent, stop := context.WithCancel(context.Background())
	child, release := WithNativeIdleTimeout(parent, time.Hour)
	defer release()
	stop()
	if child.Err() == nil {
		t.Fatal("caller cancellation lost")
	}
}
