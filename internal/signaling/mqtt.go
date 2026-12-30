package signaling

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/darkprince558/jend/internal/auth"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

var iotHost = regexp.MustCompile("^([a-z0-9-]+)[.]iot[.]([a-z]{2}(-[a-z0-9]+)+-[0-9]+)[.]amazonaws[.]com([.]cn)?$")

// Never send signed AWS headers to an arbitrary broker.
func iotRegion(host, pool string) (string, error) {
	m := iotHost.FindStringSubmatch(host)
	if m == nil || pool == "" {
		return "", fmt.Errorf("legacy AWS signaling requires JEND_IOT_ENDPOINT (AWS IoT hostname) and JEND_IDENTITY_POOL_ID. Use an updated JEND and a fresh private code")
	}
	if strings.HasPrefix(m[2], "cn-") != (m[4] != "") {
		return "", fmt.Errorf("invalid AWS IoT region for endpoint")
	}
	return m[2], nil
}

// IoTClient handles MQTT connections to AWS IoT Core.
type IoTClient struct {
	client mqtt.Client
	done   <-chan struct{}
}

// Wait for the broker or end of this client's session, whichever comes first.
func (c *IoTClient) wait(token mqtt.Token) error {
	select {
	case <-c.done:
		return context.Canceled
	case <-token.Done():
		return token.Error()
	}
}

// NewIoTClient creates a new authenticated MQTT client.
func NewIoTClient(ctx context.Context, clientID string) (*IoTClient, error) {
	// Check for custom endpoint (Testing/Local)
	customEndpoint := os.Getenv("JEND_MQTT_ENDPOINT")
	var brokerURL string
	var req *http.Request

	if customEndpoint != "" {
		brokerURL = customEndpoint
		// Skip AWS Signing and Credential Retrieval for custom/local broker
	} else {
		// 1. Get AWS Credentials via Cognito
		identityPoolID := strings.TrimSpace(os.Getenv("JEND_IDENTITY_POOL_ID"))
		iotEndpoint := strings.TrimSpace(os.Getenv("JEND_IOT_ENDPOINT"))
		region, err := iotRegion(iotEndpoint, identityPoolID)
		if err != nil {
			return nil, err
		}

		// Initial config to get region/defaults
		cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(region))
		if err != nil {
			return nil, fmt.Errorf("failed to load base aws config: %w", err)
		}

		// Use Cognito Provider
		credsProvider := auth.NewCognitoProvider(cfg, identityPoolID)

		// Reload config with credentials provider
		cfg, err = config.LoadDefaultConfig(ctx,
			config.WithRegion(region),
			config.WithCredentialsProvider(credsProvider),
		)
		if err != nil {
			return nil, fmt.Errorf("failed to load aws config with cognito: %w", err)
		}

		creds, err := cfg.Credentials.Retrieve(ctx)
		if err != nil {
			// This captures the ResourceNotFoundException
			return nil, fmt.Errorf("cloud credentials unavailable: %w", err)
		}

		// 2. Sign the Websocket URL
		// AWS IoT Core supports WSS on port 443 with SigV4
		signer := v4.NewSigner()
		req, err = http.NewRequest("GET", fmt.Sprintf("wss://%s/mqtt", iotEndpoint), nil)
		if err != nil {
			return nil, fmt.Errorf("failed to create mqtt request: %w", err)
		}

		// Sign the request
		// We need to sign with service "iotdevicegateway"
		// Payload hash for GET is empty string hash
		emptyHash := "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

		// Use SignHTTP (Header-based) which we verified works for WebSocket handshake
		err = signer.SignHTTP(ctx, creds, req, emptyHash, "iotdevicegateway", region, time.Now())
		if err != nil {
			return nil, fmt.Errorf("failed to sign websocket request: %w", err)
		}
		brokerURL = req.URL.String()
	}

	// 3. Configure MQTT Client
	opts := mqtt.NewClientOptions()
	opts.AddBroker(brokerURL)

	// Pass signed headers to Paho to use during WebSocket Handshake
	if customEndpoint == "" && req != nil {
		opts.SetHTTPHeaders(req.Header)
	}
	opts.SetClientID(clientID)
	opts.SetCleanSession(true)
	opts.SetAutoReconnect(true)
	opts.SetConnectionLostHandler(func(c mqtt.Client, err error) {
		fmt.Printf("MQTT Connection lost: %v\n", err)
	})

	client := mqtt.NewClient(opts)
	c := &IoTClient{client: client, done: ctx.Done()}
	if err := c.wait(client.Connect()); err != nil {
		c.Disconnect()
		return nil, fmt.Errorf("mqtt connect failed: %w", err)
	}

	return c, nil
}

// Subscribe listens to a topic.
func (c *IoTClient) Subscribe(topic string, handler mqtt.MessageHandler) error {
	token := c.client.Subscribe(topic, 1, handler)
	if err := c.wait(token); err != nil {
		return fmt.Errorf("subscribe failed: %w", err)
	}
	// Paho completes the token even when the broker denies SUBACK (0x80).
	// Never include the topic in the error: it contains the private invite.
	ack, ok := token.(interface{ Result() map[string]byte })
	if !ok {
		return fmt.Errorf("MQTT subscription unconfirmed")
	}
	if granted, found := ack.Result()[topic]; !found || granted > 2 {
		return fmt.Errorf("MQTT broker did not grant the subscription. Check topic permissions")
	}
	return nil
}

// Publish sends a message to a topic.
func (c *IoTClient) Publish(topic string, payload []byte) error {
	if err := c.wait(c.client.Publish(topic, 1, false, payload)); err != nil {
		return fmt.Errorf("publish failed: %w", err)
	}
	return nil
}

// Disconnect closes the connection.
func (c *IoTClient) Disconnect() {
	if c.client != nil {
		c.client.Disconnect(250)
	}
}
