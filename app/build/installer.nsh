; Seite "Funktionen" im Setup. Die Auswahl landet in setup.ini, RemoteLink übernimmt sie beim nächsten Start.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  Var FeatShown
  Var FeatHwnd
  Var FeatShare
  Var FeatFiles
  Var FeatTv
  Var FeatSonos
  Var FeatTray
  Var FeatAuto

  !macro featBox VAR KEY Y TEXT DEFAULT
    ${NSD_CreateCheckbox} 0 ${Y}u 100% 11u "${TEXT}"
    Pop $FeatHwnd
    ReadINIStr $0 "$APPDATA\RemoteLink\funktionen.ini" "setup" "${KEY}"
    ${If} $0 == ""
      StrCpy $0 "${DEFAULT}"
    ${EndIf}
    ${If} $0 == "1"
      ${NSD_Check} $FeatHwnd
    ${EndIf}
    StrCpy ${VAR} $FeatHwnd
  !macroend

  !macro featRead VAR
    ${NSD_GetState} ${VAR} $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy ${VAR} "1"
    ${Else}
      StrCpy ${VAR} "0"
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    Page custom FeatPage FeatLeave

    Function FeatPage
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Funktionen" "Was soll RemoteLink auf diesem PC können?"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateLabel} 0 0 100% 18u "Nicht gewählte Funktionen werden ausgeblendet. Du kannst sie später in den Einstellungen wieder einschalten."
      Pop $0
      !insertmacro featBox $FeatShare "share" 24 "Diesen PC freigeben (andere dürfen ihn fernsteuern, sobald du es einrichtest)" "1"
      !insertmacro featBox $FeatFiles "files" 38 "Dateien übertragen" "1"
      !insertmacro featBox $FeatTv "tv" 52 "Bildschirm auf Fernsehern zeigen (Home Assistant, Restaurant Signage)" "1"
      !insertmacro featBox $FeatSonos "sonos" 66 "Ton auf Sonos ausgeben" "1"
      !insertmacro featBox $FeatTray "tray" 80 "Symbol im Infobereich" "1"
      !insertmacro featBox $FeatAuto "autostart" 94 "Beim Anmelden im Infobereich starten" "0"
      nsDialogs::Show
    FunctionEnd

    Function FeatLeave
      !insertmacro featRead $FeatShare
      !insertmacro featRead $FeatFiles
      !insertmacro featRead $FeatTv
      !insertmacro featRead $FeatSonos
      !insertmacro featRead $FeatTray
      !insertmacro featRead $FeatAuto
      StrCpy $FeatShown "1"
    FunctionEnd
  !macroend

  !macro customInstall
    ${If} $FeatShown == "1"
      CreateDirectory "$APPDATA\RemoteLink"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "share" "$FeatShare"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "files" "$FeatFiles"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "tv" "$FeatTv"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "sonos" "$FeatSonos"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "tray" "$FeatTray"
      WriteINIStr "$APPDATA\RemoteLink\setup.ini" "setup" "autostart" "$FeatAuto"
    ${EndIf}
  !macroend
!endif

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\remotelink"
  ${endIf}
!macroend
