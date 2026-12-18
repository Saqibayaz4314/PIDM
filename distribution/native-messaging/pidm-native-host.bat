@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
if exist "%SCRIPT_DIR%..\..\..\PIDM.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%SCRIPT_DIR%..\..\..\PIDM.exe" "%SCRIPT_DIR%..\..\app.asar\src\native-host.cjs" %*
) else if exist "%SCRIPT_DIR%..\..\PIDM.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%SCRIPT_DIR%..\..\PIDM.exe" "%SCRIPT_DIR%..\..\src\native-host.cjs" %*
) else if exist "%SCRIPT_DIR%PIDM.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%SCRIPT_DIR%PIDM.exe" "%SCRIPT_DIR%src\native-host.cjs" %*
) else (
  node "%SCRIPT_DIR%..\..\src\native-host.cjs" %*
)
