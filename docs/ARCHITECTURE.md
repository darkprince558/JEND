# JEND architecture

JEND has several transport modes. This page describes native terminal transfers and how they differ from browser sharing. A confirmed transfer requires a compatible client, a working route and a receiving device with enough space.

## 1. Native authentication and trust

### Private invitations

Update both terminals before using the new codes. Native `send` generates a fresh `n1-` code. Terminal `connect` uses a separate `c1-` code. Each contains at least 128 random bits from [Go’s crypto/rand.Text](https://pkg.go.dev/crypto/rand#Text). Keep the entire code private and check the recipient separately. Possession of the code does not establish a person's identity.

Only the public lookup ID, derived from the code using SHA-256, goes into native discovery and signaling. These services can still observe connection metadata such as addresses and times. A native send does not start an additional browser listener. Use `--web` or `--qr` explicitly for browser sharing.

**Compatibility.** JEND 2.10.0 and older clients can disclose a new code to discovery services if it is entered there. Update both sides first. If a private code was entered into an old client, stop the sender and generate a new one. The current receiver can still accept older three-word invitations. In that legacy mode the code itself can reach infrastructure. Use a fresh private invitation for sensitive transfers. Malformed private invitations and codes from the wrong native mode are rejected before automatic discovery.

### Stream protection

On a native QUIC stream the peers perform a mutual HMAC-SHA256 challenge using a key derived with Argon2id. The parameters are 64 MiB, three iterations, four lanes and 32 output bytes. The file transfer then uses AES-256-GCM records. Authentication or record verification errors stop the affected stream. Parallel range streams have their own authentication exchanges.

**Native authentication uses a code challenge. It does not provide SPAKE2 guarantees.** The compatibility names `PerformPAKE` and `TypePAKE` refer to the original wire format. The private invite format changes how peers locate each other. It preserves the existing stream authentication format. See [invite handling](../internal/core/native_invite.go), [authentication](../internal/core/pake.go), [record protection](../internal/core/secure_stream.go) and [compatibility tests](../internal/core/native_security_test.go).

Browser transfers, [Chat and Tunnel](ROOMS.md), [Nearby](NEARBY.md), local QR, S3 pickup and [Vault](VAULT.md) have separate credentials and trust boundaries. An installed client, a recipient or a shared clipboard can retain plaintext content or codes. Protect the endpoints as well as the connection.

## 2. Network Traversal (ICE, STUN, TURN)

Direct P2P connectivity over the internet is blocked by Network Address Translation (NAT) and stateful firewalls.

### Local Discovery (mDNS)

JEND advertises a hash using multicast DNS. A direct LAN route can carry the payload while the sender waits independently for an online match.

### Hosted signaling

Current private transfer and connect codes use a pair room over WSS. Clients derive separate room and encryption values from the high-entropy code. They protect ICE credentials and candidates with AES-GCM using a fresh random nonce and bind the role to each message. The service handles matching, not file data. The selected path carries the existing authenticated QUIC session. Hosted senders wait for verified receipts before reporting a successful transfer.

### Legacy cloud registry and MQTT

The following describes the older optional AWS stack. The original public pool and registry are unavailable. Current private native transfers skip the registry.

The registry Lambda stores a lookup ID, IP, port and optional metadata in DynamoDB. The API calls the lookup ID a code. For legacy discovery it can be the original transfer code. S3 v1 bypasses registry publication and discovery. Its private code derives the object address, the encryption key and a separate receipt key. Treat codes as sensitive since lookup and deletion require only the code.

- `POST /register` accepts up to 16 KiB of JSON, 32 optional endpoints, a port from 1 through 65535 and a literal IP address (defaults to the request source). Codes contain 1–128 ASCII letters, digits, underscores or hyphens. The server reserves each code for ten minutes. Reusing a live code returns 409. Invalid input returns 400 and oversized bodies return 413.
- `GET /lookup/{code}` returns 404 for expired or missing records, including while DynamoDB TTL cleanup is pending. A missing record alone does not confirm delivery.
- `DELETE /lookup/{code}` removes the record.
- ICE candidate exchange uses separate MQTT topics under `jend/signal/`. The registry lease does not limit MQTT access.

### NAT Hole Punching (STUN)

To connect across the internet:

1. Both clients ping a STUN server to learn their public-facing IP address and port.
2. They swap these public IP addresses via the signaling server.
3. They simultaneously send UDP packets to each other's public IP port, tricking their respective NAT firewalls into "punching a hole" to allow the incoming traffic.

### The Relay Fallback (TURN)

Some enterprise networks feature **Symmetric NATs** or aggressive firewalls that block all raw UDP hole-punching attempts. If STUN fails, JEND falls back to a **TURN Server** (Traversal Using Relays around NAT).

- The hosted credential issuer serves temporary TURN credentials after a match. An explicitly configured custom relay takes precedence. If credentials are unavailable, ordinary ICE can still try direct routes. Relay-only mode fails closed.
- TURN forwards encrypted traffic and can observe addresses, timing and traffic volume.

## 3. Native transport

Native transfers use [QUIC](https://www.rfc-editor.org/rfc/rfc9000). Large transfers can use multiple streams for parallel ranges. JEND verifies the resulting file against the sender's digest. For interrupted transfers, see [resume and state](DEBUGGING.md#3-resume--state).

## 4. Browser transfer modes

Local QR starts a server on the computer. See [local QR security](QR_SECURITY.md) for trusted HTTPS and its explicit exceptions. Cloud QR and `--web` use WebRTC data channels and require compatible signaling services. A TURN relay may assist connectivity. Network policy can still prevent a connection.
