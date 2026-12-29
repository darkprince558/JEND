package main

import (
	"bufio"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"

	"github.com/darkprince558/jend/internal/nearby"
	"github.com/darkprince558/jend/internal/osutils"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

func init() {
	var opt nearby.Options
	cmd := &cobra.Command{Use: "nearby", Short: "Open a private web inbox for nearby devices", Args: cobra.NoArgs,
		PersistentPreRun: func(*cobra.Command, []string) {}, PersistentPostRun: func(*cobra.Command, []string) {},
		RunE: func(cmd *cobra.Command, args []string) error {
			if opt.Home == "" {
				dir, err := os.UserConfigDir()
				if err != nil {
					return err
				}
				opt.Home = filepath.Join(dir, "jend", "nearby")
			}
			if opt.Inbox == "" {
				dir, err := os.UserHomeDir()
				if err != nil {
					return err
				}
				opt.Inbox = filepath.Join(dir, "Downloads", "JEND")
			}
			if opt.SyncWith != "" {
				if !term.IsTerminal(int(os.Stdin.Fd())) {
					return fmt.Errorf("clipboard sync requires interactive confirmation")
				}
				fmt.Fprintf(os.Stderr, "For two minutes, sync new clipboard text both ways with %s. This includes sensitive text and may replace your clipboard. Avoid copying secrets. Type SYNC to start: ", terminalText(opt.SyncWith))
				line, err := bufio.NewReader(os.Stdin).ReadString('\n')
				if err != nil || strings.TrimSpace(line) != "SYNC" {
					return fmt.Errorf("clipboard sync cancelled")
				}
			}
			ctx, cancel := signal.NotifyContext(cmd.Context(), osutils.ShutdownSignals...)
			defer cancel()
			opt.Out = cmd.OutOrStdout()
			return nearby.Run(ctx, opt)
		}}
	f := cmd.Flags()
	f.StringVar(&opt.Home, "profile", "", "Private directory for this device's identity and queue")
	f.StringVar(&opt.Inbox, "dir", "", "Where to save accepted files (default ~/Downloads/JEND)")
	f.StringVar(&opt.Name, "name", "", "Set a persistent display name")
	f.StringVar(&opt.Bind, "bind", "", "Peer IP:port (default all IPv4 interfaces with a dynamic port)")
	f.StringVar(&opt.SyncWith, "sync-with", "", "Sync new clipboard text for two minutes with this favorite fingerprint (requires consent on both terminals)")
	f.BoolVar(&opt.Local, "local-only", false, "Loopback only, no multicast or LAN access")
	rootCmd.AddCommand(cmd)
}
