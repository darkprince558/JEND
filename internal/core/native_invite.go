package core

import (
	"crypto/rand"
	"errors"
	"regexp"
	"strings"

	"github.com/darkprince558/jend/internal/discovery"
)

const (
	transferPrefix = "n1-"
	connectPrefix  = "c1-"
)

var (
	// rand.Text returns at least 128 bits encoded with the standard base32 alphabet.
	// Leave space for longer tokens while fitting the terminal's 60-byte input.
	strongCode  = regexp.MustCompile(`^n2-[A-Za-z0-9]{32}$`)
	privateCode = regexp.MustCompile(`^[a-z2-7]{26,57}$`)
	legacyWords = regexp.MustCompile(`^[a-zA-Z]{1,24}-[a-zA-Z]{1,24}-[a-zA-Z]{1,24}$`)
	legacyCloud = regexp.MustCompile(`^[a-zA-Z0-9]{6}$`)
)

func NewNativeCode() string  { return transferPrefix + strings.ToLower(rand.Text()) }
func NewConnectCode() string { return connectPrefix + strings.ToLower(rand.Text()) }

// Only the public lookup ID goes to discovery, registry, and ICE signaling.
// The private code is reserved for the native challenge on the QUIC stream.
// A typo, wrong mode, or future token format must never trigger legacy discovery.
func nativeLookup(code, prefix string, allowLegacy bool) (id string, legacy bool, err error) {
	if prefix == transferPrefix && strongCode.MatchString(code) {
		return "id1-" + discovery.ComputeHash(code)[:32], false, nil
	}
	if secret, ok := strings.CutPrefix(code, prefix); ok && privateCode.MatchString(secret) {
		return "id1-" + discovery.ComputeHash(code)[:32], false, nil
	}
	if allowLegacy && (legacyWords.MatchString(code) || (prefix == transferPrefix && legacyCloud.MatchString(code))) {
		return code, true, nil
	}
	return "", false, errors.New("invalid code for this mode. Copy the complete code and update JEND on both devices")
}
