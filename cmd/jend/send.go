package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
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
	loopbackOnly bool
	// Flags for Send
	forceTar        bool
	forceZip        bool
	textContent     string
	sendNoHistory   bool
	sendNoClipboard bool
	sendIncognito   bool
	relayURL        string
	relayUser       string
	relayPass       string
	flagPort        string
	qrIP            string
	useS3           bool
	useQR           bool
	useWeb          bool
	qrLimit         int
	qrExpire        time.Duration
	qrMode          string
)

var sendCmd = &cobra.Command{
	Use:   "send [path ...]",
	Short: "Send files, directories or text to a peer or browser",
	Long: `Send paths, --text or piped text. Paths take precedence over stdin.
Without input, open the send wizard. Multiple paths become one ZIP.
Use a current JEND client on both devices for private n1- codes.
For a browser recipient, explicitly choose --web or --qr.
Use -- before a filename starting with a dash. Keep the code or URL private.`,
	Example: `  jend send "Trip photos" notes.txt
  jend send -- -report.pdf
  jend send --text "Hello world"
  jend send --web --high-security report.pdf
  jend send --sender-approval report.pdf
  cat notes.txt | jend send
  jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com report.pdf
  jend send --qr --qr-mode cloud report.pdf`,
	Args: validateSend,
	RunE: func(cmd *cobra.Command, args []string) error {
		isText := false
		filePath := ""

		stdinSource := len(args) == 0 && textContent == ""
		input, err := sendInput(args, textContent, os.Stdin, !useQR && !useWeb && !useS3)
		if err != nil {
			return err
		}
		textContent = input

		ranWizard := false
		if textContent != "" {
			isText = true
		} else if len(args) > 1 {
			// Multiple files — bundle into a temp zip
			fmt.Printf("Bundling %d items into a zip archive...\n", len(args))
			bundlePath, err := core.BundleFiles(args)
			if err != nil {
				return fmt.Errorf("creating bundle: %w", err)
			}
			defer func() { _ = os.Remove(bundlePath) }()
			filePath = bundlePath
		} else if len(args) == 1 {
			filePath = args[0]
		} else {
			// No file arg — launch interactive wizard (unless headless)
			if headless {
				return fmt.Errorf("provide a path, --text or piped input in headless mode")
			}
			wizResult, err := ui.RunSendWizard()
			if err != nil {
				return err
			}
			if wizResult.Cancelled {
				fmt.Println("Cancelled.")
				return nil
			}

			// Map wizard results to send params
			ranWizard = true
			filePath = wizResult.FilePath
			textContent = wizResult.TextContent
			isText = wizResult.IsText
			if !useQR && !useS3 && !useWeb {
				useS3 = wizResult.UseS3
				useQR = wizResult.UseQR
				qrMode = wizResult.QRMode
				qrLimit = wizResult.QRLimit
				qrExpire = wizResult.QRExpire
			}
			forceZip = wizResult.ForceZip
			forceTar = wizResult.ForceTar
			if wizResult.Incognito {
				sendIncognito = true
			}
			if wizResult.NoClipboard {
				sendNoClipboard = true
			}
			if wizResult.NoHistory {
				sendNoHistory = true
			}
		}

		// Handle Incognito
		if sendIncognito {
			sendNoHistory = true
			sendNoClipboard = true
		}

		if (useS3 || (useQR && qrMode != "cloud")) && (senderApproval || highSecurity) {
			return fmt.Errorf("sender approval and high security require a native or --web send")
		}
		// QR Mode: start local QR server instead of P2P sender
		if useQR {
			// Show interactive prompt if no explicit flags were set AND we didn't just use the full wizard
			if !ranWizard && !qrOptionsSet(cmd) && !cmd.Flags().Changed("port") && !headless {
				opts, err := ui.RunQRPrompt()
				if err != nil {
					return err
				}
				if opts.Cancelled {
					fmt.Println("Cancelled.")
					return nil
				}
				qrLimit = opts.MaxDownloads
				qrExpire = opts.ExpireAfter
				qrMode = opts.Mode
			}

			if qrMode == "cloud" {
				if err := validateDownloadLimit(qrMode, qrLimit); err != nil {
					return err
				}
				origin, err := legacyQROrigin()
				if err != nil {
					return err
				}
				if origin != "" {
					if senderApproval || highSecurity {
						return fmt.Errorf("private MQTT QR transfers do not support sender approval. Use --web")
					}
					return startCloudQRSender(origin, filePath, textContent, isText, forceTar, forceZip)
				}
				// Built-in cloud QR uses the same single-recipient WebRTC path as
				// --web. Honor saved approval settings, relay preferences and expiry.
				useWeb = true
			} else {
				if err := authorizeLocalQR(); err != nil {
					return err
				}
				host, err := localQRHost()
				if err != nil {
					return err
				}
				startQRSender(host, filePath, textContent, isText, forceTar, forceZip)
				return nil
			}
		}

		cfg, err := config.Load()
		if err != nil {
			return fmt.Errorf("loading configuration: %w", err)
		}

		if !useS3 {
			configureSend(cmd, cfg)
			if senderApproval && stdinSource && input != "" {
				return fmt.Errorf("sender approval needs standard input. Supply a file or --text instead of piping text")
			}
		}
		if directBind != "" {
			pair, err := transport.NewDirectPair(directBind, sendPeer)
			if err != nil {
				return err
			}
			return startSender(filePath, "", false, true, flagPort, timeout, false, false, true, true, nil, false, pair)
		}
		// Explicit relay settings take priority as a group, so a new URL
		// never receives the saved relay's credentials.
		turnCfg := sendRelay(cfg, relayURL, relayUser, relayPass)
		if useWeb {
			return startWebSender(filePath, textContent, isText, forceTar, forceZip, turnCfg)
		}
		return startSender(filePath, textContent, isText, headless, flagPort, timeout, forceTar, forceZip, sendNoHistory, sendNoClipboard, turnCfg, useS3, nil)
	},
}

