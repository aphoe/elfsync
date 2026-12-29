; Remove the per-user Explorer context-menu verbs when ElfSync is uninstalled.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\ElfSync"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\ElfSync"
!macroend
