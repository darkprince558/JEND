# Tunnel and Chat

Use **Tunnel** to keep a file exchange open, with a conversation beside the transfer queue. Use **Chat** for a conversation with attachments and relay-only connections. Both support two to eight participants, including any mix of browsers and terminals running the new room protocol.

| Room | Start on the web | Start in a terminal | Join in a terminal |
| --- | --- | --- | --- |
| Tunnel | Open `/tunnel` and choose **Create tunnel** | `jend tunnel` | `jend tunnel CODE` |
| Chat | Open `/connect` and choose **Start chat** | `jend chat` | `jend chat CODE` |

Send the link, QR or 20-character code privately. A link works in place of CODE. Invitations initially accept requests for 4½ minutes by default. The host must approve each new guest. Check the displayed alias through a separate trusted channel first. In a terminal use `/approve Guest-abcdef` or `/deny Guest-abcdef` with the alias shown. A host departure closes new admissions. During the invite window a page reload can recover the host role for up to 30 seconds using a rotating token in that tab if another member remains. Guests must get a new approval after reloading. The countdown applies to new arrivals. Established participants can stay connected when it ends and when the creator leaves. If a peer loses their connection, they can rejoin with a fresh alias while admission is open. A connected Tunnel host can reopen admission. For Chat, create a new room once admission ends. Keep the tab or terminal open.

The older `jend connect` command, legacy QR links and six-character Chat codes use different protocols. Update both clients and create a fresh room. Chat requires v2.11.0 or later. Renewable tunnels require matching updated clients and signaling.

## Tunnel settings

Choose **Tunnel settings** in the lobby or use the sliders inside a tunnel. Hosts can set a participant limit of 2–8 including themselves. Set a 15-second, 1-minute, 4½-minute or 15-minute window. Use **Close invites now** to stop new requests. **Reopen invites** reactivates the same link after closure or expiry. Anyone who kept that link can request access again. Each guest still needs approval. To invalidate the link permanently, leave and create a new room.

A terminal host can start with `jend tunnel --people 4 --invite-window 5m`. Use `/settings`, `/limit 6`, `/lock`, or `/open 5m` while connected. Limits cannot evict connected members. The signaling socket renews while the app is active. Losing signaling, closing the host or suspending the device can prevent reopening. Established WebRTC links are independent of the invite timer.

**My preferences** on the web controls the per-file outgoing cap, confirmation before offering files to Everyone, compact messages and Enter-to-send. Use Command-Enter or Control-Enter when Enter inserts a newline. Preferences last until reload.

## Sharing

**Everyone** sends a copy to every connected peer. Choose a guest for a private message or file. The browser keeps separate drafts for each recipient. The guest list reports each link individually. A partial connection can mean that some guests have different lists. A delivery receipt means the receiving app acknowledged the message. It does not establish that a person read it. Newcomers receive no earlier messages.

Drop one or more regular files in the browser or use the paperclip. Each recipient chooses whether to accept each file. Each pair can send and receive concurrently, with additional files queued in each direction. Canceling an offer cannot recall bytes already received.

| Terminal input | Result |
| --- | --- |
| `/peers` | Show connected aliases |
| `/to Guest-abcdef` or `/to all` | Select recipients for subsequent messages and files |
| `/file PATH` | Offer one regular file. You can drop a path after the space. |
| Drop an absolute path, press Enter, then type `/send` | Review a staged path before sending |
| `/accept Guest-abcdef` or `/decline Guest-abcdef` | Decide an offer. Omit the alias if there is just one. |
| `/cancel Guest-abcdef` | Cancel an outgoing file |
| `/quit` | Leave |

Browser saves use a file picker or temporary browser storage. With the latter, download before leaving and discard the temporary copy when finished. Temporary files can outlive an abrupt tab close or crash. The CLI saves into `./jend_received`, avoids overwrites and quarantines risky extensions. Neither room sets a cumulative attachment size limit. Available disk space, browser quotas, relay capacity and connectivity still matter. An interrupted file needs to be sent again. For resumable transfers use [native transfer](LARGE_TRANSFERS.md).

## Privacy

Each connection gets a new random guest alias. The client derives the alias from the server-assigned membership ID, ignoring the peer's claimed display name. There are no real names, account profiles or device labels in the roster. Aliases distinguish participants within a room and do not authenticate who a guest is.

Both Chat and Tunnel require TURN and stop if a relay is unavailable. The signaling server removes related addresses and rejects direct candidates. Both modes use encrypted WebRTC data channels. The signaling and relay operators can observe network metadata such as IP addresses and timing. Trust in the signaling service is required. Participants can save, copy or forward anything they receive. Messages, filenames, document authors, photo location tags and links you visit can identify you.

## Development

Build the CLI with `go build -o ./bin/jend-dev ./cmd/jend`. In `web`, run `node server/dev-tunnel.js` for local room signaling and `npm run dev` in a second terminal. Set `JEND_TUNNEL_URL=ws://127.0.0.1:8789/api/ws` for the local CLI. Use `VITE_TUNNEL_URL` for a different browser endpoint. For both modes, point `VITE_TURN_AUTH_URL` and `JEND_TURN_AUTH_URL` at an authorized TURN credential endpoint before starting the clients. The issuer must allow the web origin.

Deploy the web assets, new route and updated Node `/api/ws` together. Multiple workers need the existing shared Redis configuration. Configure [TURN](DEPLOYMENT.md) before enabling Chat. Release the CLI separately. The standalone Go pair signaler serves older transfers only.

The room protocol uses an ordered WebRTC data channel for each pair. Files travel in 16 KiB frames. Receivers grant credit after each 256 KiB write and send final confirmation after closing the destination. At most 2 MiB of unacknowledged payload is allowed per sending lane. This bounds the active file data independently of total file size. Sending to seven recipients uses seven links.
