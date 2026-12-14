@echo off
setlocal
cd /d "%~dp0"
echo [Teacher Manager V2] Phase 1-5 Windows Host Acceptance
node tools\windows-phase5-verify.mjs
set EXITCODE=%ERRORLEVEL%
echo.
if %EXITCODE% EQU 0 (
  echo PHASE5_WINDOWS_HOST_GATES_PASSED
) else (
  echo PHASE5_WINDOWS_HOST_GATES_BLOCKED
)
exit /b %EXITCODE%
