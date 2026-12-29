# Saves the Google client ID and secret from the clipboard to .dev.vars. Never shows them.
param(
    [string]$File = (Join-Path $PSScriptRoot '.dev.vars'),
    [scriptblock]$ReadCopied = { Get-Clipboard -Raw }
)
$ErrorActionPreference = 'Stop'

function Save-Copied($Label, $Name, $Pattern) {
    $saved = [regex]::Match([IO.File]::ReadAllText($File), "(?m)^$Name=([^\r\n]*)").Groups[1].Value
    if ($saved -match $Pattern) { Write-Host "The $Label is already saved." -ForegroundColor Green; return }
    while ($true) {
        Read-Host "Copy the $Label in Google Cloud, then press Enter here" | Out-Null
        $value = "$(& $ReadCopied)".Trim()
        if ($value -match $Pattern) { break }
        Write-Host "That isn't the $Label. Copy it again." -ForegroundColor Yellow
    }
    $text = [IO.File]::ReadAllText($File) -replace "(?m)^$Name=[^\r\n]*", "$Name=$value"
    [IO.File]::WriteAllText($File, $text)
    Write-Host "Saved the $Label." -ForegroundColor Green
}

Save-Copied 'Client ID' 'GOOGLE_CLIENT_ID' '^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$'
Save-Copied 'Client secret' 'GOOGLE_CLIENT_SECRET' '^GOCSPX-[\w-]{20,}$'
Set-Clipboard -Value ' '
Write-Host 'Both are saved. Go back to Claude and write: done' -ForegroundColor Green
