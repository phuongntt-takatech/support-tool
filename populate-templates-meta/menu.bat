@echo off
rem Double-click de mo menu cua tool metadata template.
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Chua cai Node.js. Cai ban 22 tro len tai https://nodejs.org roi mo lai menu.bat.
  pause
  exit /b 1
)
node -e "process.exit(parseInt(process.versions.node) < 22 ? 1 : 0)"
if errorlevel 1 (
  echo Node.js tren may qua cu. Cai ban 22 tro len tai https://nodejs.org roi mo lai menu.bat.
  pause
  exit /b 1
)
if not exist "node_modules\firebase-admin\package.json" (
  echo Lan dau chay: dang cai thu vien, cho mot chut...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Cai thu vien that bai. Doc thong bao loi o tren.
    pause
    exit /b 1
  )
)
node populate.js menu
if errorlevel 1 (
  echo.
  echo Tool da dung bat thuong. Doc thong bao loi o tren, roi nhan phim bat ky de dong cua so.
  pause >nul
)
