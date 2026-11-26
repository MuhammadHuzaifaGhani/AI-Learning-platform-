# Start database + Redis (Docker) and the backend API (works from any folder).  Usage:  .\backend.ps1
# Output is also saved to backend\backend.log
Set-Location "$PSScriptRoot\backend"
docker compose up -d postgres redis
. .\venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --port 8000 2>&1 | Tee-Object -FilePath backend.log
