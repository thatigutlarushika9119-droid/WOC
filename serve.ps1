param(
    [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$root = [System.IO.Path]::GetFullPath($PSScriptRoot)
$prefix = "http://localhost:$Port/"

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\WOC_LocalServer_$Port", [ref]$createdNew)
if (-not $createdNew) {
    Write-Host "WOC server is already running on $prefix"
    exit 0
}
Set-Content -Path (Join-Path $root ".server.pid") -Value $PID -Encoding Ascii

$mimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".mjs"         = "application/javascript; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".svg"         = "image/svg+xml"
    ".png"         = "image/png"
    ".jpg"         = "image/jpeg"
    ".jpeg"        = "image/jpeg"
    ".webp"        = "image/webp"
    ".ico"         = "image/x-icon"
    ".mp4"         = "video/mp4"
    ".webm"        = "video/webm"
}

# In-memory multiplayer, presence & chat state
$script:players = @{}
$script:rooms = @{}
$script:chatMessages = New-Object System.Collections.ArrayList
$script:nextChatId = 1
$script:nextRoomId = 1

function Send-JsonResponse {
    param(
        $Context,
        [int]$StatusCode = 200,
        $Payload
    )
    $json = ConvertTo-Json -InputObject $Payload -Depth 12 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Context.Response.StatusCode = $StatusCode
    $Context.Response.ContentType = "application/json; charset=utf-8"
    $Context.Response.AddHeader("Cache-Control", "no-store")
    $Context.Response.AddHeader("Access-Control-Allow-Origin", "*")
    $Context.Response.ContentLength64 = $bytes.Length
    if ($Context.Request.HttpMethod -ne "HEAD") {
        $Context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    $Context.Response.Close()
}

function Read-JsonBody {
    param($Request)
    $sr = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)
    try {
        $raw = $sr.ReadToEnd()
        if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }
        return ($raw | ConvertFrom-Json)
    } finally {
        $sr.Dispose()
    }
}

function Prune-ExpiredState {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $stalePlayerIds = @()
    foreach ($kv in $script:players.GetEnumerator()) {
        if (($now - $kv.Value.lastSeen) -gt 14000) {
            $stalePlayerIds += $kv.Key
        }
    }
    foreach ($stalePid in $stalePlayerIds) {
        $script:players.Remove($stalePid)
    }

    $staleRoomIds = @()
    foreach ($kv in $script:rooms.GetEnumerator()) {
        $rm = $kv.Value
        if (($now - $rm.lastActivity) -gt 30000) {
            $staleRoomIds += $kv.Key
        }
    }
    foreach ($rid in $staleRoomIds) {
        $script:rooms.Remove($rid)
    }
}