func init() {
	registerQRTransport(sendCmd)
	sendCmd.Flags().BoolVar(&highSecurity, "high-security", false, "Use a longer case-sensitive code and require sender approval")
	sendCmd.Flags().BoolVar(&senderApproval, "sender-approval", false, "Confirm the receiver before sending any metadata or content")
	rootCmd.AddCommand(sendCmd)
	sendCmd.Flags().BoolVar(&loopbackOnly, "loopback", false, "Listen on 127.0.0.1 only, without advertising or cloud services")

	sendCmd.Flags().StringVar(&directBind, "direct-bind", "", "Bind only to this Tailscale IP or test loopback. Requires --headless and a peer IP. No discovery or cloud.")
	sendCmd.Flags().StringVar(&sendPeer, "peer", "", "Only accept this peer IP with --direct-bind")
	sendCmd.Flags().BoolVar(&forceTar, "tar", false, "Force tar.gz compression")
	sendCmd.Flags().BoolVar(&forceZip, "zip", false, "Compress a single file as ZIP (directories use tar.gz)")
	sendCmd.Flags().StringVar(&textContent, "text", "", "Send text content directly")
	sendCmd.Flags().BoolVar(&sendNoHistory, "no-history", false, "Disable audit logging")
	sendCmd.Flags().BoolVar(&sendNoClipboard, "no-clipboard", false, "Disable clipboard copy of code")
	sendCmd.Flags().BoolVar(&sendIncognito, "incognito", false, "Enable incognito mode (no history, no clipboard)")

	// Relay Flags
	sendCmd.Flags().StringVar(&relayURL, "relay-url", "", "Custom TURN Relay URL (e.g. turn:host:port)")
	sendCmd.Flags().StringVar(&relayUser, "relay-user", "", "TURN Relay Username")
	sendCmd.Flags().StringVar(&relayPass, "relay-pass", "", "TURN Relay Password")
	sendCmd.Flags().StringVar(&flagPort, "port", "9000", "UDP port for direct sends or TCP port for local QR")
	sendCmd.Flags().BoolVar(&useS3, "s3", false, "Use your own JEND_IDENTITY_POOL_ID and JEND_S3_BUCKET (up to 200 MiB)")
	sendCmd.Flags().BoolVar(&useQR, "qr", false, "Generate a QR code for browser-based download (no JEND needed on receiver)")
	sendCmd.Flags().BoolVar(&useWeb, "web", false, "Send to the web app using a WebSocket signaler (JEND_SIGNAL_URL)")
	sendCmd.Flags().StringVar(&qrIP, "qr-ip", "", "Advertise this computer's LAN or Tailscale IP in a local QR link")
	sendCmd.Flags().IntVar(&qrLimit, "qr-limit", 1, "Local QR download limit (0 = unlimited)")
	sendCmd.Flags().DurationVar(&qrExpire, "qr-expire", localQRExpiry, "Expire QR sharing after this duration (0 disables QR expiry, hosted sends also respect --timeout)")
	sendCmd.Flags().StringVar(&qrMode, "qr-mode", "local", "QR transfer mode: local or cloud (one receiver on jend.app)")
}

