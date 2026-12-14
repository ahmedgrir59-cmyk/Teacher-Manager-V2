@echo off
setlocal
cd /d %~dp0\..
call npm install || exit /b 1
call npm run db:generate:all || exit /b 1
call npm run typecheck || exit /b 1
call npm test || exit /b 1
call npm run audit:release || exit /b 1
cargo test --manifest-path native\security-core\Cargo.toml || exit /b 1
cargo build --release --manifest-path native\security-core\Cargo.toml || exit /b 1
call npm run build || exit /b 1
node release\validate-trust-config.mjs release\trust-config.json || exit /b 1
call npx electron-builder --config release\electron-builder.yml --win nsis --x64 || exit /b 1
exit /b 0
