# Start the AI teacher agent (works from any folder).  Usage:  .\teacher.ps1
# Stops any old teacher agent first, so only ONE teacher runs and agent.log is free.
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like "*teacher_agent*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Set-Location "$PSScriptRoot\backend"
. .\agent-venv\Scripts\Activate.ps1
python -m live_agent.teacher_agent dev 2>&1 | Tee-Object -FilePath agent.log
