package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/atotto/clipboard"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/core"
	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/signaling"
	"github.com/darkprince558/jend/internal/transfer"
	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/spf13/cobra"
)

var (
	// Flags for Receive
	outputDir      string
	autoUnzip      bool
	recNoClipboard bool
	recNoHistory   bool
	recIncognito   bool
	concurrency    int
	recAutoApprove bool
	recHost        string
	// Re-declare relay flags (could share but globals are messy)
	recRelayURL  string
	recRelayUser string
	recRelayPass string
	// QR Receive flags
	recUseQR    bool
	recQRLimit  int
	recQRExpire time.Duration
	recQRMode   string // "local" or "cloud"
)

var receiveCmd = &cobra.Command{
	Use:   "receive [code]",
	Short: "Join a sender by code or accept uploads from a browser",
	Long: `Enter a sender's code, or run without arguments for the receive menu.
Use a current JEND client on both devices for n1- codes. Older three-word
codes can expose the code to discovery services. Ask for a fresh n1- code.
If discovery fails, specify the sender's LAN or Tailscale IP or DNS name
with --host. Use --port separately if the sender changed the port.
Direct transfers with --headless skip the approval prompt.
Use --qr without a code to let a phone upload to this computer.`,
	Example: `  jend receive CODE --dir "Trip photos"
  jend receive CODE --host 100.101.102.103
  jend receive CODE --host fd7a:115c:a1e0::1 --port 9010
  jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com
  jend https receive`,
	Args: validateReceive,
	RunE: func(cmd *cobra.Command, args []string) error {
		if recIncognito {
			recNoHistory = true
			recNoClipboard = true
		}
		code := ""

		// Interactive unified menu if no args and no QR flag are supplied
		if len(args) == 0 && !recUseQR && !headless {
			opts, err := ui.RunReceivePrompt()
			if err != nil {
				return err
			}
			if opts.Cancelled {
				fmt.Println("Cancelled.")
				return nil
			}

			if opts.Mode == "code" {
				code = opts.TransferCode // Fall through to standard P2P below
			} else if opts.Mode == "qr" {
				recUseQR = true
				recQRLimit = opts.QROpts.MaxDownloads
				recQRExpire = opts.QROpts.ExpireAfter
				recAutoApprove = recAutoApprove || opts.QROpts.AutoApprove
				if opts.QROpts.Mode == "cloud" {
					recQRMode = "cloud"
				}
			}
		}

		// QR mode: start upload server instead of P2P receiver
		if recUseQR {
			var origin string
			if recQRMode == "cloud" {
				var err error
				origin, err = legacyQROrigin()
				if err != nil {
					return err
				}
				if origin == "" {
					return fmt.Errorf("legacy cloud QR uploads are unavailable. Open https://www.jend.app/receive on this computer and scan the phone pairing QR, or run jend https receive for a private link")
				}
			} else {
				if err := authorizeLocalQR(); err != nil {
					return err
				}
			}
			// Ensure output directory exists
			absDir, err := filepath.Abs(outputDir)
			if err != nil {
				return fmt.Errorf("resolving output directory: %w", err)
			}
			if err := os.MkdirAll(absDir, 0o755); err != nil {
				return fmt.Errorf("creating output directory: %w", err)
			}

			if recQRMode == "cloud" {
				return startCloudQRReceiver(origin, absDir)
			} else {
				host, err := localQRHost()
				if err != nil {
					return err
				}
				port := 8888
				if cmd.Flags().Changed("port") {
					port, _ = strconv.Atoi(flagPort) // validated by validateTransfer
				}
				startQRReceiver(absDir, host, port)
			}
			return nil
		}

		// Normal P2P receive — code is required
		if code == "" && len(args) > 0 {
			code = strings.TrimSpace(args[0])
		}

		if code == "" {
			return fmt.Errorf("provide a transfer code or use --qr for browser uploads")
		}

		if directBind != "" {
			pair, err := transport.NewDirectPair(directBind, recHost)
			if err != nil {
				return err
			}
			ctx, cancel := receiverSession(code)
			defer cancel()
			return core.RunReceiver(ctx, nil, code, recHost, flagPort, outputDir, false, true, true, concurrency, nil, true, pair)
		}
		// Handle Relay Config
		// 1. Try Config File
		cfg, err := config.Load()
		if err != nil {
			return fmt.Errorf("loading configuration: %w", err)
		}

		// 2. Override with Config File if flags missing
		// Note: We intentionally reuse the global vars recRelayURL etc.
		if recRelayURL == "" && cfg.RelayURL != "" {
			recRelayURL = cfg.RelayURL
			recRelayUser = cfg.RelayUser
			recRelayPass = cfg.RelayPass
		}

		var turnCfg *transport.CustomTurnConfig
		if recRelayURL != "" {
			turnCfg = &transport.CustomTurnConfig{
				URL:      recRelayURL,
				Username: recRelayUser,
				Password: recRelayPass,
			}
		}

		token, web := transfer.WebInvite(code, receiveWeb)
		if receiveWeb && !web {
			return fmt.Errorf("expected a web transfer code")
		}
		if web && recHost == "" {
			if autoUnzip {
				return fmt.Errorf("web transfers do not support automatic extraction")
			}
			parent, stop := signal.NotifyContext(context.Background(), osutils.ShutdownSignals...)
			defer stop()
			ctx, cancel := context.WithTimeout(parent, timeout)
			defer cancel()
			endpoint := os.Getenv("JEND_SIGNAL_URL")
			if endpoint == "" {
				endpoint = "wss://www.jend.app/api/ws"
			}
			name, err := transport.ReceiveWeb(ctx, transport.WebReceiveConfig{Endpoint: endpoint, Code: token, Directory: outputDir, Turn: turnCfg,
				Pending: func(label string) {
					fmt.Println("Waiting for sender approval. Confirm this label with the sender:", label)
				},
				Accept: func(name string, size int64) bool {
					return recAutoApprove || headless || askTransfer(ctx, fmt.Sprintf("Save %s (%d bytes)?", terminalText(name), size))
				},
			})
			if name != "" {
				fmt.Println("Saved:", terminalText(name))
			}
			return err
		}
		return startReceiver(code, headless, recHost, flagPort, outputDir, autoUnzip, recNoClipboard, recNoHistory, concurrency, turnCfg, recAutoApprove)
	},
}

