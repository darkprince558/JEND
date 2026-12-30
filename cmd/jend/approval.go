package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"github.com/spf13/cobra"
)

var highSecurity, senderApproval, receiveWeb bool

func configureSend(cmd *cobra.Command, cfg *config.Config) {
	if !cmd.Flags().Changed("high-security") {
		highSecurity = cfg.HighSecurity
	}
	if !cmd.Flags().Changed("sender-approval") {
		senderApproval = cfg.SenderApproval
	}
	senderApproval = senderApproval || highSecurity
}

// Read one explicit decision, including in headless mode. EOF, timeouts,
// unrelated input and cancellation are never treated as approval.
func askTransfer(ctx context.Context, prompt string) bool {
	if ctx.Err() != nil {
		return false
	}
	fmt.Fprint(os.Stderr, prompt+" [y/N] ")
	result := make(chan bool, 1)
	go func() {
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		answer := strings.ToLower(strings.TrimSpace(line))
		result <- err == nil && (answer == "y" || answer == "yes")
	}()
	select {
	case <-ctx.Done():
		return false
	case ok := <-result:
		return ok && ctx.Err() == nil
	}
}

func askWeb(ctx context.Context, label string) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	return askTransfer(ctx, "Compare label "+label+" with the receiver. Approve this request?")
}

func transferSettings() *cobra.Command {
	var high, approval bool
	cmd := &cobra.Command{Use: "set-transfer", Short: "Set default code security and sender approval for native and --web sends", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if !cmd.Flags().Changed("high-security") && !cmd.Flags().Changed("sender-approval") {
				return cmd.Help()
			}
			cfg, err := config.Load()
			if err != nil {
				return err
			}
			if cmd.Flags().Changed("high-security") {
				cfg.HighSecurity = high
			}
			if cmd.Flags().Changed("sender-approval") {
				cfg.SenderApproval = approval
			}
			if err := config.Save(cfg); err != nil {
				return err
			}
			showTransferSettings(cfg)
			return nil
		}}
	cmd.Flags().BoolVar(&high, "high-security", false, "Use longer case-sensitive codes and require approval")
	cmd.Flags().BoolVar(&approval, "sender-approval", false, "Approve each receiver even with standard codes")
	return cmd
}
func showTransferSettings(cfg *config.Config) {
	fmt.Printf("High security: %t\nSender approval: %t (required in high security mode)\n", cfg.HighSecurity, cfg.HighSecurity || cfg.SenderApproval)
}
