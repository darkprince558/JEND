package transport

import (
	"context"
	"net"
	"sync"

	"github.com/quic-go/quic-go"
)

type accepted struct {
	conn   *quic.Conn
	hosted bool
}

// MultiListener aggregates multiple QUICListeners into a single Accept loop.
// This allows the server to accept connections from both Direct UDP and P2P/ICE simultaneously.
type MultiListener struct {
	listeners []QUICListener
	conns     chan accepted
	errors    chan error
	done      chan struct{}
	mu        sync.Mutex
}

func NewMultiListener() *MultiListener {
	return &MultiListener{
		conns:  make(chan accepted),
		errors: make(chan error, 1),
		done:   make(chan struct{}),
	}
}

// Add registers a new listener and starts an accept loop for it.
func (m *MultiListener) Add(l QUICListener) { m.AddRoute(l, false) }

// AddRoute associates receipt requirements with the socket that actually
// accepted the connection, even when a LAN and an ICE dial race.
func (m *MultiListener) AddRoute(l QUICListener, hosted bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	select {
	case <-m.done:
		_ = l.Close()
		return
	default:
	}
	m.listeners = append(m.listeners, l)

	go func() {
		for {
			conn, err := l.Accept(context.Background())
			if err != nil {
				return
			}
			select {
			case m.conns <- accepted{conn, hosted}:
			case <-m.done:
				return
			}
		}
	}()
}

// Fail reports setup failure when there is no permitted direct listener.
func (m *MultiListener) Fail(err error) {
	select {
	case m.errors <- err:
	default:
	}
}

// Accept waits for and returns the next connection from any registered listener.
func (m *MultiListener) Accept(ctx context.Context) (*quic.Conn, error) {
	conn, _, err := m.AcceptRoute(ctx)
	return conn, err
}

// AcceptRoute also identifies a connection established via hosted ICE.
func (m *MultiListener) AcceptRoute(ctx context.Context) (*quic.Conn, bool, error) {
	select {
	case err := <-m.errors:
		return nil, false, err
	case conn := <-m.conns:
		return conn.conn, conn.hosted, nil
	case <-ctx.Done():
		return nil, false, ctx.Err()
	case <-m.done:
		return nil, false, net.ErrClosed
	}
}

// Close closes all underlying listeners.
func (m *MultiListener) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	select {
	case <-m.done:
		// Already closed
		return nil
	default:
		close(m.done)
	}

	for _, l := range m.listeners {
		l.Close() //nolint:errcheck
	}
	return nil
}

// Addr returns the address of the first listener, or nil.
func (m *MultiListener) Addr() net.Addr {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.listeners) > 0 {
		return m.listeners[0].Addr()
	}
	return &net.UDPAddr{IP: net.IP{0, 0, 0, 0}, Port: 0}
}
