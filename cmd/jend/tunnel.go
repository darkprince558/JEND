package main

import (
	"os/signal"

	"github.com/darkprince558/jend/internal/osutils"
	"github.com/darkprince558/jend/internal/tunnel"
	"github.com/spf13/cobra"
)

func init() {
	for _, item := range []struct{ command, mode, description string }{
		{"tunnel", "tunnel", "Open a two-way group room for files and messages (peers may see your IP)"},
		{"chat", "group-chat", "Open a relay-only group chat with temporary aliases"},
	} {
		cmd := &cobra.Command{
			Use: item.command + " [code-or-link]", Short: item.description,
			Long: item.description + ".\n\nRun without a code to invite others. Type a message or /file followed by a dropped path. Use /help for room controls. Share invites privately.",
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
				return tunnel.Run(ctx, item.mode, code, cmd.InOrStdin(), cmd.OutOrStdout())
			},
		}
		rootCmd.AddCommand(cmd)
	}
}
