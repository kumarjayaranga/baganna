; Extra steps for the Baganna installer and uninstaller.

; The installer keeps a copy of itself (about 110 MB) for an auto-updater.
; Baganna has no auto-updater, so that copy is removed again.
!macro removeInstallerCopy
  ${if} $installMode == "all"
    SetShellVarContext current
  ${endif}
  RMDir /r "$LOCALAPPDATA\baganna-updater"
  ${if} $installMode == "all"
    SetShellVarContext all
  ${endif}
!macroend

!macro customInstall
  !insertmacro removeInstallerCopy
!macroend

; A real uninstall (not the silent one an update runs first) also removes what
; Baganna created outside its install folder:
;   %LOCALAPPDATA%\Baganna   the download engines (yt-dlp, FFmpeg, Deno) and settings
;   %APPDATA%\Baganna        the window's own cache
; Downloaded videos are never touched.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro removeInstallerCopy
    ; Both folders always belong to the current user, even for an all-users install.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$LOCALAPPDATA\Baganna"
    RMDir /r "$APPDATA\Baganna"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endIf}
!macroend
