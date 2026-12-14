@echo off
setlocal
cd /d "%~dp0"
echo ============================================================
echo Teacher Manager V2 - Phase 1 to Phase 4 Host Acceptance
echo ============================================================
where node >nul 2>nul || (echo ERROR: Node.js is not installed or not on PATH.& exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm is not installed or not on PATH.& exit /b 1)
where python >nul 2>nul || (echo ERROR: Python is required for SQLite native gates.& exit /b 1)
where cargo >nul 2>nul || (echo ERROR: Rust cargo is required for security-core acceptance.& exit /b 1)
node -v
npm -v
python --version
cargo --version
node tools\windows-phase4-verify.mjs
exit /b %errorlevel%
