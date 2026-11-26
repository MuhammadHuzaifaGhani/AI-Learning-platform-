# Create a live test class for a student and open it in the browser (works from any folder).
# Usage:  .\newclass.ps1 [student-email]
param([string]$Email = "muhammadhuzaifaghani101@gmail.com")
Set-Location "$PSScriptRoot\backend"
. .\venv\Scripts\Activate.ps1
$out = python -m scripts.seed_live_classroom_test $Email 2>&1 | ForEach-Object { "$_" }
$out | Where-Object { $_ -notmatch "sqlalchemy" } | Write-Host
$line = $out | Where-Object { $_ -match "Open\s*:\s*(http\S+)" } | Select-Object -Last 1
if ($line -match "(http\S+)") { Write-Host "Opening the new class in your browser..."; Start-Process $Matches[1] }
