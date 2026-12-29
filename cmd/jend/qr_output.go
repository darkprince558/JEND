package main

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/darkprince558/jend/internal/ui"
)

func cloudQRContext(expiry time.Duration) (context.Context, context.CancelFunc) {
	if expiry > 0 {
		return context.WithTimeout(context.Background(), expiry)
	}
	return context.WithCancel(context.Background())
}

func printQR(url string) {
	if headless {
		return
	}
	fmt.Println(ui.RenderBanner())
	fmt.Println()
	for _, line := range strings.Split(ui.RenderQR(url), "\n") {
		fmt.Println("    " + line)
	}
	fmt.Println()
}

func qrStatus(format string, args ...any) {
	if headless {
		fmt.Printf("  "+format+"\n", args...)
		return
	}
	fmt.Printf("\r  "+format+"\033[K\n", args...)
}

// Replace control characters only for display. Keep original file names and
// clipboard contents intact, including non-ASCII characters.
func terminalText(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return '�'
		}
		return r
	}, s)
}
