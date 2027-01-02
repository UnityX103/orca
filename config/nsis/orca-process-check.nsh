; Replaces electron-builder's running-app check, which the installer and the uninstaller both run
; before touching a file. With our capability probe it started Windows PowerShell up to six times
; (about 1-1.5 s each) and missed exactly one leftover process (electron-builder #10454: .Count on
; one CimInstance is empty in PowerShell 5.1), so the old uninstaller then failed on busy files and
; a silent update exited with code 2. This walks the process list in-process and stops every
; process whose image is under $INSTDIR\. The terminal daemon normally runs from a relocated copy
; outside $INSTDIR, so terminals survive; never fall back to matching Orca.exe by name, which would
; also stop that copy. A daemon that could not be relocated runs from $INSTDIR and is stopped like
; any other process: it holds the files being replaced, so sparing it would fail the update.
; Deferred updates let Orca's exit watchdog fire before intervening. Only verified orphaned
; Crashpad processes can be stopped, and any other blocker defers the update before it changes files.
; Manual installs keep the existing process sweep and prompt.
!ifndef ORCA_UPDATE_EXIT_GRACE_MS
  !define ORCA_UPDATE_EXIT_GRACE_MS 22000
!endif
!ifndef ORCA_MAX_ORPHAN_CLEANUPS
  !define ORCA_MAX_ORPHAN_CLEANUPS 16
!endif
!ifndef ORCA_INSTALL_LOCK_DIR
  !define ORCA_INSTALL_LOCK_DIR "$LOCALAPPDATA\Orca"
!endif
!define ORCA_ERROR_INVALID_PARAMETER 87
!define ORCA_ERROR_NO_MORE_FILES 18

; PROCESSENTRY32W below is laid out for the 32-bit installer electron-builder builds.
!if ${NSIS_PTR_SIZE} != 4
  !error "orca-process-check.nsh assumes a 32-bit NSIS (PROCESSENTRY32W is 556 bytes)"
!endif

!include "${__FILEDIR__}\orca-orphan-crashpad.nsh"

!macro ORCA_DEFERRED_UPDATE_MODE OUT
  Push $R0
  Push $R1
  StrCpy ${OUT} ""
  !ifdef BUILD_UNINSTALLER
    ${If} ${Silent}
    ${AndIf} ${isUpdated}
      ReadEnvStr $R0 ORCA_SORCA_DEFERRED_UNINSTALL_DIRECTORY
      ${If} $R0 != ""
      ${AndIf} $R0 == "$INSTDIR"
        StrCpy ${OUT} "uninstall"
      ${EndIf}
    ${EndIf}
  !else
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--orca-deferred-update" $R1
    ${IfNot} ${Errors}
      StrCpy ${OUT} "install"
    ${EndIf}
  !endif
  ClearErrors
  Pop $R1
  Pop $R0
!macroend

!macro ORCA_BEGIN_DEFERRED_UNINSTALL OUT
  System::Call 'kernel32::SetEnvironmentVariableW(w "ORCA_SORCA_DEFERRED_UNINSTALL_DIRECTORY", w "$INSTDIR") i .${OUT}'
!macroend

!macro ORCA_WRITE_DEFERRED_UPDATE_RESULT OUTCOME
  Push $R0
  Push $R1
  Push $R2
  !insertmacro ORCA_DEFERRED_UPDATE_MODE $R2
  ; A child may be retried. Only the installer owns the final receipt.
  ${If} $R2 == "install"
    FileOpen $R1 "$EXEDIR\sorca-update-result.txt" w
    ${IfNot} ${Errors}
      FileWrite $R1 "${OUTCOME}"
      FileClose $R1
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!macro customUnInstallCheck
  ; Preserve electron-builder's manual failure behavior. Deferred installs stop before extraction.
  StrCpy $R1 0
  ${If} ${Errors}
    StrCpy $R1 1
  ${EndIf}
  !insertmacro ORCA_DEFERRED_UPDATE_MODE $R2
  ${If} $R2 == "install"
    ${If} $R1 == 1
    ${OrIf} $R0 != 0
      !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "previous-uninstall-failed"
      !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
      !ifmacrodef ORCA_SHOW_UNINSTALL_FAILED_ERROR
        !insertmacro ORCA_SHOW_UNINSTALL_FAILED_ERROR $R1 $R0
      !endif
      SetErrorLevel 2
      Quit
    ${EndIf}
    !ifmacrodef ORCA_BANNER_STAGE_INSTALL
      !insertmacro ORCA_BANNER_STAGE_INSTALL
    !endif
  ${ElseIf} $R1 == 1
    DetailPrint "Uninstall was not successful. Not able to launch uninstaller!"
    SetErrors
  ${ElseIf} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint "Uninstall was not successful. Uninstaller error code: $R0."
    !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
    SetErrorLevel 2
    Quit
  ${Else}
    !ifmacrodef ORCA_BANNER_STAGE_INSTALL
      !insertmacro ORCA_BANNER_STAGE_INSTALL
    !endif
  ${EndIf}