func init() {
	registerQRTransport(receiveCmd)
	receiveCmd.Flags().BoolVar(&receiveWeb, "web", false, "Use website signaling for a legacy or three-word code (8 and 24 characters are automatic)")
	rootCmd.AddCommand(receiveCmd)

	receiveCmd.Flags().StringVar(&directBind, "direct-bind", "", "Bind only to this Tailscale IP or test loopback. Requires --headless and a peer IP. No discovery or cloud.")
	receiveCmd.Flags().StringVar(&outputDir, "dir", ".", "Output directory")
	receiveCmd.Flags().BoolVar(&autoUnzip, "unzip", false, "Automatically unzip received archives")
	receiveCmd.Flags().BoolVar(&recNoClipboard, "no-clipboard", false, "Disable clipboard copy")
	receiveCmd.Flags().BoolVar(&recNoHistory, "no-history", false, "Disable audit logging")
	receiveCmd.Flags().BoolVar(&recIncognito, "incognito", false, "Enable incognito mode (no history, no clipboard)")
	receiveCmd.Flags().IntVar(&concurrency, "concurrency", 4, "Number of parallel download streams")

	// Relay Flags
	receiveCmd.Flags().StringVar(&recRelayURL, "relay-url", "", "Custom TURN Relay URL")
	receiveCmd.Flags().StringVar(&recRelayUser, "relay-user", "", "TURN Relay Username")
	receiveCmd.Flags().StringVar(&recRelayPass, "relay-pass", "", "TURN Relay Password")
	receiveCmd.Flags().BoolVarP(&recAutoApprove, "yes", "y", false, "Automatically accept file transfer without prompt")
	receiveCmd.Flags().StringVar(&flagPort, "port", "9000", "Direct sender UDP port or local QR upload TCP port (QR default 8888)")
	receiveCmd.Flags().StringVar(&recHost, "host", "", "Skip discovery using the sender's LAN or Tailscale IP or DNS name")

	// QR Receive Flags
	receiveCmd.Flags().BoolVar(&recUseQR, "qr", false, "Start a QR upload server to receive files from a phone")
	receiveCmd.Flags().StringVar(&qrIP, "qr-ip", "", "Advertise this computer's LAN or Tailscale IP in a local QR link")
	receiveCmd.Flags().IntVar(&recQRLimit, "qr-limit", 1, "Upload limit (0 = unlimited, local files and text each count as one item)")
	receiveCmd.Flags().DurationVar(&recQRExpire, "qr-expire", localQRExpiry, "Expire QR sharing after this duration (0 disables expiry)")
	receiveCmd.Flags().StringVar(&recQRMode, "qr-mode", "local", "QR upload mode: local or cloud (private QR server only)")
}

