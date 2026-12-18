@echo off
:: NexusGrid agent installer (Windows). Run as administrator.
:: Keep this file together with install_windows.py, launcher.py and script.py.
setlocal
echo =======================================================
echo   NexusGrid Agent Installer (Windows)
echo =======================================================
echo.

fltmc >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Right-click this file and choose "Run as administrator".
    goto :failed
)

:: The agent runs as SYSTEM, so it must use a Python that ordinary users cannot change:
:: one installed for all users. Those are the ones registered under HKLM.
set "PYTHON_EXE="
for /f "tokens=2,*" %%a in ('reg query "HKLM\SOFTWARE\Python\PythonCore" /s /v ExecutablePath 2^>nul ^| findstr /c:"ExecutablePath"') do (
    if exist "%%b" set "PYTHON_EXE=%%b"
)
if not defined PYTHON_EXE (
    echo [ERROR] Python is not installed for all users on this computer.
    echo Install Python 3.9 or newer from python.org. Choose "Customize installation"
    echo and tick "Install Python for all users". Then run this again.
    goto :failed
)

if not defined NEXUSGRID_BASE_URL set "NEXUSGRID_BASE_URL=https://nexusgrid.onrender.com"
echo Server: %NEXUSGRID_BASE_URL%
if not defined NEXUSGRID_AGENT_TOKEN set /p "NEXUSGRID_AGENT_TOKEN=Enrolment token: "

"%PYTHON_EXE%" -I "%~dp0install_windows.py" install
if errorlevel 1 goto :failed
echo.
pause
exit /b 0

:failed
echo.
pause
exit /b 1
