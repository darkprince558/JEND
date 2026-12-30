package main

import (
	"errors"
	"fmt"

	"github.com/darkprince558/jend/internal/audit"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/spf13/cobra"
)

var historyClear, historyRedact bool

var historyCmd = &cobra.Command{
	Use:   "history [id]",
	Short: "View private local transfer receipts",
	Long: `History keeps an independent record ID, UTC day, direction and result.
Use the ID shown by jend history --headless to view a receipt.
Older records can still contain transfer details on disk. Use --redact to
keep the receipts and remove those details, or --clear to remove all records.
Use --no-history or --incognito when sending or receiving to skip history.`,
	Args: cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		if len(args) > 0 && (historyRedact || historyClear) {
			return errors.New("omit the receipt ID for actions that affect all history")
		}
		switch {
		case historyClear:
			if err := audit.ClearHistory(); err != nil {
				return err
			}
			_, err := fmt.Fprintln(cmd.OutOrStdout(), "History cleared.")
			return err
		case historyRedact:
			if err := audit.RedactHistory(); err != nil {
				return err
			}
			_, err := fmt.Fprintln(cmd.OutOrStdout(), "History now contains only local receipt IDs, UTC dates, directions and results.")
			return err
		case len(args) > 0:
			return audit.ShowDetail(cmd.OutOrStdout(), args[0])
		case headless:
			return audit.ShowHistory(cmd.OutOrStdout())
		default:
			return ui.RunHistoryViewer()
		}
	},
}

func init() {
	rootCmd.AddCommand(historyCmd)
	historyCmd.Flags().BoolVar(&historyClear, "clear", false, "Delete all local transfer receipts")
	historyCmd.Flags().BoolVar(&historyRedact, "redact", false, "Remove private details from older records and assign new local IDs")
	historyCmd.MarkFlagsMutuallyExclusive("clear", "redact")
}
