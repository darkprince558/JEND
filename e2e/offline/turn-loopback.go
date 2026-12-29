//go:build ignore

// Run with go run e2e/offline/turn-loopback.go. This fixture accepts
// browser connections over TURN/TCP only. It cannot relay off loopback.
package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"time"

	"github.com/darkprince558/jend/internal/signaling"
	"github.com/pion/turn/v2"
)

const (
	realm       = "jend-loopback"
	origin      = "http://127.0.0.1:18745"
	turnAddress = "127.0.0.1:18746"
	apiAddress  = "127.0.0.1:18747"
)

func main() {
	secret := rand.Text()
	listener, err := net.Listen("tcp4", turnAddress)
	if err != nil {
		log.Fatal(err)
	}
	relay, err := turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(user, requestedRealm string, _ net.Addr) ([]byte, bool) {
			if user != "fixture" || requestedRealm != realm {
				return nil, false
			}
			return turn.GenerateAuthKey(user, realm, secret), true
		},
		ListenerConfigs: []turn.ListenerConfig{{
			Listener:              listener,
			PermissionHandler:     func(_ net.Addr, ip net.IP) bool { return ip.Equal(net.IPv4(127, 0, 0, 1)) },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.IPv4(127, 0, 0, 1), Address: "127.0.0.1"},
		}},
	})
	if err != nil {
		log.Fatal(err)
	}
	defer relay.Close()
	hub := signaling.NewHub()
	go hub.Run()
	server := &http.Server{Addr: apiAddress, ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A CLI request has neither an Origin nor browser fetch metadata.
		cli := r.Header.Get("Origin") == "" && r.Header.Get("Sec-Fetch-Site") == ""
		if r.Method != http.MethodGet || r.Host != apiAddress || (!cli && r.Header.Get("Origin") != origin) {
			http.Error(w, "denied", http.StatusForbidden)
			return
		}
		switch r.URL.Path {
		case "/ws":
			signaling.ServeWs(hub, w, r)
		case "/turn-auth":
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]any{"username": "fixture", "password": secret, "ttl": 900, "uris": []string{"turn:" + turnAddress + "?transport=tcp"}})
		default:
			http.NotFound(w, r)
		}
	})}
	time.AfterFunc(10*time.Minute, func() { server.Close() })
	log.Printf("Local TURN/TCP fixture for %s, expires in ten minutes", origin)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
