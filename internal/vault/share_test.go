package vault_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/darkprince558/jend/internal/vault"
)

const item = "sample_item-1"

func session() vault.Scope {
	return vault.Scope{
		AccountID: "user", DeviceID: "phone", SessionID: "session",
		GrantID: "grant", ItemID: item, Revision: "v1",
	}
}

func bounded(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(cancel)
	return ctx
}

func TestShareRequiresFreshConsent(t *testing.T) {
	var calls []string
	record := func(op string, scope vault.Scope) {
		t.Helper()
		if scope != session() {
			t.Fatal("wrong scope")
		}
		calls = append(calls, op)
	}
	allow := true
	share := vault.NewShareHandler(
		func(_ context.Context, id string) (vault.Scope, error) {
			if id != item {
				t.Fatal("wrong reference")
			}
			record("authorize", session())
			return session(), nil
		},
		func(_ context.Context, s vault.Scope) bool {
			record("confirm", s)
			return allow
		},
		func(_ context.Context, s vault.Scope) error {
			record("deliver", s)
			return nil
		},
	)

	ctx := bounded(t)
	if err := share(ctx, item); err != nil {
		t.Fatal(err)
	}
	allow = false
	if share(ctx, item) != vault.ErrDenied {
		t.Fatal("approval reused")
	}
	if got := strings.Join(calls, " "); got != "authorize confirm authorize deliver authorize confirm" {
		t.Fatal(got)
	}
}

func TestScopeBinding(t *testing.T) {
	changes := map[string]func(*vault.Scope, string){
		"account": func(s *vault.Scope, v string) { s.AccountID = v },
		"device":  func(s *vault.Scope, v string) { s.DeviceID = v },
		"session": func(s *vault.Scope, v string) { s.SessionID = v },
		"grant":   func(s *vault.Scope, v string) { s.GrantID = v },
		"item":    func(s *vault.Scope, v string) { s.ItemID = v },
		"version": func(s *vault.Scope, v string) { s.Revision = v },
	}
	for name, change := range changes {
		t.Run(name, func(t *testing.T) {
			ctx := bounded(t)
			for _, duringPrompt := range []bool{false, true} {
				current := session()
				if !duringPrompt {
					change(&current, "")
				}
				prompted := false
				share := vault.NewShareHandler(
					func(context.Context, string) (vault.Scope, error) { return current, nil },
					func(context.Context, vault.Scope) bool {
						prompted = true
						change(&current, "replacement")
						return true
					},
					func(context.Context, vault.Scope) error { t.Fatal("scope bypass"); return nil },
				)
				if share(ctx, item) != vault.ErrDenied || prompted != duringPrompt {
					t.Fatal("incomplete or substituted scope accepted")
				}
			}
		})
	}
}

func TestRejectBeforeLookup(t *testing.T) {
	authorize := func(context.Context, string) (vault.Scope, error) {
		t.Fatal("unexpected lookup")
		return vault.Scope{}, nil
	}
	confirm := func(context.Context, vault.Scope) bool { t.Fatal("unexpected prompt"); return true }
	deliver := func(context.Context, vault.Scope) error { t.Fatal("unexpected delivery"); return nil }
	ctx := bounded(t)
	for _, handler := range []vault.RequestShare{
		vault.NewShareHandler(nil, confirm, deliver),
		vault.NewShareHandler(authorize, nil, deliver),
		vault.NewShareHandler(authorize, confirm, nil),
	} {
		if handler(ctx, item) != vault.ErrDenied {
			t.Fatal("missing dependency accepted")
		}
	}
	share := vault.NewShareHandler(authorize, confirm, deliver)
	for _, id := range []string{"", "*", "../item", "foo bar", "a\x00b", "a\nb", "ä", strings.Repeat("x", 129)} {
		if share(ctx, id) != vault.ErrDenied {
			t.Fatal("malformed reference accepted")
		}
	}
	expired, cancel := context.WithTimeout(t.Context(), -time.Second)
	defer cancel()
	for _, invalid := range []context.Context{nil, context.Background(), expired} {
		if share(invalid, item) != vault.ErrDenied {
			t.Fatal("invalid lifetime accepted")
		}
	}
}

func TestFailuresAreOpaque(t *testing.T) {
	backendErr := errors.New("synthetic backend detail")
	for _, stage := range []string{"unauthenticated", "wrong-item", "cancel", "revoked", "expired-at-recheck", "delivery-error"} {
		t.Run(stage, func(t *testing.T) {
			ctx, cancel := context.WithCancel(bounded(t))
			defer cancel()
			prompts, deliveries := 0, 0
			share := vault.NewShareHandler(
				func(context.Context, string) (vault.Scope, error) {
					s := session()
					switch {
					case stage == "unauthenticated", stage == "revoked" && prompts > 0:
						return s, backendErr
					case stage == "wrong-item":
						s.ItemID = "other"
					case stage == "expired-at-recheck" && prompts > 0:
						cancel()
					}
					return s, nil
				},
				func(context.Context, vault.Scope) bool {
					prompts++
					if stage == "cancel" {
						cancel()
					}
					return true
				},
				func(context.Context, vault.Scope) error {
					deliveries++
					return backendErr
				},
			)
			if share(ctx, item) != vault.ErrDenied {
				t.Fatal("failure not redacted")
			}
			wantPrompts, wantDeliveries := 1, 0
			if stage == "unauthenticated" || stage == "wrong-item" {
				wantPrompts = 0
			}
			if stage == "delivery-error" {
				wantDeliveries = 1
			}
			if prompts != wantPrompts || deliveries != wantDeliveries {
				t.Fatalf("got %d prompts, %d deliveries", prompts, deliveries)
			}
		})
	}
}

func TestConcurrentRequestsKeepConsentSeparate(t *testing.T) {
	ctx := bounded(t)
	waiting := make(chan struct{})
	resume := make(chan struct{})
	approved := make(chan error, 1)
	share := vault.NewShareHandler(
		func(_ context.Context, id string) (vault.Scope, error) {
			s := session()
			s.ItemID = id
			return s, nil
		},
		func(_ context.Context, s vault.Scope) bool {
			if s.ItemID != item {
				return false
			}
			close(waiting)
			select {
			case <-resume:
				return true
			case <-ctx.Done():
				return false
			}
		},
		func(_ context.Context, s vault.Scope) error {
			if s != session() {
				t.Error("approval applied to another item")
			}
			return nil
		},
	)
	go func() { approved <- share(ctx, item) }()
	select {
	case <-waiting:
	case <-ctx.Done():
		t.Fatal("approval never requested")
	}
	denied := share(ctx, "other")
	close(resume)
	if err := <-approved; err != nil || denied != vault.ErrDenied {
		t.Fatal("concurrent decisions were not independent")
	}
}
