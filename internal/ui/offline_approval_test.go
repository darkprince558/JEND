package ui

import (
	"testing"

	tea "github.com/charmbracelet/bubbletea"
)

func TestOfflineReceiverApproval(t *testing.T) {
	for _, tc := range []struct {
		key   tea.KeyMsg
		allow bool
	}{
		{tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("y")}, true},
		{tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("N")}, false},
		{tea.KeyMsg{Type: tea.KeyEsc}, false},
		{tea.KeyMsg{Type: tea.KeyCtrlC}, false},
	} {
		t.Run(tc.key.String(), func(t *testing.T) {
			m := NewModel(RoleReceiver, "", "fixture")
			request := RequestApprovalMsg{Name: "旅行.zip", Size: 5 << 30, Resp: make(chan bool, 2)}
			prompt, _ := m.Update(request)
			waiting, _ := prompt.Update(tea.KeyMsg{Type: tea.KeyEnter})
			view := waiting.(Model)
			if view.State != StateConfirm || view.ConfirmName != request.Name || view.ConfirmSize != request.Size || len(request.Resp) != 0 {
				t.Fatal("Enter must leave the incoming file pending with its original name and size")
			}
			decision, _ := waiting.Update(tc.key)
			if len(request.Resp) != 1 || <-request.Resp != tc.allow {
				t.Fatal("expected exactly one matching approval decision")
			}
			if (decision.(Model).State == StateTransferring) != tc.allow {
				t.Fatal("transfer state inconsistent with approval")
			}
		})
	}
}

func TestOfflineConnectApproval(t *testing.T) {
	for _, key := range []tea.KeyMsg{
		{Type: tea.KeyRunes, Runes: []rune("y")},
		{Type: tea.KeyEnter},
		{Type: tea.KeyEsc},
	} {
		m := NewConnectModel(false, "fixture")
		request := RequestApprovalMsg{Name: "fixture.dat", Size: 42, Resp: make(chan bool, 1)}
		prompt, _ := m.Update(request)
		next := RequestApprovalMsg{Name: "extra.dat", Size: 1, Resp: make(chan bool, 1)}
		prompt, _ = prompt.Update(next)
		if len(next.Resp) != 1 || <-next.Resp || len(request.Resp) != 0 {
			t.Fatal("overlapping approval prompts")
		}
		prompt.Update(key)
		if len(request.Resp) != 1 || <-request.Resp != (key.String() == "y") {
			t.Fatal("invalid Connect decision")
		}
	}
}
