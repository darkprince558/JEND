package core

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestCompressPath(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "photos")
	if err := os.MkdirAll(filepath.Join(dir, "subdir"), 0700); err != nil {
		t.Fatal(err)
	}
	for path, data := range map[string]string{"image.jpg": "original", "subdir/image.jpg": "edited"} {
		if err := os.WriteFile(filepath.Join(dir, path), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, format := range []string{"zip", "tar.gz"} {
		t.Run(format, func(t *testing.T) {
			path, err := CompressPath(dir, format)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = os.Remove(path) }()
			// A basename count misses flattened folders, duplicates and corrupt payloads.
			want := map[string]string{"photos/image.jpg": "original", "photos/subdir/image.jpg": "edited"}
			check := func(name string, r io.Reader) {
				t.Helper()
				data, err := io.ReadAll(r)
				expected, ok := want[name]
				if err != nil || !ok || string(data) != expected {
					t.Fatalf("unexpected archive member %q = %q (%v)", name, data, err)
				}
				delete(want, name)
			}
			if format == "zip" {
				zr, err := zip.OpenReader(path)
				if err != nil {
					t.Fatal(err)
				}
				defer zr.Close()
				for _, member := range zr.File {
					if member.FileInfo().IsDir() {
						continue
					}
					r, err := member.Open()
					if err != nil {
						t.Fatal(err)
					}
					check(member.Name, r)
					if err := r.Close(); err != nil {
						t.Fatal(err)
					}
				}
			} else {
				file, err := os.Open(path)
				if err != nil {
					t.Fatal(err)
				}
				defer file.Close()
				gz, err := gzip.NewReader(file)
				if err != nil {
					t.Fatal(err)
				}
				defer gz.Close()
				tr := tar.NewReader(gz)
				for {
					member, err := tr.Next()
					if err == io.EOF {
						break
					}
					if err != nil {
						t.Fatal(err)
					}
					if !member.FileInfo().IsDir() {
						check(member.Name, tr)
					}
				}
				if _, err := io.Copy(io.Discard, gz); err != nil {
					t.Fatal(err)
				}
			}
			if len(want) != 0 {
				t.Fatalf("missing archive members %v", want)
			}
		})
	}
}
