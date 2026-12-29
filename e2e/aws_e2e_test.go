//go:build e2e

package e2e

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAWSS3Transfer(t *testing.T) {
	if os.Getenv("JEND_LIVE_S3") != "1" {
		t.Skip("set JEND_LIVE_S3=1 to write a synthetic encrypted transfer to the configured bucket")
	}
	runS3(t)
}
func runS3(t *testing.T) {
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

// The real AWS SDK signs the requests and round-trips bytes over HTTP. A local
// Cognito and object store stand in for cloud services, never real identities.
func TestS3SDKRoundTrip(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	var identities, receipts int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Header.Get("X-Amz-Target") {
		case "AWSCognitoIdentityService.GetId":
			identities++
			w.Header().Set("Content-Type", "application/x-amz-json-1.1")
			io.WriteString(w, `{"IdentityId":"us-east-1:00000000-0000-4000-8000-000000000000"}`)
			return
		case "AWSCognitoIdentityService.GetCredentialsForIdentity":
			w.Header().Set("Content-Type", "application/x-amz-json-1.1")
			fmt.Fprintf(w, `{"Credentials":{"AccessKeyId":"test-only","SecretKey":"synthetic-only","SessionToken":"fixture","Expiration":%d}}`, time.Now().Add(time.Hour).Unix())
			return
		}
		key := r.URL.Path
		if !strings.Contains(key, "/transfers/") || !strings.Contains(r.Header.Get("Authorization"), "Credential=test-only") || strings.Contains(key, "s3v1-") {
			http.Error(w, "unexpected request", 400)
			return
		}
		switch r.Method {
		case "PUT":
			if r.Header.Get("If-None-Match") != "*" || objects[key] != nil {
				http.Error(w, "conflict", 412)
				return
			}
			b, e := io.ReadAll(io.LimitReader(r.Body, 65536))
			if e != nil || bytes.Contains(b, []byte("aws-test.bin")) {
				http.Error(w, "invalid payload", 400)
				return
			}
			if strings.HasSuffix(key, ".receipt") {
				receipts++
			}
			objects[key] = b
			w.WriteHeader(200)
		case "GET":
			b, ok := objects[key]
			if !ok {
				w.WriteHeader(404)
				io.WriteString(w, "<Error><Code>NoSuchKey</Code></Error>")
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(b)))
			w.Write(b)
		default:
			w.WriteHeader(405)
		}
	}))
	defer server.Close()
	t.Setenv("AWS_ENDPOINT_URL", server.URL)
	t.Setenv("AWS_ENDPOINT_URL_S3", server.URL)
	t.Setenv("AWS_ENDPOINT_URL_COGNITO_IDENTITY", server.URL)
	t.Setenv("JEND_S3_BUCKET", "jend-test-only")
	t.Setenv("JEND_IDENTITY_POOL_ID", "us-east-1:00000000-0000-4000-8000-000000000000")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	runS3(t)
	mu.Lock()
	defer mu.Unlock()
	if identities != 2 || len(objects) != 2 || receipts != 1 {
		t.Fatalf("unexpected SDK requests %d, %d, %d", identities, len(objects), receipts)
	}
}
