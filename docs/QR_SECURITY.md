# Local QR sharing

Use the [JEND web app](https://www.jend.app/) on both devices for a browser transfer without setting up a local certificate. For offline sharing with a phone, the CLI can host the transfer page over HTTPS.

## Set up HTTPS

Choose a name the phone resolves to your computer, or a local IP address covered by your certificate. Replace the sample paths and name with your own. Keep the private key on the computer. The phone must trust the issuing authority.

```sh
jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com report.pdf
jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com --qr-limit 3
```

JEND checks that the key matches the certificate, verifies the advertised host and checks the leaf certificate’s dates. The browser checks its chain of trust. Stop if the browser shows a certificate warning. Correct the certificate or address and restart. A TLS configuration error stops the command before it publishes a link.

## Control access

- Treat the QR image and URL as private. Anyone with the link and access to the listener can request a download or offer an upload. Verify upload prompts before accepting. The server listens on all interfaces. The advertised address alone does not restrict access.
- The default is one local item and five minutes. Each completed download or accepted upload counts once, including text. For a batch of three files, set `--qr-limit 3`. The receiver refuses a batch that exceeds the remaining count. A ZIP counts as one item.
- Set `--qr-expire 15m` for longer transfers. A zero value for either limit disables that limit. Ctrl+C stops sharing. A recipient can keep any copy already received.
- HTTP is available only by explicit opt-in. An interactive terminal asks you to type `HTTP` if you selected local QR without a certificate. Press Enter to cancel. The one-command exception `--qr-insecure-http` is limited to local QR and cannot be combined with HTTPS settings. It exposes the link and file contents to network observers. Reserve this for non-sensitive data on a network you trust.
- Cloud QR requires a compatible WebRTC client and online signaling. You must select it separately. It does not use the local certificate.

See [Go certificate name verification](https://pkg.go.dev/crypto/x509#Certificate.VerifyHostname) and [OWASP transport guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html#use-tls-for-all-pages).
