"""Run the real installer offline with a restricted PATH and inert fixture bytes."""

import hashlib
import io
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
import zipfile


INSTALLER = Path(__file__).resolve().with_name("install.sh")
PAYLOAD = b"fixture only\n"


class InstallerTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.dest = self.root / "user bin"
        self.tmp = self.root / "temp"
        self.tools = self.root / "tools"
        for folder in (self.dest, self.tmp, self.tools):
            folder.mkdir()

        for name in ("awk", "cp", "mkdir", "mktemp", "mv", "wc", "rm", "tar", "gzip", "unzip", "sha256sum", "shasum"):
            path = shutil.which(name)
            if path:
                (self.tools / name).symlink_to(path)
        self.stub("uname", 'case "$1" in -s) echo "$OS" ;; -m) echo "$ARCH" ;; esac')
        self.stub("curl", """
            [ "$1 $2 $3 $4 $5 $6" = "-q --proto =https --proto-redir =https -fsSL" ]
            shift 6
            while [ "$1" != -o ]; do shift; done
            [ "$3" = "https://github.com/darkprince558/JEND/releases/latest/download/${3##*/}" ]
            cp "./${3##*/}" "$2"
        """)
        self.stub("install", """
            echo called > install-called
            [ "$1 $2" = "-m 0755" ]
            [ "$4" = "${3%/*}/executable" ]
            cp "$3" "$4"
        """)

    def stub(self, name, body):
        path = self.tools / name
        path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        path.chmod(0o700)

    def run_installer(self, os="Linux", arch="x86_64", success=False, args=(), default=False, staged=False):
        marker = self.root / "install-called"
        marker.unlink(missing_ok=True)
        env = dict(PATH=str(self.tools), TMPDIR=str(self.tmp), OS=os, ARCH=arch,
                   HOME=str(self.root))
        if not default:
            env["JEND_INSTALL_DIR"] = str(self.dest)
        result = subprocess.run(
            ["/bin/sh", "-s", "--", *args], cwd=self.root, timeout=10,
            env=env, input=INSTALLER.read_text(), capture_output=True, text=True,
        )
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertEqual(marker.exists(), staged or (success and not args))
        self.assertEqual(list(self.tmp.iterdir()), [])
        target = self.root / ".local/bin" if default else self.dest
        self.assertFalse(any(f.is_dir() for f in target.glob(".jend.*")))
        return result.stdout

    def test_web_copy_matches(self):
        self.assertEqual(INSTALLER.read_bytes(),
                         (INSTALLER.parents[1] / "web/public/install.sh").read_bytes())

    def release(self, name="jend_Linux_x86_64.tar.gz", data=PAYLOAD):
        path = self.root / name
        if name.endswith(".zip"):
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("jend.exe", data)
        else:
            with tarfile.open(path, "w:gz") as archive:
                info = tarfile.TarInfo("jend")
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        checksum = hashlib.sha256(path.read_bytes()).hexdigest()
        line = f"{checksum}  {name}\n"
        (self.root / "checksums.txt").write_text(line)
        return line

    def test_release_formats(self):
        for os, arch, name, binary in (
            ("Linux", "x86_64", "jend_Linux_x86_64.tar.gz", "jend"),
            ("Linux", "aarch64", "jend_Linux_arm64.tar.gz", "jend"),
            ("Darwin", "x86_64", "jend_Darwin_x86_64.tar.gz", "jend"),
            ("Darwin", "arm64", "jend_Darwin_arm64.tar.gz", "jend"),
            ("MSYS_NT", "amd64", "jend_Windows_x86_64.zip", "jend.exe"),
            ("MINGW64_NT", "aarch64", "jend_Windows_arm64.zip", "jend.exe"),
        ):
            with self.subTest(name=name):
                self.release(name)
                self.run_installer(os, arch, success=True)
                self.assertEqual((self.dest / binary).read_bytes(), PAYLOAD)
                self.run_installer(os, arch, success=True, args=("--uninstall",))
                self.assertEqual(list(self.dest.iterdir()), [])

    def test_default_user_directory_upgrade_and_offline_removal(self):
        self.release()
        target = self.root / ".local/bin/jend"
        profile = self.root / ".profile"
        profile.write_text("existing profile")
        first = self.run_installer(success=True, default=True)
        self.assertIn(str(target), first)
        self.assertEqual(target.read_bytes(), PAYLOAD)
        self.release(data=b"upgrade")
        self.run_installer(success=True, default=True)
        self.assertEqual(target.read_bytes(), b"upgrade")
        (self.tools / "curl").unlink()
        for _ in range(2):
            self.run_installer(success=True, default=True, args=("--uninstall",))
        self.assertFalse(target.exists())
        self.assertEqual(profile.read_text(), "existing profile")

    def test_preserve_unmanaged_and_changed_files(self):
        self.release()
        target = self.dest / "jend"
        target.write_bytes(b"other")
        for args in [(), ("--uninstall",)]:
            self.run_installer(args=args)
            self.assertEqual(target.read_bytes(), b"other")
        target.unlink()
        self.run_installer(success=True)
        target.write_bytes(b"changed")
        for args in [(), ("--uninstall",)]:
            self.run_installer(args=args)
            self.assertEqual(target.read_bytes(), b"changed")

    def test_preserve_symlinks(self):
        self.release()
        target = self.dest / "jend"
        target.symlink_to(self.root / "missing")
        for args in [(), ("--uninstall",)]:
            self.run_installer(args=args)
            self.assertTrue(target.is_symlink())

    def test_invalid_actions_do_nothing(self):
        self.run_installer(args=("--uninstall", "other"))
        self.run_installer(arch="i386")
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_invalid_manifests_leave_previous_binary_in_place(self):
        line = self.release()
        self.run_installer(success=True)
        for manifest in ("", line * 2, line.replace(".tar.gz", ".tarXgz"),
                         "invalid" + line[64:], "0" * 64 + line[64:]):
            with self.subTest(manifest=manifest):
                (self.root / "checksums.txt").write_text(manifest)
                self.run_installer()
                self.assertEqual((self.dest / "jend").read_bytes(), PAYLOAD)

    def fail_receipt_move(self):
        (self.tools / "mv").rename(self.tools / "real-mv")
        self.stub("mv", """
            case "$2" in */receipt) exit 1 ;; esac
            exec real-mv "$@"
        """)

    def test_first_install_receipt_failure_removes_binary(self):
        self.release()
        self.fail_receipt_move()
        self.run_installer(staged=True)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_update_receipt_failure_restores_usable_managed_pair(self):
        self.release()
        self.run_installer(success=True)
        before = {p.name: p.read_bytes() for p in self.dest.iterdir()}
        self.release(data=b"new")
        self.fail_receipt_move()
        self.run_installer(staged=True)
        self.assertEqual({p.name: p.read_bytes() for p in self.dest.iterdir()}, before)
        self.run_installer(args=("--uninstall",), success=True)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_oversized_manifest_rejected_even_if_download_tool_ignores_limit(self):
        line = self.release()
        (self.root / "checksums.txt").write_text(line + " " * 131072)
        self.run_installer()
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_missing_download(self):
        self.release()
        (self.root / "jend_Linux_x86_64.tar.gz").unlink()
        self.run_installer()

    def test_empty_binary(self):
        self.release(data=b"")
        self.run_installer()

    @unittest.skipUnless(shutil.which("shasum"), "shasum unavailable")
    def test_shasum_fallback(self):
        self.release()
        (self.tools / "sha256sum").unlink(missing_ok=True)
        self.run_installer(success=True)

    def test_no_checksum_tool(self):
        self.release()
        for name in ("sha256sum", "shasum"):
            (self.tools / name).unlink(missing_ok=True)
        self.run_installer()


if __name__ == "__main__":
    unittest.main()
