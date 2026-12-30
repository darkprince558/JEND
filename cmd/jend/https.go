package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/darkprince558/jend/internal/httpsdrop"
	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

func init() {
	rootCmd.AddCommand(newHTTPSCommand())
}

func newHTTPSCommand() *cobra.Command {
	group := &cobra.Command{
		Use:   "https",
		Short: "Send or receive an encrypted HTTPS link on restricted networks",
		Long: `Use HTTPS when WebRTC and TURN are unavailable and file sharing is permitted.
JEND stores encrypted chunks for up to five minutes. Anyone with the link
can claim the transfer once. Share it privately. Maximum size 8 MiB.`,
		// Keep private transfers free of background checks and stdout notices.
		PersistentPreRun:  func(*cobra.Command, []string) {},
		PersistentPostRun: func(*cobra.Command, []string) {},
	}
	var text, dir string
	var qr bool
	send := &cobra.Command{
		Use:   "send [FILE]",
		Short: "Create a one-time HTTPS link for a file, --text or piped text",
		Example: `  jend https send --qr photo.jpg
  jend https send --text "Meet at noon"
  cat notes.txt | jend https send`,
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			name, isText, data, err := httpsInput(cmd, args, text)
			if err != nil {
				return err
			}
			return withHTTPS(cmd, func(ctx context.Context, c *httpsdrop.Client) error {
				err := c.Send(ctx, name, isText, data, func(link string) error {
					fmt.Fprintln(cmd.ErrOrStderr(), "Share privately. One recipient · 5 min from upload · Ctrl+C to revoke")
					if qr && !headless {
						fmt.Fprintln(cmd.ErrOrStderr(), ui.RenderQR(link))
					}
					_, err := fmt.Fprintln(cmd.OutOrStdout(), link)
					return err
				})
				if err == nil {
					fmt.Fprintln(cmd.ErrOrStderr(), "Delivery verified.")
				}
				return err
			})
		},
	}
	send.Flags().StringVar(&text, "text", "", "Send text (pipe private text via stdin to avoid shell history)")
	send.Flags().BoolVar(&qr, "qr", false, "Show a QR code for a phone")
	receive := &cobra.Command{
		Use:   "receive [LINK]",
		Short: "Save a verified file or message. Omit the link to paste privately",
		Example: `  jend https receive --dir Downloads
  jend https receive 'LINK'`,
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			link, err := httpsLink(cmd, args)
			if err != nil {
				return err
			}
			return withHTTPS(cmd, func(ctx context.Context, c *httpsdrop.Client) error {
				return c.Receive(ctx, link, func(name string, data []byte) error {
					path, err := saveHTTPS(dir, name, data)
					if err == nil {
						fmt.Fprintln(cmd.OutOrStdout(), "Saved", terminalText(path))
					}
					return err
				})
			})
		},
	}
	receive.Flags().StringVar(&dir, "dir", ".", "Save here without overwriting files. Text becomes message.txt")
	group.AddCommand(send, receive)
	return group
}

func withHTTPS(cmd *cobra.Command, transfer func(context.Context, *httpsdrop.Client) error) error {
	c, err := httpsdrop.New(os.Getenv("JEND_HTTPS_ORIGIN"))
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt)
	defer stop()
	if timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	err = transfer(ctx, c)
	switch err {
	case context.DeadlineExceeded:
		return errors.New("HTTPS transfer timed out before delivery was confirmed")
	case context.Canceled:
		return errors.New("HTTPS transfer interrupted")
	}
	return err
}

func httpsInput(cmd *cobra.Command, args []string, text string) (string, bool, []byte, error) {
	in := cmd.InOrStdin()
	name := "message.txt"
	switch {
	case cmd.Flags().Changed("text"):
		if len(args) > 0 {
			return "", false, nil, errors.New("choose a file or --text")
		}
		in = strings.NewReader(text)
	case len(args) == 1:
		name = filepath.Base(args[0])
		if !portableHTTPSName(name) {
			return "", false, nil, errors.New("rename this file before creating a link")
		}
		info, err := os.Stat(args[0])
		if err != nil {
			return "", false, nil, err
		}
		if !info.Mode().IsRegular() {
			return "", false, nil, errors.New("choose a regular file or ZIP")
		}
		if info.Size() > httpsdrop.MaxSize {
			return "", false, nil, errors.New("HTTPS transfers support up to 8 MiB")
		}
		f, err := os.Open(args[0])
		if err != nil {
			return "", false, nil, err
		}
		defer f.Close()
		in = f
	default:
		if f, ok := in.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
			return "", false, nil, errors.New("choose a file, --text or piped text")
		}
	}
	data, err := io.ReadAll(io.LimitReader(in, httpsdrop.MaxSize+1))
	if err != nil {
		return "", false, nil, err
	}
	if len(data) > httpsdrop.MaxSize {
		return "", false, nil, errors.New("HTTPS transfers support up to 8 MiB")
	}
	if len(data) == 0 && len(args) == 0 {
		return "", false, nil, errors.New("enter text or choose a file")
	}
	return name, len(args) == 0, data, nil
}

func httpsLink(cmd *cobra.Command, args []string) (string, error) {
	if len(args) > 0 {
		return args[0], nil
	}
	in := cmd.InOrStdin()
	if f, ok := in.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprint(cmd.ErrOrStderr(), "Paste private link (hidden): ")
		b, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(cmd.ErrOrStderr())
		return string(b), err
	}
	s := bufio.NewScanner(io.LimitReader(in, 1024))
	if !s.Scan() {
		return "", errors.New("provide a JEND HTTPS link on stdin")
	}
	return s.Text(), nil
}

// Reject characters that browsers or other operating systems cannot save safely.
func portableHTTPSName(name string) bool {
	return utf8.ValidString(name) && filepath.IsLocal(name) && len(name) <= 255 &&
		!strings.ContainsAny(name, `/\:<>"|?*`) && strings.TrimSpace(name) == name && !strings.HasSuffix(name, ".") &&
		strings.IndexFunc(name, func(r rune) bool {
			return unicode.IsControl(r) || unicode.In(r, unicode.Bidi_Control, unicode.Zl, unicode.Zp)
		}) < 0
}

// Remote names never become paths, hidden configuration files, or terminal controls.
func saveHTTPS(dir, name string, data []byte) (string, error) {
	if !portableHTTPSName(name) || strings.HasPrefix(name, ".") || len(name) > 235 {
		name = "received.bin"
	}
	out, err := osutils.BeginIncoming(dir, name, int64(len(data)), "", nil)
	if err != nil {
		return "", err
	}
	defer out.Abort()
	if _, err = out.Write(data); err != nil {
		return "", err
	}
	if err = out.Finish(); err != nil {
		return "", err
	}
	return filepath.Join(dir, out.Name()), nil
}
