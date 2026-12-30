// Package discovery handles peer discovery mechanisms including mDNS (local)
// and the Cloud Registry (global).
package discovery

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"net/url"
	"os"
	"strings"
)

// RegistryClient handles interaction with the global JEND Registry Service.
type RegistryClient struct {
	client   *http.Client
	Endpoint string
}

// Only legacy invites may contact an explicitly configured HTTPS registry.
func registryEndpoint() string {
	u, err := url.Parse(strings.TrimSpace(os.Getenv("JEND_REGISTRY_URL")))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return ""
	}
	return strings.TrimRight(u.String(), "/")
}

func RegistryEnabled() bool { return registryEndpoint() != "" }

// NewRegistryClient creates a new client with a default timeout.
func NewRegistryClient() *RegistryClient {
	return &RegistryClient{
		client: &http.Client{
			Timeout:       10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		Endpoint: registryEndpoint(),
	}
}

// RegistryItem represents the data structure stored/retrieved.
type RegistryItem struct {
	Code      string `json:"code"`
	IP        string `json:"ip"`
	Port      int    `json:"port"`
	ExpiresAt int64  `json:"expires_at,omitempty"`
	PublicKey []byte `json:"public_key,omitempty"` // Used for S3 Metadata
}

// Register sends a POST request to register this peer.
func (c *RegistryClient) Register(code, ip string, port int, pubKey []byte) error {
	return c.RegisterContext(context.Background(), code, ip, port, pubKey)
}

func (c *RegistryClient) RegisterContext(ctx context.Context, code, ip string, port int, pubKey []byte) error {
	item := RegistryItem{
		Code:      code,
		IP:        ip,
		Port:      port,
		PublicKey: pubKey,
	}

	body, err := json.Marshal(item)
	if err != nil {
		return fmt.Errorf("marshal failed: %w", err)
	}

	url := fmt.Sprintf("%s/register", c.Endpoint)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("register request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		bodyBytes, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("register failed with status %d: %s", resp.StatusCode, string(bodyBytes))
	}

	return nil
}

// Lookup sends a GET request to find a peer by code.
func (c *RegistryClient) Lookup(code string) (*RegistryItem, error) {
	return c.LookupContext(context.Background(), code)
}

func (c *RegistryClient) LookupContext(ctx context.Context, code string) (*RegistryItem, error) {
	url := fmt.Sprintf("%s/lookup/%s", c.Endpoint, code)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("lookup request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode == http.StatusNotFound {
		return nil, fmt.Errorf("peer not found")
	}

	if resp.StatusCode != http.StatusOK {
		bodyBytes, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("lookup failed with status %d: %s", resp.StatusCode, string(bodyBytes))
	}

	var item RegistryItem
	if err := json.NewDecoder(resp.Body).Decode(&item); err != nil {
		return nil, fmt.Errorf("decode failed: %w", err)
	}

	return &item, nil
}

// Deregister sends a DELETE request to remove a peer by code.
func (c *RegistryClient) Deregister(code string) error {
	url := fmt.Sprintf("%s/lookup/%s", c.Endpoint, code)
	req, err := http.NewRequest(http.MethodDelete, url, nil)
	if err != nil {
		return fmt.Errorf("create deregister request failed: %w", err)
	}

	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("deregister request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		bodyBytes, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("deregister failed with status %d: %s", resp.StatusCode, string(bodyBytes))
	}

	return nil
}
