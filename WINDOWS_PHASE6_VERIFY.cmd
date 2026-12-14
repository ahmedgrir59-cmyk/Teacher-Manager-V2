@echo off
setlocal
cd /d "%~dp0"
echo === Teacher Manager V2 Phase 6 Windows Host Acceptance ===
where node >nul 2>nul || (echo ERROR: Node.js is not installed or not in PATH.& exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm is not installed or not in PATH.& exit /b 1)
where python >nul 2>nul || (echo ERROR: Python command ^"python^" is required for SQLite smoke helpers.& exit /b 1)
node tools\windows-phase6-verify.mjs
set EXITCODE=%ERRORLEVEL%
echo.
if %EXITCODE%==0 (echo PHASE 6 HOST ACCEPTANCE PASSED) else (echo PHASE 6 HOST ACCEPTANCE BLOCKED - inspect the newest evidence\windows-phase6-* folder)
exit /b %EXITCODE%
