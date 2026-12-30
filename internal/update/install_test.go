package update

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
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
	asset := ghAsset{Name: name, Size: int64(len(data)), Digest: fmt.Sprintf("sha256:%x", sha256.Sum256(data))}
	valid := []ghAsset{asset}
	changedSize := func(size int64) []ghAsset {
		other := asset
		other.Size = size
		return []ghAsset{other}
	}
	for _, tc := range []struct {
		title, version, checksums                                  string
		assets                                                     []ghAsset
		checkOnly, badReceipt, fail, upgraded, corrupt, noManifest bool
		calls                                                      int
	}{
		{title: "upgrade", assets: valid, checksums: sums, upgraded: true, calls: 3},
		{title: "check", assets: valid, checkOnly: true, calls: 1},
		{title: "check missing platform", checkOnly: true, fail: true, calls: 1},
		{title: "check missing checksum file", assets: valid, noManifest: true, checkOnly: true, fail: true, calls: 1},
		{title: "check duplicate checksum file", assets: []ghAsset{asset, {Name: "checksums.txt", Size: 100}}, checkOnly: true, fail: true, calls: 1},
		{title: "check malformed digest", assets: []ghAsset{{Name: name, Size: asset.Size, Digest: "sha256:" + strings.Repeat("z", 64)}}, checkOnly: true, fail: true, calls: 1},
		{title: "newer", version: "3.0.0", calls: 1},
		{title: "current", version: "v2.0.0", calls: 1},
		{title: "dev", version: "dev", calls: 1},
		{title: "bad receipt", assets: valid, checksums: sums, badReceipt: true, fail: true, calls: 3},
		{title: "digest mismatch", assets: valid, checksums: strings.Repeat("0", 64) + sums[64:], fail: true, calls: 2},
		{title: "duplicate checksum", assets: valid, checksums: sums + sums, fail: true, calls: 2},
		{title: "missing checksum", assets: valid, fail: true, calls: 2},
		{title: "missing archive", fail: true, calls: 1},
		{title: "duplicate archive", assets: []ghAsset{asset, asset}, fail: true, calls: 1},
		{title: "missing digest", assets: []ghAsset{{Name: name, Size: asset.Size}}, fail: true, calls: 1},
		{title: "empty archive", assets: changedSize(0), fail: true, calls: 1},
		{title: "oversize archive", assets: changedSize(archiveLimit + 1), fail: true, calls: 1},
		{title: "truncated archive", assets: changedSize(asset.Size + 1), checksums: sums, fail: true, calls: 3},
		{title: "excess bytes", assets: changedSize(asset.Size - 1), checksums: sums, fail: true, calls: 3},
		{title: "changed archive", assets: valid, checksums: sums, corrupt: true, fail: true, calls: 3},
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
					var err error
					assets := tc.assets
					if !tc.noManifest {
						assets = append(assets, ghAsset{Name: "checksums.txt", Size: int64(len(sums))})
					}
					body, err = json.Marshal(ghRelease{TagName: "v2.0.0", Assets: assets})
					if err != nil {
						t.Fatal(err)
					}
				case base + "checksums.txt":
					body = []byte(tc.checksums)
				case base + name:
					body = data
					if tc.corrupt {
						body = bytes.Clone(data)
						body[0] ^= 1
					}
				default:
					t.Fatalf("unexpected URL %s", req.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}
			current := tc.version
			if current == "" {
				current = "1.0.0"
			}
			err := Run(context.Background(), client, path, current, tc.checkOnly, io.Discard)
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
	for _, url := range []string{
		"https://evil.invalid/jend",
		"http://github.com/jend",
		"https://github.com.invalid/",
		"https://raw.githubusercontent.com/file",
		"https://github.com:8443/jend",
		"https://user@github.com/",
		"https://release-assets.githubusercontent.com:80/",
	} {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil || client.CheckRedirect(req, nil) == nil {
			t.Fatal(url, err)
		}
	}
	for _, url := range []string{
		"https://github.com/a",
		"https://api.github.com:443/repos",
		"https://release-assets.githubusercontent.com/a",
	} {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil || client.CheckRedirect(req, nil) != nil {
			t.Fatal(url, err)
		}
	}
}
