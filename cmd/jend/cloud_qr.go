package main

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

// The old CloudFront pages and the hosted JEND app use incompatible signaling.
// A private broker needs its own matching web app; never put a private token
// in a link to the retired public pages.
func legacyQROrigin() (string, error) {
	// A pool on its own may belong to the independent S3 mailbox.
	mqtt := os.Getenv("JEND_MQTT_ENDPOINT") != ""
	iot := os.Getenv("JEND_IOT_ENDPOINT") != ""
	if !mqtt && iot && os.Getenv("JEND_IDENTITY_POOL_ID") == "" {
		return "", fmt.Errorf("JEND_IOT_ENDPOINT requires JEND_IDENTITY_POOL_ID")
	}
	custom := mqtt || iot
	origin := strings.TrimSuffix(os.Getenv("JEND_QR_WEB_ORIGIN"), "/")
	if !custom && origin == "" {
		return "", nil
	}
	if !custom {
		return "", fmt.Errorf("JEND_QR_WEB_ORIGIN requires a matching JEND_MQTT_ENDPOINT or JEND_IOT_ENDPOINT")
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.String() != "https://"+u.Host || origin != u.String() {
		return "", fmt.Errorf("legacy cloud QR requires JEND_QR_WEB_ORIGIN set to the HTTPS origin of the matching web client")
	}
	return origin, nil
}
