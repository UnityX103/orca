; The process structures below use the 32-bit layout, including on WOW64.
; Return a terminate handle for the same process already verified at $INSTDIR\Orca.exe.
!macro ORCA_OPEN_ORPHAN_CRASHPAD PID QUERY OUT
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  StrCpy ${OUT} 0
  ; PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE
  System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i ${PID}) p .r0'
  ${If} $0 != 0
    ${Do}
      System::Call 'kernelbase::CompareObjectHandles(p ${QUERY}, p r0) i .r1'
      ${If} $1 == 0
        ${ExitDo}
      ${EndIf}

      ; ProcessBasicInformation supplies the parent PID from the verified handle.
      System::Alloc 24
      Pop $2
      ${If} $2 == 0
        ${ExitDo}
      ${EndIf}
      System::Call 'ntdll::NtQueryInformationProcess(p r0, i 0, p r2, i 24, p 0) i .r1'
      System::Call '*$2(i, p, p, i, p, i .r3)'
      System::Free $2
      ${If} $1 != 0
      ${OrIf} $3 == 0
        ${ExitDo}
      ${EndIf}

      System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r3) p .r4 ?e'
      Pop $1
      ${If} $4 == 0
        ; ERROR_INVALID_PARAMETER indicates an absent PID. Access denied proves nothing.
        ${If} $1 != ${ORCA_ERROR_INVALID_PARAMETER}
          ${ExitDo}
        ${EndIf}
      ${Else}
        System::Call 'kernel32::WaitForSingleObject(p r4, i 0) i .r1'
        ${If} $1 != 0
          ; A newer process with the same PID cannot be the parent.
          System::Call 'kernel32::GetProcessTimes(p r4, *l .r5, *l, *l, *l) i .r1'
          System::Call 'kernel32::GetProcessTimes(p r0, *l .r6, *l, *l, *l) i .r7'
          ${If} $1 != 0
          ${AndIf} $7 != 0
            System::Call 'kernel32::CompareFileTime(*l r5, *l r6) i .r1'
          ${Else}
            StrCpy $1 0
          ${EndIf}
          ${If} $1 != 1
            System::Call 'kernel32::CloseHandle(p r4)'
            ${ExitDo}
          ${EndIf}
        ${EndIf}
        System::Call 'kernel32::CloseHandle(p r4)'
      ${EndIf}

      ; ProcessCommandLineInformation returns a local UNICODE_STRING without reading process memory.
      System::Call 'ntdll::NtQueryInformationProcess(p r0, i 60, p 0, i 0, *i .r1) i'
      ${If} $1 < 8
      ${OrIf} $1 > 65544
        ${ExitDo}
      ${EndIf}
      System::Alloc $1
      Pop $2
      ${If} $2 == 0
        ${ExitDo}
      ${EndIf}
      System::Call 'ntdll::NtQueryInformationProcess(p r0, i 60, p r2, i r1, p 0) i .r3'
      ${If} $3 == 0
        System::Call '*$2(&i2, &i2, p .r3)'
        ${If} $3 != 0
          System::Call 'shell32::CommandLineToArgvW(p r3, *i .r4) p .r5'
          ${If} $5 != 0
            ${If} $4 >= 2
              System::Call '*$5(p, w .r6)'
              ${If} $6 S== '--type=crashpad-handler'
                ; Chromium accepts multiple switch prefixes and later --type switches win.
                StrCpy $7 2
                IntOp $1 $5 + 8
                ${DoWhile} $7 < $4
                  System::Call '*$1(w .r6)'
                  StrCpy $6 $6 6
                  ${If} $6 == "--type"
                    ${ExitDo}
                  ${EndIf}
                  StrCpy $6 $6 5
                  ${If} $6 == "-type"
                  ${OrIf} $6 == "/type"
                    ${ExitDo}
                  ${EndIf}
                  IntOp $7 $7 + 1
                  IntOp $1 $1 + 4
                ${Loop}
                ${If} $7 == $4
                  StrCpy ${OUT} $0
                ${EndIf}
              ${EndIf}
            ${EndIf}
            System::Call 'kernel32::LocalFree(p r5)'
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Free $2
    ${LoopWhile} 0 = 1
    ${If} ${OUT} == 0
      System::Call 'kernel32::CloseHandle(p r0)'
    ${EndIf}
  ${EndIf}
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
