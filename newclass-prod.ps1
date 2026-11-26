# Create the LIVE DEMO class in the PRODUCTION database (Neon) for a student who signed up on the live site.
# No Docker needed. Usage:  .\newclass-prod.ps1 client@email.com
# It asks once for the production DATABASE_URL (Railway > API service > Variables > DATABASE_URL).
param([Parameter(Mandatory=$true)][string]$Email, [string]$Site = "https://ai-learning-platform-navy-seven.vercel.app")
Set-Location "$PSScriptRoot\backend"
. .\venv\Scripts\Activate.ps1
if (-not $env:PROD_DATABASE_URL) {
  $sec = Read-Host "Paste the production DATABASE_URL (it stays hidden)" -AsSecureString
  $env:PROD_DATABASE_URL = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
$env:DATABASE_URL = $env:PROD_DATABASE_URL
$env:CLASS_SITE_URL = $Site
python -m scripts.seed_live_classroom_test $Email
