//go:build e2e

package e2e

import (
	"bytes"
	"context"
	"io"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/darkprince558/jend/internal/simulation"
	"github.com/darkprince558/jend/internal/transport"
)

// Drop every fifth outgoing datagram after the handshake. Random losses at
// handshake time could otherwise fail the test before exercising data recovery.
type dropEveryFifth struct {
	net.PacketConn
	active   atomic.Bool
	attempts atomic.Uint64
}

func (c *dropEveryFifth) WriteTo(b []byte, dst net.Addr) (int, error) {
	if c.active.Load() && c.attempts.Add(1)%5 == 0 {
		return len(b), nil
	}
	return c.PacketConn.WriteTo(b, dst)
}

func TestPacketLoss(t *testing.T) {
	var lossy dropEveryFifth
	echoQUIC(t, func(pc net.PacketConn) net.PacketConn { lossy.PacketConn = pc; return &lossy }, func() { lossy.active.Store(true) }, 64<<10)
	if lossy.attempts.Load() < 5 {
		t.Fatal("no packet was dropped")
	}
}
func TestHighLatency(t *testing.T) {
	const delay = 250 * time.Millisecond
	elapsed := echoQUIC(t, func(pc net.PacketConn) net.PacketConn { return simulation.NewLossyPacketConn(pc, 0, delay) }, func() {}, 4)
	if elapsed < delay {
		t.Fatalf("echo arrived in %v, before outbound delay of %v", elapsed, delay)
	}
}

// Require exact data and a clean end of stream on both sides.
func echoQUIC(t *testing.T, wrap func(net.PacketConn) net.PacketConn, ready func(), size int) time.Duration {
	t.Helper()
	socket := func() net.PacketConn {
		pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pc.Close() })
		return pc
	}
	tx, rx := wrap(socket()), socket()
	tr := transport.NewQUICTransport()
	ln, err := tr.ListenPacket(rx)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	echoed := make(chan error, 1)
	go func() {
		conn, err := ln.Accept(ctx)
		if err != nil {
			echoed <- err
			return
		}
		stream, err := conn.AcceptStream(ctx)
		if err != nil {
			echoed <- err
			return
		}
		if err = stream.SetDeadline(deadline); err == nil {
			_, err = io.Copy(stream, stream)
		}
		if err == nil {
			err = stream.Close()
		}
		echoed <- err
	}()
	conn, err := tr.DialPacketContext(ctx, tx, rx.LocalAddr())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseWithError(0, "done")
	stream, err := conn.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err = stream.SetDeadline(deadline); err != nil {
		t.Fatal(err)
	}
	payload := make([]byte, size)
	for i := range payload {
		payload[i] = byte(i % 251)
	}
	ready()
	start := time.Now()
	if _, err = stream.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err = stream.Close(); err != nil {
		t.Fatal(err)
	}
	reply, err := io.ReadAll(io.LimitReader(stream, int64(size)+1))
	if err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	if !bytes.Equal(reply, payload) {
		t.Fatal("echoed bytes differ")
	}
	if err = <-echoed; err != nil {
		t.Fatal(err)
	}
	return elapsed
}
