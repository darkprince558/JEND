package update

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func testArchive(t *testing.T, windows bool, name string, data []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	if windows {
		w := zip.NewWriter(&buf)
		f, err := w.Create(name)
		must(err)
		_, err = f.Write(data)
		must(err)
		must(w.Close())
	} else {
		gz := gzip.NewWriter(&buf)
		w := tar.NewWriter(gz)
		must(w.WriteHeader(&tar.Header{Name: name, Mode: 0755, Size: int64(len(data))}))
		_, err := w.Write(data)
		must(err)
		must(w.Close())
		must(gz.Close())
	}
	return buf.Bytes()
}

func TestUpdateRelease(t *testing.T) {
	name, err := archiveName(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		t.Skip(err)
	}
	exe := "jend"
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	old, next := []byte("old"), []byte("new")
	data := testArchive(t, runtime.GOOS == "windows", exe, next)
	sums := fmt.Sprintf("%x  %s\n", sha256.Sum256(data), name)
	for _, tc := range []struct {
		title, version, checksums             string
		checkOnly, badReceipt, fail, upgraded bool
		calls                                 int
	}{
		{"upgrade", "1.0.0", sums, false, false, false, true, 3},
		{"check", "1.0.0", sums, true, false, false, false, 1},
		{"newer", "3.0.0", sums, false, false, false, false, 1},
		{"current", "v2.0.0", sums, false, false, false, false, 1},
		{"dev", "dev", sums, false, false, false, false, 1},
		{"bad receipt", "1.0.0", sums, false, true, true, false, 3},
		{"bad checksum", "1.0.0", strings.Repeat("0", 64) + sums[64:], false, false, true, false, 3},
		{"duplicate checksum", "1.0.0", sums + sums, false, false, true, false, 2},
		{"missing checksum", "1.0.0", "", false, false, true, false, 2},
	} {
		t.Run(tc.title, func(t *testing.T) {
			dir := t.TempDir()
			path, receipt := filepath.Join(dir, exe), filepath.Join(dir, "."+exe+".install-sha256")
			if err := os.WriteFile(path, old, 0755); err != nil {
				t.Fatal(err)
			}
			marker := fmt.Sprintf("%x\n", sha256.Sum256(old))
			if tc.badReceipt {
				marker = "modified"
			}
			if err := os.WriteFile(receipt, []byte(marker), 0600); err != nil {
				t.Fatal(err)
			}
			base := "https://github.com/" + githubRepo + "/releases/download/v2.0.0/"
			calls := 0
			client := &http.Client{Transport: stubRelease(func(req *http.Request) (*http.Response, error) {
				calls++
				var body []byte
				switch req.URL.String() {
				case githubAPIURL:
					body = []byte(`{"tag_name":"v2.0.0","assets":[{"browser_download_url":"https://unexpected.invalid"}]}`)
				case base + "checksums.txt":
					body = []byte(tc.checksums)
				case base + name:
					body = data
				default:
					t.Fatalf("unexpected URL %s", req.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}
			err := Run(context.Background(), client, path, tc.version, tc.checkOnly, io.Discard)
			if (err != nil) != tc.fail || calls != tc.calls {
				t.Fatalf("calls %d, err %v", calls, err)
			}
			expected := old
			if tc.upgraded {
				expected = next
				marker = fmt.Sprintf("%x\n", sha256.Sum256(next))
			}
			got, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(got, expected) {
				t.Fatal("wrong executable", err)
			}
			recorded, err := os.ReadFile(receipt)
			if err != nil || string(recorded) != marker {
				t.Fatal("wrong receipt", err)
			}
			if files, err := os.ReadDir(dir); err != nil || len(files) != 2 {
				t.Fatal("staging leftovers", err)
			}
		})
	}
}
func TestUpdateManager(t *testing.T) {
	for path, cmd := range map[string]string{
		"/opt/homebrew/Cellar/jend/1.0.0/bin/jend":      "brew upgrade jend",
		`C:\Users\you\scoop\apps\jend\current\jend.exe`: "scoop update jend",
		"/home/test/.local/bin/jend":                    "",
	} {
		if got := ManagerCommand(path); got != cmd {
			t.Fatal(path, got)
		}
	}
}
func TestExtractOnlyExactMember(t *testing.T) {
	for _, windows := range []bool{true, false} {
		name := "jend"
		if windows {
			name += ".exe"
		}
		for _, member := range []string{name, "subfolder/" + name} {
			var out bytes.Buffer
			err := extract(testArchive(t, windows, member, []byte("sample")), windows, &out)
			if (err == nil) != (member == name) {
				t.Fatal(member, err)
			}
		}
	}
}
func TestUpdateRedirects(t *testing.T) {
	client := Client(0)
	for _, url := range []string{"https://evil.invalid/jend", "http://github.com/jend", "https://github.com.invalid/"} {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil || client.CheckRedirect(req, nil) == nil {
			t.Fatal(url, err)
		}
	}
}
