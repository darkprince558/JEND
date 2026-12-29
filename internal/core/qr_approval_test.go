package core

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestQRUploadApprovalResults(t *testing.T) {
	for _, tc := range []struct {
		name   string
		accept int
		status int
	}{{"refused", 0, 403}, {"partial", 1, 403}, {"approved", 2, 200}} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			i := 0
			s := NewQRUploadServer(QRUploadServerConfig{OutputDir: dir, OnApprovalRequired: func(string, int64) bool { i++; return i <= tc.accept }})
			var body bytes.Buffer
			writer := multipart.NewWriter(&body)
			names := []string{"a.txt", "b.txt"}
			for _, name := range names {
				part, err := writer.CreateFormFile("files", name)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = part.Write([]byte(name)); err != nil {
					t.Fatal(err)
				}
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "/upload", &body)
			req.Header.Set("Content-Type", writer.FormDataContentType())
			w := httptest.NewRecorder()
			s.handleUpload(w, req)
			var out struct {
				OK    bool
				Files []string
			}
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || out.OK != (tc.accept == 2) || len(out.Files) != tc.accept || s.getUploadCount() != tc.accept {
				t.Fatal(w.Code, w.Body.String())
			}
			for j, name := range names {
				data, err := os.ReadFile(filepath.Join(dir, name))
				if j < tc.accept && (err != nil || string(data) != name) {
					t.Fatal("missing accepted file")
				}
				if j >= tc.accept && !os.IsNotExist(err) {
					t.Fatal("refused file saved")
				}
			}
		})
	}
}

func TestDeclinedTextNotDelivered(t *testing.T) {
	s := NewQRUploadServer(QRUploadServerConfig{
		OnApprovalRequired: func(string, int64) bool { return false },
		OnTextComplete:     func(string) { t.Fatal("declined text delivered") },
	})
	w := httptest.NewRecorder()
	s.handleTextUpload(w, httptest.NewRequest("POST", "/upload-text", bytes.NewBufferString(`{"text":"fixture"}`)))
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestQRMetadataAndChangedFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "fixture")
	if err := os.WriteFile(path, []byte("extra"), 0600); err != nil {
		t.Fatal(err)
	}
	s := NewQRServer(QRServerConfig{FilePath: path, FileName: "résumé \"2\".txt", FileSize: 4, MaxDownloads: 1})
	w := httptest.NewRecorder()
	s.handleInfo(w, httptest.NewRequest("GET", "/info", nil))
	var info struct{ Name string }
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || info.Name != s.config.FileName {
		t.Fatal(w.Body.String())
	}
	for i, want := range []int{409, 200, 410} {
		if i == 1 {
			if err := os.WriteFile(path, []byte("test"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		w = httptest.NewRecorder()
		s.handleDownload(w, httptest.NewRequest("GET", "/download", nil))
		if w.Code != want || (want == 200 && w.Body.String() != "test") {
			t.Fatal(w.Code)
		}
	}
}
