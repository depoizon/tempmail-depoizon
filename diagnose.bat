@echo off
cd /d "%~dp0"
echo Checking local setup...
echo.
node check-setup.js
echo.
echo Checking backend endpoints...
powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach ($u in @('http://127.0.0.1:3000/api/status','http://127.0.0.1:3001/api/status')) { try { $r = Invoke-RestMethod -Uri $u -TimeoutSec 3; Write-Output ($u + ' OK ' + ($r | ConvertTo-Json -Compress)) } catch { Write-Output ($u + ' FAIL ' + $_.Exception.Message) } }"
echo.
pause
