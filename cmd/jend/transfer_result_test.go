package main

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/ui"
)

func TestBadTransferSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	path, err := config.GetConfigPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{sendCmd.RunE(sendCmd, []string{path}), receiveCmd.RunE(receiveCmd, []string{"synthetic"})} {
		if err == nil || !strings.Contains(err.Error(), "loading configuration") {
			t.Fatalf("expected configuration error, got %v", err)
		}
	}
}

func TestInteractiveFailure(t *testing.T) {
	for _, role := range []ui.Role{ui.RoleSender, ui.RoleReceiver} {
		p := tea.NewProgram(ui.NewModel(role, "test", "synthetic"), tea.WithInput(nil), tea.WithOutput(io.Discard), tea.WithoutRenderer(), tea.WithoutSignalHandler())
		_, cancel := context.WithCancel(context.Background())
		expected := errors.New("synthetic worker failure")
		err := runInteractive(p, cancel, func() error { return expected })
		cancel()
		if !errors.Is(err, expected) {
			t.Fatalf("lost error: %v", err)
		}
	}
}
