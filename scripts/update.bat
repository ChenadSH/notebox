@echo off
REM ============================================================
REM  NoteBox 一键更新脚本（Windows CMD / PowerShell 均可）
REM  流程：备份数据 -> 拉取代码 -> 重建镜像 -> 重启 -> 健康检查
REM ============================================================
setlocal enabledelayedexpansion
chcp 65001 >nul

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

where docker >nul 2>nul
if errorlevel 1 (
  echo [notebox] 失败：未找到 docker
  exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo [notebox] 失败：Docker 引擎未运行，请先启动 Docker Desktop
  exit /b 1
)

set "PORT=8787"
if exist "%REPO_ROOT%\.env" (
  for /f "tokens=1,* delims==" %%A in ('findstr /b "NOTEBOX_PORT=" "%REPO_ROOT%\.env"') do set "PORT=%%B"
)

REM ---------- 1. 备份 ----------
set "STAMP=%DATE:~-4%%DATE:~3,2%%DATE:~6,2%-%TIME:~0,2%%TIME:~3,2%"
set "STAMP=%STAMP: =0%"
set "STAMP=%STAMP::=0%"
if not exist "%REPO_ROOT%\backups" mkdir "%REPO_ROOT%\backups"
if exist "%REPO_ROOT%\data" (
  echo [notebox] 备份数据库...
  tar -czf "%REPO_ROOT%\backups\data-%STAMP%.tar.gz" -C "%REPO_ROOT%" data
  echo [notebox] 备份完成：backups\data-%STAMP%.tar.gz
)

REM ---------- 2. 拉取代码 ----------
if exist "%REPO_ROOT%\.git" (
  echo [notebox] 拉取最新代码...
  git fetch --all --tags --prune
  git pull --ff-only
  if errorlevel 1 echo [notebox] 警告：无法快进合并，保留当前代码继续
) else (
  echo [notebox] 当前目录不是 git 仓库，跳过代码拉取
)

REM ---------- 3. 重建重启 ----------
echo [notebox] 重建镜像并重启...
docker compose build
if errorlevel 1 (
  echo [notebox] 失败：镜像构建失败
  exit /b 1
)
docker compose up -d --remove-orphans
if errorlevel 1 (
  echo [notebox] 失败：启动失败
  exit /b 1
)

REM ---------- 4. 健康检查 ----------
echo [notebox] 等待服务就绪...
set "READY=0"
for /l %%I in (1,1,60) do (
  powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 'http://127.0.0.1:!PORT!/api/health').StatusCode -eq 200; exit 0 } catch { exit 1 }" >nul 2>nul
  if not errorlevel 1 (
    set "READY=1"
    goto :done
  )
  timeout /t 2 /nobreak >nul
)

:done
if "!READY!"=="0" (
  echo [notebox] 失败：新版本未就绪，最近日志：
  docker compose logs --tail 40 notebox
  exit /b 1
)

echo.
echo [notebox] 更新完成，服务运行正常
echo   服务地址：http://127.0.0.1:!PORT!
echo   查看日志：docker compose logs -f notebox
echo.
endlocal