// startSender initializes the sender process.
// It generates a code, optionally copies it to clipboard, and starts the TUI or Headless mode.
func startSender(filePath string, textContent string, isText bool, headless bool, port string, timeout time.Duration, forceTar, forceZip bool, noHistory bool, noClipboard bool, turnCfg *transport.CustomTurnConfig, useS3 bool, pair *transport.DirectPair) error {
	code := core.NewNativeCode()
	if highSecurity && !useS3 {
		code = "n2-" + transfer.MixedInvite(32)
	}
	if useS3 {
		code = transfer.NewCode()
		noHistory = true
	}

	ctx, cancel := signal.NotifyContext(context.Background(), osutils.ShutdownSignals...)
	defer cancel()

	if !loopbackOnly && !noClipboard {
		copyCode := func() { _ = clipboard.WriteAll(code) }
		if useS3 {
			ctx = core.WithS3Ready(ctx, copyCode)
		} else {
			copyCode()
		}
	}

	if loopbackOnly {
		ctx = core.Loopback(ctx)
	}
	if !useS3 && !rootCmd.PersistentFlags().Changed("timeout") {
		var stopIdle context.CancelFunc
		ctx, stopIdle = core.WithNativeIdleTimeout(ctx, timeout)
		defer stopIdle()
	}
	if senderApproval && !useS3 {
		ctx = core.WithSenderApproval(ctx, func(wait context.Context) bool { return askTransfer(wait, "Approve this authenticated receiver?") })
	}
	if headless {
		if !useS3 {
			fmt.Printf("Code: %s\n", code)
		}
		if highSecurity && !useS3 {
			fmt.Fprintln(os.Stderr, "Case sensitive. Use current clients on both devices.")
		} else if !useS3 {
			fmt.Fprintln(os.Stderr, "Keep this code private. Use the latest CLI on both devices for cross-network transfers.")
		}
		return core.RunSender(ctx, nil, ui.RoleSender, filePath, textContent, isText, code, port, timeout, forceTar, forceZip, noHistory, turnCfg, useS3, pair)
	} else {
		// Init UI
		var displayName string
		if isText {
			displayName = "Text Snippet"
		} else {
			displayName = filepath.Base(filePath)
		}
		model := ui.NewModel(ui.RoleSender, displayName, code)
		if useS3 {
			model.Code = "" // Wait for CodeReadyMsg after the upload.
		}
		p := tea.NewProgram(model, tea.WithAltScreen())

		return runInteractive(p, cancel, func() error {
			return core.RunSender(ctx, p, ui.RoleSender, filePath, textContent, isText, code, port, timeout, forceTar, forceZip, noHistory, turnCfg, useS3, pair)
		})
	}
}

// Keep text viewing interactive, but don't lose the transfer's exit status
// when the UI finishes or a worker fails without another progress message.
func runInteractive(p *tea.Program, cancel context.CancelFunc, run func() error) error {
	result := make(chan error, 1)
	go func() {
		err := run()
		result <- err
		if err != nil {
			p.Quit()
		}
	}()
	final, uiErr := p.Run()
	model, ok := final.(ui.Model)
	if uiErr == nil && ok && model.State == ui.StateConfirm && model.Exit {
		// Give the worker a bounded chance to deliver the user's refusal
		// before cancellation closes the underlying connection.
		select {
		case err := <-result:
			return err
		case <-time.After(time.Second):
		}
	}
	if uiErr != nil || !ok || model.State != ui.StateDone {
		cancel()
	}
	err := <-result
	if uiErr != nil {
		return uiErr
	}
	return err
}

