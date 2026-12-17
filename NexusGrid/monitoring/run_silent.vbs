' Starts the NexusGrid agent with no visible window and waits for it.
' script.py loops by itself, reads the server address and token from
' nexusgrid_config.bat, and exits at once if another copy is already running.
On Error Resume Next
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
pyScript = scriptDir & "\script.py"
pyExe = "python.exe"
pywExe = "pythonw.exe"

configBat = scriptDir & "\nexusgrid_config.bat"
If fso.FileExists(configBat) Then
    Set f = fso.OpenTextFile(configBat, 1)
    Do While Not f.AtEndOfStream
        line = Replace(Trim(f.ReadLine()), Chr(34), "")
        eq = InStr(line, "=")
        If LCase(Left(line, 4)) = "set " And eq > 5 Then
            key = LCase(Trim(Mid(line, 5, eq - 5)))
            val = Trim(Mid(line, eq + 1))
            If key = "python_exe" And Len(val) > 0 Then pyExe = val
            If key = "pythonw_exe" And Len(val) > 0 Then pywExe = val
        End If
    Loop
    f.Close
End If

Err.Clear
WshShell.Run """" & pywExe & """ """ & pyScript & """", 0, True
If Err.Number <> 0 Then
    Err.Clear
    WshShell.Run """" & pyExe & """ """ & pyScript & """", 0, True
End If
