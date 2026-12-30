// Package httpsdrop implements JEND's opt-in, one-recipient HTTPS transfer.
// The server holds encrypted chunks briefly. The link fragment is a bearer
// secret and never goes in an HTTP request.
package httpsdrop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const production = "https://www.jend.app"

type Client struct {
	origin string
	http   *http.Client
}

// New accepts a loopback override for tests. A link must never select the server.
func New(origin string) (*Client, error) {
	if origin == "" {
		origin = production
	} else {
		u, err := url.Parse(origin)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil ||
			origin != u.Scheme+"://"+u.Host ||
			(u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) {
			return nil, errors.New("JEND_HTTPS_ORIGIN must be a loopback origin")
		}
	}
	return &Client{origin: origin, http: &http.Client{
		Timeout:       12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

type response struct {
	State   string `json:"state"`
	Size    *int   `json:"size"`
	Body    string `json:"body"`
	Receipt string `json:"receipt"`
}

type fields map[string]any

// Retries must send the very same ciphertext, claim and owner, even when the
// server committed a request but the response was lost.
func (c *Client) post(ctx context.Context, op, id string, args fields) (response, error) {
	args["op"], args["id"] = op, id
	data, err := json.Marshal(args)
	if err != nil {
		return response{}, err
	}
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if err := wait(ctx, time.Duration(attempt)*500*time.Millisecond); err != nil {
				return response{}, err
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.origin+"/api/drop", bytes.NewReader(data))
		if err != nil {
			return response{}, errors.New("invalid HTTPS endpoint")
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cache-Control", "no-store")
		res, err := c.http.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return response{}, ctx.Err()
			}
			continue
		}
		// Never forward arbitrary HTTP error bodies or redirects to the terminal.
		buf, readErr := io.ReadAll(io.LimitReader(res.Body, 384<<10))
		res.Body.Close()
		switch res.StatusCode {
		case 200:
			if readErr != nil {
				continue
			}
			var out response
			if json.Unmarshal(buf, &out) != nil {
				return response{}, errors.New("unexpected HTTPS response, check network access")
			}
			return out, nil
		case 403:
			return response{}, errors.New("HTTPS transfer denied")
		case 404, 410:
			return response{}, errors.New("link expired, cancelled or unavailable")
		case 409:
			return response{}, errors.New("link already claimed or unavailable")
		case 429:
			return response{}, errors.New("HTTPS transfer limit reached, try later")
		case 408, 500, 502, 503, 504:
			continue
		default:
			return response{}, errors.New("HTTPS transfer refused, check network access")
		}
	}
	return response{}, errors.New("JEND HTTPS service unavailable, check your connection")
}

func wait(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func (c *Client) parse(link string) (parcel, error) {
	link = strings.TrimSpace(link)
	if c.origin == production {
		link = strings.Replace(link, "https://jend.app/receive#", production+"/receive#", 1)
	}
	fragment, found := strings.CutPrefix(link, c.origin+"/receive#drop=")
	id, secret, _ := strings.Cut(fragment, ".")
	key, err := encoding.DecodeString(secret)
	rawID, idErr := encoding.DecodeString(id)
	if !found || err != nil || idErr != nil || len(key) != 32 || len(rawID) != 16 || encoding.EncodeToString(key) != secret || encoding.EncodeToString(rawID) != id {
		return parcel{}, errors.New("paste the complete JEND HTTPS link, including #drop=")
	}
	return newParcel(id, key)
}
