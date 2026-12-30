//go:build e2e

package e2e

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

var binaryPath string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "jend-e2e-")
	if err != nil {
		panic(err)
	}
	binaryPath = filepath.Join(dir, "jend")
	if runtime.GOOS == "windows" {
		binaryPath += ".exe"
	}
	cmd := exec.Command("go", "build", "-o", binaryPath, "../cmd/jend")
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		os.RemoveAll(dir)
		os.Exit(1)
	}
	result := m.Run()
	os.RemoveAll(dir)
	os.Exit(result)
}

type session struct {
	dir, port, code, out string
	sender               *exec.Cmd
	ctx                  context.Context
}

func (s *session) command(args ...string) *exec.Cmd {
	c := exec.CommandContext(s.ctx, binaryPath, args...)
	c.Dir = s.dir
	c.Env = append(os.Environ(), "HOME="+s.dir, "USERPROFILE="+s.dir)
	return c
}
func newSession(t *testing.T) *session {
	t.Helper()
	pc, e := net.ListenPacket("udp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	_, port, _ := net.SplitHostPort(pc.LocalAddr().String())
	pc.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	t.Cleanup(cancel)
	dir := t.TempDir()
	return &session{dir: dir, port: port, out: filepath.Join(dir, "out"), ctx: ctx}
}
func (s *session) send(t *testing.T, delay bool, args ...string) {
	t.Helper()
	c := s.command(append([]string{"send", "--headless", "--loopback", "--port", s.port}, args...)...)
	if delay {
		c.Env = append(c.Env, "JEND_TEST_DELAY=3ms")
	}
	out, e := c.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	c.Stderr = os.Stderr
	if e = c.Start(); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		if c.ProcessState == nil {
			c.Process.Kill()
			c.Wait()
		}
	})
	s.sender = c
	r := bufio.NewReader(out)
	for {
		line, e := r.ReadString('\n')
		if e != nil {
			t.Fatal("sender exited before listening")
		}
		if strings.HasPrefix(line, "Code: ") {
			s.code = strings.TrimSpace(strings.TrimPrefix(line, "Code: "))
		}
		if strings.Contains(line, "listener ready") && s.code != "" {
			break
		}
	}
	go io.Copy(io.Discard, r)
}
func (s *session) receiver(args ...string) *exec.Cmd {
	return s.command(append([]string{"receive", s.code, "--host", "127.0.0.1", "--port", s.port, "--dir", s.out, "--headless", "--no-clipboard", "--timeout", "20s"}, args...)...)
}
func (s *session) finish(t *testing.T, args ...string) string {
	t.Helper()
	out, err := s.receiver(args...).CombinedOutput()
	if err != nil {
		t.Fatalf("receiver: %s %v", out, err)
	}
	if err = s.sender.Wait(); err != nil {
		t.Fatal(err)
	}
	return string(out)
}
func (s *session) write(t *testing.T, name string, n int) {
	t.Helper()
	f, e := os.Create(filepath.Join(s.dir, name))
	if e != nil {
		t.Fatal(e)
	}
	buf := bytes.Repeat([]byte{0, 1, 127, 128, 255}, 16384)
	for n > 0 {
		l := min(n, len(buf))
		if _, err := f.Write(buf[:l]); err != nil {
			t.Fatal(err)
		}
		n -= l
	}
	if e = f.Close(); e != nil {
		t.Fatal(e)
	}
}
func (s *session) compare(t *testing.T, name string) {
	t.Helper()
	digest := func(dir string) string {
		f, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		h := sha256.New()
		if _, e := io.Copy(h, f); e != nil {
			t.Fatal(e)
		}
		return string(h.Sum(nil))
	}
	if digest(s.dir) != digest(s.out) {
		t.Fatal("content differs")
	}
}
func roundtrip(t *testing.T, name string, n int, flags ...string) *session {
	s := newSession(t)
	s.write(t, name, n)
	s.send(t, false, append([]string{name}, flags...)...)
	s.finish(t, flags...)
	s.compare(t, name)
	return s
}
func TestFileTransfer(t *testing.T)       { roundtrip(t, "東京 é 👋.txt", 41) }
func TestEmptyFile(t *testing.T)          { roundtrip(t, "empty.txt", 0) }
func TestLargeFileTransfer(t *testing.T)  { roundtrip(t, "parallel.bin", 150<<20) }
func TestBinaryFileTransfer(t *testing.T) { roundtrip(t, "binary.bin", 204801) }
func TestAuditLog(t *testing.T) {
	s := roundtrip(t, "audit.txt", 8192)
	b, err := os.ReadFile(filepath.Join(s.dir, ".jend", "history.jsonl"))
	if err != nil || !bytes.Contains(b, []byte("success")) {
		t.Fatal("audit entry missing", err)
	}
	for _, secret := range []string{"audit.txt", s.code, "file_name", "file_hash", "file_size", "duration_seconds", "code", "error"} {
		if bytes.Contains(b, []byte(secret)) {
			t.Fatal("private data present in history")
		}
	}
}
func TestNoHistory(t *testing.T) {
	s := roundtrip(t, "private.txt", 4096, "--no-history")
	if _, err := os.Stat(filepath.Join(s.dir, ".jend", "history.jsonl")); !os.IsNotExist(err) {
		t.Fatal("unexpected history")
	}
}
func TestTextTransferWithoutClipboard(t *testing.T) {
	s := newSession(t)
	s.send(t, false, "--text", "note 🧭", "--no-clipboard")
	out := s.finish(t)
	if !strings.Contains(out, "Received Text:\nnote 🧭") {
		t.Fatal("text mismatch")
	}
	if !strings.Contains(out, "Clipboard copy skipped") || strings.Contains(out, "Text copied to clipboard!") {
		t.Fatal("clipboard policy")
	}
}
func interrupted(t *testing.T, cancelSender bool) {
	s := newSession(t)
	name := "interrupt.bin"
	s.write(t, name, 50<<20)
	s.send(t, true, name)
	r := s.receiver()
	if err := r.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if r.ProcessState == nil {
			r.Process.Kill()
			r.Wait()
		}
	}()
	deadline := time.Now().Add(12 * time.Second)
	for {
		paths, _ := filepath.Glob(filepath.Join(s.out, ".jend-*", "data.partial"))
		if len(paths) == 1 {
			if st, e := os.Stat(paths[0]); e == nil && st.Size() > 0 && st.Size() < 50<<20 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("partial file did not appear")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if cancelSender {
		if runtime.GOOS == "windows" {
			s.sender.Process.Kill()
		} else if err := s.sender.Process.Signal(os.Interrupt); err != nil {
			t.Fatal(err)
		}
		if s.sender.Wait() == nil || r.Wait() == nil {
			t.Fatal("unexpected success after cancellation")
		}
		if _, e := os.Stat(filepath.Join(s.out, name)); !os.IsNotExist(e) {
			t.Fatal("partial published")
		}
	} else {
		if e := r.Process.Kill(); e != nil {
			t.Fatal(e)
		}
		if r.Wait() == nil {
			t.Fatal("interrupted receiver reported success")
		}
		if _, err := os.Stat(filepath.Join(s.out, name)); !os.IsNotExist(err) {
			t.Fatal("interrupted file published")
		}
		if !strings.Contains(s.finish(t), "Resuming from ") {
			t.Fatal("receiver restarted from zero instead of resuming")
		}
		s.compare(t, name)
	}
}
func TestResumeSupport(t *testing.T)      { interrupted(t, false) }
func TestSenderCancellation(t *testing.T) { interrupted(t, true) }
