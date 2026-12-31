# CarbonHelm launcher (PowerShell core)
#
# Why this exists instead of doing everything in the .bat:
#   The folder path contains Chinese characters. If we hand Edge a raw
#   "file:///E:/<chinese-folder>/..." URL, Edge fails to parse it and
#   falls back to the new-tab page -- the --app flag gets dropped and the
#   user just sees their browser home page. (Verified: same command with a
#   percent-encoded URL opens the app window with the right title.)
#
#   [System.Uri]::new(path).AbsoluteUri does the percent-encoding for us,
#   correctly, including non-ASCII characters.
#
# This file is pure ASCII on purpose: PowerShell 5.1 reads .ps1 files with
# the system ANSI code page unless there is a BOM, so any non-ASCII text
# here would risk becoming mojibake.

$ErrorActionPreference = 'Stop'

function Write-Fail([string]$msg) {
    # Write to stderr and exit non-zero so the .bat can fall back.
    [Console]::Error.WriteLine($msg)
    exit 1
}

try {
    $here = Split-Path -Parent $MyInvocation.MyCommand.Path
    $index = Join-Path $here 'index.html'

    if (-not (Test-Path -LiteralPath $index)) {
        Write-Fail "index.html not found next to this script."
    }

    # Percent-encode the whole path. This is the fix for the Chinese path.
    $uri = [System.Uri]::new($index)
    $url = $uri.AbsoluteUri

    # --app         chromeless window, looks like a desktop app
    # --no-first-run / --no-default-browser-check
    #               suppress dialogs that would block a fresh machine
    $args = @(
        "--app=$url",
        '--window-size=1600,1020',
        '--no-first-run',
        '--no-default-browser-check'
    )

    $browsers = @(
        'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Google\Chrome\Application\chrome.exe',
        'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
    )

    foreach ($b in $browsers) {
        if (Test-Path -LiteralPath $b) {
            Start-Process -FilePath $b -ArgumentList $args | Out-Null
            exit 0
        }
    }

    # No Chromium-family browser found: let the OS pick.
    Start-Process -FilePath $index | Out-Null
    exit 0
}
catch {
    Write-Fail $_.Exception.Message
}
