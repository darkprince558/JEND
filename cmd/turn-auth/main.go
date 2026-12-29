package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
)

// A separate TLS listener is optional. Advertise it only when explicitly
// configured for this credential service and its shared TURN secret.
var tlsEndpoint = regexp.MustCompile(`^turns:(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:.]+\]):([0-9]{1,5})\?transport=tcp$`)

func validTLSEndpoint(uri string) bool {
	match := tlsEndpoint.FindStringSubmatch(uri)
	if len(match) != 2 {
		return false
	}
	port, err := strconv.ParseUint(match[1], 10, 16)
	return err == nil && port != 0
}

// Response structure
type TurnCredentials struct {
	Username string   `json:"username"`
	Password string   `json:"password"`
	TTL      int      `json:"ttl"`
	URIs     []string `json:"uris"`
}

func handleRequest(ctx context.Context, request events.APIGatewayV2HTTPRequest) (events.APIGatewayV2HTTPResponse, error) {
	if request.RequestContext.HTTP.Method != "GET" {
		return errorResponse(405, "Method Not Allowed"), nil
	}
	secretKey := os.Getenv("TURN_SECRET_KEY")
	relay := os.Getenv("TURN_URI")
	if secretKey == "" || relay == "" {
		return errorResponse(503, "Relay unavailable"), nil
	}

	// Dynamic TTL (default 1 hour)
	ttl := 3600
	expiration := time.Now().Add(time.Duration(ttl) * time.Second).Unix()

	// Username format: <expiry_timestamp>:<user_id> (coturn use-auth-secret format)
	username := fmt.Sprintf("%d:jend-user", expiration)

	// HMAC-SHA1
	mac := hmac.New(sha1.New, []byte(secretKey))
	mac.Write([]byte(username))
	password := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	creds := TurnCredentials{
		Username: username,
		Password: password,
		TTL:      ttl,
		URIs: []string{
			"turn:" + relay + "?transport=udp",
			"turn:" + relay + "?transport=tcp",
		},
	}

	if tlsURI := os.Getenv("TURN_TLS_URI"); validTLSEndpoint(tlsURI) {
		creds.URIs = append(creds.URIs, tlsURI)
	}

	body, _ := json.Marshal(creds)

	return events.APIGatewayV2HTTPResponse{
		StatusCode: 200,
		Headers:    responseHeaders(),
		Body:       string(body),
	}, nil
}

func responseHeaders() map[string]string {
	return map[string]string{"Content-Type": "application/json", "Cache-Control": "no-store"}
}

func errorResponse(code int, msg string) events.APIGatewayV2HTTPResponse {
	return events.APIGatewayV2HTTPResponse{
		StatusCode: code,
		Headers:    responseHeaders(),
		Body:       fmt.Sprintf(`{"error":"%s"}`, msg),
	}
}

func main() {
	lambda.Start(handleRequest)
}
