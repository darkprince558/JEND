package auth

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
)

type cognitoHTTP func(*http.Request) (*http.Response, error)

func (do cognitoHTTP) Do(req *http.Request) (*http.Response, error) { return do(req) }

func TestCognitoProvider(t *testing.T) {
	const pool = "eu-central-1:00000000-0000-4000-8000-000000000000"
	const identity = `{"IdentityId":"eu-central-1:00000000-0000-4000-8000-000000000001"}`
	valid := fmt.Sprintf(`{"Credentials":{"AccessKeyId":"test","SecretKey":"demo","SessionToken":"fixture","Expiration":%d}}`, time.Now().Add(time.Hour).Unix())
	for _, test := range []struct {
		name, id, creds, problem string
	}{
		{"success", identity, valid, ""},
		{"retired", `{"__type":"ResourceNotFoundException","message":"test-only"}`, "", "identity pool not found"},
		{"missing ID", "{}", "", "identity ID"},
		{"invalid ID", `{"IdentityId":"bad"}`, "", "identity ID"},
		{"nil credentials", identity, "{}", "no credentials"},
		{"empty credentials", identity, `{"Credentials":{}}`, "incomplete"},
		{"no secret", identity, strings.Replace(valid, `"SecretKey":"demo",`, "", 1), "incomplete"},
		{"blank token", identity, strings.Replace(valid, "fixture", " ", 1), "incomplete"},
		{"expired", identity, `{"Credentials":{"AccessKeyId":"test","SecretKey":"demo","SessionToken":"fixture","Expiration":1}}`, "expired"},
	} {
		t.Run(test.name, func(t *testing.T) {
			httpClient := cognitoHTTP(func(req *http.Request) (*http.Response, error) {
				if req.URL.Hostname() != "cognito-identity.eu-central-1.amazonaws.com" {
					t.Fatalf("unexpected host %q", req.URL.Hostname())
				}
				status, body := http.StatusOK, test.id
				switch req.Header.Get("X-Amz-Target") {
				case "AWSCognitoIdentityService.GetId":
					if test.name == "retired" {
						status = http.StatusBadRequest
					}
				case "AWSCognitoIdentityService.GetCredentialsForIdentity":
					if test.creds == "" {
						t.Fatal("used an invalid identity")
					}
					body = test.creds
				default:
					t.Fatal("unexpected AWS request")
				}
				return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/x-amz-json-1.1"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			p := NewCognitoProvider(aws.Config{Region: "us-east-1", HTTPClient: httpClient}, pool)
			got, err := p.Retrieve(t.Context())
			if test.problem != "" {
				if err == nil || !strings.Contains(err.Error(), test.problem) || got.HasKeys() {
					t.Fatalf("expected %q without credentials, got %v", test.problem, err)
				}
			} else if err != nil || !got.HasKeys() || !got.CanExpire || got.Expired() {
				t.Fatalf("expected valid expiring credentials, got %v", err)
			}
		})
	}
}

func TestInvalidPoolDoesNotDial(t *testing.T) {
	noNetwork := cognitoHTTP(func(*http.Request) (*http.Response, error) {
		t.Fatal("contacted AWS with a malformed pool ID")
		return nil, nil
	})
	for _, id := range []string{"", "us-east-1:bad", "us-east-1.example.com:00000000-0000-4000-8000-000000000000"} {
		p := NewCognitoProvider(aws.Config{HTTPClient: noNetwork}, id)
		if _, err := p.Retrieve(t.Context()); err == nil || !strings.Contains(err.Error(), "JEND_IDENTITY_POOL_ID") {
			t.Fatalf("unexpected validation result: %v", err)
		}
	}
}
