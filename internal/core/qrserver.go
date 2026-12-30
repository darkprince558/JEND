package core

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/web"
)

// QRServerConfig holds the configuration for the QR download server.
type QRServerConfig struct {
	TLS               *tls.Config
	AllowInsecureHTTP bool
	FilePath          string
	FileName          string
	FileSize          int64
	FileHash          string
	IsText            bool
	TextContent       string
	Token             string
	Port              int
	MaxDownloads      int           // 0 = unlimited
	ExpireAfter       time.Duration // 0 = never
	OnProgress        func(sent, total int64)
	OnComplete        func(downloadCount int)
	OnLimitReached    func() // called when MaxDownloads is reached
	OnExpire          func() // called when ExpireAfter fires
}

// QRServer is a lightweight HTTP server that serves a single file for download.
type QRServer struct {
	config          QRServerConfig
	server          *http.Server
	mu              sync.Mutex
	downloadCount   int
	activeDownloads int
}

// NewQRServer creates a new QR download server.
func NewQRServer(cfg QRServerConfig) *QRServer {
	if cfg.Token == "" {
		cfg.Token = rand.Text()
	}
	if cfg.Port == 0 {
		cfg.Port = 8888
	}
	return &QRServer{config: cfg}
}

// Start begins serving on the configured port. It blocks until the server shuts down.
func (s *QRServer) Start(ctx context.Context) error {
	if s.config.TLS == nil && !s.config.AllowInsecureHTTP {
		return fmt.Errorf("local QR requires TLS or explicit consent to unencrypted HTTP")
	}
	mux := http.NewServeMux()

	prefix := fmt.Sprintf("/d/%s", s.config.Token)

	// Handle the exact prefix without trailing slash AND the one with trailing slash
	mux.HandleFunc(prefix, s.handlePage)
	mux.HandleFunc(prefix+"/", s.handlePage)

	mux.HandleFunc(prefix+"/download", s.handleDownload)
	mux.HandleFunc(prefix+"/info", s.handleInfo)

	// Serve React UI assets
	fsys, err := fs.Sub(web.Content, "dist")
	if err != nil {
		return fmt.Errorf("failed to load web assets: %w", err)
	}
	mux.Handle(prefix+"/assets/", http.StripPrefix(prefix+"/", http.FileServer(http.FS(fsys))))
	mux.Handle(prefix+"/logo-arrow.png", http.StripPrefix(prefix+"/", http.FileServer(http.FS(fsys))))
	mux.Handle(prefix+"/vite.svg", http.StripPrefix(prefix+"/", http.FileServer(http.FS(fsys))))

	addr := fmt.Sprintf(":%d", s.config.Port)
	s.server = &http.Server{
		Addr:    addr,
		Handler: qrPrivate(mux),
	}

	// Graceful shutdown on context cancel
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = s.server.Shutdown(shutdownCtx)
	}()

	// Auto-expire timer
	if s.config.ExpireAfter > 0 {
		go func() {
			select {
			case <-time.After(s.config.ExpireAfter):
				if s.config.OnExpire != nil {
					s.config.OnExpire()
				}
				shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				_ = s.server.Shutdown(shutdownCtx)
			case <-ctx.Done():
				// Server already shutting down
			}
		}()
	}

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("failed to listen on %s: %w", addr, err)
	}

	if s.config.TLS != nil {
		ln = tls.NewListener(ln, s.config.TLS)
	}
	err = s.server.Serve(ln)
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}

// URL returns the full download URL for this server (IPv4).
func (s *QRServer) URL(localIP string) string {
	return fmt.Sprintf(qrScheme(s.config.TLS)+"://%s:%d/d/%s", localIP, s.config.Port, s.config.Token)
}

// URLv6 returns the full download URL using an IPv6 link-local address.
// The zone ID (interface name) is required for link-local addresses.
func (s *QRServer) URLv6(ipv6 string, zone string) string {
	// Browsers require the zone ID to be URL-encoded as %25 instead of %
	return fmt.Sprintf(qrScheme(s.config.TLS)+"://[%s%%25%s]:%d/d/%s", ipv6, zone, s.config.Port, s.config.Token)
}

// URLs returns both IPv4 and IPv6 URLs for the QR code display.
func (s *QRServer) URLs() (ipv4URL, ipv6URL string) {
	addrs := GetLocalAddresses()
	if addrs.IPv4 != "" {
		ipv4URL = s.URL(addrs.IPv4)
	}
	if addrs.IPv6 != "" && addrs.IPv6Zone != "" {
		ipv6URL = s.URLv6(addrs.IPv6, addrs.IPv6Zone)
	}
	return
}