function Handle-ApiRequest {
    param($Context, [string]$Path)
    Prune-ExpiredState
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

    if ($Context.Request.HttpMethod -eq "OPTIONS") {
        $Context.Response.StatusCode = 204
        $Context.Response.AddHeader("Access-Control-Allow-Origin", "*")
        $Context.Response.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        $Context.Response.AddHeader("Access-Control-Allow-Headers", "Content-Type")
        $Context.Response.Close()
        return
    }

    switch ($Path) {
        "api/presence" {
            $body = Read-JsonBody $Context.Request
            $playerId = [string]$body.playerId
            if ([string]::IsNullOrWhiteSpace($playerId)) {
                Send-JsonResponse $Context 400 @{ error = "playerId required" }
                return
            }

            $existing = $script:players[$playerId]
            $roomId = if ($existing -and $existing.roomId -and $script:rooms.ContainsKey($existing.roomId)) { $existing.roomId } else { $null }
            $status = if ($body.status) { [string]$body.status } elseif ($existing) { $existing.status } else { "lobby" }

            $script:players[$playerId] = @{
                playerId = $playerId
                username = [string]($body.username)
                fighter  = $body.fighter
                level    = [int]($body.level)
                status   = $status
                roomId   = $roomId
                lastSeen = $now
            }

            $others = @()
            foreach ($kv in $script:players.GetEnumerator()) {
                if ($kv.Key -ne $playerId) {
                    $p = $kv.Value
                    $others += @{
                        playerId = $p.playerId
                        username = $p.username
                        level    = $p.level
                        status   = $p.status
                        fighter  = $p.fighter
                    }
                }
            }

            $matchedRoom = $null
            if ($roomId -and $script:rooms.ContainsKey($roomId)) {
                $rm = $script:rooms[$roomId]
                $isHost = ($rm.hostId -eq $playerId)
                $matchedRoom = @{
                    roomId          = $rm.roomId
                    role            = if ($isHost) { "host" } else { "guest" }
                    opponentName    = if ($isHost) { $rm.guestName } else { $rm.hostName }
                    opponentFighter = if ($isHost) { $rm.guestFighter } else { $rm.hostFighter }
                }
            }

            Send-JsonResponse $Context 200 @{
                onlinePlayers = [object[]]$others
                matchedRoom   = $matchedRoom
            }
            return
        }

        "api/match/find" {
            $body = Read-JsonBody $Context.Request
            $playerId = [string]$body.playerId
            if ([string]::IsNullOrWhiteSpace($playerId)) {
                Send-JsonResponse $Context 400 @{ error = "playerId required" }
                return
            }

            $script:players[$playerId] = @{
                playerId = $playerId
                username = [string]$body.username
                fighter  = $body.fighter
                level    = [int]($body.level)
                status   = "waiting"
                roomId   = $null
                lastSeen = $now
            }

            # Check if another player is already waiting (or challenged)
            $targetId = if ($body.targetPlayerId) { [string]$body.targetPlayerId } else { $null }
            $partner = $null
            foreach ($kv in $script:players.GetEnumerator()) {
                if ($kv.Key -eq $playerId) { continue }
                $cand = $kv.Value
                if ($targetId -and $cand.playerId -eq $targetId -and $cand.status -in @("waiting", "lobby")) {
                    $partner = $cand
                    break
                }
                if (-not $targetId -and $cand.status -eq "waiting") {
                    $partner = $cand
                    break
                }
            }

            if ($null -ne $partner) {
                $rid = "room_$($script:nextRoomId)"
                $script:nextRoomId += 1
                $room = @{
                    roomId        = $rid
                    hostId        = $partner.playerId
                    guestId       = $playerId
                    hostName      = $partner.username
                    guestName     = [string]$body.username
                    hostFighter   = $partner.fighter
                    guestFighter  = $body.fighter
                    guestActions  = New-Object System.Collections.ArrayList
                    state         = $null
                    lastHostSeen  = $now
                    lastGuestSeen = $now
                    lastActivity  = $now
                }
                $script:rooms[$rid] = $room
                $partner.status = "in_game"
                $partner.roomId = $rid
                $script:players[$playerId].status = "in_game"
                $script:players[$playerId].roomId = $rid

                Send-JsonResponse $Context 200 @{
                    matched         = $true
                    roomId          = $rid
                    role            = "guest"
                    opponentName    = $partner.username
                    opponentFighter = $partner.fighter
                }
                return
            }

            # Check if any other player is online at all
            $anyOtherOnline = $false
            foreach ($kv in $script:players.GetEnumerator()) {
                if ($kv.Key -ne $playerId) { $anyOtherOnline = $true; break }
            }

            Send-JsonResponse $Context 200 @{
                matched        = $false
                anyOtherOnline = $anyOtherOnline
            }
            return
        }

        "api/match/leave" {
            $body = Read-JsonBody $Context.Request
            $playerId = [string]$body.playerId
            if ($playerId -and $script:players.ContainsKey($playerId)) {
                $oldRoom = $script:players[$playerId].roomId
                $script:players[$playerId].roomId = $null
                $script:players[$playerId].status = "lobby"
                if ($oldRoom -and $script:rooms.ContainsKey($oldRoom)) {
                    $rm = $script:rooms[$oldRoom]
                    if ($rm.hostId -eq $playerId) { $rm.lastHostSeen = 0 }
                    if ($rm.guestId -eq $playerId) { $rm.lastGuestSeen = 0 }
                }
            }
            Send-JsonResponse $Context 200 @{ ok = $true }
            return
        }

        "api/match/host-sync" {
            $body = Read-JsonBody $Context.Request
            $rid = [string]$body.roomId
            if (-not $rid -or -not $script:rooms.ContainsKey($rid)) {
                Send-JsonResponse $Context 404 @{ error = "room not found" }
                return
            }
            $rm = $script:rooms[$rid]
            $rm.lastHostSeen = $now
            $rm.lastActivity = $now
            if ($null -ne $body.state) {
                $rm.state = $body.state
            }

            $actions = @()
            if ($rm.guestActions.Count -gt 0) {
                $actions = $rm.guestActions.ToArray()
                $rm.guestActions.Clear()
            }
            $opponentOnline = (($now - $rm.lastGuestSeen) -le 12000)
            Send-JsonResponse $Context 200 @{
                actions        = [object[]]$actions
                opponentOnline = $opponentOnline
            }
            return
        }

        "api/match/guest-sync" {
            $body = Read-JsonBody $Context.Request
            $rid = [string]$body.roomId
            if (-not $rid -or -not $script:rooms.ContainsKey($rid)) {
                Send-JsonResponse $Context 404 @{ error = "room not found" }
                return
            }
            $rm = $script:rooms[$rid]
            $rm.lastGuestSeen = $now
            $rm.lastActivity = $now
            if ($body.actions) {
                foreach ($act in $body.actions) {
                    $rm.guestActions.Add($act) | Out-Null
                }
            }
            $opponentOnline = (($now - $rm.lastHostSeen) -le 12000)
            Send-JsonResponse $Context 200 @{
                state          = $rm.state
                opponentOnline = $opponentOnline
            }
            return
        }

        "api/chat" {
            if ($Context.Request.HttpMethod -eq "POST") {
                $body = Read-JsonBody $Context.Request
                $text = ([string]$body.text).Trim()
                $uname = ([string]$body.username).Trim()
                if (-not [string]::IsNullOrWhiteSpace($text)) {
                    if ($text.Length -gt 240) { $text = $text.Substring(0, 240) }
                    if ([string]::IsNullOrWhiteSpace($uname)) { $uname = "Player" }
                    $msg = @{
                        id       = $script:nextChatId
                        username = $uname
                        text     = $text
                        time     = [DateTime]::Now.ToString("HH:mm")
                    }
                    $script:nextChatId += 1
                    $script:chatMessages.Add($msg) | Out-Null
                    while ($script:chatMessages.Count -gt 50) {
                        $script:chatMessages.RemoveAt(0)
                    }
                }
            }
            $msgs = @()
            if ($script:chatMessages.Count -gt 0) {
                $msgs = $script:chatMessages.ToArray()
            }
            Send-JsonResponse $Context 200 @{ messages = [object[]]$msgs }
            return
        }

        default {
            Send-JsonResponse $Context 404 @{ error = "unknown api endpoint" }
            return
        }
    }
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)

