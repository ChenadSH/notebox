@echo off
REM ============================================================
REM  NoteBox 一键安装脚本（Windows CMD / PowerShell 均可）
REM  用法： install.bat
REM ============================================================
setlocal enabledelayedexpansion
chcp 65001 >nul

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

echo [notebox] 检查依赖...
where docker >nul 2>nul
if errorlevel 1 (
  echo [notebox] 失败：未找到 docker，请先安装 Docker Desktop
  exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo [notebox] 失败：Docker 引擎未运行，请先启动 Docker Desktop
  exit /b 1
)
docker compose version >nul 2>nul
if errorlevel 1 (
  echo [notebox] 失败：未找到 docker compose
  exit /b 1
)
echo [notebox] docker 就绪

if not exist "%REPO_ROOT%\.env" (
  echo [notebox] 生成 .env 配置...
  if exist "%REPO_ROOT%\.env.example" (
    copy /y "%REPO_ROOT%\.env.example" "%REPO_ROOT%\.env" >nul
  ) else (
    (
      echo NOTEBOX_PORT=8787
      echo NOTEBOX_TOKEN_TTL=2592000
      echo NOTEBOX_CORS_ORIGINS=*
      echo NOTEBOX_SECRET=
      echo NOTEBOX_ADMIN_TOKEN=
    ) > "%REPO_ROOT%\.env"
  )
  echo [notebox] .env 已生成，请按需修改端口与密钥
) else (
  echo [notebox] 已存在 .env，保留原配置
)

if not exist "%REPO_ROOT%\data" mkdir "%REPO_ROOT%\data"

echo [notebox] 构建镜像（首次可能需要几分钟）...
docker compose build
if errorlevel 1 (
  echo [notebox] 失败：镜像构建失败
  exit /b 1
)

echo [notebox] 启动服务...
docker compose up -d --remove-orphans
if errorlevel 1 (
  echo [notebox] 失败：启动失败
  exit /b 1
)

set "PORT=8787"
for /f "tokens=1,* delims==" %%A in ('findstr /b "NOTEBOX_PORT=" "%REPO_ROOT%\.env"') do set "PORT=%%B"

echo [notebox] 等待服务就绪...
set "READY=0"
for /l %%I in (1,1,60) do (
  curl -fsS "http://127.0.0.1:!PORT!/api/health" >nul 2>nul
  if not errorlevel 1 (
    set "READY=1"
    goto :done
  )
  timeout /t 2 /nobreak >nul
)

:done
if "!READY!"=="0" (
  echo [notebox] 失败：服务未就绪，最近日志：
  docker compose logs --tail 40 notebox
  exit /b 1
)

echo.
echo ==================================================
echo   NoteBox 安装完成
echo ==================================================
echo   本机访问：http://127.0.0.1:!PORT!
echo   接口文档：http://127.0.0.1:!PORT!/api/docs
echo   扩展目录：%REPO_ROOT%\extension
echo.
echo   1) 打开 chrome://extensions，开启「开发者模式」
echo   2) 「加载已解压的扩展程序」选择 %REPO_ROOT%\extension
echo   3) 扩展设置中填入 http://127.0.0.1:!PORT! 并注册账号
echo.
echo   更新版本： update.bat
echo.
endlocal
