param(
    [string]$InstallDir = "C:\MySQL8",
    [string]$DbName = "security_firm_db",
    [string]$AppUser = "security_app",
    [string]$AppPassword = $env:DB_PASSWORD,
    [string]$RootPassword = $env:MYSQL_ROOT_PASSWORD
)
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($AppPassword) -or $AppPassword.Length -lt 12) {
    throw "Provide a strong -AppPassword (at least 12 characters) or set DB_PASSWORD before running setup."
}
if ($AppUser -eq "root") {
    throw "Refusing to configure 'root' as the application database user."
}

$mysqlExe = "$InstallDir\bin\mysql.exe"
if (-not (Test-Path $mysqlExe)) {
    throw "MySQL client not found at $mysqlExe. Install MySQL 8.4 first."
}

$sql = @"
CREATE DATABASE IF NOT EXISTS ``$DbName`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$AppUser'@'127.0.0.1' IDENTIFIED BY '$($AppPassword.Replace("'", "''"))';
ALTER USER '$AppUser'@'127.0.0.1' IDENTIFIED BY '$($AppPassword.Replace("'", "''"))';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES, LOCK TABLES ON ``$DbName``.* TO '$AppUser'@'127.0.0.1';
FLUSH PRIVILEGES;
"@

# Pass credentials through MYSQL_PWD rather than command-line args
$env:MYSQL_PWD = if ($RootPassword) { $RootPassword } else { $null }
try {
    $sql | & $mysqlExe -h 127.0.0.1 -P 3306 -u root --connect-timeout=15
    if ($LASTEXITCODE -ne 0) {
        throw "MySQL provisioning failed with exit code $LASTEXITCODE"
    }
} finally {
    Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue
}

Write-Host "Database '$DbName' and least-privilege user '$AppUser'@'127.0.0.1' provisioned." -ForegroundColor Green
Write-Host "Ensure my.ini binds mysqld to 127.0.0.1 (bind-address=127.0.0.1) unless remote TLS access is required." -ForegroundColor Yellow