!macroend

; Sync %LOCALAPPDATA%\Orca\install.lock with windowsInstallLockPath() in
; src/shared/remote-runtime/serve-supervisor/serve-bundle-coordination.ts.
!macro ORCA_WRITE_INSTALL_LOCK PID_REG
  Push $R4
  Push $R5
  Push $R6
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  CreateDirectory "${ORCA_INSTALL_LOCK_DIR}"
  StrCpy $R5 "${ORCA_INSTALL_LOCK_DIR}\install.lock.${PID_REG}.tmp"
  StrCpy $R6 "${ORCA_INSTALL_LOCK_DIR}\install.lock"
  ClearErrors
  FileOpen $R4 "$R5" w
  ${IfNot} ${Errors}
    FileWrite $R4 "${PID_REG}"
    FileClose $R4
    ; MOVEFILE_REPLACE_EXISTING (1): atomically replaces any stale lock from a crashed run.
    System::Call "kernel32::MoveFileExW(w R5, w R6, i 1) i .R4"
    ${If} $R4 == 0
      Sleep 50
      System::Call "kernel32::MoveFileExW(w R5, w R6, i 1) i .R4"
      ${If} $R4 == 0
        Delete "$R5"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  Pop $R6
  Pop $R5
  Pop $R4
!macroend

!macro ORCA_REMOVE_INSTALL_LOCK
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  Delete "${ORCA_INSTALL_LOCK_DIR}\install.lock"
  ClearErrors
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

; During an update, uninstallOldVersion runs this uninstaller while the outer installer still owns
; install.lock; never overwrite or delete the outer installer's lock.
; Preserve $R9: electron-builder's ${isUpdated} overwrites $R9 with "true"/"false".
!macro ORCA_ACQUIRE_OWNED_INSTALL_LOCK PID_REG
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${IfNot} ${isUpdated}
      !insertmacro ORCA_WRITE_INSTALL_LOCK ${PID_REG}
    ${EndIf}
    Pop $R9
  !else
    !insertmacro ORCA_WRITE_INSTALL_LOCK ${PID_REG}
  !endif
!macroend

!macro ORCA_RELEASE_OWNED_INSTALL_LOCK
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${IfNot} ${isUpdated}
      !insertmacro ORCA_REMOVE_INSTALL_LOCK
    ${EndIf}
    Pop $R9
  !else
    !insertmacro ORCA_REMOVE_INSTALL_LOCK
  !endif
!macroend

; Set GRACE_REG to NOW_REG + grace when we own install.lock, or NOW_REG during uninstallOldVersion retries
; so a stuck holder does not repeat the 22 s busy-file wait across all five retries.
!macro ORCA_SET_BUSY_FILE_GRACE NOW_REG GRACE_REG
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${If} ${isUpdated}
      StrCpy ${GRACE_REG} ${NOW_REG}
    ${Else}
      IntOp ${GRACE_REG} ${NOW_REG} + ${ORCA_UPDATE_EXIT_GRACE_MS}
    ${EndIf}
    Pop $R9
  !else
    IntOp ${GRACE_REG} ${NOW_REG} + ${ORCA_UPDATE_EXIT_GRACE_MS}
  !endif
!macroend

