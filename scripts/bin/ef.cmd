@echo off
rem ef [dir] - launches the fused EF Harness app. Logic lives in ef.mjs next to this file.
setlocal
set "EF_NODE=%~dp0..\harnessd\node.exe"
if exist "%EF_NODE%" (set "EF_NODE_BIN=%EF_NODE%") else (set "EF_NODE_BIN=node")
"%EF_NODE_BIN%" "%~dp0ef.mjs" %*
exit /b %ERRORLEVEL%
