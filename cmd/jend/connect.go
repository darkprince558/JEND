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
	connectUseQR    bool
	connectQRMode   string
	connectRelayURL string
	connectPort     string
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
	Run: func(cmd *cobra.Command, args []string) {
		code := ""
		if len(args) > 0 {
			code = args[0]
		}

		// QR mode handling
		if connectUseQR {
			// Show interactive QR prompt if no explicit mode was set and not headless
			if !cmd.Flags().Changed("qr-mode") && !headless {
				opts, err := ui.RunQRPrompt()
				if err != nil || opts.Cancelled {
					fmt.Println("Cancelled.")
					return
				}
				connectQRMode = opts.Mode
			}

			if connectQRMode == "cloud" {
				startCloudQRConnect()
			} else {
				startQRConnect()
			}
			return
		}

		// Handle Relay Config (similar to send/receive)
		cfg, _ := config.Load()
		if cfg != nil && connectRelayURL == "" && cfg.RelayURL != "" {
			connectRelayURL = cfg.RelayURL
			// Not fully copying user/pass for brevity in this MVP, but should match send.go if needed
		}

		var turnCfg *transport.CustomTurnConfig
		if connectRelayURL != "" {
			turnCfg = &transport.CustomTurnConfig{
				URL: connectRelayURL,
			}
		}

		if connectPort == "" {
			connectPort = "9000"
		}

		if timeout <= 0 {
			fmt.Println("Choose a positive timeout.")
			return
		}

		startConnect(code, headless, connectPort, timeout, turnCfg)
	},
}

func init() {
	rootCmd.AddCommand(connectCmd)

	connectCmd.Flags().BoolVar(&connectUseQR, "qr", false, "Start a QR connect server to chat/share files with a phone")
	connectCmd.Flags().StringVar(&connectQRMode, "qr-mode", "local", "QR transfer mode: local or cloud")
	connectCmd.Flags().StringVar(&connectRelayURL, "relay-url", "", "Custom TURN Relay URL")
	connectCmd.Flags().StringVar(&connectPort, "port", "9000", "Port to connect to (default 9000)")
}

func startConnect(code string, headless bool, port string, timeout time.Duration, turnCfg *transport.CustomTurnConfig) {
	isHost := false
	if code == "" {
		isHost = true
		code = core.NewConnectCode()
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, osutils.ShutdownSignals...)
	go func() {
		<-sigChan
		cancel()
	}()

	if headless {
		if isHost {
			fmt.Printf("Connect Code (Host): %s\n", code)
			fmt.Fprintln(os.Stderr, "Keep this code private. Use JEND 2.11+ on both devices.")
		} else {
			fmt.Println("Connecting to the host…")
		}
		core.RunConnectCLI(ctx, nil, isHost, code, port, timeout, turnCfg)
	} else {
		// Init UI
		model := ui.NewConnectModel(isHost, code)
		p := tea.NewProgram(model, tea.WithAltScreen())

		go func() {
			core.RunConnectCLI(ctx, p, isHost, code, port, timeout, turnCfg)
		}()

		if _, err := p.Run(); err != nil {
			fmt.Printf("Error: %v\n", err)
			os.Exit(1)
		}
		cancel()
	}
}

func startQRConnect() {
	fmt.Println("Local QR chat is unavailable. Open /connect in the JEND web app on both devices for chat, or use jend send --qr FILE for a local transfer.")
}

func startCloudQRConnect() {
	token := petname.Generate(3, "-")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, osutils.ShutdownSignals...)
	go func() {
		<-sigChan
		cancel()
	}()

	sigClient, err := signaling.NewIoTClient(ctx, "host-connect-"+token)
	if err != nil {
		fmt.Printf("Error: signaling client failed: %v\n", err)
		os.Exit(1)
	}

	server := transport.NewWebRTCConnectServer(sigClient, token)

	// Display QR
	url := fmt.Sprintf("https://jend.app/c/%s", token)
	if !headless {
		fmt.Println(ui.RenderQR(url))
	} else {
		fmt.Printf("Connect via Browser: %s\n", url)
	}

	if headless {
		fmt.Println("Running in headless mode. Waiting for connections...")
		if err := server.Run(ctx); err != nil && ctx.Err() == nil {
			fmt.Fprintln(os.Stderr, "Connect failed:", err)
			os.Exit(1)
		}
		return
	}

	model := ui.NewConnectModel(true, token)
	model.Sender = func(content string, isFile bool) error {
		if isFile {
			return server.SendFile(content)
		}
		server.SendMessage(content)
		return nil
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

	go func() {
		if err := server.Run(ctx); err != nil {
			p.Send(ui.DetailedErrorMsg{Err: err, Level: ui.LevelFatal})
		}
	}()

	if _, err := p.Run(); err != nil {
		fmt.Printf("Error: %v\n", err)
	}
	cancel()
	sigClient.Disconnect()
}
