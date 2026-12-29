package update

import (
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/darkprince558/jend/internal/config"
)

type stubRelease func(*http.Request) (*http.Response, error)

func (fn stubRelease) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func TestUpdatePreservesSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	path, err := config.GetConfigPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"theme":"old","latest_version":"v1.5.0"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(GetUpdateNotice("1.0.0"), "v1.5.0") {
		t.Fatal("legacy cache missing")
	}
	const settings = `{"theme":"new","relay_pass":"dummy","future_setting":true}`
	calls := 0
	client := &http.Client{Transport: stubRelease(func(req *http.Request) (*http.Response, error) {
		calls++
		// Simulate a concurrent config edit between loading and receiving the response.
		if err := os.WriteFile(path, []byte(settings), 0600); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"tag_name":"v2.0.0"}`))}, nil
	})}
	checkForUpdate(client, 100000)
	checkForUpdate(client, 100001)
	if calls != 1 || !strings.Contains(GetUpdateNotice("1.5.0"), "v2.0.0") {
		t.Fatal("cache or rate limit failed")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != settings {
		t.Fatal("overwrote user settings")
	}
	cachePath, _, err := readCache()
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(cachePath); err != nil || strings.Contains(string(data), "dummy") {
		t.Fatal("cache missing or contained settings")
	}
}
