; Removes the dfw terminal command (0.1.14+) when the app is uninstalled.
; Not on an update: the new version keeps it (and rewrites it on start).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$LOCALAPPDATA\Microsoft\WindowsApps\dfw.cmd"
  ${endIf}
!macroend
