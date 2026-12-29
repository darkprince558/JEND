# Changelog

## Unreleased

- Choose a computer's advertised local QR address with `--qr-ip`. Local QR uploads now honor `--port` and retain the default of 8888.
- Accept bare and bracketed IPv6 peers with `receive --host`. Preserve the directory name in bundles when a source ends in a separator.
- Reject conflicting transfer modes, invalid limits and `receive --qr CODE` before starting a transfer. A named path now takes precedence over redirected input.
- Honor cloud QR expiry and QR receive incognito settings. Skip QR artwork in headless mode.
