package core

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestQRServersRequireTransportConsent(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for _, start := range []func(context.Context) error{
		NewQRServer(QRServerConfig{}).Start,
		NewQRUploadServer(QRUploadServerConfig{}).Start,
	} {
		if err := start(ctx); err == nil || !strings.Contains(err.Error(), "TLS") {
			t.Fatalf("local QR listener started without HTTPS or explicit consent: %v", err)
		}
	}
}

func TestQRTextCountsAsOneUpload(t *testing.T) {
	count := 0
	stopped := make(chan struct{}, 1)
	s := NewQRUploadServer(QRUploadServerConfig{
		MaxUploads:     1,
		OnTextComplete: func(string) { count++ },
		OnLimitReached: func() { stopped <- struct{}{} },
	})
	for _, want := range []int{http.StatusOK, http.StatusGone} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/upload-text", strings.NewReader(`{"text":"fixture"}`))
		qrPrivate(http.HandlerFunc(s.handleTextUpload)).ServeHTTP(rec, req)
		if rec.Code != want || count != 1 || s.getUploadCount() != 1 {
			t.Fatalf("status %d, accepted %d", rec.Code, count)
		}
		if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatal("QR privacy headers missing")
		}
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("missing upload limit notification")
	}
}
