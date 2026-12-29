//go:build e2e

package e2e

import (
	"bufio"
	"os"
	"strings"
	"testing"
)

func TestAWSS3Transfer(t *testing.T) {
	if os.Getenv("JEND_LIVE_S3") != "1" {
		t.Skip("set JEND_LIVE_S3=1 to write a synthetic encrypted transfer to the configured bucket")
	}
	s := newSession(t)
	s.write(t, "aws-test.bin", 127)
	c := s.command("send", "--headless", "--incognito", "--s3", "aws-test.bin")
	out, err := c.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = c.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if c.ProcessState == nil {
			c.Process.Kill()
			c.Wait()
		}
	}()
	scanner := bufio.NewScanner(out)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "Code: ") {
			s.code = strings.TrimSpace(strings.TrimPrefix(line, "Code: "))
		}
		if strings.Contains(line, "Uploaded. Waiting") && s.code != "" {
			if err = s.command("receive", s.code, "--headless", "--incognito", "--dir", s.out).Run(); err != nil {
				t.Fatal(err)
			}
			if err = c.Wait(); err != nil {
				t.Fatal("no receipt", err)
			}
			s.compare(t, "aws-test.bin")
			return
		}
	}
	t.Fatal("S3 upload did not reach ready state")
}
