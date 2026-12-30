package tunnel

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestRenewableInviteControls(t *testing.T) {
	var out bytes.Buffer
	r, ws := fixtureRoom(t, true, &out)
	r.renewable = true
	r.settings = Settings{People: 3, Window: time.Minute}
	r.applyWindow(signal{Limit: 3, ExpiresInMS: 35000})
	for _, tc := range []struct {
		command                 string
		limit, seconds, expires int
	}{
		{"/limit 4", 4, -1, 35000},
		{"/lock", 4, 0, 0},
		{"/limit 3", 3, 0, 0},
		{"/open 15m", 3, 900, 900000},
	} {
		r.command(tc.command)
		var m signal
		if err := ws.ReadJSON(&m); err != nil {
			t.Fatal(err)
		}
		if m.Type != "settings" || m.Limit != tc.limit || m.Seconds != tc.seconds {
			t.Fatalf("%s produced %+v", tc.command, m)
		}
		r.updated(signal{Type: "settings", Limit: tc.limit, ExpiresInMS: tc.expires})
		if r.until.IsZero() != (tc.expires == 0) {
			t.Fatalf("incorrect invite clock after %s", tc.command)
		}
	}
	for _, d := range []time.Duration{14 * time.Second, 20*time.Second + time.Millisecond, 16 * time.Minute} {
		if (Settings{People: 3, Window: d}).validate() == nil {
			t.Fatal("invalid duration")
		}
	}
	if validLease(signal{Limit: 4}, strings.Repeat("z", 64)) || !validLease(signal{Limit: 8, ExpiresInMS: 900000}, strings.Repeat("a", 64)) {
		t.Fatal("unexpected renewal ticket validation")
	}
}
