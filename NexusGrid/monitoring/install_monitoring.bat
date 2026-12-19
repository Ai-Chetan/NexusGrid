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
:: Registry keys sort as text ("3.13" before "3.8"), so the last one listed is not the newest.
:: Ask each registered Python for its version and keep the highest one.
set "BEST=0"
for /f "tokens=2,*" %%a in ('reg query "HKLM\SOFTWARE\Python\PythonCore" /s /v ExecutablePath 2^>nul ^| findstr /c:"ExecutablePath"') do (
    if exist "%%b" call :consider "%%b"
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

:consider
:: %1 = path to python.exe. Rank = major*1000 + minor (3.13 -> 3013).
set "RANK="
for /f %%v in ('call "%~1" -I -c "import sys; print(sys.version_info[0]*1000+sys.version_info[1])" 2^>nul') do set "RANK=%%v"
if not defined RANK exit /b 0
if %RANK% GTR %BEST% (
    set "BEST=%RANK%"
    set "PYTHON_EXE=%~1"
)
exit /b 0
