@echo off
setlocal
title Cortex Overlay installer builder

rem One command for the whole build. No arguments stages and compiles;
rem "stage" stops after staging, "clean" starts from an empty build folder,
rem "publish <folder> [notes]" also copies the installer and writes latest.json.
if /i "%~1"=="publish" if "%~2"=="" ( echo Usage: build-installer.cmd publish ^<folder^> [notes] & exit /b 2 )

rem PowerShell 7 passes its own module path down, which hides Get-FileHash from
rem Windows PowerShell 5.1 (7 Dec: 3.1.7 was copied but latest.json was not written).
set "PSModulePath="

rem No quotes around these two: the notes carry their own.
set ARGS=%*
if /i "%~1"=="publish" set ARGS=-Publish "%~2" -Notes "%~3"
if /i "%~1"=="stage" set "ARGS=-SkipCompile"
if /i "%~1"=="clean" set "ARGS=-Clean"

rem Keep this outside any ( ) block: there %ERRORLEVEL% is read before the build runs,
rem so a failed publish exits 0.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-installer.ps1" %ARGS%
exit /b %ERRORLEVEL%
