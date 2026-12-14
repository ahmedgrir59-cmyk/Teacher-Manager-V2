@echo off
setlocal
cd /d "%~dp0"
echo ============================================================
echo Teacher Manager V2 - Phase 1 Foundation Host Acceptance
echo ============================================================
where node >nul 2>nul || (echo ERROR: Node.js is not installed or not on PATH.& exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm is not installed or not on PATH.& exit /b 1)
where cargo >nul 2>nul || (echo ERROR: Rust cargo is required for Phase 1 acceptance but was not found.& echo Install the Rust toolchain, then rerun this same command.& exit /b 1)
node -v
npm -v
cargo --version
node tools\windows-phase1-verify.mjs
exit /b %errorlevel%
