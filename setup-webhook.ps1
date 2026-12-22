
$ErrorActionPreference = "Stop"

$envFile = Join-Path $PSScriptRoot ".env"

if (!(Test-Path $envFile)) {
    Write-Host ".env file not found!" -ForegroundColor Red
    exit 1
}

$config = @{}

Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()

    if ($line -and !$line.StartsWith("#")) {
        $parts = $line -split "=", 2

        if ($parts.Count -eq 2) {
            $config[$parts[0].Trim()] = $parts[1].Trim()
        }
    }
}

$TOKEN = $config["BOT_TOKEN"]
$URL = $config["WORKER_URL"]
$SECRET = $config["WEBHOOK_SECRET"]

if (!$TOKEN -or !$URL -or !$SECRET) {
    Write-Host "Missing required environment variables!" -ForegroundColor Red
    exit 1
}

$body = @{
    url = $URL
    secret_token = $SECRET
    allowed_updates = @("message")
} | ConvertTo-Json -Compress

$result = Invoke-RestMethod `
    -Uri "https://api.telegram.org/bot$TOKEN/setWebhook" `
    -Method Post `
    -ContentType "application/json" `
    -Body $body

if ($result.ok) {
    Write-Host "Webhook connected successfully!" -ForegroundColor Green
    Write-Host "URL: $URL"
} else {
    Write-Host "Webhook setup failed!" -ForegroundColor Red
}
