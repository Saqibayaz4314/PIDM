!macro customInstall
  DetailPrint "Registering PIDM browser native messaging host..."
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.personaldownloader.pidm" "" "$INSTDIR\resources\distribution\native-messaging\com.personaldownloader.pidm.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.personaldownloader.pidm" "" "$INSTDIR\resources\distribution\native-messaging\com.personaldownloader.pidm.json"
  WriteRegStr HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.personaldownloader.pidm" "" "$INSTDIR\resources\distribution\native-messaging\com.personaldownloader.pidm.json"
  WriteRegStr HKCU "Software\Vivaldi\NativeMessagingHosts\com.personaldownloader.pidm" "" "$INSTDIR\resources\distribution\native-messaging\com.personaldownloader.pidm.json"
  WriteRegStr HKCU "Software\Mozilla\NativeMessagingHosts\com.personaldownloader.pidm" "" "$INSTDIR\resources\distribution\native-messaging\com.personaldownloader.pidm.firefox.json"
!macroend

!macro customUnInstall
  DetailPrint "Unregistering PIDM browser native messaging host..."
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.personaldownloader.pidm"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.personaldownloader.pidm"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.personaldownloader.pidm"
  DeleteRegKey HKCU "Software\Vivaldi\NativeMessagingHosts\com.personaldownloader.pidm"
  DeleteRegKey HKCU "Software\Mozilla\NativeMessagingHosts\com.personaldownloader.pidm"
!macroend
