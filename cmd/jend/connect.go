package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/core"
	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/signaling"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	petname "github.com/dustinkirkland/golang-petname"
	"github.com/spf13/cobra"
)

var (
	connectUseQR                       bool
	connectQRMode                      string
	connectRelayURL                    string
	connectRelayUser, connectRelayPass string
	connectPort                        string
)

var connectCmd = &cobra.Command{
	Use:   "connect [code]",
	Short: "Connect two terminals directly (legacy mode, peers may see your IP)",
	Long: `Establish a persistent connection to chat and share files freely.
If no code is provided, JEND generates a private c1- code. Update both terminals first.
If a code is provided, JEND connects to the peer.
This legacy connection may expose your IP address to the other device.
For new browser and terminal rooms, use jend chat for relay-only messaging
or jend tunnel for direct file exchange. Their room codes are separate.

Example:
  jend connect
  jend connect CODE
  jend send --qr file.txt`,
	Args: cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		code := ""
		if len(args) > 0 {
			code = args[0]
		}

		if cmd.Flags().Changed("qr-mode") && !connectUseQR {
			return fmt.Errorf("--qr-mode requires --qr")
		}
		if connectUseQR && code != "" {
			return fmt.Errorf("--qr cannot be used with a connect code")
		}
		// QR mode handling
		if connectUseQR {
			switch connectQRMode {
			case "cloud":
				return startCloudQRConnect()
			case "local":
				return fmt.Errorf("local QR chat is unavailable. Run jend chat, or use --qr-mode cloud with a private QR server")
			default:
				return fmt.Errorf("--qr-mode must be local or cloud")
			}
		}

		cfg, err := config.Load()
		if err != nil {
			return fmt.Errorf("load relay configuration: %w", err)
		}
		turnCfg := sendRelay(cfg, connectRelayURL, connectRelayUser, connectRelayPass)
		if connectPort == "" {
			connectPort = "9000"
		}

		if timeout <= 0 {
			return fmt.Errorf("choose a positive timeout")
		}

		return startConnect(code, headless, connectPort, timeout, turnCfg)
	},
}

func init() {
	rootCmd.AddCommand(connectCmd)

	connectCmd.Flags().BoolVar(&connectUseQR, "qr", false, "Private QR chat server (requires --qr-mode cloud). For hosted chat, use jend chat")
	connectCmd.Flags().StringVar(&connectQRMode, "qr-mode", "local", "Private QR chat requires cloud mode")
	connectCmd.Flags().StringVar(&connectRelayURL, "relay-url", "", "Custom TURN Relay URL")
	connectCmd.Flags().StringVar(&connectRelayUser, "relay-user", "", "TURN relay username")
	connectCmd.Flags().StringVar(&connectRelayPass, "relay-pass", "", "TURN relay password")
	connectCmd.Flags().StringVar(&connectPort, "port", "9000", "Port to connect to (default 9000)")
}

func startConnect(code string, headless bool, port string, timeout time.Duration, turnCfg *transport.CustomTurnConfig) error {
	isHost := false
	if code == "" {
		isHost = true
		code = core.NewConnectCode()
	}

	ctx, cancel := signal.NotifyContext(context.Background(), osutils.ShutdownSignals...)
	defer cancel()
	if !rootCmd.PersistentFlags().Changed("timeout") {
		var stopIdle context.CancelFunc
		ctx, stopIdle = core.WithNativeIdleTimeout(ctx, timeout)
		defer stopIdle()
	}
	if headless {
		if isHost {
			fmt.Printf("Connect Code (Host): %s\n", code)
			fmt.Fprintln(os.Stderr, "Keep this code private. Use the latest CLI on both devices for cross-network transfers.")
		} else {
			fmt.Println("Connecting to the host…")
		}
		return core.RunConnectCLI(ctx, nil, isHost, code, port, timeout, turnCfg)
	} else {
		// Init UI
		model := ui.NewConnectModel(isHost, code)
		p := tea.NewProgram(model, tea.WithAltScreen())

		return runInteractive(p, cancel, func() error { return core.RunConnectCLI(ctx, p, isHost, code, port, timeout, turnCfg) })
	}
}

func startCloudQRConnect() error {
	origin, err := legacyQROrigin()
	if err != nil {
		return err
	}
	if origin == "" {
		return fmt.Errorf("legacy cloud QR chat is unavailable. Run jend chat or open https://www.jend.app/connect")
	}
	token := petname.Generate(3, "-")
	ctx, cancel := signal.NotifyContext(context.Background(), osutils.ShutdownSignals...)
	defer cancel()
	sigClient, err := signaling.NewIoTClient(ctx, "host-connect-"+token)
	if err != nil {
		return fmt.Errorf("cloud QR chat signaling: %w", err)
	}
	defer sigClient.Disconnect()

	server := transport.NewWebRTCConnectServer(sigClient, token)

	url := origin + "/c/" + token
	if headless {
		server.OnMessage = func(content string) { fmt.Println(terminalText(content)) }
		return server.Run(ctx, func() {
			fmt.Printf("Connect via Browser: %s\n", url)
			fmt.Println("Listening for text. Use interactive mode to accept files.")
		})
	}

	model := ui.NewConnectModel(true, token)
	model.Sender = func(content string, isFile bool) error {
		if isFile {
			return server.SendFile(content)
		}
		return server.SendMessage(content)
	}

	p := tea.NewProgram(model, tea.WithAltScreen())

	server.OnMessage = func(content string) {
		p.Send(ui.TextReceivedMsg{Content: terminalText(content), ClipboardOk: false})
	}
	server.OnFile = func(fileName string, size int64, data []byte) {
		if size != int64(len(data)) {
			return
		}
		if osutils.IsDangerousExtension(fileName) {
			fileName += ".jend-quarantine"
		}
		dst, err := osutils.BeginIncoming("jend_received", fileName, size, "", func(name string, n int64, _ string) bool {
			return ui.ConfirmConnectFile(ctx, p, name, n)
		})
		if err != nil {
			return
		}
		defer dst.Abort()
		if _, err := dst.Write(data); err != nil || dst.Finish() != nil {
			return
		}
		p.Send(ui.StatusMsg(fmt.Sprintf("Received file %q (%d bytes)", dst.Name(), size)))
	}

	result := make(chan error, 1)
	go func() {
		err := server.Run(ctx, func() {
			p.Send(ui.StatusMsg("Scan to connect privately\n" + ui.RenderQR(url) + "\n" + url))
		})
		result <- err
		if err != nil {
			p.Quit()
		}
	}()
	_, uiErr := p.Run()
	cancel()
	if err := <-result; err != nil {
		return err
	}
	return uiErr
}
