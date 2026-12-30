package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
)

// Capture SDK requests in memory. No listener, credentials or network access.
type mockDB struct {
	http.HandlerFunc
}

func (m mockDB) Do(r *http.Request) (*http.Response, error) {
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	return w.Result(), nil
}

func useMockDB(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	old := svc
	t.Cleanup(func() { svc = old })
	svc = dynamodb.New(dynamodb.Options{
		Region:           "us-east-1",
		Credentials:      aws.AnonymousCredentials{},
		HTTPClient:       mockDB{handler},
		RetryMaxAttempts: 1,
	})
}

func invoke(t *testing.T, method, code, body string, want int) string {
	t.Helper()
	req := events.APIGatewayV2HTTPRequest{PathParameters: map[string]string{"code": code}, Body: body}
	req.RequestContext.HTTP.Method = method
	req.RequestContext.HTTP.SourceIP = "2001:db8::1"
	res, err := Handler(context.Background(), req)
	if err != nil || res.StatusCode != want || !json.Valid([]byte(res.Body)) || res.Headers["Cache-Control"] != "no-store" {
		t.Fatalf("want %d with uncached JSON, got %+v, err=%v", want, res, err)
	}
	return res.Body
}

func TestRejectInvalidRequestsBeforeStorage(t *testing.T) {
	useMockDB(t, func(http.ResponseWriter, *http.Request) { t.Fatal("unexpected storage call") })
	invoke(t, "GET", "a/b", "", 400)
	invoke(t, "DELETE", strings.Repeat("x", 129), "", 400)
	invoke(t, "POST", "", strings.Repeat(" ", maxBodyBytes+1), 413)
	invoke(t, "POST", "", `{"code":"bad#","port":123}`, 400)
	invoke(t, "POST", "", `{"code":"valid","port":65536}`, 400)
	invoke(t, "POST", "", `{"code":"valid","port":123,"ip":"bad"}`, 400)
	invoke(t, "POST", "", `{"code":"valid","port":123,"endpoints":[`+strings.Repeat(`"x",`, maxEndpoints)+`"x"]}`, 400)
}

func TestLookupHidesExpiredRecords(t *testing.T) {
	now := time.Now().Unix()
	for _, test := range []struct {
		expiry int64
		status int
	}{{0, 404}, {now - 1, 404}, {now, 404}, {now + 600, 200}} {
		useMockDB(t, func(w http.ResponseWriter, r *http.Request) {
			var get struct{ ConsistentRead bool }
			if err := json.NewDecoder(r.Body).Decode(&get); err != nil || !get.ConsistentRead {
				t.Fatal("expected a strongly consistent lookup")
			}
			_, _ = fmt.Fprintf(w, `{"Item":{"code":{"S":"Ab1234"},"ip":{"S":"192.0.2.10"},"port":{"N":"9000"},"public_key":{"S":"YWJj"},"expires_at":{"N":"%d"}}}`, test.expiry)
		})
		body := invoke(t, "GET", "Ab1234", "", test.status)
		if test.status != http.StatusOK {
			if strings.Contains(body, "YWJj") || strings.Contains(body, "192.0.2.10") {
				t.Fatal("expired record leaked")
			}
			continue
		}
		// Verify the wire contract returned to clients without depending on JSON key order.
		var got map[string]any
		want := map[string]any{"code": "Ab1234", "ip": "192.0.2.10", "port": float64(9000), "public_key": "YWJj", "expires_at": float64(test.expiry)}
		if err := json.Unmarshal([]byte(body), &got); err != nil || !maps.Equal(got, want) {
			t.Fatalf("lookup returned %s (%v)", body, err)
		}
	}
}

func TestRegistrationLease(t *testing.T) {
	conflict := false
	useMockDB(t, func(w http.ResponseWriter, r *http.Request) {
		var put struct {
			ConditionExpression       string
			ExpressionAttributeNames  map[string]string
			ExpressionAttributeValues map[string]map[string]string
			Item                      map[string]map[string]string
		}
		if err := json.NewDecoder(r.Body).Decode(&put); err != nil {
			t.Fatal(err)
		}
		if put.ConditionExpression != "attribute_not_exists(#code) OR #expires <= :now" ||
			put.ExpressionAttributeNames["#code"] != "code" || put.ExpressionAttributeNames["#expires"] != "expires_at" {
			t.Fatal("missing atomic code reservation")
		}
		now, err := strconv.ParseInt(put.ExpressionAttributeValues[":now"]["N"], 10, 64)
		if err != nil || put.Item["expires_at"]["N"] != strconv.FormatInt(now+600, 10) ||
			put.Item["ip"]["S"] != "2001:db8::1" || put.Item["public_key"]["S"] != "YWJj" {
			t.Fatal("incorrect expiry, inferred address or S3 metadata")
		}
		if conflict {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"__type":"ConditionalCheckFailedException"}`))
			return
		}
		_, _ = w.Write([]byte("{}"))
	})
	body := `{"code":"Ab_12-3","port":9000,"public_key":"YWJj","expires_at":1}`
	invoke(t, "POST", "", body, 200)
	conflict = true
	invoke(t, "POST", "", body, 409)
}
