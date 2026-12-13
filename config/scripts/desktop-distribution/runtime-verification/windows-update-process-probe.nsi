Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Orca Windows update process probe"
OutFile "${ORCA_PROBE_EXE}"

!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define APP_EXECUTABLE_FILENAME "Orca.exe"
!define ORCA_UPDATE_EXIT_GRACE_MS 500
!define ORCA_MAX_ORPHAN_CLEANUPS 2
!define isUpdated '"" == ""'
LangString appRunning 1033 "App running"
LangString appClosing 1033 "Waiting for app"
LangString appCannotBeClosed 1033 "App could not be closed"
!ifndef BUILD_UNINSTALLER
  LangString uninstallFailed 1033 "Uninstall failed"
!endif
!include "${ORCA_PROBE_PROCESS_CHECK}"
Var installMode

Section
  StrCpy $installMode "CurrentUser"
  ReadEnvStr $INSTDIR ORCA_SORCA_EXPECTED_INSTALL_DIRECTORY
  ${If} $INSTDIR == ""
    SetErrorLevel 3
    Quit
  ${EndIf}
  !insertmacro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ReadEnvStr $1 ORCA_PROBE_READY_FILE
    ${If} $1 != ""
      !insertmacro ORCA_BEGIN_DEFERRED_UNINSTALL R3
      ${If} $R3 == 0
        SetErrorLevel 3
        Quit
      ${EndIf}
      Exec '"$INSTDIR\Orca.exe" --desktop'
      StrCpy $0 50
      ${Do}
        ${If} ${FileExists} "$1"
          ${ExitDo}
        ${EndIf}
        Sleep 100
        IntOp $0 $0 - 1
      ${LoopWhile} $0 > 0
      ${If} $0 == 0
        SetErrorLevel 3
        Quit
      ${EndIf}
      ReadEnvStr $0 ORCA_PROBE_UNINSTALLER
      ClearErrors
      ExecWait '"$0" /S /KEEP_APP_DATA /currentuser --updated _?=$INSTDIR' $R0
      !insertmacro customUnInstallCheck
    ${EndIf}
    !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "installed"
    !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
  !endif
SectionEnd
