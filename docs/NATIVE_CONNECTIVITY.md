# Native sender and receiver connectivity

A successful iPhone transfer checks a different path from a Windows CLI transfer. The phone can use the QR web server or WebRTC. Native peers need QUIC, usually on UDP port 9000. A registry entry records an address, which can be a router's public IP. It cannot tell whether a device on the same network can reach that address.

## Diagnose Windows on a trusted LAN

1. Confirm both peers are on the intended network and the sender is still running. In PowerShell, use `Get-NetIPConfiguration` to identify the active adapter. On a Windows sender, `Get-NetUDPEndpoint -LocalPort 9000` shows local listeners. Use the sender's actual port if different. A TCP port test cannot confirm UDP reachability.
2. On a network where peer transfers are permitted, try `jend receive CODE --host 192.168.1.42 --port 9000` with the sender's LAN IP and current code. For same-machine diagnosis only, use `--host 127.0.0.1`. IPv6 literals work with or without brackets. For link-local addresses include the **receiver's** interface index, for example `--host "fe80::1234%12"`. Use `Get-NetIPInterface -AddressFamily IPv6` to find that index.
3. If explicit addressing works, check multicast availability and whether virtual adapters advertise a stale address. If direct addressing fails, check the sender process, UDP port and network rules. Where authorized, allow the verified JEND executable only on the trusted Private profile in Windows Security. Keep the firewall enabled. On managed or isolated networks consult the administrator. [Microsoft guidance](https://support.microsoft.com/en-gb/windows/security/firewall/risks-of-allowing-apps-through-windows-firewall)
4. After changing networks, check the current IP again. Automatic native resume refreshes discovery. If the sender's address changed or signaling was lost, restart with a fresh code. Explicit addressing stays pinned to the supplied host.

## Choosing an existing Tailscale route

Only use a peer already authenticated and permitted on your tailnet. Confirm the device in your existing Tailscale client and use its known address or full MagicDNS name with `--host`. JEND still requires the transfer code. It does not identify a device by its address, enable Tailscale, change policy or enable remote access. Shared IPv4 space can belong to an ISP. Native automatic candidate selection skips 100.64.0.0/10 and fd7a:115c:a1e0::/48. The OS controls routing and Tailscale may relay independently of JEND. [Addressing](https://tailscale.com/docs/concepts/ip-and-dns-addresses) · [IPv6](https://tailscale.com/docs/concepts/ipv6)

## How fallback works

- Explicit host mode skips receiver discovery, browser signaling and ICE. It tries the same host up to three times. The sender's normal registration and signaling still run.
- Automatic mode prefers on-link addresses from matching mDNS records and tries up to three distinct LAN candidates. The existing IPv4 discovery probe only runs on a private IPv4 LAN after mDNS fails. It returns no transfer port, so set matching `--port` values for a non-default port.
- After failed LAN dials, the receiver checks the registry. S3 records retain their separate transfer path. A usable public IP gets one QUIC attempt unless already tried. Each direct handshake has a three-second context. Failed discovery never silently switches to loopback.
- Native ICE has a 25-second receiver setup budget and may contact signaling, STUN and TURN services. A server-reflexive address from STUN does not indicate a relay. JEND reports TURN when either selected ICE candidate is relayed and reports uncertainty if the selected pair is unavailable. This describes the initial ICE path only. Browser WebRTC signaling runs independently during automatic discovery.
