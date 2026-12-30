package main

import (
	"fmt"
	"github.com/darkprince558/jend/internal/update"
	"github.com/spf13/cobra"
	"os"
	"path/filepath"
	"time"
)

var updateCmd = &cobra.Command{
	Use:   "update",
	Short: "Check for a newer JEND release or install it",
	Long:  "Use jend update --check to check without installing. Package manager installs use their original manager.",
	Args:  cobra.NoArgs,
	// Avoid launching the background version checker or printing a stale cached notice.
	PersistentPreRun:  func(*cobra.Command, []string) {},
	PersistentPostRun: func(*cobra.Command, []string) {},
	RunE:              runUpdate,
}

func init() {
	updateCmd.Flags().Bool("check", false, "Show the latest release without installing or changing settings")
	rootCmd.AddCommand(updateCmd)
}

func runUpdate(cmd *cobra.Command, _ []string) error {
	checkOnly, err := cmd.Flags().GetBool("check")
	if err != nil {
		return err
	}
	path, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate JEND: %w", err)
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return fmt.Errorf("resolve JEND: %w", err)
	}
	cmd.Println("Checking for updates…")
	return update.Run(cmd.Context(), update.Client(90*time.Second), path, version, checkOnly, cmd.OutOrStdout())
}
