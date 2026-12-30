package transfer

import (
	"crypto/rand"
	"regexp"
	"strings"
)

var (
	webInvite    = regexp.MustCompile(`^([A-Za-z0-9]{8}|[A-Za-z0-9]{24})$`)
	oldWebInvite = regexp.MustCompile(`^([A-Za-z0-9]{6}|[A-Za-z]{1,24}-[A-Za-z]{1,24}-[A-Za-z]{1,24})$`)
)

// Six-character and word codes also exist on older, unrelated transports.
func WebInvite(s string, explicit bool) (string, bool) {
	if !webInvite.MatchString(s) && !(explicit && oldWebInvite.MatchString(s)) {
		return "", false
	}
	if strings.Contains(s, "-") {
		return strings.ToLower(s), true
	}
	if len(s) == 8 {
		return strings.ToUpper(s), true
	}
	return s, true
}

func NewWebInvite(high bool) string {
	if high {
		return MixedInvite(24)
	}
	return randomString(8, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
}

func MixedInvite(n int) string {
	for {
		code := randomString(n, "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789")
		if strings.ToUpper(code) != code && strings.ToLower(code) != code {
			return code
		}
	}
}

func randomString(n int, alphabet string) string {
	out := make([]byte, 0, n)
	limit := 256 - 256%len(alphabet)
	for len(out) < n {
		var raw [32]byte
		_, _ = rand.Read(raw[:])
		for _, b := range raw {
			if int(b) < limit {
				out = append(out, alphabet[int(b)%len(alphabet)])
			}
			if len(out) == n {
				break
			}
		}
	}
	return string(out)
}
