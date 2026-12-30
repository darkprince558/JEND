package transfer

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aws/smithy-go"
)

func TestS3RequiresExplicitDeployment(t *testing.T) {
	for _, tc := range []struct{ pool, bucket string }{
		{"", ""}, {"", "test-only"}, {"us-east-1:00000000-0000-4000-8000-000000000000", "  "},
	} {
		t.Setenv("JEND_IDENTITY_POOL_ID", tc.pool)
		t.Setenv("JEND_S3_BUCKET", tc.bucket)
		if store, err := Client(t.Context()); store != nil || err == nil ||
			!strings.Contains(err.Error(), "JEND_IDENTITY_POOL_ID") || !strings.Contains(err.Error(), "JEND_S3_BUCKET") {
			t.Fatalf("expected deployment guidance, got %v", err)
		}
	}
}

type missingBucketStore struct{ store }

func (missingBucketStore) put(context.Context, string, []byte) error {
	return &smithy.GenericAPIError{Code: "NoSuchBucket", Message: "private-object-url"}
}

func TestMissingBucketDoesNotPublishInvite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.txt")
	if err := os.WriteFile(path, []byte("sample"), 0600); err != nil {
		t.Fatal(err)
	}
	err := Send(t.Context(), missingBucketStore{}, NewCode(), path, time.Second, func() {
		t.Fatal("published code for an unavailable bucket")
	})
	if err == nil || !strings.Contains(err.Error(), "JEND_S3_BUCKET") || strings.Contains(err.Error(), "private-object-url") {
		t.Fatalf("unexpected bucket error: %v", err)
	}
}
