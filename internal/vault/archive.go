package vault

// Personal file snapshots use the standard age passphrase format around a tar
// stream. No accounts, passwords database, browser endpoint or remote unlock.
// Authenticate to EOF before exposing any names or restoring any content.
import (
	"archive/tar"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"filippo.io/age"
)

const archiveLimit = 32 << 20

type Item struct {
	Name string
	Data []byte
}

func safeItem(name string) bool {
	return name != "" && len(name) <= 200 && utf8.ValidString(name) && name != "." && filepath.IsLocal(name) && filepath.Base(name) == name && !strings.ContainsAny(name, "/\\:") && strings.TrimSpace(name) == name && !strings.HasSuffix(name, ".") && strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }) < 0
}
func ReadItems(paths []string) ([]Item, error) {
	var items []Item
	remaining := int64(archiveLimit)
	for _, path := range paths {
		st, err := os.Lstat(path)
		if err != nil || !st.Mode().IsRegular() || st.Size() > remaining || !safeItem(st.Name()) {
			return nil, errors.New("choose regular files with portable names, 32 MiB total")
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		now, err := f.Stat()
		if err != nil || !os.SameFile(st, now) {
			_ = f.Close()
			return nil, errors.New("input changed")
		}
		data, err := io.ReadAll(io.LimitReader(f, st.Size()+1))
		_ = f.Close()
		if err != nil || int64(len(data)) != st.Size() {
			return nil, errors.New("input changed")
		}
		remaining -= st.Size()
		items = append(items, Item{st.Name(), data})
	}
	return items, nil
}
func validItems(items []Item) error {
	if len(items) < 1 || len(items) > 128 {
		return errors.New("choose 1 to 128 files")
	}
	seen := map[string]bool{}
	size := 0
	for _, it := range items {
		k := strings.ToLower(it.Name)
		size += len(it.Data)
		if !safeItem(it.Name) || seen[k] || size > archiveLimit {
			return errors.New("invalid, duplicate or oversized file")
		}
		seen[k] = true
	}
	return nil
}
func Seal(path, password string, items []Item) error {
	if err := validItems(items); err != nil {
		return err
	}
	if len(strings.TrimSpace(password)) < 14 {
		return errors.New("choose a strong passphrase of at least 14 characters")
	}
	recipient, err := age.NewScryptRecipient(password)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			_ = f.Close()
			_ = os.Remove(path)
		}
	}()
	out, err := age.Encrypt(f, recipient)
	if err != nil {
		return err
	}
	tarball := tar.NewWriter(out)
	for _, it := range items {
		if err = tarball.WriteHeader(&tar.Header{Name: it.Name, Mode: 0600, Size: int64(len(it.Data)), Typeflag: tar.TypeReg}); err != nil {
			return err
		}
		if _, err = tarball.Write(it.Data); err != nil {
			return err
		}
	}
	for _, finish := range []func() error{tarball.Close, out.Close, f.Sync, f.Close} {
		if err = finish(); err != nil {
			return err
		}
	}
	done = true
	return nil
}
func Unlock(path, password string) ([]Item, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	id, err := age.NewScryptIdentity(password)
	if err != nil {
		return nil, ErrDenied
	}
	id.SetMaxWorkFactor(18)
	stream, err := age.Decrypt(file, id)
	if err != nil {
		return nil, ErrDenied
	}
	const max = archiveLimit + 1<<20
	raw, err := io.ReadAll(io.LimitReader(stream, max+1))
	if err != nil || len(raw) > max {
		return nil, ErrDenied
	}
	defer clear(raw)
	tarball := tar.NewReader(bytes.NewReader(raw))
	var items []Item
	for {
		header, e := tarball.Next()
		if e == io.EOF {
			break
		}
		if e != nil || len(items) >= 128 || header.Typeflag != tar.TypeReg || !safeItem(header.Name) || header.Size > archiveLimit {
			return nil, ErrDenied
		}
		content, e := io.ReadAll(io.LimitReader(tarball, archiveLimit+1))
		if e != nil || int64(len(content)) != header.Size {
			return nil, ErrDenied
		}
		items = append(items, Item{header.Name, content})
	}
	if validItems(items) != nil {
		return nil, ErrDenied
	}
	return items, nil
}
func Extract(dir string, items []Item) error {
	if err := validItems(items); err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return fmt.Errorf("use a new destination directory: %w", err)
	}
	done := false
	created := []string{}
	defer func() {
		if !done {
			for _, name := range created {
				_ = os.Remove(name)
			}
			_ = os.Remove(dir)
		}
	}()
	for _, it := range items {
		path := filepath.Join(dir, it.Name)
		f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		created = append(created, path)
		_, e = f.Write(it.Data)
		if closeErr := f.Close(); e != nil || closeErr != nil {
			return errors.New("restore failed")
		}
	}
	done = true
	return nil
}
