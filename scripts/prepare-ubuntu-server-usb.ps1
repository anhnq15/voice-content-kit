[CmdletBinding(SupportsShouldProcess)]
param([string]$Destination = (Join-Path $HOME 'ubuntu-server-install'))

$ErrorActionPreference = 'Stop'
$isoName = 'ubuntu-26.04.1-live-server-amd64.iso'
$isoUrl = "https://releases.ubuntu.com/26.04.1/$isoName"
$isoSha256 = 'cc8a95cde20f6ced61a322420de00f10cc3c90ced545daa46cb9c1a117f1d927'
$rufusName = 'rufus-4.16p.exe'
$rufusUrl = "https://github.com/pbatard/rufus/releases/download/v4.16/$rufusName"

if (!$PSCmdlet.ShouldProcess($Destination, 'Download and verify Ubuntu Server ISO and Rufus')) { return }

New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$iso = Join-Path $Destination $isoName
$rufus = Join-Path $Destination $rufusName
$curl = (Get-Command curl.exe -CommandType Application).Source

function Receive-File([string]$Url, [string]$Path, [switch]$Resume) {
    $arguments = @('--fail', '--location', '--connect-timeout', '30', '--max-time', '3600', '--retry', '2')
    if ($Resume -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $arguments += @('--continue-at', '-')
    }
    Write-Output "Downloading $Url"
    & $curl @arguments --output $Path $Url
    if ($LASTEXITCODE -ne 0) { throw "Download failed with curl exit code $LASTEXITCODE. Run this script again to retry." }
}

function Confirm-Rufus([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Akeo Consulting') {
        throw "Rufus signature validation failed for $Path ($($signature.Status))."
    }
}

if (!(Test-Path -LiteralPath $rufus -PathType Leaf)) {
    $partialRufus = Join-Path $Destination 'rufus-download.exe'
    Receive-File $rufusUrl $partialRufus
    Confirm-Rufus $partialRufus
    Move-Item -LiteralPath $partialRufus -Destination $rufus
} else {
    Confirm-Rufus $rufus
}
Write-Output "Rufus Authenticode signature verified: $rufus"

if (!(Test-Path -LiteralPath $iso -PathType Leaf)) {
    $partialIso = "$iso.part"
    Receive-File $isoUrl $partialIso -Resume
    if ((Get-FileHash -LiteralPath $partialIso -Algorithm SHA256).Hash -ne $isoSha256) {
        throw "ISO SHA-256 mismatch. Move $partialIso out of this directory before downloading it again."
    }
    Move-Item -LiteralPath $partialIso -Destination $iso
} elseif ((Get-FileHash -LiteralPath $iso -Algorithm SHA256).Hash -ne $isoSha256) {
    throw "ISO SHA-256 mismatch. Move $iso out of this directory before downloading it again."
}
Write-Output "Ubuntu Server ISO SHA-256 verified: $iso"
Write-Output 'Open Rufus, select the intended USB and the ISO, then review the selected device before clicking START.'
