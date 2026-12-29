# Build a shortcut in the requested folder. No registry or PATH changes.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Binary,
    [Parameter(Mandatory)] [string] $Destination
)
$ErrorActionPreference = 'Stop'
$tool = Get-Item -LiteralPath $Binary
if ($tool.PSIsContainer -or $tool.Extension -ine '.exe') { throw 'Select the JEND executable.' }
$directory = Get-Item -LiteralPath $Destination
if (-not $directory.PSIsContainer) { throw 'Choose a directory.' }
$output = Join-Path $directory.FullName 'Send with JEND.lnk'
if (Test-Path -LiteralPath $output) { throw 'Shortcut already exists.' }
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($output)
$shortcut.TargetPath = $tool.FullName
$shortcut.WorkingDirectory = $tool.DirectoryName
$shortcut.Arguments = 'send --web --timeout 4m --'
$shortcut.Description = 'Open a JEND browser transfer for the selected items'
$shortcut.Save()
Write-Output $output