Var orcaBusyFileDeadline
Var orcaRecheckPending
!macro customCheckAppRunning
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  ; Keep our PID in $9, not $R9: ${isUpdated} overwrites $R9 with "true"/"false".
  System::Call "kernel32::GetCurrentProcessId() i .r9"
  !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
  ; $R8 is the tick count after which processes still running are terminated.
  System::Call "kernel32::GetTickCount() i .R8"
  !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
  IntOp $R8 $R8 + ${ORCA_UPDATE_EXIT_GRACE_MS}
  !insertmacro ORCA_DEFERRED_UPDATE_MODE $5
  StrCpy $8 ${ORCA_MAX_ORPHAN_CLEANUPS}
  ${If} $5 == "uninstall"
    ; The installer already waited and swept. A process appearing now should abort this pass.
    System::Call "kernel32::GetTickCount() i .R8"
    StrCpy $8 0
  ${EndIf}
  StrCpy $0 ""
  ; $2 is the tick count of the first pass that terminated something.
  StrCpy $2 ""
  !ifmacrodef ORCA_BANNER_STAGE_WAIT
    !insertmacro ORCA_BANNER_STAGE_WAIT
  !endif
  StrCpy $orcaRecheckPending 0

  ${Do}
    ; $3 is this pass's start; $1 is how far past the grace deadline it is.
    System::Call "kernel32::GetTickCount() i .r3"
    IntOp $1 $3 - $R8
    ; $R7 counts processes still running from $INSTDIR on this pass.
    StrCpy $R7 0
    ; $6 holds one orphan candidate; $7 records blockers with no safe cleanup.
    StrCpy $6 0
    StrCpy $7 0
    System::Call "kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .R0"
    ; PROCESSENTRY32W: nine 4-byte fields, then WCHAR szExeFile[260].
    System::Alloc 556
    Pop $R1
    ${If} $R1 = 0
      ; Out of memory: count nothing rather than read through a null buffer.
      ${If} $R0 <> -1
        System::Call "kernel32::CloseHandle(p R0)"
      ${EndIf}
      StrCpy $R0 -1
    ${EndIf}
    ${If} $R0 <> -1
      System::Call "*$R1(i 556)"
      StrCpy $4 0
      System::Call "kernel32::Process32FirstW(p R0, p R1) i .R2"
      ${DoWhile} $R2 != 0
        System::Call "*$R1(i, i, i .R3)"
        ; Skip this process: an uninstaller run in place lives in $INSTDIR.
        ${If} $R3 != $9
          ; PROCESS_QUERY_LIMITED_INFORMATION; fails for a process this installer may not open.
          System::Call "kernel32::OpenProcess(i 0x1000, i 0, i R3) p .R4 ?e"
          Pop $4
          StrCpy $R6 0
          ${If} $R4 != 0
            StrCpy $4 0
            System::Call "kernel32::QueryFullProcessImageNameW(p R4, i 0, w .R5, *i ${NSIS_MAX_STRLEN}) i .R6"
            ${If} $R6 != 0
              ; StrCmp is case-insensitive; the separator keeps a sibling like "Orca-old" out.
              StrLen $4 "$INSTDIR\"
              StrCpy $R6 $R5 $4
              ${If} $R6 == "$INSTDIR\"
                IntOp $R7 $R7 + 1
                ${If} $5 != ""
                  ${If} $1 >= 0
                  ${AndIf} $0 != ""
                    StrCpy $4 0
                    ${If} $R5 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
                      !insertmacro ORCA_OPEN_ORPHAN_CRASHPAD R3 R4 $R6
                      StrCpy $4 $R6
                    ${EndIf}
                    ${If} $4 == 0
                      StrCpy $7 1
                    ${ElseIf} $6 == 0
                      StrCpy $6 $4
                    ${Else}
                      System::Call "kernel32::CloseHandle(p r4)"
                    ${EndIf}
                  ${EndIf}
                ${ElseIf} $1 >= 0
                ${AndIf} $0 != ""
                  ${If} $2 == ""
                    StrCpy $2 $3
                  ${EndIf}
                  System::Call "kernel32::OpenProcess(i 1, i 0, i R3) p .r4"
                  ${If} $4 != 0
                    System::Call "kernelbase::CompareObjectHandles(p R4, p r4) i .R6"
                    ${If} $R6 != 0
                      System::Call "kernel32::TerminateProcess(p r4, i 1)"
                    ${EndIf}
                    System::Call "kernel32::CloseHandle(p r4)"
                  ${EndIf}
                ${EndIf}
              ${EndIf}
              StrCpy $R6 1
            ${EndIf}
            System::Call "kernel32::CloseHandle(p R4)"
          ${EndIf}
          ${If} $5 != ""
          ${AndIf} $R6 == 0
          ${AndIf} $4 != ${ORCA_ERROR_INVALID_PARAMETER}
            ; An unreadable Orca image might be this installation. Leave it alone and defer.
            System::Call '*$R1(i, i, i, i, i, i, i, i, i, &w260 .R5)'
            ${If} $R5 == "${APP_EXECUTABLE_FILENAME}"
              IntOp $R7 $R7 + 1
              StrCpy $7 1
            ${EndIf}
          ${EndIf}
        ${EndIf}
        System::Call "kernel32::Process32NextW(p R0, p R1) i .R2 ?e"
        Pop $4
      ${Loop}
      System::Call "kernel32::CloseHandle(p R0)"
      ${If} $5 != ""
      ${AndIf} $4 != ${ORCA_ERROR_NO_MORE_FILES}
        ${If} $6 != 0
          System::Call "kernel32::CloseHandle(p r6)"
        ${EndIf}
        StrCpy $R0 -1
      ${EndIf}
    ${EndIf}
    ${If} $R1 <> 0
      System::Free $R1
    ${EndIf}

    ; Only a scan that ran and found nothing ends the check; a failed snapshot is retried.
    ${If} $R7 == 0
    ${AndIf} $R0 <> -1
      IntOp $4 $3 - $orcaBusyFileDeadline
      ${If} $4 < 0
        StrCpy $R5 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ; FILE_WRITE_DATA | DELETE (0x10002), no sharing (0), OPEN_EXISTING (3): fails with
        ; ERROR_SHARING_VIOLATION (32) or ERROR_LOCK_VIOLATION (33) while any process executes Orca.exe.
        System::Call "kernel32::CreateFileW(w R5, i 0x10002, i 0, p 0, i 3, i 0x80, p 0) p .R4 ?e"
        Pop $R6
        ${If} $R4 <> -1
          System::Call "kernel32::CloseHandle(p R4)"
          ${ExitDo}
        ${ElseIf} $R6 != 32
        ${AndIf} $R6 != 33
          ${ExitDo}
        ${EndIf}
      ${Else}
        ${ExitDo}
      ${EndIf}
    ${EndIf}

    ${If} $5 != ""
    ${AndIf} $1 >= 0
    ${AndIf} $0 != ""
    ${AndIf} $R0 <> -1
      ${If} $7 == 0
      ${AndIf} $6 != 0
        ${If} $8 == 0
          StrCpy $7 1
        ${Else}
          IntOp $8 $8 - 1
          ; Re-scan after the orphan exits; a real instance always takes precedence.
          System::Call "kernel32::TerminateProcess(p r6, i 0)"
          System::Call "kernel32::WaitForSingleObject(p r6, i 2000) i .r4"
          ${If} $4 != 0
            StrCpy $7 1
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${If} $6 != 0
        System::Call "kernel32::CloseHandle(p r6)"
      ${EndIf}
      ${If} $7 != 0
        ${IfNot} ${Silent}
          ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
            !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "another-instance-running"
            !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
            SetErrorLevel 2
            Quit
          ${EndIf}
          System::Call "kernel32::GetTickCount() i .R8"
          !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
          !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
          IntOp $R8 $R8 + 2000
          StrCpy $0 ""
          StrCpy $8 ${ORCA_MAX_ORPHAN_CLEANUPS}
        ${Else}
          !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "another-instance-running"
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          SetErrorLevel 2
          Quit
        ${EndIf}
      ${EndIf}
    ${ElseIf} $0 == ""
      StrCpy $0 "running"
      ${If} $5 == ""
      ${AndIfNot} ${isUpdated}
        ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        ; Refresh lock mtime and busy-file grace in case the prompt sat open past the hold cap.
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
      ${EndIf}
      DetailPrint "$(appClosing)"
    ${ElseIf} $2 != ""
      ; Check how long the process list has stayed busy since the first close attempt.
      IntOp $4 $3 - $2
      ${If} $4 >= 2000
