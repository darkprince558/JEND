package audit

import (
	"fmt"
	"io"
	"strings"
)

func ShowHistory(out io.Writer) error {
	entries, err := LoadHistory()
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		_, err := fmt.Fprintln(out, "No transfer history found.")
		return err
	}
	if HasLegacy(entries) {
		if _, err := fmt.Fprintln(out, LegacyNotice); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(out, "%-18s  %-10s  %-8s  %s\n", "HISTORY ID", "DATE (UTC)", "ROLE", "STATUS"); err != nil {
		return err
	}
	for _, e := range entries {
		if _, err := fmt.Fprintf(out, "%-18s  %-10s  %-8s  %s\n", e.ID, e.Timestamp.Format("2006-01-02"), strings.ToUpper(e.Role), strings.ToUpper(e.Status)); err != nil {
			return err
		}
	}
	return nil
}

func ShowDetail(out io.Writer, id string) error {
	entry, err := GetEntry(id)
	if err != nil {
		return err
	}
	if entry.Legacy {
		if _, err := fmt.Fprintln(out, LegacyNotice); err != nil {
			return err
		}
	}
	_, err = fmt.Fprintf(out, "History ID  %s\nDate (UTC)  %s\nRole        %s\nStatus      %s\n", entry.ID, entry.Timestamp.Format("2006-01-02"), entry.Role, entry.Status)
	return err
}
