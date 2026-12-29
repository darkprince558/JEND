package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"

	"github.com/darkprince558/jend/internal/vault"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

func passphrase(newKey bool) (string, error) {
	fd := int(os.Stdin.Fd())
	if !term.IsTerminal(fd) {
		return "", errors.New("unlock in an interactive terminal")
	}
	read := func(prompt string) ([]byte, error) {
		fmt.Fprint(os.Stderr, prompt)
		raw, e := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		return raw, e
	}
	a, e := read("Vault passphrase: ")
	defer clear(a)
	if e != nil {
		return "", e
	}
	if newKey {
		b, e := read("Repeat new passphrase: ")
		defer clear(b)
		if e != nil || !bytes.Equal(a, b) {
			return "", errors.New("passphrases did not match")
		}
	}
	return string(a), nil
}
func init() {
	parent := &cobra.Command{Use: "vault", Short: "Manage local, passphrase-encrypted file snapshots (experimental)", PersistentPreRun: func(*cobra.Command, []string) {}, PersistentPostRun: func(*cobra.Command, []string) {}}
	for _, op := range []struct {
		use, short string
		args       cobra.PositionalArgs
	}{
		{"seal ARCHIVE FILE...", "Encrypt 1–128 regular files (32 MiB total) into a new age archive", cobra.MinimumNArgs(2)},
		{"list ARCHIVE", "Unlock and list file names and sizes", cobra.ExactArgs(1)},
		{"open ARCHIVE NEW_DIRECTORY", "Authenticate, then restore to a fresh directory", cobra.ExactArgs(2)},
		{"rekey ARCHIVE NEW_ARCHIVE", "Save a second snapshot with a new passphrase", cobra.ExactArgs(2)},
	} {
		parent.AddCommand(&cobra.Command{Use: op.use, Short: op.short, Args: op.args, RunE: func(cmd *cobra.Command, args []string) error {
			action := cmd.Name()
			password, e := passphrase(action == "seal")
			if e != nil {
				return e
			}
			var items []vault.Item
			defer func() {
				for _, it := range items {
					clear(it.Data)
				}
			}()
			if action == "seal" {
				items, e = vault.ReadItems(args[1:])
				if e != nil {
					return e
				}
				return vault.Seal(args[0], password, items)
			}
			items, e = vault.Unlock(args[0], password)
			if e != nil {
				return errors.New("cannot open vault. Check the archive and passphrase")
			}
			switch action {
			case "open":
				return vault.Extract(args[1], items)
			case "rekey":
				next, e := passphrase(true)
				if e != nil {
					return e
				}
				return vault.Seal(args[1], next, items)
			default:
				for _, it := range items {
					fmt.Fprintf(cmd.OutOrStdout(), "%s  %d bytes\n", it.Name, len(it.Data))
				}
			}
			return nil
		}})
	}
	rootCmd.AddCommand(parent)
}
