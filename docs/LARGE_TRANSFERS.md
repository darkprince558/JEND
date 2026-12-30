# Large files over native QUIC

For a file larger than 1 TB, build the CLI from the current source on both computers (v2.8.1 predates these changes) and keep both awake. This path streams one regular file in 64 KiB data blocks. The receiver normally uses four parallel streams for files over 100 MiB. Neither endpoint needs memory proportional to file size.

## Send one file

1. Choose a destination with enough free space for the entire file and support for large files and hard links. Avoid a FAT32 volume.
2. On the source computer run `jend send "recording.bin"`. Leave out archive flags for a single large file. A folder or archive can require another full temporary copy.
3. Wait for the source checksum to finish and the sender to begin listening. Share the generated code privately. Computing a checksum over a terabyte can take many minutes before any data crosses the network.
4. On the other computer run `jend receive YOUR-CODE --host SENDER-IP --dir "/path/to/output"`. Substitute the actual code, reachable LAN or Tailscale address, and an appropriate destination path. For example, Windows can use `--dir "D:\Incoming"`. Confirm the filename and size.
5. Keep the sender open through final verification. The receiver rereads the completed file and checks the whole-file SHA-256 before publishing it. A completed progress bar alone is insufficient to establish that a file was saved.

Without an explicit deadline, the native CLI uses a ten-minute inactivity timeout. File hashing, authenticated verification updates and ongoing transfers reset the timer. Setting `--timeout 48h` explicitly sets a hard 48-hour deadline on that computer, including file preparation. For very long transfers, omit it on both computers. Slow directory compression can still hit an idle timeout.

## Resume after interruption

Restart the sender if needed. Use the new code with the same file and destination directory. Leave the hidden `.jend-…` staging directory in place. Each worker saves a checkpoint approximately every 256 MiB and at completion. The receiver rechecks each saved prefix against its recorded digest. An altered prefix is downloaded again. The final file still has to match the sender's checksum. If a verified file cannot be published on the destination filesystem, keep its partial file for recovery.

## Scope and evidence

These instructions apply to native file transfers, independently of the size limits of browser, QR, archive, chat, and S3 modes. QUIC must be allowed between the two devices. A browser TURN relay does not guarantee a native connection through a firewall.

`TestNativeRangeBeyondTiB` exercises real sender and receiver range framing with 100,000 bytes starting above 1 TiB on a virtual source and sink. `TestRangePrefixRecovery` covers damaged, out-of-range and valid prefixes. These checks cover 64-bit offsets and resume behavior. They do not certify a sustained terabyte transfer, a particular disk, or a specific network.