// startQRSender handles the --qr mode: starts a local QR server and prints a QR code.
func startQRSender(host, filePath string, textContent string, isText bool, forceTar, forceZip bool) {
	var fileName string
	var fileSize int64
	var fileHash string

	if isText {
		fileName = "text-snippet.txt"
		fileSize = int64(len(textContent))
		// Compute hash of text content
		h := sha256.Sum256([]byte(textContent))
		fileHash = hex.EncodeToString(h[:])
	} else {
		// Check if path is a directory → compress first
		info, err := os.Stat(filePath)
		if err != nil {
			fmt.Printf("Error: %v\n", err)
			os.Exit(1)
		}

		if info.IsDir() || forceTar {
			fmt.Println("Compressing to .tar.gz...")
			tempPath, err := core.CompressPath(filePath, "tar.gz")
			if err != nil {
				fmt.Printf("Error compressing: %v\n", err)
				os.Exit(1)
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".tar.gz"
			filePath = tempPath
		} else if forceZip {
			fmt.Println("Compressing to .zip...")
			tempPath, err := core.CompressPath(filePath, "zip")
			if err != nil {
				fmt.Printf("Error compressing: %v\n", err)
				os.Exit(1)
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".zip"
			filePath = tempPath
		} else {
			fileName = info.Name()
		}

		// Re-stat (may have changed due to compression)
		info, err = os.Stat(filePath)
		if err != nil {
			fmt.Printf("Error: %v\n", err)
			os.Exit(1)
		}
		fileSize = info.Size()

		fileHash, err = core.HashFile(filePath)
		if err != nil {
			fmt.Printf("Error hashing file: %v\n", err)
			os.Exit(1)
		}
	}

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

	// Parse port
	p, _ := strconv.Atoi(flagPort)

	// Create server
	srv := core.NewQRServer(core.QRServerConfig{
		TLS:               qrTLS,
		AllowInsecureHTTP: qrInsecureHTTP,
		FilePath:          filePath,
		FileName:          fileName,
		FileSize:          fileSize,
		FileHash:          fileHash,
		IsText:            isText,
		TextContent:       textContent,
		Port:              p,
		MaxDownloads:      qrLimit,
		ExpireAfter:       qrExpire,
		OnProgress: func(sent, total int64) {
			if headless || total <= 0 {
				return
			}
			pct := float64(sent) / float64(total) * 100
			fmt.Printf("\r  Sending... %.0f%%", pct)
		},
		OnComplete: func(downloadCount int) {
			fmt.Printf("\n\n  Download #%d complete\n", downloadCount)
			if qrLimit > 0 {
				remaining := qrLimit - downloadCount
				if remaining > 0 {
					fmt.Printf("  %d/%d downloads used. Ctrl+C to stop.\n", downloadCount, qrLimit)
				}
			} else {
				fmt.Println("  Waiting for more downloads... (Ctrl+C to stop)")
			}
		},
		OnLimitReached: func() {
			fmt.Printf("\n  Download limit (%d) reached. Shutting down...\n", qrLimit)
			go func() {
				time.Sleep(2 * time.Second)
				cancel()
			}()
		},
		OnExpire: func() {
			fmt.Printf("\n  QR code expired after %s. Shutting down...\n", qrExpire)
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
	nameStyle := lipgloss.NewStyle().Foreground(ui.ColorText).Bold(true)
	sizeStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext)

	fmt.Printf("  %s %s\n", hintStyle.Render("URL:"), urlStyle.Render(qrURL))
	fmt.Printf("  %s %s\n", hintStyle.Render("File:"), nameStyle.Render(terminalText(fileName))+" "+sizeStyle.Render("("+formatBytesLocal(fileSize)+")"))
	if qrLimit > 0 {
		fmt.Printf("  %s %s\n", hintStyle.Render("Downloads:"), sizeStyle.Render(fmt.Sprintf("%d allowed", qrLimit)))
	}
	if qrExpire > 0 {
		fmt.Printf("  %s %s\n", hintStyle.Render("Expires:"), sizeStyle.Render(qrExpire.String()))
	}
	fmt.Println()
	fmt.Println(hintStyle.Render("  Waiting for download... (Ctrl+C to cancel)"))
	fmt.Println()

	if err := srv.Start(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "Server error: %v\n", err)
		os.Exit(1)
	}
}

// startCloudQRSender handles the --qr --qr-mode=cloud mode.
// Only a private deployment with its own matching MQTT web client uses this path.
func startCloudQRSender(origin, filePath string, textContent string, isText bool, forceTar, forceZip bool) error {
	var fileName string
	var fileSize int64
	var fileHash string

	if isText {
		fileName = "text-snippet.txt"
		fileSize = int64(len(textContent))
		h := sha256.Sum256([]byte(textContent))
		fileHash = hex.EncodeToString(h[:])
	} else {
		info, err := os.Stat(filePath)
		if err != nil {
			return fmt.Errorf("cloud QR: %w", err)
		}

		if info.IsDir() || forceTar {
			fmt.Println("Compressing to .tar.gz...")
			tempPath, err := core.CompressPath(filePath, "tar.gz")
			if err != nil {
				return fmt.Errorf("cloud QR compressing: %w", err)
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".tar.gz"
			filePath = tempPath
		} else if forceZip {
			fmt.Println("Compressing to .zip...")
			tempPath, err := core.CompressPath(filePath, "zip")
			if err != nil {
				return fmt.Errorf("cloud QR compressing: %w", err)
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".zip"
			filePath = tempPath
		} else {
			fileName = info.Name()
		}

		info, err = os.Stat(filePath)
		if err != nil {
			return fmt.Errorf("cloud QR: %w", err)
		}
		fileSize = info.Size()

		fileHash, err = core.HashFile(filePath)
		if err != nil {
			return fmt.Errorf("cloud QR hashing file: %w", err)
		}
	}

	// Generate a short 6-char alphanumeric transfer code (e.g. Af38HJ)
	token := generateTransferCode()

	// Connect to MQTT signaling
	ctx, cancel := cloudQRContext(qrExpire)
	defer cancel()

	signalClient, err := signaling.NewIoTClient(ctx, "jend-qr-"+token)
	if err != nil {
		return fmt.Errorf("cloud QR signaling: %w", err)
	}
	defer signalClient.Disconnect()

	// Create WebRTC sender
	sender := transport.NewWebRTCSender(signalClient, transport.WebRTCSenderConfig{
		Token:       token,
		FilePath:    filePath,
		FileName:    fileName,
		FileSize:    fileSize,
		FileHash:    fileHash,
		IsText:      isText,
		TextContent: textContent,
		OnProgress: func(sent, total int64) {
			if headless || total <= 0 {
				return
			}
			pct := float64(sent) / float64(total) * 100
			fmt.Printf("\r  Sending... %.0f%%", pct)
		},
		OnComplete: func(downloadCount int) {
			fmt.Printf("\n\n  Download #%d complete\n", downloadCount)
			fmt.Println("  Waiting for more downloads... (Ctrl+C to stop)")
		},
	})

	run, stop := signal.NotifyContext(ctx, osutils.ShutdownSignals...)
	defer stop()
	ready := func() {
		cloudURL := origin + "/qr#" + token
		printQR(cloudURL)

		hintStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext).Faint(true)
		urlStyle := lipgloss.NewStyle().Foreground(ui.ColorAccent).Bold(true)
		nameStyle := lipgloss.NewStyle().Foreground(ui.ColorText).Bold(true)
		sizeStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext)
		modeStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("#00F0FF")).Bold(true)
		codeStyle := lipgloss.NewStyle().
			Foreground(ui.ColorText).
			Background(lipgloss.Color("#242629")).
			Bold(true).
			Padding(0, 2).
			MarginLeft(2)

		fmt.Printf("  %s %s\n", hintStyle.Render("Mode:"), modeStyle.Render("Cloud (WebRTC)"))
		fmt.Printf("  %s %s\n", hintStyle.Render("URL:"), urlStyle.Render(strings.SplitN(cloudURL, "#", 2)[0]))
		fmt.Printf("  %s %s\n", hintStyle.Render("File:"), nameStyle.Render(terminalText(fileName))+" "+sizeStyle.Render("("+formatBytesLocal(fileSize)+")"))
		fmt.Printf("  %s %s\n", hintStyle.Render("SHA-256:"), sizeStyle.Render(fileHash[:16]+"..."))
		fmt.Println()
		fmt.Printf("  %s\n", hintStyle.Render("No QR scanner? Enter this code at the URL above:"))
		fmt.Println(codeStyle.Render(token))
		fmt.Println()
		fmt.Println(hintStyle.Render("  Waiting for download... (Ctrl+C to cancel)"))
		fmt.Println()
	}

	// Start the WebRTC sender (blocks until ctx is cancelled)
	if err := sender.Run(run, ready); err != nil {
		return fmt.Errorf("cloud QR sender: %w", err)
	}
	return ctx.Err()
}

func formatBytesLocal(b int64) string {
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

func sendRelay(cfg *config.Config, url, user, password string) *transport.CustomTurnConfig {
	if url == "" {
		url, user, password = cfg.RelayURL, cfg.RelayUser, cfg.RelayPass
	}
	if url == "" {
		return nil
	}
	return &transport.CustomTurnConfig{URL: url, Username: user, Password: password}
}

// startWebSender handles the --web mode to stream a file natively to the P2P jend.app website.
func startWebSender(filePath string, textContent string, isText bool, forceTar, forceZip bool, turnCfg *transport.CustomTurnConfig) error {
	var fileName string
	var fileSize int64
	var fileHash string

	if isText {
		fileName = "text-snippet.txt"
		fileSize = int64(len(textContent))
		h := sha256.Sum256([]byte(textContent))
		fileHash = hex.EncodeToString(h[:])
	} else {
		info, err := os.Stat(filePath)
		if err != nil {
			return err
		}

		if info.IsDir() || forceTar {
			fmt.Println("Compressing to .tar.gz...")
			tempPath, err := core.CompressPath(filePath, "tar.gz")
			if err != nil {
				return err
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".tar.gz"
			filePath = tempPath
		} else if forceZip {
			fmt.Println("Compressing to .zip...")
			tempPath, err := core.CompressPath(filePath, "zip")
			if err != nil {
				return err
			}
			defer func() { _ = os.Remove(tempPath) }()
			fileName = filepath.Base(filePath) + ".zip"
			filePath = tempPath
		} else {
			fileName = info.Name()
		}

		info, err = os.Stat(filePath)
		if err != nil {
			return err
		}
		fileSize = info.Size()

		fileHash, err = core.HashFile(filePath)
		if err != nil {
			return err
		}
	}

	token := transfer.NewWebInvite(highSecurity)
	var approve func(context.Context, string) bool
	if senderApproval || highSecurity {
		approve = askWeb
	}

	if fileSize > 512<<20 || (isText && fileSize > 48000) {
		return fmt.Errorf("browser limit is 512 MiB for files or 48 KB for text")
	}
	parent, stop := signal.NotifyContext(context.Background(), osutils.ShutdownSignals...)
	defer stop()
	deadline := timeout
	if useQR && qrExpire > 0 && qrExpire < deadline {
		deadline = qrExpire
	}
	ctx, cancel := context.WithTimeout(parent, deadline)
	defer cancel()
	endpoint := os.Getenv("JEND_SIGNAL_URL")
	if endpoint == "" {
		endpoint = "wss://www.jend.app/api/ws"
	}
	sender := transport.NewWebRTCWebSender(transport.WebRTCWebConfig{
		SignalerURL: endpoint,
		OnReady: func() {
			if !headless {
				fmt.Println(ui.RenderBanner())
				fmt.Println()
			}

			hintStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext).Faint(true)
			nameStyle := lipgloss.NewStyle().Foreground(ui.ColorText).Bold(true)
			sizeStyle := lipgloss.NewStyle().Foreground(ui.ColorSubtext)
			codeStyle := lipgloss.NewStyle().
				Foreground(lipgloss.Color("#00F0FF")).
				Background(lipgloss.Color("#242629")).
				Bold(true).
				Padding(0, 2).
				MarginLeft(2)

			fmt.Printf("  %s %s\n", hintStyle.Render("File:"), nameStyle.Render(terminalText(fileName))+" "+sizeStyle.Render("("+formatBytesLocal(fileSize)+")"))
			fmt.Println()
			if os.Getenv("JEND_SIGNAL_URL") != "" {
				fmt.Println("Open Receive in the web app using the same signaler.")
			} else {
				if useQR {
					fmt.Println("One receiver. Scan the QR or enter this code at https://www.jend.app/receive.")
				} else {
					fmt.Println("Open Receive on jend.app and enter this code.")
				}
				if !headless {
					fmt.Println(ui.RenderQR("https://www.jend.app/receive#code=" + token))
				}
			}
			if headless {
				fmt.Printf("Code: %s\n", token)
			} else {
				fmt.Println(codeStyle.Render(token))
			}
			if highSecurity {
				fmt.Println("Case sensitive. Sender approval required.")
			} else {
				fmt.Println("Uppercase or lowercase accepted.")
			}
			fmt.Println("Waiting for a receiver… Press Ctrl+C to cancel.")
		},
		Approve:     approve,
		TurnConfig:  turnCfg,
		Token:       token,
		FilePath:    filePath,
		FileName:    fileName,
		FileSize:    fileSize,
		FileHash:    fileHash,
		IsText:      isText,
		TextContent: textContent,
		OnProgress: func(sent, total int64) {
			if headless || total <= 0 {
				return
			}
			pct := float64(sent) / float64(total) * 100
			fmt.Printf("\r  Sending... %.0f%%", pct)
		},
		OnComplete: func(downloadCount int) {
			fmt.Println("The receiver confirmed receipt. Saving is a separate step.")
		},
	})

	return sender.Run(ctx)
}

// generateTransferCode creates a 6-character alphanumeric code (e.g. "Af38HJ").
// Uses crypto/rand so codes are unpredictable.
func generateTransferCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	code := make([]byte, 6)
	for i := range code {
		code[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(code)
}