func receiverSession(code string) (context.Context, context.CancelFunc) {
	if rootCmd.PersistentFlags().Changed("timeout") || strings.HasPrefix(strings.ToLower(code), transfer.Prefix) {
		return context.WithTimeout(context.Background(), timeout)
	}
	return core.WithNativeIdleTimeout(context.Background(), timeout)
}

// startReceiver initializes the receiver process.
// It connects using the provided code and starts the TUI or Headless mode.
func startReceiver(code string, headless bool, host string, port string, outputDir string, autoUnzip bool, noClipboard bool, noHistory bool, concurrency int, turnCfg *transport.CustomTurnConfig, autoApprove bool) error {
	ctx, cancel := receiverSession(code)
	defer cancel()
	run := func(p *tea.Program) error {
		return core.RunReceiver(ctx, p, code, host, port, outputDir, autoUnzip, noClipboard, noHistory, concurrency, turnCfg, autoApprove, nil)
	}
	if headless {
		return run(nil)
	}
	p := tea.NewProgram(ui.NewModel(ui.RoleReceiver, "", code), tea.WithAltScreen())
	return runInteractive(p, cancel, func() error { return run(p) })
}

// startQRReceiver starts a local QR upload server and prints a QR code.
// Users scan the QR on their phone to upload files to the laptop.
func startQRReceiver(outputDir, host string, port int) {
	// Context for cancellation
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, osutils.ShutdownSignals...)
	go func() {
		<-sigChan
		fmt.Println("\nShutting down...")
		cancel()
	}()

	logActiveStyle := lipgloss.NewStyle().Foreground(ui.ColorAccent)
	logSuccessStyle := lipgloss.NewStyle().Foreground(ui.ColorSuccess)
	logWarnStyle := lipgloss.NewStyle().Foreground(ui.ColorWarning)
	logMutedStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext)

	srv := core.NewQRUploadServer(core.QRUploadServerConfig{
		TLS:               qrTLS,
		AllowInsecureHTTP: qrInsecureHTTP,
		OutputDir:         outputDir,
		Port:              port,
		MaxUploads:        recQRLimit,
		ExpireAfter:       recQRExpire,
		OnUploadStart: func(filename string) {
			if !headless {
				fmt.Printf("\r  %s %s\033[K", logActiveStyle.Render("⬇"), terminalText(filename))
			}
		},
		OnProgress: func(recv, total int64) {
			if !headless && total > 0 {
				pct := float64(recv) / float64(total) * 100
				fmt.Printf("\r  %s %-30s %.0f%%\033[K", logActiveStyle.Render("⬇"), "Receiving...", pct)
			}
		},
		OnApprovalRequired: func(name string, size int64) bool {
			if recAutoApprove {
				return true
			}
			return ui.PromptApproval(terminalText(name), formatBytesReceive(size))
		},
		OnComplete: func(filename string, uploadCount int) {
			qrStatus("%s %s %s", logSuccessStyle.Render("✓"), terminalText(filename), logMutedStyle.Render(fmt.Sprintf("(file #%d)", uploadCount)))
			if recQRLimit > 0 {
				remaining := recQRLimit - uploadCount
				if remaining > 0 {
					fmt.Printf("  %s %s\n", logMutedStyle.Render("..."), logMutedStyle.Render(fmt.Sprintf("%d/%d uploads used. Ctrl+C to stop.", uploadCount, recQRLimit)))
				}
			} else {
				fmt.Printf("  %s %s\n", logMutedStyle.Render("..."), logMutedStyle.Render("Waiting for more uploads... (Ctrl+C to stop)"))
			}
		},
		OnTextComplete: func(text string) {
			qrStatus("%s Received text", logSuccessStyle.Render("✓"))
			fmt.Println(terminalText(text))
			if !recNoClipboard {
				if err := clipboard.WriteAll(text); err == nil {
					fmt.Printf("  %s\n", logMutedStyle.Render("(Copied to clipboard)"))
				}
			}
		},
		OnLimitReached: func() {
			fmt.Printf("\n  %s %s\n", logWarnStyle.Render("!"), logWarnStyle.Render(fmt.Sprintf("Upload limit (%d) reached. Shutting down...", recQRLimit)))
			go func() {
				time.Sleep(2 * time.Second)
				cancel()
			}()
		},
		OnExpire: func() {
			fmt.Printf("\n  %s %s\n", logWarnStyle.Render("!"), logWarnStyle.Render(fmt.Sprintf("QR code expired after %s. Shutting down...", recQRExpire)))
		},
	})

	qrURL := srv.URL(host)
	if qrTLS == nil {
		fmt.Fprintln(os.Stderr, "Warning: unencrypted HTTP enabled for this transfer. Keep the link private and use trusted Wi-Fi only.")
	}
	printQR(qrURL)

	// Print info below QR
	hintStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext).Faint(true)
	urlStyle := lipgloss.NewStyle().Foreground(ui.ColorAccent).Bold(true)
	dirStyle := lipgloss.NewStyle().Foreground(ui.ColorText).Bold(true)
	modeStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("#2CB67D")).Bold(true)

	fmt.Printf("  %s %s\n", hintStyle.Render("Mode:"), modeStyle.Render("Receive (QR Upload)"))
	fmt.Printf("  %s %s\n", hintStyle.Render("URL:"), urlStyle.Render(qrURL))
	fmt.Printf("  %s %s\n", hintStyle.Render("Save to:"), dirStyle.Render(terminalText(outputDir)))
	if recQRLimit > 0 {
		fmt.Printf("  %s %d allowed\n", hintStyle.Render("Uploads:"), recQRLimit)
	}
	if recQRExpire > 0 {
		fmt.Printf("  %s %s\n", hintStyle.Render("Expires:"), recQRExpire.String())
	}
	fmt.Println()

	warnStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("#ff6b6b")).Bold(true)
	fmt.Println("  " + warnStyle.Render("⚠️  WARNING: Anyone who can reach this computer with this QR"))
	fmt.Println("  " + warnStyle.Render("             code or URL can upload files directly to your laptop."))
	fmt.Println("  " + warnStyle.Render("             Executables and scripts are renamed to .jend-quarantine"))

	fmt.Println()
	fmt.Println(hintStyle.Render("  Open the URL on your phone to upload files. (Ctrl+C to cancel)"))
	fmt.Println()

	if err := srv.Start(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "Server error: %v\n", err)
		os.Exit(1)
	}
}

