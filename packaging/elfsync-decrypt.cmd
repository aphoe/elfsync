@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\ElfSync.exe" "%~dp0elfsync-decrypt.cjs" %*
