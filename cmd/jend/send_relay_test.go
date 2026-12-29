package main

import (
	"github.com/darkprince558/jend/internal/config"
	"testing"
)

func TestSendRelayPrecedence(t *testing.T) {
	cfg := &config.Config{RelayURL: "turn:saved.test:3478", RelayUser: "saved", RelayPass: "saved-secret"}
	if sendRelay(&config.Config{}, "", "", "") != nil {
		t.Fatal("default relay should be dynamic")
	}
	saved := sendRelay(cfg, "", "", "")
	if saved == nil || saved.URL != cfg.RelayURL || saved.Username != cfg.RelayUser || saved.Password != cfg.RelayPass {
		t.Fatal("saved settings ignored")
	}
	chosen := sendRelay(cfg, "turn:other.test:3478", "", "")
	if chosen == nil || chosen.Username != "" || chosen.Password != "" {
		t.Fatal("saved credentials leaked to different endpoint")
	}
	explicit := sendRelay(cfg, "turn:other.test:3478", "chosen", "secret")
	if explicit == nil || explicit.URL != "turn:other.test:3478" || explicit.Username != "chosen" || explicit.Password != "secret" {
		t.Fatal("flag override ignored")
	}
}
