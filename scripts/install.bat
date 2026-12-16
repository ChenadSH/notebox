@echo off
REM ============================================================
REM  NoteBox 一键安装脚本（Windows CMD / PowerShell 均可）
REM  用法： install.bat [--admin-user 名字] [--admin-password 密码]
REM ============================================================
setlocal enabledelayedexpansion
chcp 65001 >nul

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

REM ---------- 解析可选的账号密码参数 ----------
set "ADMIN_USER="
set "ADMIN_PASS="
:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--admin-user" (
  set "ADMIN_USER=%~2"
  shift
  shift
  goto parse_args
)
if /I "%~1"=="--admin-password" (
  set "ADMIN_PASS=%~2"
  shift
  shift
  goto parse_args
)
shift
goto parse_args
:args_done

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
      echo PYTHON_IMAGE=python:3.12-slim
      echo PIP_INDEX_URL=
      echo NOTEBOX_PORT=8787
      echo NOTEBOX_TOKEN_TTL=2592000
      echo NOTEBOX_CORS_ORIGINS="*"
      echo NOTEBOX_SECRET=
      echo NOTEBOX_ADMIN_TOKEN=
      echo NOTEBOX_ADMIN_USER=
      echo NOTEBOX_ADMIN_PASSWORD=
    ) > "%REPO_ROOT%\.env"
  )
  echo [notebox] .env 已生成，请按需修改端口与密钥
) else (
  echo [notebox] 已存在 .env，保留原配置
)

REM ---------- 探测 pip 源（国内服务器直连 pypi.org 常常超时）----------
findstr /b /c:"PIP_INDEX_URL=" "%REPO_ROOT%\.env" >nul 2>&1
if "!PIP_INDEX_URL!"=="" (
  echo [notebox] 探测 pip 源...
  for /f "usebackq delims=" %%i in (`powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$urls=@('https://pypi.org/simple/fastapi/','https://pypi.tuna.tsinghua.edu.cn/simple/fastapi/','https://mirrors.aliyun.com/pypi/simple/fastapi/'); $best=''; $bt=99; foreach($u in $urls){ $sw=[Diagnostics.Stopwatch]::StartNew(); try{ Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 12 ^| Out-Null; $sw.Stop(); $t=$sw.Elapsed.TotalSeconds; if($t -lt $bt){ $bt=$t; $best=$u } }catch{} }; if($best -ne '' -and $best -notlike '*pypi.org*'){ Write-Output $best }"`) do set "PIP_INDEX_URL=%%i"
  if not "!PIP_INDEX_URL!"=="" (
    echo [notebox] 检测到国内镜像更快，已选用：!PIP_INDEX_URL!
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$p='%REPO_ROOT%\.env'; $c=Get-Content $p -Raw -Encoding UTF8; if ($c -match '(?m)^PIP_INDEX_URL=.*$'){ $c = $c -replace '(?m)^PIP_INDEX_URL=.*$','PIP_INDEX_URL=!PIP_INDEX_URL!' } else { $c += \"`nPIP_INDEX_URL=!PIP_INDEX_URL!\" }; [IO.File]::WriteAllText($p,$c,(New-Object Text.UTF8Encoding $false))" >nul
  ) else (
    echo [notebox] 官方源可用，使用默认 pypi.org
  )
)

REM ---------- 写入账号密码 ----------
if not "!ADMIN_USER!"=="" (
  if "!ADMIN_PASS!"=="" (
    REM 未指定密码时生成一个随机密码
    for /f "delims=" %%p in ('powershell -NoProfile -Command "-join ('a'..'z','A'..'Z','0'..'9' | Get-Random -Count 12 | %%{'{'0}'%%'})"') do set "ADMIN_PASS=%%p"
  )
  powershell -NoProfile -Command ^
    "$p='%REPO_ROOT%\.env'; $c=Get-Content $p -Raw -Encoding UTF8; " ^
    "if ($c -match '(?m)^NOTEBOX_ADMIN_USER=.*$') { $c = $c -replace '(?m)^NOTEBOX_ADMIN_USER=.*$','NOTEBOX_ADMIN_USER=!ADMIN_USER!' } else { $c += \"`nNOTEBOX_ADMIN_USER=!ADMIN_USER!\" }; " ^
    "if ($c -match '(?m)^NOTEBOX_ADMIN_PASSWORD=.*$') { $c = $c -replace '(?m)^NOTEBOX_ADMIN_PASSWORD=.*$','NOTEBOX_ADMIN_PASSWORD=!ADMIN_PASS!' } else { $c += \"`nNOTEBOX_ADMIN_PASSWORD=!ADMIN_PASS!\" }; " ^
    "[IO.File]::WriteAllText($p, $c, (New-Object Text.UTF8Encoding $false))" >nul
  echo [notebox] 账号密码已写入 .env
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
echo   3) 扩展设置中填入 http://127.0.0.1:!PORT!
if not "!ADMIN_USER!"=="" (
  echo      然后点「登录并保存令牌」，账号：!ADMIN_USER!
  echo      密码：!ADMIN_PASS!
) else (
  echo      然后点「注册新账号」创建首个账号
)
echo.
echo   更新版本： update.bat
echo.
endlocal
