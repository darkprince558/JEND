package main

import (
	"fmt"
	"os"

	"github.com/darkprince558/jend/internal/transport"
	"github.com/spf13/cobra"
)

var directBind, sendPeer string

// Strict native mode never opens a wizard or activates cloud services.
func checkPair(cmd *cobra.Command, args []string) error {
	if !cmd.Flags().Changed("direct-bind") {
		if cmd.Flags().Changed("peer") {
			return fmt.Errorf("--peer requires --direct-bind")
		}
		return nil
	}
	if !headless || len(args) != 1 || useQR || useWeb || useS3 || recUseQR || autoUnzip || forceTar || forceZip ||
		cmd.Flags().Changed("text") || cmd.Flags().Changed("relay-url") || cmd.Flags().Changed("relay-user") || cmd.Flags().Changed("relay-pass") {
		return fmt.Errorf("--direct-bind requires --headless and one native file or receive code, without archive, relay or cloud options")
	}
	peer := recHost
	if cmd.Name() == "send" {
		peer = sendPeer
		info, err := os.Lstat(args[0])
		if err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("direct send requires one regular file")
		}
	}
	_, err := transport.NewDirectPair(directBind, peer)
	return err
}
