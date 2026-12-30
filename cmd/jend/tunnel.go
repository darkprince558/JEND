package main

import (
	"fmt"
	"os/signal"
	"time"

	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/tunnel"
	"github.com/spf13/cobra"
)

func init() {
	for _, item := range []struct{ command, mode, description string }{
		{"tunnel", "tunnel", "Open a relay-only group room for two-way files and messages"},
		{"chat", "group-chat", "Open a relay-only group chat with temporary aliases"},
	} {
		settings := tunnel.Settings{People: 8, Window: 270 * time.Second}
		cmd := &cobra.Command{
			Use: item.command + " [code-or-link]", Short: item.description,
			Long: item.description + ".\n\nRun without a code to host. Confirm each guest alias separately and use /approve Guest-abcdef or /deny Guest-abcdef. Joining requires host approval. Both modes require a TURN relay.\n\nType a message or /file followed by a dropped path. Use /help for room controls. Share invites privately.",
			Args: cobra.MaximumNArgs(1),
			// No update checks, history or persistent identity in rooms.
			PersistentPreRun:  func(*cobra.Command, []string) {},
			PersistentPostRun: func(*cobra.Command, []string) {},
			RunE: func(cmd *cobra.Command, args []string) error {
				ctx, cancel := signal.NotifyContext(cmd.Context(), osutils.ShutdownSignals...)
				defer cancel()
				code := ""
				if len(args) > 0 {
					if args[0] == "" {
						return cmd.Help()
					}
					code = args[0]
				}
				if code != "" && (cmd.Flags().Changed("people") || cmd.Flags().Changed("invite-window")) {
					return fmt.Errorf("only the host sets room capacity and invite window")
				}
				return tunnel.RunWithSettings(ctx, item.mode, code, cmd.InOrStdin(), cmd.OutOrStdout(), settings)
			},
		}
		if item.mode == "tunnel" {
			cmd.Flags().IntVar(&settings.People, "people", 8, "Maximum people including host (2–8)")
			cmd.Flags().DurationVar(&settings.Window, "invite-window", 270*time.Second, "Time for new requests (15s–15m). Use /open to reopen or /lock to close")
		}
		rootCmd.AddCommand(cmd)
	}
}
