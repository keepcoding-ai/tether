# Run by the installer's .onInit. An update first runs the old uninstaller, which deletes the whole folder it was installed in:
# stop before that when the folder is the tether's home, or holds it. A folder inside the home deletes only itself.
# The test in test/unit/ext.tether-update.test.ts runs these lines: an instruction it does not know fails there.

!macro stopIfHoldsHome FOLDER
  ${If} "${FOLDER}" != ""
    StrCpy $R1 "${FOLDER}"
    StrCpy $R2 $R1 "" -1
    ${If} $R2 == "\"
      StrCpy $R1 $R1 -1
    ${EndIf}
    StrCpy $R1 "$R1\"
    StrLen $R2 $R1
    StrCpy $R2 "$R0\" $R2
    ${If} $R2 == $R1 # ignores case
      MessageBox MB_OK|MB_ICONSTOP "O Tether está instalado dentro da pasta em que guarda os seus dados:$\r$\n${FOLDER}$\r$\n$\r$\nAtualizar agora apagaria suas conversas, mesas e extensões. Nada foi alterado.$\r$\n$\r$\nNão desinstale o Tether: isso também apagaria tudo. Feche-o, copie a pasta $R0 para outro lugar e peça ajuda a quem mantém o Tether." /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

# A tether that runs from its source code keeps its tetherd in the same home, and the installed one would put its own in that
# one's place, under the agents it holds. The home's tetherd.pid says which process it is, and the command line of that process
# whether it is of a package (app.asar.unpacked). Not found, or not possible to ask: the install goes on.
!macro stopIfRunsFromSource
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop'; try { $$h=([string]$$env:TETHER_HOME).Trim(); if (!$$h) { $$h=Join-Path $$env:LOCALAPPDATA 'tether' }; $$id=[int](Get-Content -LiteralPath (Join-Path $$h 'tetherd.pid') -TotalCount 1); $$c=[string](Get-CimInstance Win32_Process -Filter ('ProcessId='+$$id)).CommandLine; if ($$c -match '[\\/]src[\\/]daemon[\\/]main\.ts' -and $$c -notmatch '[\\/]app\.asar\.unpacked[\\/]') { exit 3 } } catch { }; exit 0"`
  Pop $R1
  ${If} $R1 == "3"
    MessageBox MB_OK|MB_ICONSTOP "Esta máquina já tem um Tether rodando a partir do código-fonte, com os mesmos dados. O instalado tomaria o lugar dele e mexeria nos agentes que estão abertos. Nada foi alterado.$\r$\n$\r$\nPara instalar assim mesmo, encerre aquele Tether em Arquivo, Sair e encerrar tudo, e abra este instalador de novo." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
!macroend

!macro customInit
  # The home, as defaultTetherHome of src/core/paths.ts has it. $LOCALAPPDATA is another folder in an install for all users.
  ReadEnvStr $R0 LOCALAPPDATA
  ${If} $R0 == ""
    StrCpy $R0 "$PROFILE\AppData\Local"
  ${EndIf}
  StrCpy $R0 "$R0\tether"
  !insertmacro stopIfHoldsHome $perUserInstallationFolder
  !insertmacro stopIfHoldsHome $perMachineInstallationFolder
  !insertmacro stopIfHoldsHome $INSTDIR
  !insertmacro stopIfRunsFromSource
!macroend