// startCloudQRReceiver starts a WebRTC-based upload receiver for cloud mode.
// It connects to MQTT signaling, generates a QR code pointing to the
// deployment’s own upload page, and receives files streamed via DataChannel.
func startCloudQRReceiver(origin, outputDir string) error {
	// Generate a short 6-char alphanumeric transfer code.
	token := generateReceiveTransferCode()

	// Connect to MQTT signaling.
	ctx, cancel := cloudQRContext(recQRExpire)
	defer cancel()

	signalClient, err := signaling.NewIoTClient(ctx, "jend-qr-recv-"+token)
	if err != nil {
		return fmt.Errorf("cloud QR signaling: %w", err)
	}
	defer signalClient.Disconnect()

	logActiveStyle := lipgloss.NewStyle().Foreground(ui.ColorAccent)
	logSuccessStyle := lipgloss.NewStyle().Foreground(ui.ColorSuccess)
	logWarnStyle := lipgloss.NewStyle().Foreground(ui.ColorWarning)
	logErrorStyle := lipgloss.NewStyle().Foreground(ui.ColorError)
	logMutedStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext)

	// Create WebRTC upload receiver.
	receiver := transport.NewWebRTCUploadReceiver(signalClient, transport.WebRTCUploadReceiverConfig{
		Token:     token,
		OutputDir: outputDir,
		OnConnected: func() {
			qrStatus("%s Phone connected via WebRTC", logSuccessStyle.Render("✓"))
		},
		OnFileStart: func(name string, size int64) {
			if !headless {
				fmt.Printf("\r  %s %s %s\033[K", logActiveStyle.Render("⬇"), terminalText(name), logMutedStyle.Render("("+formatBytesReceive(size)+")"))
			}
		},
		OnProgress: func(recv, total int64) {
			if !headless && total > 0 {
				pct := float64(recv) / float64(total) * 100
				fmt.Printf("\r  %s %-30s %.0f%%\033[K", logActiveStyle.Render("⬇"), "Receiving...", pct)
			}
		},
		OnApprovalRequired: func(name string, size int64) bool {
			if recAutoApprove {
				return true
			}
			return ui.PromptApproval(terminalText(name), formatBytesReceive(size))
		},
		OnFileComplete: func(name string, fileCount int) {
			qrStatus("%s %s %s", logSuccessStyle.Render("✓"), terminalText(name), logMutedStyle.Render(fmt.Sprintf("(file #%d)", fileCount)))
			if recQRLimit > 0 && fileCount >= recQRLimit {
				fmt.Printf("\n  %s %s\n", logWarnStyle.Render("!"), logWarnStyle.Render(fmt.Sprintf("Limit of %d files reached. Shutting down...", recQRLimit)))
				cancel()
			} else {
				fmt.Printf("  %s %s\n", logMutedStyle.Render("..."), logMutedStyle.Render("Waiting for more files... (Ctrl+C to stop)"))
			}
		},
		OnTextComplete: func(text string) {
			qrStatus("%s Received text", logSuccessStyle.Render("✓"))
			fmt.Println(terminalText(text))
			if !recNoClipboard {
				if err := clipboard.WriteAll(text); err == nil {
					fmt.Printf("  %s\n", logMutedStyle.Render("(Copied to clipboard)"))
				}
			}
			fmt.Printf("  %s %s\n", logMutedStyle.Render("..."), logMutedStyle.Render("Waiting for more... (Ctrl+C to stop)"))
		},
		OnError: func(err error) {
			fmt.Printf("\n  %s %s\n", logErrorStyle.Render("✗"), logErrorStyle.Render(terminalText(err.Error())))
		},
	})

	run, stop := signal.NotifyContext(ctx, osutils.ShutdownSignals...)
	defer stop()
	ready := func() {
		cloudURL := origin + "/qr/upload.html#" + token
		printQR(cloudURL)

		// Print info below QR.
		hintStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext).Faint(true)
		urlStyle := lipgloss.NewStyle().Foreground(ui.ColorAccent).Bold(true)
		dirStyle := lipgloss.NewStyle().Foreground(ui.ColorText).Bold(true)
		modeStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("#00F0FF")).Bold(true)
		codeStyle := lipgloss.NewStyle().
			Foreground(ui.ColorText).
			Background(lipgloss.Color("#242629")).
			Bold(true).
			Padding(0, 2).
			MarginLeft(2)

		fmt.Printf("  %s %s\n", hintStyle.Render("Mode:"), modeStyle.Render("Cloud Receive (WebRTC)"))
		fmt.Printf("  %s %s\n", hintStyle.Render("URL:"), urlStyle.Render(strings.SplitN(cloudURL, "#", 2)[0]))
		fmt.Printf("  %s %s\n", hintStyle.Render("Save to:"), dirStyle.Render(terminalText(outputDir)))
		fmt.Println()
		fmt.Printf("  %s\n", hintStyle.Render("No QR scanner? Enter this code at the URL above:"))
		fmt.Println(codeStyle.Render(token))
		fmt.Println()

		warnStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("#ff6b6b")).Bold(true)
		fmt.Println("  " + warnStyle.Render("⚠️  WARNING: Anyone with this code/URL can upload files"))
		fmt.Println("  " + warnStyle.Render("             directly to your laptop over the internet."))
		fmt.Println("  " + warnStyle.Render("             Executables and scripts are renamed to .jend-quarantine"))

		fmt.Println()
		fmt.Println(hintStyle.Render("  Waiting for connection... (Ctrl+C to cancel)"))
		fmt.Println()
	}

	// Start the WebRTC receiver (blocks until ctx is cancelled).
	if err := receiver.Run(run, ready); err != nil {
		return fmt.Errorf("cloud QR receiver: %w", err)
	}
	if ctx.Err() == context.DeadlineExceeded {
		return ctx.Err()
	}
	return nil
}

// generateReceiveTransferCode creates a 6-character alphanumeric code.
// Uses crypto/rand so codes are unpredictable.
func generateReceiveTransferCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	code := make([]byte, 6)
	for i := range code {
		code[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(code)
}

// formatBytesReceive formats a byte count for display.
func formatBytesReceive(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	suffixes := []string{"KB", "MB", "GB", "TB"}
	return fmt.Sprintf("%.1f %s", float64(b)/float64(div), suffixes[exp])
}
