@echo off
setlocal
cd /d "%~dp0"
echo ============================================================
echo Teacher Manager V2 - Windows Release Candidate Build Gate
echo ============================================================
where node >nul 2>nul || (echo ERROR: Node.js is not installed or not on PATH.& exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm is not installed or not on PATH.& exit /b 1)
where python >nul 2>nul || (echo ERROR: Python is required for SQLite/Prisma verification.& exit /b 1)
where cargo >nul 2>nul || (echo ERROR: Rust cargo is required for security-core verification.& exit /b 1)
node tools\windows-rc-build-verify.mjs
set EXITCODE=%ERRORLEVEL%
echo.
if %EXITCODE% EQU 0 (
  echo WINDOWS RC BUILD GATE PASSED
  echo NEXT: follow docs\WINDOWS_PACKAGED_ACCEPTANCE_CHECKLIST.md on a clean Windows profile.
) else (
  echo WINDOWS RC BUILD GATE BLOCKED - inspect the newest evidence\windows-rc-build-* folder.
)
exit /b %EXITCODE%
