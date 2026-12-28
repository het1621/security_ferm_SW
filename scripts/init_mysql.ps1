$InstallDir = "C:\MySQL8"
$dataDir = "$InstallDir\data"

# Fix my.ini — write WITHOUT BOM, pure ASCII
$baseDirFwd = $InstallDir.Replace('\', '/')
$dataDirFwd = $dataDir.Replace('\', '/')

$iniContent = "[mysqld]`nbasedir=$baseDirFwd`ndatadir=$dataDirFwd`nport=3306`nbind-address=127.0.0.1`ndefault-authentication-plugin=caching_sha2_password`ncharacter-set-server=utf8mb4`ncollation-server=utf8mb4_unicode_ci`nmax_connections=100`n`n[mysql]`ndefault-character-set=utf8mb4`n`n[client]`ndefault-character-set=utf8mb4`nport=3306"
$myIniPath = "$InstallDir\my.ini"
$enc = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($myIniPath, $iniContent, $enc)
Write-Host "my.ini fixed (no BOM)." -ForegroundColor Green

# Kill any running mysqld first
Get-Process -Name "mysqld" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

# Initialize data dir if needed
if (-not (Test-Path "$dataDir\mysql")) {
    Write-Host "Initializing MySQL data directory..." -ForegroundColor Yellow
    & "$InstallDir\bin\mysqld.exe" --defaults-file="$myIniPath" --initialize-insecure 2>&1 | ForEach-Object { Write-Host "  $_" }
    Write-Host "Initialization done." -ForegroundColor Green
} else {
    Write-Host "Data directory already initialized." -ForegroundColor Green
}

# Start mysqld in background
Write-Host "Starting MySQL..." -ForegroundColor Yellow
Start-Process -FilePath "$InstallDir\bin\mysqld.exe" -ArgumentList "--defaults-file=$myIniPath" -WindowStyle Hidden -PassThru | Out-Null
Start-Sleep -Seconds 6

# Add to PATH
$env:PATH = "$InstallDir\bin;$env:PATH"

# Next step: secure root and provision dedicated non-root user
Write-Host "MySQL started on 127.0.0.1:3306." -ForegroundColor Cyan
Write-Host "Run scripts/create_db.ps1 -AppUser security_app -AppPassword <strong-password> and set DB_USER/DB_PASSWORD in .env." -ForegroundColor Yellow
