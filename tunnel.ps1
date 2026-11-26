# Open a free public https link to this laptop's website (Cloudflare quick tunnel, no account needed).
# Usage:  .\tunnel.ps1   -> copy the https://....trycloudflare.com link it prints and send it to the client.
# Keep this window open during the demo. The link changes every time you start it.
if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  Write-Host "Installing cloudflared (one time)..."
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
}
cloudflared tunnel --url http://localhost:3000
