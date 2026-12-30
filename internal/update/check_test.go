package update

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"
	"testing"

	"github.com/darkprince558/jend/internal/config"
)

type stubRelease func(*http.Request) (*http.Response, error)

func (fn stubRelease) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func stableFixture(t *testing.T) string {
	t.Helper()
	name, err := archiveName(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		t.Skip(err)
	}
	return fmt.Sprintf(`{"tag_name":"v2.0.0","assets":[{"name":"%s","size":1,"digest":"sha256:%s"},{"name":"checksums.txt","size":92}]}`, name, strings.Repeat("a", 64))
}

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
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(stableFixture(t)))}, nil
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

func TestFailedBackgroundCheckRetriesWithoutAdvertisingInvalidRelease(t *testing.T) {
	for _, tc := range []struct {
		title string
		code  int
		body  string
	}{
		{"outage", 503, "unavailable"},
		{"captive portal", 200, "<html>Login</html>"},
		{"trailing junk", 200, stableFixture(t) + " broken"},
		{"missing archives", 200, `{"tag_name":"v2.0.0"}`},
		{"draft", 200, `{"tag_name":"v2.0.0","draft":true}`},
	} {
		t.Run(tc.title, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("HOME", dir)
			t.Setenv("USERPROFILE", dir)
			path, _, err := readCache()
			if err != nil {
				t.Fatal(err)
			}
			if err = saveCache(path, updateCache{LatestVersion: "v1.5.0", LastUpdateCheck: 1}); err != nil {
				t.Fatal(err)
			}
			calls := 0
			client := &http.Client{Transport: stubRelease(func(req *http.Request) (*http.Response, error) {
				calls++
				code, body := tc.code, tc.body
				if calls > 1 {
					code, body = 200, stableFixture(t)
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			checkForUpdate(client, 100000)
			checkForUpdate(client, 100001)
			_, cache, err := readCache()
			if err != nil || calls != 1 || cache.LastUpdateCheck != 1 || cache.LatestVersion != "v1.5.0" {
				t.Fatalf("failed check clobbered cache or retried immediately: %+v %v, %d calls", cache, err, calls)
			}
			checkForUpdate(client, 100900)
			_, cache, err = readCache()
			if err != nil || calls != 2 || cache.LastUpdateCheck != 100900 || cache.LatestVersion != "v2.0.0" {
				t.Fatalf("recovery failed: %+v %v, %d calls", cache, err, calls)
			}
		})
	}
}
