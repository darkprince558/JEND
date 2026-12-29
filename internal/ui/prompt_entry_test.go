package ui

import (
	tea "github.com/charmbracelet/bubbletea"
	"strings"
	"testing"
)

func TestReceiveCodeTypingAndPaste(t *testing.T) {
	for _, tc := range []struct {
		input, want string
		paste       bool
	}{{"jkJk23", "jkJk23", false}, {"JkabcZ", "JkabcZ", true}, {"  jump   keep lake\n", "jump-keep-lake", true}, {"s3v1-" + strings.Repeat("j", 26), "s3v1-" + strings.Repeat("j", 26), true}, {"jend://bad", "", true}, {strings.Repeat("a", 61), "", true}} {
		m := NewReceivePromptModel()
		m.phase = phaseEnterCode
		key := func(k tea.KeyMsg) { v, _ := m.Update(k); m = v.(ReceivePromptModel) }
		if tc.paste {
			key(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(tc.input), Paste: true})
		} else {
			for _, c := range tc.input {
				key(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{c}})
			}
		}
		key(tea.KeyMsg{Type: tea.KeyEnter})
		if m.result.TransferCode != tc.want {
			t.Errorf("got %q want %q", m.result.TransferCode, tc.want)
		}
	}
}