try {
    $listener.Start()
} catch {
    Write-Error "Failed to listen on $prefix : $_"
    $mutex.ReleaseMutex()
    $mutex.Dispose()
    exit 1
}

Write-Host "WOC PWA server running at $prefix"

try {
    while ($listener.IsListening) {
        $context = $null
        try {
            $context = $listener.GetContext()
        } catch [System.Net.HttpListenerException] {
            if (-not $listener.IsListening) { break }
            continue
        } catch {
            if (-not $listener.IsListening) { break }
            continue
        }

        try {
            $requestPath = $context.Request.Url.AbsolutePath.TrimStart('/')
            if ($requestPath.StartsWith("api/", [System.StringComparison]::OrdinalIgnoreCase)) {
                Handle-ApiRequest $context $requestPath.ToLowerInvariant()
                continue
            }

            if ([string]::IsNullOrWhiteSpace($requestPath)) {
                $requestPath = "index.html"
            }

            $relativePath = $requestPath -replace '/', '\'
            $fullPath = [System.IO.Path]::GetFullPath((Join-Path $root $relativePath))

            if (-not $fullPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $fullPath -PathType Leaf)) {
                $context.Response.StatusCode = 404
                $notFound = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                $context.Response.OutputStream.Write($notFound, 0, $notFound.Length)
                $context.Response.Close()
                continue
            }

            $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
            $context.Response.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
            $context.Response.AddHeader("Accept-Ranges", "bytes")

            $fileInfo = Get-Item $fullPath
            $totalLength = $fileInfo.Length
            $context.Response.AddHeader("Last-Modified", $fileInfo.LastWriteTimeUtc.ToString("R"))

            if ($ext -in @(".mp4", ".webm", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico")) {
                $context.Response.AddHeader("Cache-Control", "public, max-age=300")
            } else {
                $context.Response.AddHeader("Cache-Control", "no-cache")
            }

            $rangeHeader = $context.Request.Headers["Range"]
            $start = 0L
            $end = $totalLength - 1L

            if ($rangeHeader -and $rangeHeader -match '^bytes=(\d*)-(\d*)$') {
                $rawStart = $Matches[1]
                $rawEnd = $Matches[2]
                if ($rawStart -eq "" -and $rawEnd -ne "") {
                    $suffixLen = [int64]$rawEnd
                    $start = [Math]::Max(0L, $totalLength - $suffixLen)
                    $end = $totalLength - 1L
                } else {
                    if ($rawStart -ne "") { $start = [int64]$rawStart }
                    if ($rawEnd -ne "") { $end = [Math]::Min($totalLength - 1L, [int64]$rawEnd) }
                }

                if ($start -lt 0 -or $start -gt $end -or $end -ge $totalLength) {
                    $context.Response.StatusCode = 416
                    $context.Response.AddHeader("Content-Range", "bytes */$totalLength")
                    $context.Response.Close()
                    continue
                }
                $context.Response.StatusCode = 206
                $context.Response.AddHeader("Content-Range", "bytes $start-$end/$totalLength")
            }

            $chunkLength = $end - $start + 1L
            $context.Response.ContentLength64 = $chunkLength

            if ($context.Request.HttpMethod -ne "HEAD" -and $chunkLength -gt 0) {
                $fs = [System.IO.File]::Open($fullPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
                try {
                    $fs.Seek($start, [System.IO.SeekOrigin]::Begin) | Out-Null
                    $buffer = New-Object byte[] 65536
                    $remaining = $chunkLength
                    while ($remaining -gt 0) {
                        $toRead = [int][Math]::Min($buffer.Length, $remaining)
                        $read = $fs.Read($buffer, 0, $toRead)
                        if ($read -le 0) { break }
                        $context.Response.OutputStream.Write($buffer, 0, $read)
                        $remaining -= $read
                    }
                } finally {
                    $fs.Dispose()
                }
            }
            $context.Response.Close()
        } catch {
            try {
                if ($null -ne $context) { $context.Response.Abort() }
            } catch {}
        }
    }
} finally {
    if ($listener.IsListening) { $listener.Stop() }
    $listener.Close()
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