!ifndef BUILD_UNINSTALLER
        ; This pass counted processes before asking them to exit. Recheck once before prompting.
        ${If} $orcaRecheckPending == 0
        ${AndIf} $R7 != 0
          StrCpy $orcaRecheckPending 1
          Sleep 100
          ${Continue}
        ${EndIf}
!endif
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
        StrCpy $2 ""
        StrCpy $orcaRecheckPending 0
      ${EndIf}
    ${ElseIf} $R0 = -1
    ${AndIf} $1 >= 2000
      ; The process list cannot be read at all.
      ${If} $5 != ""
        ${IfNot} ${Silent}
          ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
            !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "process-list-unavailable"
            !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
            SetErrorLevel 2
            Quit
          ${EndIf}
          System::Call "kernel32::GetTickCount() i .R8"
          !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
          !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
        ${Else}
          !insertmacro ORCA_WRITE_DEFERRED_UPDATE_RESULT "process-list-unavailable"
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          SetErrorLevel 2
          Quit
        ${EndIf}
      ${Else}
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $9
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $orcaBusyFileDeadline
      ${EndIf}
    ${EndIf}

    Sleep 100
  ${Loop}
  !ifmacrodef ORCA_BANNER_STAGE_UNINSTALL
    !insertmacro ORCA_BANNER_STAGE_UNINSTALL
  !endif
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!ifndef BUILD_UNINSTALLER
  ; Redefines electron-builder's uninstallOldVersion macro, which is inserted next. NSIS allows that from
  ; inside a macro only if the other one was defined later, as here.
  !include "${ORCA_OLD_VERSION_REMOVAL}"
!endif
!macroend
