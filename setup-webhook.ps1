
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
    allowed_updates = @("message", "callback_query")
    drop_pending_updates = $true
} | ConvertTo-Json -Compress

$result = Invoke-RestMethod `
    -Uri "https://api.telegram.org/bot$TOKEN/setWebhook" `
    -Method Post `
    -ContentType "application/json" `
    -Body $body

if (!$result.ok) {
    Write-Host "Webhook setup failed!" -ForegroundColor Red
    exit 1
}

$commands = @(
    @{ command = "start"; description = "نمایش منوی اصلی" }
    @{ command = "newpack"; description = "شروع پک جدید" }
    @{ command = "add"; description = "افزودن به پک موجود" }
    @{ command = "done"; description = "ساخت فوری پک" }
    @{ command = "cancel"; description = "لغو جمع‌آوری" }
    @{ command = "count"; description = "آمار استیکرها" }
    @{ command = "mypacks"; description = "پک‌های ساخته‌شده" }
    @{ command = "export"; description = "خروجی تاریخچه پک‌ها" }
    @{ command = "help"; description = "راهنما" }
    @{ command = "settings"; description = "تنظیمات" }
    @{ command = "status"; description = "وضعیت فعلی" }
    @{ command = "admin"; description = "پنل مدیریت ادمین" }
)

$commandsBody = @{
    commands = $commands
} | ConvertTo-Json -Compress

$commandsUtf8 = [System.Text.Encoding]::UTF8.GetBytes($commandsBody)

$commandsResult = Invoke-RestMethod `
    -Uri "https://api.telegram.org/bot$TOKEN/setMyCommands" `
    -Method Post `
    -ContentType "application/json; charset=utf-8" `
    -Body $commandsUtf8

if (!$commandsResult.ok) {
    Write-Host "Webhook connected, but command menu setup failed!" -ForegroundColor Red
    exit 1
}

Write-Host "Webhook connected successfully!" -ForegroundColor Green
Write-Host "Command menu configured successfully!" -ForegroundColor Green
Write-Host "URL: $URL"
