$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$frontendDir = Join-Path $root "frontend"
$venvDir = Join-Path $root ".venv"
$pythonExe = Join-Path $venvDir "Scripts\python.exe"
$requirements = Join-Path $root "backend\requirements.txt"
$depsStamp = Join-Path $venvDir ".lumitrail-requirements-hash"
$logDir = Join-Path $root "run-logs"
$backendUrl = "http://127.0.0.1:42174/api/health"
$frontendUrl = "http://127.0.0.1:42173/"

function Test-LocalPage([string]$url, [string]$expectedText) {
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200 -and $response.Content.Contains($expectedText)
    } catch {
        return $false
    }
}

function Test-LocalPort([int]$port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $result = $client.BeginConnect("127.0.0.1", $port, $null, $null)
        if (-not $result.AsyncWaitHandle.WaitOne(500)) { return $false }
        $client.EndConnect($result)
        return $true
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Get-ListeningProcessId([int]$port) {
    foreach ($line in (& netstat.exe -ano -p TCP)) {
        if ($line -match "^\s*TCP\s+127\.0\.0\.1:$port\s+\S+\s+LISTENING\s+(\d+)\s*$") {
            return [int]$Matches[1]
        }
    }
    return $null
}

function Stop-LumiTrailService([int]$port, [string]$url, [string]$marker, [string]$kind) {
    $listenerProcessId = Get-ListeningProcessId $port
    if ($null -eq $listenerProcessId) { return }

    if (-not (Test-LocalPage $url $marker)) {
        throw "$port 端口已被其他程序占用，未终止该程序。"
    }

    $listener = Get-Process -Id $listenerProcessId -ErrorAction Stop
    $allowedNames = if ($kind -eq "后端") { @("python", "pythonw", "uvicorn") } else { @("node") }
    if ($listener.ProcessName -notin $allowedNames) {
        throw "$port 端口的进程不是预期的觅光$kind，未终止该程序。"
    }

    if ($kind -eq "后端") {
        try {
            $details = Get-CimInstance Win32_Process -Filter "ProcessId = $listenerProcessId" -ErrorAction Stop
            $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($details.ParentProcessId)" -ErrorAction Stop
            if ($parent.CommandLine -match 'uvicorn app\.main:app' -and $parent.CommandLine -match "--port $port") {
                Stop-Process -Id $parent.ProcessId -Force -ErrorAction Stop
            }
        } catch {
            # The listening process is still stopped below if process details are unavailable.
        }
    }

    Write-Host "正在停止已运行的觅光$kind..."
    Stop-Process -Id $listenerProcessId -Force -ErrorAction SilentlyContinue
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if (-not (Test-LocalPort $port)) { return }
        Start-Sleep -Milliseconds 500
    }
    throw "觅光$kind未能释放 $port 端口。"
}

function Wait-LocalPage([string]$url, [string]$expectedText, [string]$name) {
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        if (Test-LocalPage $url $expectedText) { return }
        Start-Sleep -Milliseconds 500
    }
    throw "$name 启动超时。请查看 $logDir 中的日志。"
}

function Stop-ActiveSharing {
    if (-not (Test-LocalPage $backendUrl '"service":"lumitrail"')) { return }
    try {
        $shareStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:42174/api/share/status' -TimeoutSec 3
    } catch {
        # Older local versions did not have a sharing endpoint.
        return
    }
    if ($shareStatus.active) {
        Write-Host "正在停止觅光分享..."
        Invoke-RestMethod -Uri 'http://127.0.0.1:42174/api/share/stop' -Method Post -TimeoutSec 15 | Out-Null
    }
}

try {
    Set-Location $root
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null

    Stop-ActiveSharing
    Stop-LumiTrailService 42173 $frontendUrl 'content="LumiTrail"' "前端"
    Stop-LumiTrailService 42174 $backendUrl '"service":"lumitrail"' "后端"

    if (-not (Test-LocalPage $backendUrl '"service":"lumitrail"')) {
        if (Test-LocalPort 42174) { throw "42174 端口已被其他程序占用。" }
        if (-not (Test-Path $pythonExe)) {
            Write-Host "正在创建 Python 环境..."
            $pythonCommand = Get-Command python -ErrorAction Stop
            & $pythonCommand.Source -m venv $venvDir
            if ($LASTEXITCODE -ne 0) { throw "Python 环境创建失败。" }
        }

        $requirementsHash = (Get-FileHash -LiteralPath $requirements -Algorithm SHA256).Hash
        $installedHash = if (Test-Path $depsStamp) { (Get-Content $depsStamp -Raw).Trim() } else { "" }
        if ($installedHash -ne $requirementsHash) {
            Write-Host "正在安装后端依赖，首次运行可能需要几分钟..."
            & $pythonExe -m pip install -r $requirements
            if ($LASTEXITCODE -ne 0) { throw "后端依赖安装失败。" }
            Set-Content -LiteralPath $depsStamp -Value $requirementsHash -Encoding ASCII
        }

        Write-Host "正在启动后端..."
        Start-Process -FilePath $pythonExe -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--app-dir', 'backend', '--host', '127.0.0.1', '--port', '42174') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDir 'local-backend-42174.out.log') -RedirectStandardError (Join-Path $logDir 'local-backend-42174.err.log') | Out-Null
        Wait-LocalPage $backendUrl '"service":"lumitrail"' "后端"
    }

    if (-not (Test-LocalPage $frontendUrl 'content="LumiTrail"')) {
        if (Test-LocalPort 42173) { throw "42173 端口已被其他程序占用。" }
        $npmCommand = Get-Command npm.cmd -ErrorAction Stop
        $nodeCommand = Get-Command node.exe -ErrorAction Stop
        if (-not (Test-Path (Join-Path $frontendDir 'node_modules\vite'))) {
            Write-Host "正在安装前端依赖，首次运行可能需要几分钟..."
            Push-Location $frontendDir
            try {
                & $npmCommand.Source ci
                if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败。" }
            } finally {
                Pop-Location
            }
        }

        Write-Host "正在启动界面..."
        Start-Process -FilePath $nodeCommand.Source -ArgumentList @('node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--strictPort') -WorkingDirectory $frontendDir -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDir 'local-frontend-42173.out.log') -RedirectStandardError (Join-Path $logDir 'local-frontend-42173.err.log') | Out-Null
        Wait-LocalPage $frontendUrl 'content="LumiTrail"' "界面"
    }

    Write-Host "觅光已启动，正在打开浏览器..."
    Start-Process $frontendUrl
} catch {
    Write-Host "启动失败：$($_.Exception.Message)" -ForegroundColor Red
    Read-Host "按回车键关闭窗口"
    exit 1
}
