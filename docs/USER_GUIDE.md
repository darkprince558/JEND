# JEND User Guide

Welcome to the JEND User Guide. While the CLI reference gives you a dictionary of commands and flags, this guide is designed to show you how to actually use JEND in the real world.

Below are some common scenarios and the exact commands you need to seamlessly transfer files and text.

For PowerShell examples and manual LAN or Tailscale addressing, see the [CLI reference](CLI_REFERENCE.md).

## Scenario 1: The quickest way to send a file

**Goal:** You have a file on your laptop and want to send it to a friend's laptop right now.

1. **Sender:** Open your terminal and run:

   ```bash
   jend send my_video.mp4
   ```

   Update both terminals before using an `n1-` code. Share it privately. Clients through v2.10.0 can send it to discovery services. Use `--no-clipboard` to avoid automatic clipboard copying.

2. **Receiver:** Your friend opens their terminal and types:

   ```bash
   jend receive
   ```

Choose **Enter Transfer Code**, paste the full code and review the file before accepting. JEND tries to connect directly and can also use a relay.

## Scenario 2: Sending to (or receiving from) a phone

**Goal:** You want to send a file to your iPhone or Android, or you want to easily upload a photo from your phone to your PC, without installing JEND on the phone.

For simple phone transfers, open [JEND in both browsers](https://www.jend.app/) and use Send and Receive. For a local QR transfer from the CLI, supply a certificate your phone trusts, a matching private key, and the computer’s name on that certificate. Replace the sample values below.

### Computer to phone

```bash
jend send --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com my_document.pdf
```

Scan the QR code on your phone. Verify the address and save the file.

### Phone to computer

```bash
jend receive --qr --qr-cert fullchain.pem --qr-key key.pem --qr-host laptop.example.com
```

Scan the code, select a file or enter text, and approve the upload on your computer. A local QR link normally stops after one completed item or five minutes. See [local QR security](QR_SECURITY.md) for multiple files, expiry and connection choices.

## Scenario 3: Sending entire folders

**Goal:** You have a project folder with hundreds of files and subdirectories.

```bash
jend send ./my_project_folder
```

* **What happens:** You don't need to manually zip anything. JEND automatically detects that it is a directory, compresses it into an archive on the fly, and sends it as one solid stream.

## Scenario 4: The async transfer (Cloud Mode)

**Goal:** You want to send a file to a coworker, but they are offline or in a meeting. You want to use temporary storage for pickup.

```bash
jend send quarterly_report.pdf --s3
```

* **What happens:** JEND uploads the file to temporary cloud storage and displays a private `s3v1-` code.
* **Next step:** Share the code privately. Your coworker runs `jend receive CODE` with the actual code before the transfer expires.

## Scenario 5: Sending text and logs (Piping)

**Goal:** You have an error log or a long URL that you want to quickly shoot over to another machine.

```bash
cat error.log | jend send
```

* **What happens:** JEND detects that you piped data into it. It grabs the text from standard input (STDIN) and generates a transfer code.
* **Receiver:** When the receiver types `jend receive <code>`, the text will print out directly into their terminal, and JEND will automatically copy it to their system clipboard.

## Scenario 6: Incognito and stealth transfers

**Goal:** You are transferring a sensitive configuration key and you do not want any trace of it left on your machine. You don't want it saved in the JEND history log, and you don't want the secret code sitting in your clipboard.

```bash
jend send secret_keys.txt --incognito
```

* **What happens:** JEND disables the automatic clipboard copy feature and it will completely bypass the local audit log (`jend history`). Your terminal output and shell history can still contain sensitive information.

## Scenario 7: Overriding the save location

**Goal:** You have a specific script running that expects a downloaded payload to land in `/tmp/payloads/`.

```bash
jend receive CODE --dir /tmp/payloads/
```

* **What happens:** Normally, JEND saves the file in the directory where you ran the command. The `--dir` flag lets you force the save destination, which is perfect for automation scripts.
