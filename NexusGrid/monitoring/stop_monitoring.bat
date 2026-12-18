@echo off
:: Stops and removes the NexusGrid agent (Windows). Run as administrator.
setlocal
fltmc >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Right-click this file and choose "Run as administrator".
    pause
    exit /b 1
)
set "AGENT_PYTHON=%ProgramFiles%\NexusGrid\venv\Scripts\python.exe"
if not exist "%AGENT_PYTHON%" (
    echo The NexusGrid agent is not installed on this computer.
    pause
    exit /b 0
)
"%AGENT_PYTHON%" -I "%~dp0install_windows.py" uninstall
pause
