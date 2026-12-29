// Package vault defines JEND's internal consent boundary for a proposed
// single-item handoff to an authenticated Slave OS session.
package vault

import (
	"context"
	"errors"
)

// ErrDenied deliberately does not distinguish missing items, authorization
// failures, user rejection or backend errors.
var ErrDenied = errors.New("vault share denied")

// Scope is a snapshot from trusted JEND state. IDs are opaque, non-secret
// references. Revision and GrantID must change on replacement or regrant.
type Scope struct {
	AccountID string
	DeviceID  string
	SessionID string
	GrantID   string
	ItemID    string
	Revision  string
}

// Authorize resolves an exact, active share grant using the authenticated
// Slave OS connection captured by the host. It must not load the secret.
type Authorize func(context.Context, string) (Scope, error)

// Confirm obtains a fresh explicit decision from trusted local UI for the
// exact item revision and recipient. No client flag may supply this decision.
type Confirm func(context.Context, Scope) bool

// Deliver must atomically check the active scope against the supplied snapshot
// at release, sending only that revision to that session. Never redirect or retry.
type Deliver func(context.Context, Scope) error

// RequestShare is the only operation exposed to the adapter for one session.
// Its context (including a deadline) is controlled by JEND, not the peer.
type RequestShare func(ctx context.Context, itemID string) error

// NewShareHandler binds trusted host callbacks to one connection. No decision
// is cached or returned as a reusable capability.
func NewShareHandler(authorize Authorize, confirm Confirm, deliver Deliver) RequestShare {
	return func(ctx context.Context, itemID string) error {
		if authorize == nil || confirm == nil || deliver == nil || !validID(itemID) || ctx == nil {
			return ErrDenied
		}
		if _, bounded := ctx.Deadline(); !bounded || ctx.Err() != nil {
			return ErrDenied
		}

		scope, err := authorize(ctx, itemID)
		if err != nil || scope.ItemID != itemID || !validID(scope.AccountID) ||
			!validID(scope.DeviceID) || !validID(scope.SessionID) ||
			!validID(scope.GrantID) || !validID(scope.Revision) || ctx.Err() != nil {
			return ErrDenied
		}
		if !confirm(ctx, scope) || ctx.Err() != nil {
			return ErrDenied
		}

		// The UI can stay open while the device unpairs, the item changes,
		// or the session is replaced. An approval cannot follow those changes.
		current, err := authorize(ctx, itemID)
		if err != nil || current != scope || ctx.Err() != nil {
			return ErrDenied
		}
		if deliver(ctx, scope) != nil {
			return ErrDenied
		}
		return nil
	}
}

// Keep paths, wildcards, whitespace and terminal controls out of references.
func validID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, c := range id {
		if c != '-' && c != '_' && !(c >= '0' && c <= '9') &&
			!(c >= 'a' && c <= 'z') && !(c >= 'A' && c <= 'Z') {
			return false
		}
	}
	return true
}
