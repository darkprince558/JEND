package core

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestQRDownloadVerifiesDigestBeforeCompleting(t *testing.T) {
	const chunk = 64 * 1024
	for _, tc := range []struct {
		name     string
		size     int
		wantSent int
	}{
		{"empty", 0, 0},
		{"small", 4, 0},
		{"one chunk", chunk, 0},
		{"one extra byte", chunk + 1, chunk},
		{"two chunks", 2 * chunk, chunk},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "file")
			original := bytes.Repeat([]byte{'a'}, tc.size)
			digest := sha256.Sum256(original)
			write := func(data []byte) {
				t.Helper()
				if err := os.WriteFile(path, data, 0600); err != nil {
					t.Fatal(err)
				}
			}
			write(original)
			var progress int64
			s := NewQRServer(QRServerConfig{
				FilePath: path, FileName: "file", FileSize: int64(tc.size),
				FileHash: hex.EncodeToString(digest[:]), MaxDownloads: 1,
				OnProgress: func(sent, total int64) { progress = sent },
			})
			download := func() *httptest.ResponseRecorder {
				w := httptest.NewRecorder()
				s.handleDownload(w, httptest.NewRequest(http.MethodGet, "/download", nil))
				return w
			}
			if tc.size == 0 {
				s.config.FileHash = "invalid"
			} else {
				write(bytes.Repeat([]byte{'b'}, tc.size))
			}
			w := download()
			if tc.wantSent == 0 {
				if w.Code != http.StatusConflict || w.Header().Get("Content-Disposition") != "" {
					t.Fatalf("changed file served as download: %d %v", w.Code, w.Header())
				}
			} else if w.Body.Len() != tc.wantSent {
				t.Fatalf("sent %d bytes, want %d", w.Body.Len(), tc.wantSent)
			}
			if progress != int64(tc.wantSent) || s.activeDownloads != 0 || s.downloadCount != 0 {
				t.Fatalf("progress=%d active=%d downloads=%d", progress, s.activeDownloads, s.downloadCount)
			}
			write(original)
			s.config.FileHash = hex.EncodeToString(digest[:])
			if w := download(); w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), original) || s.downloadCount != 1 {
				t.Fatalf("retry failed: %d, %d bytes, %d downloads", w.Code, w.Body.Len(), s.downloadCount)
			}
			if w := download(); w.Code != http.StatusGone {
				t.Fatalf("download limit returned %d", w.Code)
			}
		})
	}
}

func TestQRDownloadMidstreamChangeTruncatesHTTPResponse(t *testing.T) {
	const chunk = 64 * 1024
	path := filepath.Join(t.TempDir(), "file")
	data := bytes.Repeat([]byte{'a'}, chunk+1)
	digest := sha256.Sum256(data)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	s := NewQRServer(QRServerConfig{
		FilePath: path, FileName: "file", FileSize: int64(len(data)),
		FileHash: hex.EncodeToString(digest[:]),
		OnProgress: func(sent, total int64) {
			if sent == chunk {
				data[chunk] = 'b'
				if err := os.WriteFile(path, data, 0600); err != nil {
					t.Error(err)
				}
			}
		},
	})
	server := httptest.NewServer(http.HandlerFunc(s.handleDownload))
	defer server.Close()
	resp, err := server.Client().Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if !errors.Is(err, io.ErrUnexpectedEOF) || len(body) != chunk || resp.ContentLength != chunk+1 {
		t.Fatalf("received %d of %d bytes, err=%v", len(body), resp.ContentLength, err)
	}
}
