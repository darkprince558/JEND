package update

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"golang.org/x/mod/semver"
)

const (
	archiveLimit    = 64 << 20
	executableLimit = 128 << 20
)

func Client(timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		host, port := req.URL.Hostname(), req.URL.Port()
		if len(via) > 5 || req.URL.Scheme != "https" || req.URL.User != nil ||
			(host != "github.com" && host != "api.github.com" && host != "release-assets.githubusercontent.com") ||
			(port != "" && port != "443") {
			return errors.New("unexpected release redirect")
		}
		return nil
	}}
}

func normal(v string) string { return "v" + strings.TrimPrefix(v, "v") }

// ManagerCommand uses the resolved executable path, including package manager shims.
func ManagerCommand(path string) string {
	p := strings.ReplaceAll(strings.ToLower(path), "\\", "/")
	switch {
	case strings.Contains(p, "/cellar/jend/") || strings.Contains(p, "/opt/homebrew/bin/jend"):
		return "brew upgrade jend"
	case strings.Contains(p, "/apps/jend/") && strings.HasSuffix(p, "/jend.exe"):
		return "scoop update jend"
	case strings.Contains(p, "/winget/packages/") || strings.Contains(p, "/winget/links/"):
		return "winget upgrade --id darkprince558.jend --exact"
	case p == "/usr/bin/jend" || p == "/bin/jend":
		for _, choice := range []struct{ marker, command string }{
			{"/etc/debian_version", "apt install --only-upgrade jend"},
			{"/etc/alpine-release", "apk upgrade jend"},
			{"/etc/redhat-release", "dnf upgrade jend"},
		} {
			if _, err := os.Stat(choice.marker); err == nil {
				return choice.command
			}
		}
		return "your Linux package manager"
	}
	return ""
}

func fetch(ctx context.Context, client *http.Client, url string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("cannot reach GitHub. Check your connection and try again")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub returned HTTP %d", res.StatusCode)
	}
	if res.ContentLength > limit {
		return nil, errors.New("release download exceeds size limit")
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, errors.New("release download exceeds size limit")
	}
	return b, nil
}

// Require one exact archive with a bounded size before making further requests.
// GitHub's digest and the publisher's checksum must agree before downloading.
func (rel ghRelease) platformArchive() (ghAsset, error) {
	name, err := archiveName(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return ghAsset{}, err
	}
	var target ghAsset
	checksumCount := 0
	for _, asset := range rel.Assets {
		if asset.Name == "checksums.txt" {
			if asset.Size <= 0 || asset.Size > 128<<10 {
				return ghAsset{}, errors.New("invalid release checksum file size")
			}
			checksumCount++
		}
		if asset.Name != name {
			continue
		}
		if target.Name != "" {
			return ghAsset{}, errors.New("duplicate release archive")
		}
		target = asset
	}
	if target.Name == "" {
		return ghAsset{}, errors.New("release archive missing")
	}
	if target.Size <= 0 || target.Size > archiveLimit {
		return ghAsset{}, errors.New("invalid release archive size")
	}
	if checksumCount != 1 {
		return ghAsset{}, errors.New("missing or duplicate release checksum file")
	}
	digest, err := hex.DecodeString(strings.TrimPrefix(target.Digest, "sha256:"))
	if !strings.HasPrefix(target.Digest, "sha256:") || err != nil || len(digest) != sha256.Size {
		return ghAsset{}, errors.New("missing or invalid release archive digest")
	}
	return target, nil
}

// Run checks the published stable tag and only updates a known, older version.
// Download paths are derived from the tag rather than trusting arbitrary asset URLs.
func Run(ctx context.Context, client *http.Client, path, current string, checkOnly bool, out io.Writer) error {
	rel, err := stableRelease(ctx, client)
	if err != nil {
		return err
	}
	latest := rel.TagName
	fmt.Fprintf(out, "Current: %s\nLatest:  %s\n", current, latest)
	if !semver.IsValid(normal(current)) {
		fmt.Fprintln(out, "Development build. Rebuild from source to update.")
		return nil
	}
	if semver.Compare(latest, normal(current)) <= 0 {
		fmt.Fprintln(out, "Already up to date.")
		return nil
	}
	if manager := ManagerCommand(path); manager != "" {
		fmt.Fprintln(out, "Update with "+manager+".")
		return nil
	}
	asset, err := rel.platformArchive()
	if err != nil {
		return err
	}
	if checkOnly {
		fmt.Fprintln(out, "Run jend update to install "+latest+".")
		return nil
	}
	name := asset.Name
	base := "https://github.com/" + githubRepo + "/releases/download/" + latest + "/"
	sums, err := fetch(ctx, client, base+"checksums.txt", 128<<10)
	if err != nil {
		return fmt.Errorf("get checksums: %w", err)
	}
	expected, err := checksum(sums, name)
	if err != nil {
		return err
	}
	if asset.Digest != "sha256:"+hex.EncodeToString(expected) {
		return errors.New("release metadata and checksum disagree. JEND was left unchanged")
	}
	data, err := fetch(ctx, client, base+name, asset.Size)
	if err != nil {
		return fmt.Errorf("get release archive: %w", err)
	}
	if int64(len(data)) != asset.Size {
		return errors.New("release archive size mismatch. JEND was left unchanged")
	}
	hash := sha256.Sum256(data)
	if !bytes.Equal(expected, hash[:]) {
		return errors.New("release SHA-256 mismatch. JEND was left unchanged")
	}
	if err := replace(path, data, strings.HasSuffix(name, ".zip")); err != nil {
		return fmt.Errorf("update failed: %w", err)
	}
	fmt.Fprintln(out, "Updated to "+latest+".")
	return nil
}

