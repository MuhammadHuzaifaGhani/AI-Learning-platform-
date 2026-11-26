# Start the website for a LIVE DEMO through a public link (use instead of frontend.ps1).
# The browser calls the backend through the website itself (/api/v1), so ONE public link is enough.
# Usage:  .\share.ps1     (then run .\tunnel.ps1 in another terminal)
Set-Location "$PSScriptRoot\frontend"
$env:NEXT_PUBLIC_API_URL = "/api/v1"
$env:BACKEND_ORIGIN = "http://localhost:8000"
npm run dev
