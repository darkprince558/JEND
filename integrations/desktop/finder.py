"""Build a Finder Quick Action for an explicitly chosen JEND binary. No installation."""
import argparse
from pathlib import Path
import plistlib
import uuid

def build(tool, destination):
    action_path = Path('/System/Library/Automator/Run Shell Script.action')
    info = plistlib.loads((action_path / 'Contents/Info.plist').read_bytes())
    # Pass file paths as arguments throughout. AppleScript quotes each value
    # individually for Terminal. No selected path becomes AppleScript source.
    import shlex
    command = """set -eu
test "$#" -gt 0 || exit 0
/usr/bin/osascript - TOOL "$@" <<'APPLESCRIPT'
on run argv
    set tool to item 1 of argv
    set cmd to (quoted form of tool) & " send --web --timeout 4m --"
    repeat with i from 2 to count argv
        set cmd to cmd & " " & (quoted form of (item i of argv))
    end repeat
    tell application "Terminal"
        activate
        do script cmd
    end tell
end run
APPLESCRIPT
""".replace(' TOOL ', ' '+shlex.quote(str(tool.resolve()))+' ')
    params = dict(info['AMDefaultParameters'], COMMAND_STRING=command,
                  inputMethod=1, CheckedForUserDefaultShell=True, shell='/bin/bash')
    action = dict(AMAccepts=info['AMAccepts'], AMProvides=info['AMProvides'],
                  AMActionVersion=info['CFBundleVersion'], ActionBundlePath=str(action_path),
                  ActionName=info['AMName'], ActionParameters=params,
                  BundleIdentifier=info['CFBundleIdentifier'], CFBundleVersion=info['CFBundleVersion'],
                  UUID=str(uuid.uuid4()), InputUUID=str(uuid.uuid4()), OutputUUID=str(uuid.uuid4()),
                  **{'Class Name':info['NSPrincipalClass']})
    meta = dict(workflowTypeIdentifier='com.apple.Automator.servicesMenu',
                serviceApplicationBundleID='com.apple.finder', applicationBundleID='com.apple.finder',
                serviceApplicationPath='/System/Library/CoreServices/Finder.app',
                inputTypeIdentifier='com.apple.Automator.fileSystemObject',
                serviceInputTypeIdentifier='com.apple.Automator.fileSystemObject',
                outputTypeIdentifier='com.apple.Automator.nothing',
                serviceOutputTypeIdentifier='com.apple.Automator.nothing',
                processesInput=False, serviceProcessesInput=False, useAutomaticInputType=False)
    service = dict(NSMenuItem={'default':'Send with JEND'}, NSMessage='runWorkflowAsService',
                   NSSendFileTypes=['public.item'], NSSendTypes=['NSFilenamesPboardType'],
                   NSRequiredContext={'NSApplicationIdentifier':'com.apple.finder'})
    bundle = destination / 'Send with JEND.workflow'
    bundle.mkdir(exist_ok=False)
    contents = bundle / 'Contents'
    contents.mkdir()
    (contents / 'Info.plist').write_bytes(plistlib.dumps(dict(NSServices=[service])))
    (contents / 'document.wflow').write_bytes(plistlib.dumps(dict(
        AMDocumentVersion='2', actions=[dict(action=action)], connectors={}, workflowMetaData=meta)))
    return bundle

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    if not args.binary.is_file():
        parser.error('Choose the installed jend executable')
    print(build(args.binary,args.destination))
