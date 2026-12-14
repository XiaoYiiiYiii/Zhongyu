@echo off
chcp 65001 >nul
title 中宇物流调度系统 - 服务端模式
cd /d "%~dp0"

echo [1/3] 检查数据库服务 ...
sc query zhongyu-postgres-17 | find "RUNNING" >nul
if errorlevel 1 (
  echo       数据库未运行，尝试启动 ...
  net start zhongyu-postgres-17 >nul 2>&1
  if errorlevel 1 (
    echo       [失败] 请右键“以管理员身份运行”本脚本。
    pause & exit /b 1
  )
)
echo       数据库运行中

echo [2/3] 检查防火墙（首次需要放行 3000 端口，需管理员）...
netsh advfirewall firewall show rule name="中宇物流调度系统" >nul 2>&1
if errorlevel 1 (
  netsh advfirewall firewall add rule name="中宇物流调度系统" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
  if errorlevel 1 (
    echo       [提示] 未能自动放行端口。若手机打不开，请用管理员身份运行：
    echo              netsh advfirewall firewall add rule name="中宇物流调度系统" dir=in action=allow protocol=TCP localport=3000
  ) else (
    echo       已放行 3000 端口
  )
) else (
  echo       防火墙规则已存在
)

echo [3/3] 启动服务（保持本窗口开启）...
echo.
node scripts/start-server.mjs
pause
