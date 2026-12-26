# One-shot elevated re-registration of the VHN tasks from the new repo path.
# Wrapper exists because Start-Process -Verb RunAs mangles nested quoting.
$ErrorActionPreference = 'Continue'
Start-Transcript -Path "D:\Projects\hcker-news-plus\scripts\re-register.log" -Force
& "D:\Projects\hcker-news-plus\scripts\register-task.ps1"
Stop-Transcript
