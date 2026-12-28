; Localized SpiderBanner progress stage labels and interactive failure notices for Windows updates.
; Kept out of orca-process-check.nsh so its standalone probe builds without UTF-8 input flags.

!ifndef ORCA_WM_SETTEXT
  !define ORCA_WM_SETTEXT 0x000C
!endif

!macro ORCA_LOCALIZED_TEXT OUT EN_TEXT ZH_CN_TEXT ZH_TW_TEXT
  StrCpy ${OUT} "${EN_TEXT}"
  ${If} $LANGUAGE == 2052
  ${OrIf} $LANGUAGE == 4100
    StrCpy ${OUT} "${ZH_CN_TEXT}"
  ${ElseIf} $LANGUAGE == 1028
  ${OrIf} $LANGUAGE == 3076
  ${OrIf} $LANGUAGE == 5124
    StrCpy ${OUT} "${ZH_TW_TEXT}"
  ${EndIf}
!macroend

; Update the SpiderBanner status label (control 1000 on the second #32770 child) during non-silent installs.
!macro ORCA_SET_BANNER_STATUS EN_TEXT ZH_CN_TEXT ZH_TW_TEXT
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
    ${AndIf} $HWNDPARENT != 0
      Push $0
      Push $1
      !insertmacro ORCA_LOCALIZED_TEXT $1 "${EN_TEXT}" "${ZH_CN_TEXT}" "${ZH_TW_TEXT}"
      FindWindow $0 "#32770" "" $HWNDPARENT
      ${If} $0 != 0
        FindWindow $0 "#32770" "" $HWNDPARENT $0
        ${If} $0 != 0
          GetDlgItem $0 $0 1000
          ${If} $0 != 0
            SendMessage $0 ${ORCA_WM_SETTEXT} 0 "STR:$1"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Pop $1
      Pop $0
    ${EndIf}
  !endif
!macroend

!macro ORCA_SHOW_INTERACTIVE_ERROR EN_TEXT ZH_CN_TEXT ZH_TW_TEXT
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Push $1
      !insertmacro ORCA_LOCALIZED_TEXT $1 "${EN_TEXT}" "${ZH_CN_TEXT}" "${ZH_TW_TEXT}"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$1"
      Pop $1
    ${EndIf}
  !endif
!macroend

!macro ORCA_BANNER_STAGE_WAIT
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Push $R9
      ${If} ${isUpdated}
        !insertmacro ORCA_SET_BANNER_STATUS "Waiting for Orca to close... (1/4)" "正在等待 Orca 退出... (1/4)" "正在等待 Orca 退出... (1/4)"
      ${Else}
        !insertmacro ORCA_SET_BANNER_STATUS "Checking running Orca... (1/4)" "正在检查运行中的 Orca... (1/4)" "正在檢查執行中的 Orca... (1/4)"
      ${EndIf}
      Pop $R9
    ${EndIf}
  !endif
!macroend

!macro ORCA_BANNER_STAGE_UNINSTALL
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Push $R9
      ${If} ${isUpdated}
        !insertmacro ORCA_SET_BANNER_STATUS "Removing previous version... (2/4)" "正在清理旧版本文件... (2/4)" "正在清理舊版本檔案... (2/4)"
      ${Else}
        !insertmacro ORCA_SET_BANNER_STATUS "Preparing installation... (2/4)" "正在准备安装目录... (2/4)" "正在準備安裝目錄... (2/4)"
      ${EndIf}
      Pop $R9
    ${EndIf}
  !endif
!macroend

!macro ORCA_BANNER_STAGE_INSTALL
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Push $R9
      ${If} ${isUpdated}
        !insertmacro ORCA_SET_BANNER_STATUS "Installing new version... (3/4)" "正在解压并安装新版本... (3/4)" "正在解壓並安裝新版本... (3/4)"
      ${Else}
        !insertmacro ORCA_SET_BANNER_STATUS "Installing Orca... (3/4)" "正在解压并安装 Orca... (3/4)" "正在解壓並安裝 Orca... (3/4)"
      ${EndIf}
      Pop $R9
    ${EndIf}
  !endif
!macroend

!macro ORCA_BANNER_STAGE_FINISH
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Push $R9
      ${If} ${isUpdated}
        !insertmacro ORCA_SET_BANNER_STATUS "Finishing update and restarting... (4/4)" "正在完成更新并重启 Orca... (4/4)" "正在完成更新並重啟 Orca... (4/4)"
      ${Else}
        !insertmacro ORCA_SET_BANNER_STATUS "Finishing installation... (4/4)" "正在完成安装... (4/4)" "正在完成安裝... (4/4)"
      ${EndIf}
      Pop $R9
    ${EndIf}
  !endif
!macroend

!macro ORCA_SHOW_UNINSTALL_FAILED_ERROR LAUNCH_ERR_REG EXIT_CODE_REG
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      ${If} ${LAUNCH_ERR_REG} == 1
        !insertmacro ORCA_SHOW_INTERACTIVE_ERROR "Could not launch the previous uninstaller. Reopen Orca and check for updates again." "无法启动旧版本卸载程序，更新已停止。请重新打开 Orca 后再检查更新。" "無法啟動舊版本解除安裝程式，更新已停止。請重新開啟 Orca 後再檢查更新。"
      ${Else}
        !insertmacro ORCA_SHOW_INTERACTIVE_ERROR "Failed to remove previous Orca files (error ${EXIT_CODE_REG}). Reopen Orca and check for updates again." "清理旧版本文件失败（错误码 ${EXIT_CODE_REG}），更新已停止。请重新打开 Orca 后再检查更新。" "清理舊版本檔案失敗（錯誤碼 ${EXIT_CODE_REG}），更新已停止。請重新開啟 Orca 後再檢查更新。"
      ${EndIf}
    ${EndIf}
  !endif
!macroend
