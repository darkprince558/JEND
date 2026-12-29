package core

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Extract only regular files and directories. The verified archive remains
// available if extraction fails, and existing files are never replaced.
func extractArchive(archive, name, dir string) (err error) {
	isZip := strings.HasSuffix(name, ".zip")
	if !isZip && !strings.HasSuffix(name, ".tar.gz") {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	if isZip {
		z, err := zip.OpenReader(archive)
		if err != nil {
			return err
		}
		defer func() { err = errors.Join(err, z.Close()) }()
		for _, entry := range z.File {
			if entry.Mode().IsDir() {
				if err := extractEntry(root, entry.Name, nil); err != nil {
					return err
				}
				continue
			}
			if !entry.Mode().IsRegular() {
				return fmt.Errorf("unsupported ZIP entry %q", entry.Name)
			}
			src, err := entry.Open()
			if err != nil {
				return err
			}
			if err := errors.Join(extractEntry(root, entry.Name, src), src.Close()); err != nil {
				return err
			}
		}
		return nil
	}
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, gz.Close()) }()
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			// tar can finish before gzip checks the trailer.
			_, err = io.Copy(io.Discard, gz)
			return err
		}
		if err != nil {
			return err
		}
		switch h.Typeflag {
		case tar.TypeDir:
			err = extractEntry(root, h.Name, nil)
		case tar.TypeReg:
			err = extractEntry(root, h.Name, tr)
		default:
			return fmt.Errorf("unsupported tar entry %q", h.Name)
		}
		if err != nil {
			return err
		}
	}
}

func extractEntry(root *os.Root, name string, src io.Reader) error {
	if src == nil {
		name = strings.TrimSuffix(name, "/")
	}
	path, err := filepath.Localize(name)
	if err != nil || path == "." || strings.ContainsAny(name, "\\:") {
		return fmt.Errorf("unsafe archive path %q", name)
	}
	dir := filepath.Dir(path)
	if src == nil {
		dir = path
	}
	// Root.MkdirAll requires Go 1.25. Check each parent on Go 1.24,
	// rejecting existing symlinks even when they resolve inside the root.
	if dir != "." {
		parent := ""
		for _, part := range strings.Split(dir, string(filepath.Separator)) {
			parent = filepath.Join(parent, part)
			if err := root.Mkdir(parent, 0700); err != nil {
				if !os.IsExist(err) {
					return err
				}
				info, err := root.Lstat(parent)
				if err != nil {
					return err
				}
				if !info.IsDir() {
					return fmt.Errorf("not an archive directory: %q", parent)
				}
			}
		}
	}
	if src == nil {
		return nil
	}
	out, err := root.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, src)
	if err = errors.Join(err, out.Close()); err != nil {
		return errors.Join(err, root.Remove(path))
	}
	return nil
}
