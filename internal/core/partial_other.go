//go:build !unix && !windows

package core

import "os"

// Without a link count we cannot safely reopen a writable partial file.
func singleLink(*os.File) bool { return false }
