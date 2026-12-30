package ui

import (
	tea "github.com/charmbracelet/bubbletea"
	"testing"
	"time"
)

func TestQRWizardLimits(t *testing.T) {
	sender := NewQRPromptModel()
	receiver := NewReceivePromptModel().qrModel
	for _, prompt := range []QRPromptModel{sender, receiver} {
		result := prompt.Result()
		if result.MaxDownloads != 1 || result.ExpireAfter != 5*time.Minute || result.Mode != "local" || result.AutoApprove {
			t.Fatal("unsafe local QR defaults", result)
		}
	}
	sender.modeIdx, receiver.modeIdx = 1, 1
	if sender.Result().MaxDownloads != 0 || receiver.Result().MaxDownloads != 1 {
		t.Fatal("incompatible cloud limits")
	}
	for _, cloud := range []int{0, 1} {
		wizard := NewSendWizardModel()
		wizard.modeChoice = 2
		wizard.qrModeIdx = cloud
		next, _ := wizard.updateStepOptions(tea.KeyMsg{Type: tea.KeyTab})
		result := next.(SendWizardModel).result
		if !result.UseQR || result.QRLimit != 1-cloud || result.QRExpire != 5*time.Minute {
			t.Fatal("unexpected wizard settings", result)
		}
	}
}
