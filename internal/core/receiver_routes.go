package core

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/darkprince558/jend/internal/discovery"
	"github.com/quic-go/quic-go"
)

// Keep discovery lazy. A registry record is only a candidate until QUIC
// connects. An explicit host is a destination constraint, even on retry.
type receiverRoutes struct {
	local    func(context.Context) ([]string, error)
	registry func(context.Context) (*discovery.RegistryItem, error)
	dial     func(context.Context, string) (*quic.Conn, error)
	ice      func(context.Context) (*quic.Conn, error)
	status   func(string)
}

func (r receiverRoutes) connect(ctx context.Context, host, port string) (*quic.Conn, map[string]string, error) {
	if ctx.Err() != nil {
		return nil, nil, ctx.Err()
	}
	dial := func(addr string) (*quic.Conn, error) {
		r.status("Trying QUIC at " + addr + "...")
		attempt, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		return r.dial(attempt, addr)
	}

	if host != "" {
		addr, err := discovery.ExplicitAddress(host, port)
		if err != nil {
			return nil, nil, err
		}
		for attempt := 1; ; attempt++ {
			conn, err := dial(addr)
			if err == nil || attempt == 3 || ctx.Err() != nil {
				return conn, nil, err
			}
			r.status("Explicit host unavailable. Retrying the same address...")
			select {
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
	}

	seen := make(map[string]bool)
	if r.local != nil {
		r.status("Searching for sender on local network...")
		addrs, _ := r.local(ctx)
		for _, addr := range addrs {
			if ctx.Err() != nil || len(seen) == 3 {
				break
			}
			if seen[addr] {
				continue
			}
			seen[addr] = true
			if conn, err := dial(addr); err == nil {
				return conn, nil, nil
			}
		}
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}

	}
	if r.registry != nil {
		r.status("No reachable LAN sender. Checking cloud registry...")
		item, err := r.registry(ctx)
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		if err == nil && item != nil && (item.ExpiresAt == 0 || item.ExpiresAt > time.Now().Unix()) {
			// S3 metadata records intentionally have no usable direct endpoint.
			var meta map[string]string
			if json.Unmarshal(item.PublicKey, &meta) == nil && meta["type"] == "s3" {
				return nil, meta, nil
			}
			addr, addrErr := item.DirectAddress()
			switch {
			case addrErr != nil:
				r.status("Registry returned an unusable address.")
			case seen[addr]:
				r.status("Registry repeated an unreachable address.")
			default:
				if conn, err := dial(addr); err == nil {
					return conn, nil, nil
				}
				r.status("Registry address did not accept QUIC.")
			}
		} else {
			r.status("Registry lookup failed or record expired.")
		}
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
	}
	r.status("Trying ICE. A TURN relay may carry encrypted traffic.")
	attempt, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	conn, err := r.ice(attempt)
	if err != nil {
		if attempt.Err() == context.DeadlineExceeded {
			err = context.DeadlineExceeded
		}
		return nil, nil, fmt.Errorf("no reachable sender, ICE failed (%w). Check the sender's address and UDP port or specify --host", err)
	}
	return conn, nil, nil
}

func awaitBrowser(ctx context.Context, activity <-chan struct{}, result <-chan error) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-result:
			return err
		case <-activity:
		case <-time.After(time.Minute):
			return fmt.Errorf("browser transfer stalled for a minute")
		}
	}
}