func archiveName(osName, arch string) (string, error) {
	platform := map[string]string{"linux": "Linux", "darwin": "Darwin", "windows": "Windows"}[osName]
	cpu := map[string]string{"amd64": "x86_64", "arm64": "arm64"}[arch]
	if platform == "" || cpu == "" {
		return "", fmt.Errorf("unsupported platform %s/%s", osName, arch)
	}
	ext := ".tar.gz"
	if osName == "windows" {
		ext = ".zip"
	}
	return "jend_" + platform + "_" + cpu + ext, nil
}

func checksum(data []byte, name string) ([]byte, error) {
	var expected []byte
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 || fields[1] != name {
			continue
		}
		b, err := hex.DecodeString(fields[0])
		if expected != nil || len(fields) != 2 || err != nil || len(b) != sha256.Size {
			return nil, errors.New("invalid or duplicate release checksum")
		}
		expected = b
	}
	if expected == nil {
		return nil, errors.New("release checksum missing")
	}
	return expected, nil
}

func extract(data []byte, isZip bool, dst io.Writer) error {
	var src io.Reader
	if isZip {
		z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			return err
		}
		for _, file := range z.File {
			if file.Name != "jend.exe" {
				continue
			}
			if !file.Mode().IsRegular() || file.UncompressedSize64 > executableLimit {
				return errors.New("invalid executable")
			}
			r, err := file.Open()
			if err != nil {
				return err
			}
			defer r.Close()
			src = r
			break
		}
	} else {
		gzipReader, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return err
		}
		defer gzipReader.Close()
		tr := tar.NewReader(io.LimitReader(gzipReader, executableLimit+(4<<20)))
		for {
			h, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			if h.Name != "jend" {
				continue
			}
			if h.Typeflag != tar.TypeReg || h.Size > executableLimit {
				return errors.New("invalid executable")
			}
			src = tr
			break
		}
	}
	if src == nil {
		return errors.New("missing JEND executable")
	}
	n, err := io.Copy(dst, io.LimitReader(src, executableLimit+1))
	if err != nil {
		return err
	}
	if n == 0 || n > executableLimit {
		return errors.New("invalid executable size")
	}
	return nil
}

// Place staged files on the destination filesystem. Never truncate a running
// executable or use a predictable sibling backup filename.
func replace(path string, data []byte, isZip bool) error {
	current, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !current.Mode().IsRegular() {
		return errors.New("JEND is not a regular file")
	}
	dir := filepath.Dir(path)
	receipt := filepath.Join(dir, "."+filepath.Base(path)+".install-sha256")
	record, err := os.Lstat(receipt)
	managed := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if managed {
		if !record.Mode().IsRegular() || record.Size() > 128 {
			return errors.New("invalid installer receipt")
		}
		b, err := os.ReadFile(receipt)
		if err != nil {
			return err
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		digest := sha256.New()
		_, err = io.Copy(digest, f)
		_ = f.Close()
		if err != nil {
			return err
		}
		if strings.TrimSpace(string(b)) != hex.EncodeToString(digest.Sum(nil)) {
			return errors.New("installed JEND differs from the installer receipt")
		}
	}
	stage, err := os.MkdirTemp(dir, ".jend-update-")
	if err != nil {
		return fmt.Errorf("cannot write to the install directory. Use your original installer: %w", err)
	}
	keepRecovery := false
	defer func() {
		if !keepRecovery {
			_ = os.RemoveAll(stage)
		}
	}()
	next := filepath.Join(stage, "new")
	f, err := os.OpenFile(next, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	digest := sha256.New()
	err = extract(data, isZip, io.MultiWriter(f, digest))
	if err == nil {
		err = f.Chmod(current.Mode().Perm() & 0755)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	marker := filepath.Join(stage, "receipt")
	if managed {
		if err := os.WriteFile(marker, []byte(hex.EncodeToString(digest.Sum(nil))+"\n"), 0600); err != nil {
			return err
		}
	}
	latest, err := os.Lstat(path)
	if err != nil || !os.SameFile(current, latest) {
		return errors.New("installation changed during update")
	}
	previous := filepath.Join(stage, "previous")
	if runtime.GOOS == "windows" {
		if err := os.Rename(path, previous); err != nil {
			return err
		}
	} else if managed {
		if err := os.Link(path, previous); err != nil {
			return err
		}
	}
	if err := os.Rename(next, path); err != nil {
		if runtime.GOOS == "windows" {
			if restoreErr := os.Rename(previous, path); restoreErr != nil {
				keepRecovery = true
				return fmt.Errorf("replace failed: %w. Restore %s manually: %v", err, previous, restoreErr)
			}
		}
		return err
	}
	if managed {
		if err := os.Rename(marker, receipt); err != nil {
			if restoreErr := os.Rename(previous, path); restoreErr != nil {
				keepRecovery = true
				return fmt.Errorf("updating installer receipt: %w. Restore %s manually: %v", err, previous, restoreErr)
			}
			return err
		}
	}
	return nil
}
