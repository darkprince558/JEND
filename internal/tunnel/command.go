package tunnel

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

const help = `Type to message everyone, or select a recipient first.
  /peers                    List requests, aliases, route and progress
  /approve Guest-abcdef     Admit a verified guest (host only)
  /deny Guest-abcdef        Decline a join request (host only)
  /to Guest-abcdef | /to all   Choose who gets messages and files
  /file PATH                Type /file, a space, then drop a file and press Enter
  /send                     Send a path already dropped in this terminal
  /accept [guest]           Save a file in ./jend_received
  /decline [guest]          Reject an offer
  /cancel [guest]           Stop sending a file
  /quit                     Leave and delete partial files`

// Accept a single raw, quoted or terminal-escaped path. No shell expansion.
func droppedPath(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && (s[0] == '"' || s[0] == '\'') && s[len(s)-1] == s[0] {
		s = s[1 : len(s)-1]
	}
	if !strings.Contains(s, "\\") {
		return s
	}
	if _, err := os.Stat(s); err == nil {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) && strings.ContainsRune(" ()[]{}$&;'\"!#*<>?|", rune(s[i+1])) {
			i++
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func (r *room) command(line string) bool {
	line = strings.TrimSpace(line)
	verb, arg, _ := strings.Cut(line, " ")
	arg = strings.TrimSpace(arg)
	var item queuedFile
	if verb == "/send" {
		if r.staged == "" {
			r.log("Drop a file path first.")
			return true
		}
		verb = "/file"
		arg = r.staged
		r.staged = ""
	}
	switch verb {
	case "":
		return true
	case "/quit", "/exit":
		return false
	case "/settings", "/open", "/reopen", "/lock", "/limit":
		r.setInvites(verb, arg)
		return true
	case "/help":
		r.log("%s", help)
		r.hostHelp()
		return true
	case "/approve", "/deny":
		if !r.host || !r.inviting {
			r.log("Only the host can decide requests while invites are open.")
			return true
		}
		for name, id := range r.requests {
			if !strings.EqualFold(arg, name) {
				continue
			}
			if err := r.write(signal{Type: verb[1:], To: id, Room: r.code}); err != nil {
				r.log("Could not deliver the decision. Check the room and try again.")
			} else {
				delete(r.requests, name)
				if verb == "/approve" {
					if r.awaitingOffer == nil {
						r.awaitingOffer = make(map[string]time.Time)
					}
					r.awaitingOffer[id] = time.Now().Add(35 * time.Second)
				}
				r.log("Decision sent for %s.", name)
			}
			return true
		}
		r.log("Use the exact pending alias shown by /peers.")
		return true
	case "/peers":
		r.log("You: %s", r.me)
		for name := range r.requests {
			r.log("Waiting for approval: %s", name)
		}
		for _, p := range r.peers {
			if p.ready {
				r.log("Connected: %s • %s", p.name, p.route())
				if p.out != nil {
					r.log("  Sending %q • %d / %d bytes confirmed", p.out.offer.Name, max(0, p.out.credit), p.out.offer.Size)
				}
				if p.in != nil {
					r.log("  Receiving %q • %d / %d bytes", p.in.offer.Name, p.in.received, p.in.offer.Size)
				}

			}
		}
		return true
	case "/to":
		if arg == "all" {
			r.target = ""
			r.log("Sending to everyone.")
			return true
		}
		for _, p := range r.peers {
			if p.ready && strings.EqualFold(p.name, arg) {
				r.target = p.id
				r.log("Sending privately to %s.", p.name)
				return true
			}
		}
		r.target = "unavailable"
		r.log("No such recipient. Sending paused. Choose /to all or /to GUEST.")
		return true
	case "/accept", "/decline", "/cancel":
		var selected *peer
		for _, p := range r.peers {
			if arg != "" && !strings.EqualFold(arg, p.name) {
				continue
			}
			if (verb == "/cancel" && p.out != nil) || (verb != "/cancel" && p.in != nil && p.in.file == nil) {
				if selected != nil {
					r.log("More than one transfer. Specify a guest alias.")
					return true
				}
				selected = p
			}
		}
		if selected == nil {
			r.log("No matching transfer.")
			return true
		}
		if verb == "/cancel" {
			if selected.send(control{Type: "abort", ID: selected.out.offer.ID}) {
				selected.next()
			}
		} else {
			selected.decision(verb == "/accept")
		}
		return true
	case "/file":
		arg = droppedPath(arg)
		info, err := os.Stat(arg)
		if err != nil || !info.Mode().IsRegular() {
			r.log("Use /file followed by a single regular file path.")
			return true
		}
		item = queuedFile{path: arg, info: info, private: r.target != ""}
	default:
		candidate := strings.Trim(line, "\"'")
		if filepath.IsAbs(candidate) {
			r.staged = ""
			path := droppedPath(line)
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && safeName(info.Name()) {
				r.staged = path
				r.log("Staged %q locally. Type /send to offer it to the selected recipients.", info.Name())
				return true
			}
		}
		if strings.HasPrefix(verb, "/") || filepath.IsAbs(candidate) || strings.HasPrefix(candidate, "file://") {
			r.log("Use /file before a dropped path, or /help for commands.")
			return true
		}
	}
	sent := false
	for _, p := range r.peers {
		if !p.ready || r.target != "" && r.target != p.id {
			continue
		}
		sent = true
		if verb == "/file" {
			p.enqueue(item)
		} else {
			p.message(line, r.target != "")
		}
	}
	if !sent {
		r.log("No connected recipient. Use /peers or /to all.")
	}
	return true
}
