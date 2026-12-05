Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Orca Windows update process probe"
OutFile "${ORCA_PROBE_EXE}"

!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define APP_EXECUTABLE_FILENAME "Orca.exe"
!define ORCA_UPDATE_EXIT_GRACE_MS 500
!define isUpdated '"" == ""'
LangString appRunning 1033 "App running"
LangString appClosing 1033 "Waiting for app"
LangString appCannotBeClosed 1033 "App could not be closed"
!include "${ORCA_PROBE_PROCESS_CHECK}"

Section
  ReadEnvStr $INSTDIR ORCA_SORCA_EXPECTED_INSTALL_DIRECTORY
  ${If} $INSTDIR == ""
    SetErrorLevel 3
    Quit
  ${EndIf}
  !insertmacro customCheckAppRunning
  !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "installed"
SectionEnd
