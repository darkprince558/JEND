package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
)

func TestRelayCredentialResponse(t *testing.T) {
	t.Setenv("TURN_TLS_URI", "")
	var req events.APIGatewayV2HTTPRequest
	call := func(method string, status int) string {
		t.Helper()
		req.RequestContext.HTTP.Method = method
		resp, err := handleRequest(context.Background(), req)
		if err != nil || resp.StatusCode != status || resp.Headers["Cache-Control"] != "no-store" ||
			!json.Valid([]byte(resp.Body)) || strings.Contains(resp.Body, "fixtureKey") {
			t.Fatalf("unexpected credential response, status %d", resp.StatusCode)
		}
		return resp.Body
	}
	t.Setenv("TURN_URI", "192.0.2.4")
	t.Setenv("TURN_SECRET_KEY", "")
	call("GET", 503)
	t.Setenv("TURN_SECRET_KEY", "fixtureKey")
	t.Setenv("TURN_URI", "")
	call("GET", 503)
	t.Setenv("TURN_URI", "192.0.2.4")
	call("POST", 405)
	var creds TurnCredentials
	before := time.Now().Unix()
	if err := json.Unmarshal([]byte(call("GET", 200)), &creds); err != nil {
		t.Fatal(err)
	}
	var expiry int64
	if _, err := fmt.Sscanf(creds.Username, "%d:jend-user", &expiry); err != nil || creds.TTL != 3600 ||
		expiry < before+3600 || expiry > time.Now().Unix()+3600 || creds.Password == "" ||
		len(creds.URIs) != 2 || creds.URIs[0] != "turn:192.0.2.4?transport=udp" || creds.URIs[1] != "turn:192.0.2.4?transport=tcp" {
		t.Fatal("unexpected credential lifetime or TURN endpoints")
	}
}

func TestOptionalTLSRelay(t *testing.T) {
	t.Setenv("TURN_SECRET_KEY", "fixtureKey")
	t.Setenv("TURN_URI", "relay.example.org")
	var req events.APIGatewayV2HTTPRequest
	req.RequestContext.HTTP.Method = "GET"
	for _, tc := range []struct {
		uri   string
		count int
	}{
		{"turns:relay.example.org:443?transport=tcp", 3},
		{"turns:relay.example.org:5349?transport=tcp", 3},
		{"turns:relay.example.org:443?transport=udp", 2},
		{"turns:user@relay.example.org:443?transport=tcp", 2},
		{"turns:relay.example.org:65536?transport=tcp", 2},
		{"turn:relay.example.org:443?transport=tcp", 2},
	} {
		t.Setenv("TURN_TLS_URI", tc.uri)
		response, err := handleRequest(context.Background(), req)
		var creds TurnCredentials
		if err != nil || response.StatusCode != 200 || json.Unmarshal([]byte(response.Body), &creds) != nil || len(creds.URIs) != tc.count || tc.count == 3 && creds.URIs[2] != tc.uri {
			t.Errorf("unexpected relay set for %s", tc.uri)
		}
	}
}
