package core

import (
	"context"
	"io"
	"sync/atomic"
	"time"
)

// Native sessions may spend hours doing disk I/O with no packets in flight.
// Only local work or authenticated data renews the default idle timeout.
type nativeActivity struct {
	start time.Time
	last  atomic.Int64
}
type activityKey struct{}

func WithNativeIdleTimeout(parent context.Context, idle time.Duration) (context.Context, context.CancelFunc) {
	a := &nativeActivity{start: time.Now()}
	ctx, cancel := context.WithCancelCause(context.WithValue(parent, activityKey{}, a))
	go func() {
		t := time.NewTimer(idle)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				left := idle - (time.Since(a.start) - time.Duration(a.last.Load()))
				if left <= 0 {
					cancel(context.DeadlineExceeded)
					return
				}
				t.Reset(left)
			}
		}
	}()
	return ctx, func() { cancel(context.Canceled) }
}

func markActive(ctx context.Context) {
	if a, ok := ctx.Value(activityKey{}).(*nativeActivity); ok {
		a.last.Store(int64(time.Since(a.start)))
	}
}

// Copy with predictable memory usage and cancellation between disk reads.
func copyForHash(dst io.Writer, src io.Reader, tick func() error) (int64, error) {
	buf := make([]byte, 256<<10)
	var total int64
	for {
		if tick != nil {
			if err := tick(); err != nil {
				return total, err
			}
		}
		n, err := src.Read(buf)
		if n > 0 {
			w, e := dst.Write(buf[:n])
			total += int64(w)
			if e != nil {
				return total, e
			}
			if w != n {
				return total, io.ErrShortWrite
			}
		}
		if err == io.EOF {
			return total, nil
		}
		if err != nil {
			return total, err
		}
		if n == 0 {
			return total, io.ErrNoProgress
		}
	}
}
