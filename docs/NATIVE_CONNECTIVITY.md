# Native sender and receiver connectivity

A successful iPhone transfer checks a different path from a Windows CLI transfer. The phone can use the QR web server or WebRTC. Native peers need QUIC, usually on UDP port 9000. A registry entry records an address, which can be a router's public IP. It cannot tell whether a device on the same network can reach that address.

## Across networks

The default AWS pool used by v2.11.0 returned `ResourceNotFoundException` on December 30, 2026. The old registry hostname also failed to resolve. A warning about local-only operation means that sender cannot use the old signaling route. For a v2.11.0 sender, run `jend send --web report.pdf` and open [Receive](https://www.jend.app/receive) in a browser. Share the code privately.

With the current source on both computers, run `jend send report.pdf` and `jend receive CODE`. The sender should show **Online signaling ready** while waiting. A successful cross-network transfer reports the selected ICE route, verifies the downloaded file and waits for the receiver's acknowledgement. Sender approval remains available. For a one-off file up to 8 MiB where only HTTPS is permitted, use [an HTTPS link](CLI_REFERENCE.md#one-time-https-links).

## Diagnose Windows on a trusted LAN

1. Confirm both peers are on the intended network and the sender is still running. In PowerShell, use `Get-NetIPConfiguration` to identify the active adapter. On a Windows sender, `Get-NetUDPEndpoint -LocalPort 9000` shows local listeners. Use the sender's actual port if different. A TCP port test cannot confirm UDP reachability.
2. On a network where peer transfers are permitted, try `jend receive CODE --host 192.168.1.42 --port 9000` with the sender's LAN IP and current code. For same-machine diagnosis only, use `--host 127.0.0.1`. IPv6 literals work with or without brackets. For link-local addresses include the **receiver's** interface index, for example `--host "fe80::1234%12"`. Use `Get-NetIPInterface -AddressFamily IPv6` to find that index.
3. If explicit addressing works, check multicast availability and whether virtual adapters advertise a stale address. If direct addressing fails, check the sender process, UDP port and network rules. Where authorized, allow the verified JEND executable only on the trusted Private profile in Windows Security. Keep the firewall enabled. On managed or isolated networks consult the administrator. [Microsoft guidance](https://support.microsoft.com/en-gb/windows/security/firewall/risks-of-allowing-apps-through-windows-firewall)
4. After changing networks, check the current IP again. Automatic native resume refreshes discovery. If the sender's address changed or signaling was lost, restart with a fresh code. Explicit addressing stays pinned to the supplied host.

## Choosing an existing Tailscale route

Only use a peer already authenticated and permitted on your tailnet. Confirm the device in your existing Tailscale client and use its known address or full MagicDNS name with `--host`. JEND still requires the transfer code. It does not identify a device by its address, enable Tailscale, change policy or enable remote access. Shared IPv4 space can belong to an ISP. Native automatic candidate selection skips 100.64.0.0/10 and fd7a:115c:a1e0::/48. The OS controls routing and Tailscale may relay independently of JEND. [Addressing](https://tailscale.com/docs/concepts/ip-and-dns-addresses) · [IPv6](https://tailscale.com/docs/concepts/ipv6)

## How fallback works

- Explicit host mode skips receiver discovery, browser signaling and ICE. It tries the same host up to three times. The sender can still offer a hosted session. Use the explicit pair mode on both computers when discovery and cloud services must remain off.
- Automatic mode prefers on-link addresses from matching mDNS records and tries up to three distinct LAN candidates. The existing IPv4 discovery probe only runs on a private IPv4 LAN after mDNS fails. It returns no transfer port, so set matching `--port` values for a non-default port.
- After failed LAN dials, current private codes use an encrypted ICE exchange via `wss://www.jend.app/api/ws`. The lookup sent to the pair service is separate from the LAN identifier. The private code, file and ICE password are never sent in plaintext to the service. Peers can see each other's addresses on direct routes. The signaling service sees client addresses and session timing.
- The receiver allows 25 seconds for ICE and QUIC setup. Short-lived TURN credentials are fetched after a peer joins. With `JEND_RELAY_ONLY=true` on both ends, automatic native transfers skip LAN discovery and require a TURN allocation. An explicit host or local-only flag still selects that specific path. For a stale invite, start fresh on both devices. Networks can block both signaling and TURN.
- An explicit `JEND_MQTT_ENDPOINT` or `JEND_IOT_ENDPOINT` selects the legacy broker configuration. Remove stale overrides on both sides when using hosted signaling. An AWS IoT hostname also requires `JEND_IDENTITY_POOL_ID`. A pool alone leaves hosted signaling enabled. Only older codes use the optional HTTPS registry at `JEND_REGISTRY_URL`. S3 uses independent storage, credentials and receipts.