func (s *QRServer) handleInfo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Access-Control-Allow-Origin", "*")

	fileType := "file"
	if s.config.IsText {
		fileType = "text"
	} else if ext := filepath.Ext(s.config.FileName); ext != "" {
		fileType = strings.TrimPrefix(ext, ".") + " file"
	}

	hostname, _ := os.Hostname()
	if hostname == "" {
		hostname = "Laptop"
	} else {
		// Clean up the ".local" suffix common on Macs
		hostname = strings.TrimSuffix(hostname, ".local")
	}

	_ = json.NewEncoder(w).Encode(map[string]any{
		"name": s.config.FileName, "size": s.config.FileSize, "type": fileType,
		"hash": s.config.FileHash, "target": hostname, "version": config.AppVersion,
	})
}

func (s *QRServer) handleDownload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	// Reserve one slot until we finish or abort the response.
	if s.config.MaxDownloads > 0 {
		s.mu.Lock()
		if s.downloadCount+s.activeDownloads >= s.config.MaxDownloads {
			s.mu.Unlock()
			http.Error(w, "Download limit reached", http.StatusGone)
			return
		}
		s.activeDownloads++
		s.mu.Unlock()
		defer func() { s.mu.Lock(); s.activeDownloads--; s.mu.Unlock() }()
	}

	if s.config.IsText {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, "jend-text.txt"))
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(s.config.TextContent)))
		if n, err := io.WriteString(w, s.config.TextContent); err != nil || n != len(s.config.TextContent) {
			return
		}

		s.mu.Lock()
		s.downloadCount++
		count := s.downloadCount
		s.mu.Unlock()
		if s.config.OnComplete != nil {
			go s.config.OnComplete(count)
		}
		if s.config.MaxDownloads > 0 && count >= s.config.MaxDownloads && s.config.OnLimitReached != nil {
			go s.config.OnLimitReached()
		}
		return
	}

	f, err := os.Open(s.config.FilePath)
	if err != nil {
		http.Error(w, "File not found", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	var sent int64
	sourceChanged := func() {
		// Once streaming, leave the response shorter than Content-Length.
		// Appending an error could turn a failed download into a complete one.
		if sent == 0 {
			http.Error(w, "File changed. Ask the sender to start again.", http.StatusConflict)
		}
	}
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() || info.Size() != s.config.FileSize {
		sourceChanged()
		return
	}

	// Hash the exact bytes served and hold back the last chunk until the
	// advertised digest and EOF both match, even for exact chunk multiples.
	digest := sha256.New()
	buf := make([]byte, 64*1024)
	for {
		remaining := s.config.FileSize - sent
		chunk := buf[:min(remaining, int64(len(buf)))]
		if _, err := io.ReadFull(f, chunk); err != nil {
			sourceChanged()
			return
		}
		_, _ = digest.Write(chunk)
		final := int64(len(chunk)) == remaining
		if final {
			var extra [1]byte
			n, err := f.Read(extra[:])
			if n != 0 || err != io.EOF || (s.config.FileHash != "" && !strings.EqualFold(hex.EncodeToString(digest.Sum(nil)), s.config.FileHash)) {
				sourceChanged()
				return
			}
		}
		if sent == 0 {
			contentType := mime.TypeByExtension(filepath.Ext(s.config.FileName))
			if contentType == "" {
				contentType = "application/octet-stream"
			}
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": s.config.FileName}))
			w.Header().Set("Content-Length", fmt.Sprintf("%d", s.config.FileSize))
		}
		if len(chunk) > 0 {
			if written, err := w.Write(chunk); err != nil || written != len(chunk) {
				return
			}
			sent += int64(len(chunk))
			if s.config.OnProgress != nil {
				s.config.OnProgress(sent, s.config.FileSize)
			}
		}
		if final {
			break
		}
	}

	s.mu.Lock()
	s.downloadCount++
	count := s.downloadCount
	s.mu.Unlock()
	if s.config.OnComplete != nil {
		go s.config.OnComplete(count)
	}
	if s.config.MaxDownloads > 0 && count >= s.config.MaxDownloads && s.config.OnLimitReached != nil {
		go s.config.OnLimitReached()
	}
}
func (s *QRServer) handlePage(w http.ResponseWriter, r *http.Request) {
	// Require trailing slash so React relative paths "./assets/..." resolve correctly
	if !strings.HasSuffix(r.URL.Path, "/") {
		http.Redirect(w, r, r.URL.Path+"/", http.StatusMovedPermanently)
		return
	}

	// Serve the React index.html
	indexHTML, err := fs.ReadFile(web.Content, "dist/index.html")
	if err != nil {
		http.Error(w, "Failed to load page", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(indexHTML)
}

// HashFile computes the SHA-256 hash of a file.
func HashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()

	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func qrScheme(conf *tls.Config) string {
	if conf != nil {
		return "https"
	}
	return "http"
}

// QR paths contain a bearer token. Avoid caching the page, metadata or payload.
func qrPrivate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
