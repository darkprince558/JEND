package ui

import (
	"context"
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/textarea"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

type ConnectReadyMsg struct{ Send func(string, bool) error }

func ConfirmConnectFile(ctx context.Context, p *tea.Program, name string, size int64) bool {
	if p == nil || ctx.Err() != nil {
		return false
	}
	req := RequestApprovalMsg{Name: name, Size: size, Resp: make(chan bool, 1)}
	p.Send(req)
	select {
	case <-ctx.Done():
		return false
	case allowed := <-req.Resp:
		return allowed && ctx.Err() == nil
	}
}

type ChatMsg struct {
	Sender  string
	Content string
}

type ConnectModel struct {
	approval *RequestApprovalMsg
	IsHost   bool
	Code     string
	viewport viewport.Model
	textarea textarea.Model
	messages []ChatMsg
	Sender   func(string, bool) error
	width    int
	height   int
}

func NewConnectModel(isHost bool, code string) ConnectModel {
	ta := textarea.New()
	ta.Placeholder = "Type a message or /file <path>..."
	ta.Focus()
	ta.Prompt = "┃ "
	ta.CharLimit = 280
	ta.SetWidth(60)
	ta.SetHeight(3)
	ta.FocusedStyle.CursorLine = lipgloss.NewStyle()
	ta.ShowLineNumbers = false

	vp := viewport.New(60, 15)
	if isHost {
		vp.SetContent("Share privately with JEND 2.11+ only.")
	} else {
		vp.SetContent("Waiting for connection...")
	}

	return ConnectModel{
		IsHost:   isHost,
		Code:     code,
		textarea: ta,
		viewport: vp,
		messages: []ChatMsg{},
	}
}

func (m ConnectModel) Init() tea.Cmd {
	return textarea.Blink
}

func (m ConnectModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	var (
		tiCmd tea.Cmd
		vpCmd tea.Cmd
	)

	switch incoming := msg.(type) {
	case ConnectReadyMsg:
		m.Sender = incoming.Send
		return m, nil
	case RequestApprovalMsg:
		if m.approval != nil {
			incoming.Resp <- false
		} else {
			m.approval = &incoming
		}
		return m, nil
	case tea.KeyMsg:
		if m.approval != nil {
			switch incoming.String() {
			case "y", "Y", "n", "N", "esc", "ctrl+c", "enter":
				m.approval.Resp <- incoming.String() == "y" || incoming.String() == "Y"
				m.approval = nil
				if incoming.Type == tea.KeyCtrlC {
					return m, tea.Quit
				}
			}
			return m, nil
		}
	}

	m.textarea, tiCmd = m.textarea.Update(msg)
	m.viewport, vpCmd = m.viewport.Update(msg)

	switch msg := msg.(type) {
	case tea.KeyMsg:
		switch msg.Type {
		case tea.KeyCtrlC, tea.KeyEsc:
			return m, tea.Quit
		case tea.KeyEnter:
			val := m.textarea.Value()
			if strings.TrimSpace(val) != "" {
				// Strip newline
				val = strings.TrimSuffix(val, "\n")

				// Handle /file command
				isFile := false
				if strings.HasPrefix(val, "/file ") {
					val = strings.TrimPrefix(val, "/file ")
					isFile = true
				}

				if m.Sender != nil {
					send := m.Sender
					m.textarea.Reset()
					return m, func() tea.Msg {
						if err := send(val, isFile); err != nil {
							return StatusMsg(fmt.Sprintf("Send failed: %q", err.Error()))
						}
						if isFile {
							return StatusMsg("File sent. Check the receiving device.")
						}
						return ChatMsg{Sender: "You", Content: val}
					}
				} else {
					m.messages = append(m.messages, ChatMsg{Sender: "System", Content: "Not connected yet."})
				}
				m.viewport.SetContent(m.renderedMessages())
				m.textarea.Reset()
				m.viewport.GotoBottom()
			}
		}

	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		m.viewport.Width = msg.Width - 4
		m.viewport.Height = msg.Height - m.textarea.Height() - 6
		m.textarea.SetWidth(msg.Width - 4)

	case ChatMsg:
		m.messages = append(m.messages, msg)
		m.viewport.SetContent(m.renderedMessages())
		m.viewport.GotoBottom()

	case StatusMsg:
		m.messages = append(m.messages, ChatMsg{Sender: "System", Content: string(msg)})
		m.viewport.SetContent(m.renderedMessages())
		m.viewport.GotoBottom()

	case TextReceivedMsg:
		m.messages = append(m.messages, ChatMsg{Sender: "Peer", Content: string(msg.Content)})
		m.viewport.SetContent(m.renderedMessages())
		m.viewport.GotoBottom()
	}

	return m, tea.Batch(tiCmd, vpCmd)
}

func (m ConnectModel) renderedMessages() string {
	var b strings.Builder
	systemStyle := lipgloss.NewStyle().Foreground(ColorSubtext).Italic(true)
	youStyle := lipgloss.NewStyle().Foreground(ColorAccent).Bold(true)
	peerStyle := lipgloss.NewStyle().Foreground(ColorSecondary).Bold(true)

	for _, msg := range m.messages {
		switch msg.Sender {
		case "System":
			b.WriteString(systemStyle.Render(fmt.Sprintf("-- %s --", msg.Content)) + "\n")
		case "You":
			fmt.Fprintf(&b, "%s: %s\n", youStyle.Render("You"), msg.Content)
		default:
			fmt.Fprintf(&b, "%s: %s\n", peerStyle.Render("Peer"), msg.Content)
		}
	}
	return b.String()
}

func (m ConnectModel) View() string {
	if m.approval != nil {
		return fmt.Sprintf("Accept %q (%s) into jend_received? [y/N]", m.approval.Name, FormatBytes(m.approval.Size))
	}
	headerText := "JEND CONNECT CLI"
	if m.IsHost && m.Sender == nil && m.Code != "" {
		headerText += " | Code: " + m.Code
	}
	header := lipgloss.NewStyle().
		Bold(true).
		Foreground(ColorPrimary).
		MarginBottom(1).
		Render(headerText)

	vpBox := lipgloss.NewStyle().
		Border(lipgloss.RoundedBorder()).
		BorderForeground(ColorSubtext).
		Padding(0, 1).
		Render(m.viewport.View())

	inputBox := lipgloss.NewStyle().
		Border(lipgloss.NormalBorder()).
		BorderForeground(ColorAccent).
		Render(m.textarea.View())

	return lipgloss.JoinVertical(lipgloss.Left,
		header,
		vpBox,
		inputBox,
		lipgloss.NewStyle().Foreground(ColorSubtext).Render("Type /file <path> to send a file. ctrl+c to quit."),
	)
}
