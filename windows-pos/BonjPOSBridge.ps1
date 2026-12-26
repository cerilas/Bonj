$ErrorActionPreference = "Stop"
try {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072
} catch {}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$configPath = Join-Path $scriptDir "config.json"
$logPath = Join-Path $scriptDir "bonj-bridge.log"

function Write-BridgeLog {
    param([string]$Message)
    try {
        $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
        Add-Content -Path $logPath -Value $line -Encoding UTF8
    } catch {}
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class BonjBridgeWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public class WinInfo {
        public IntPtr Handle;
        public string Title;
        public uint Pid;
    }

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public const int SW_RESTORE = 9;
    public const byte VK_MENU = 0x12;
    public const byte VK_F11 = 0x7A;
    public const uint KEYEVENTF_KEYUP = 0x0002;

    public static List<WinInfo> GetChromeWindows() {
        var list = new List<WinInfo>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            var cls = new StringBuilder(64);
            GetClassName(hWnd, cls, cls.Capacity);
            if (cls.ToString() == "Chrome_WidgetWin_1") {
                var title = new StringBuilder(512);
                GetWindowText(hWnd, title, title.Capacity);
                if (title.Length > 0) {
                    uint pid;
                    GetWindowThreadProcessId(hWnd, out pid);
                    list.Add(new WinInfo { Handle = hWnd, Title = title.ToString(), Pid = pid });
                }
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static void ForceFocus(IntPtr hWnd) {
        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_RESTORE);
        }
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
    }

    public static void SendF11() {
        keybd_event(VK_F11, 0, 0, UIntPtr.Zero);
        keybd_event(VK_F11, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static bool IsTrueFullscreen(IntPtr hWnd, int targetX, int targetY, int targetWidth, int targetHeight) {
        if (IsIconic(hWnd)) return false;
        RECT wr;
        if (!GetWindowRect(hWnd, out wr)) return false;
        RECT cr;
        if (!GetClientRect(hWnd, out cr)) return false;
        int ww = wr.Right - wr.Left;
        int wh = wr.Bottom - wr.Top;
        int cw = cr.Right - cr.Left;
        int ch = cr.Bottom - cr.Top;
        bool onTargetMonitor = Math.Abs(wr.Left - targetX) <= 12 && Math.Abs(wr.Top - targetY) <= 12;
        bool matchesOuter = Math.Abs(ww - targetWidth) <= 8 && Math.Abs(wh - targetHeight) <= 8;
        bool matchesClient = cw >= (targetWidth - 10) && ch >= (targetHeight - 10);
        return onTargetMonitor && matchesOuter && matchesClient;
    }

    public static bool NeedsExitFullscreenForMove(IntPtr hWnd, int targetX, int targetY) {
        RECT wr;
        if (!GetWindowRect(hWnd, out wr)) return false;
        RECT cr;
        if (!GetClientRect(hWnd, out cr)) return false;
        bool onTarget = Math.Abs(wr.Left - targetX) <= 12 && Math.Abs(wr.Top - targetY) <= 12;
        if (onTarget) return false;
        int ww = wr.Right - wr.Left;
        int wh = wr.Bottom - wr.Top;
        int cw = cr.Right - cr.Left;
        int ch = cr.Bottom - cr.Top;
        return Math.Abs(ww - cw) <= 6 && Math.Abs(wh - ch) <= 6;
    }
}
"@

[void][BonjBridgeWin32]::SetProcessDPIAware()

function Get-ConfigObject {
    if (Test-Path $configPath) {
        return (Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json)
    }
    return [PSCustomObject]@{
        baseUrl = "https://bonjcakestory.com"
        adminPath = "/admin?view=tables"
        customerPath = "/musteri-ekrani"
        profileDir = "C:\BonjPOS\ChromeProfile"
        cashierScreenIndex = 0
        customerScreenIndex = 1
        cashierPrinterName = ""
        kitchenPrinterName = ""
        paperWidthMm = 80
        swapScreens = $false
        kioskPrinting = $false
        bridgePort = 4895
    }
}

function Save-ConfigObject {
    param($Config)
    $Config | ConvertTo-Json -Depth 6 | Set-Content -Path $configPath -Encoding UTF8
}

function Get-MonitorsList {
    $screens = [System.Windows.Forms.Screen]::AllScreens
    $list = @()
    for ($i = 0; $i -lt $screens.Count; $i++) {
        $s = $screens[$i]
        $primTag = if ($s.Primary) { " (Ana Ekran)" } else { "" }
        $list += [PSCustomObject]@{
            index = $i
            deviceName = $s.DeviceName
            primary = [bool]$s.Primary
            width = [int]$s.Bounds.Width
            height = [int]$s.Bounds.Height
            x = [int]$s.Bounds.X
            y = [int]$s.Bounds.Y
            label = ("Ekran {0}{1} - {2}x{3}" -f ($i + 1), $primTag, $s.Bounds.Width, $s.Bounds.Height)
        }
    }
    return ,$list
}

function Get-PrintersList {
    $result = @()
    $wmiPrinters = @()
    try {
        $wmiPrinters = Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop
    } catch {
        $wmiPrinters = @()
    }

    if ($wmiPrinters.Count -gt 0) {
        foreach ($p in $wmiPrinters) {
            $name = [string]$p.Name
            $port = [string]$p.PortName
            $driver = [string]$p.DriverName
            $workOffline = [bool]$p.WorkOffline
            $status = [int]$p.PrinterStatus
            $errState = [int]$p.DetectedErrorState

            $isOnline = (-not $workOffline) -and ($status -ne 7)
            $statusText = "Bagli / Hazir"
            if ($workOffline -or $status -eq 7) {
                $isOnline = $false
                $statusText = "Cevrimdisi / Bagli Degil"
            } elseif ($errState -eq 4) {
                $isOnline = $false
                $statusText = "Kagit Bitti"
            } elseif ($errState -eq 5) {
                $isOnline = $false
                $statusText = "Kagit Sikisti"
            } elseif ($errState -eq 6) {
                $isOnline = $false
                $statusText = "Kapak Acik"
            } elseif ($errState -gt 2) {
                $isOnline = $false
                $statusText = "Yazici Hatasi"
            } elseif ($status -eq 4) {
                $statusText = "Yazdiriyor"
            }

            $hay = ("{0} {1} {2}" -f $name, $port, $driver).ToLowerInvariant()
            $isThermal = $hay -match "pos|thermal|receipt|80mm|58mm|xprinter|epson|tm-|bixolon|star|rongta|zywell|hprt|sewoo|sunmi|usb"

            $result += [PSCustomObject]@{
                name = $name
                isDefault = [bool]$p.Default
                portName = $port
                driverName = $driver
                isOnline = $isOnline
                statusText = $statusText
                isThermalLikely = [bool]$isThermal
            }
        }
    } else {
        foreach ($pname in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters) {
            $hay = ([string]$pname).ToLowerInvariant()
            $isThermal = $hay -match "pos|thermal|receipt|80mm|58mm|xprinter|epson|tm-|bixolon|star|rongta|zywell|hprt|sewoo|sunmi"
            $result += [PSCustomObject]@{
                name = [string]$pname
                isDefault = $false
                portName = ""
                driverName = ""
                isOnline = $true
                statusText = "Kurulu"
                isThermalLikely = [bool]$isThermal
            }
        }
    }

    # Append configured LAN / Ethernet ESC/POS printers (direct TCP port 9100)
    $netList = Get-NetworkPrintersConfig
    foreach ($np in $netList) {
        $npHost = [string]$np.host
        $npPort = if ($np.port) { [int]$np.port } else { 9100 }
        $npName = [string]$np.name
        if (-not $npHost -or -not $npName) { continue }
        $reachable = Test-TcpPort -HostAddress $npHost -Port $npPort -TimeoutMs 450
        $result += [PSCustomObject]@{
            name = $npName
            isDefault = $false
            portName = "TCP ${npHost}:${npPort}"
            driverName = "ESC/POS Ethernet"
            isOnline = [bool]$reachable
            statusText = if ($reachable) { "Bagli / Hazir (LAN)" } else { "Agda Ulasilamiyor" }
            isThermalLikely = $true
        }
    }

    return ,$result
}

function Test-TcpPort {
    param(
        [string]$HostAddress,
        [int]$Port = 9100,
        [int]$TimeoutMs = 900
    )
    if (-not $HostAddress) { return $false }
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect($HostAddress, $Port, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($ar)
        return $true
    } catch {
        return $false
    } finally {
        if ($client) {
            try { $client.Close() } catch {}
        }
    }
}

function Get-NetworkPrintersConfig {
    $cfg = Get-ConfigObject
    if ($null -eq $cfg.networkPrinters) { return @() }
    return @($cfg.networkPrinters)
}

function Resolve-NetworkPrinter {
    param([string]$PrinterName)
    if (-not $PrinterName) { return $null }
    foreach ($np in (Get-NetworkPrintersConfig)) {
        if ([string]$np.name -eq $PrinterName) {
            return $np
        }
    }
    if ($PrinterName -match "^LAN:([0-9\.]+)(?::([0-9]+))?$") {
        $pPort = if ($Matches[2]) { [int]$Matches[2] } else { 9100 }
        return [PSCustomObject]@{
            name = $PrinterName
            host = $Matches[1]
            port = $pPort
        }
    }
    return $null
}

function ConvertTo-EscPosBytes {
    param([string]$Text)
    if (-not $Text) { return [byte[]]@() }
    $clean = $Text.Replace([string][char]0x20BA, " TL").Replace([string][char]0x2014, "-").Replace([string][char]0x2013, "-").Replace([string][char]0x00B7, "-").Replace([string][char]0x00D7, "x")
    $bytes = New-Object 'System.Collections.Generic.List[byte]'
    foreach ($ch in $clean.ToCharArray()) {
        $code = [int]$ch
        switch ($code) {
            0x00C7 { $bytes.Add(0x80) }
            0x00FC { $bytes.Add(0x81) }
            0x00E7 { $bytes.Add(0x87) }
            0x0131 { $bytes.Add(0x8D) }
            0x00F6 { $bytes.Add(0x94) }
            0x0130 { $bytes.Add(0x98) }
            0x00D6 { $bytes.Add(0x99) }
            0x00DC { $bytes.Add(0x9A) }
            0x015E { $bytes.Add(0x9E) }
            0x015F { $bytes.Add(0x9F) }
            0x011E { $bytes.Add(0xA6) }
            0x011F { $bytes.Add(0xA7) }
            default {
                if ($code -ge 32 -and $code -le 126) {
                    $bytes.Add([byte]$code)
                } elseif ($code -eq 10 -or $code -eq 13 -or $code -eq 9) {
                    $bytes.Add([byte]$code)
                } else {
                    $bytes.Add(0x3F)
                }
            }
        }
    }
    return $bytes.ToArray()
}

function Convert-LogoToEscPosRaster {
    param(
        [string]$LogoPath,
        [int]$PaperWidthMm = 80
    )
    if (-not (Test-Path $LogoPath)) { return [byte[]]@() }
    $src = $null
    $bmp = $null
    try {
        $src = [System.Drawing.Bitmap]::FromFile($LogoPath)
        $maxDots = if ($PaperWidthMm -eq 58) { 216 } else { 288 }
        $targetW = [Math]::Min($maxDots, $src.Width)
        $targetW = [Math]::Max(64, ($targetW - ($targetW % 8)))
        $targetH = [Math]::Max(16, [int][Math]::Round($targetW * ($src.Height / [double]$src.Width)))
        $bmp = New-Object System.Drawing.Bitmap($targetW, $targetH)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.Clear([System.Drawing.Color]::White)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($src, 0, 0, $targetW, $targetH)
        $g.Dispose()

        $widthBytes = [int]($targetW / 8)
        $xL = [byte]($widthBytes -band 0xFF)
        $xH = [byte](($widthBytes -shr 8) -band 0xFF)
        $yL = [byte]($targetH -band 0xFF)
        $yH = [byte](($targetH -shr 8) -band 0xFF)

        $out = New-Object 'System.Collections.Generic.List[byte]'
        $out.AddRange([byte[]]@(0x1D, 0x76, 0x30, 0x00, $xL, $xH, $yL, $yH))
        for ($y = 0; $y -lt $targetH; $y++) {
            for ($xb = 0; $xb -lt $widthBytes; $xb++) {
                [byte]$b = 0
                for ($bit = 0; $bit -lt 8; $bit++) {
                    $px = ($xb * 8) + $bit
                    $c = $bmp.GetPixel($px, $y)
                    $lum = (0.299 * $c.R) + (0.587 * $c.G) + (0.114 * $c.B)
                    if ($lum -lt 175) {
                        $b = [byte]($b -bor (1 -shl (7 - $bit)))
                    }
                }
                $out.Add($b)
            }
        }
        return $out.ToArray()
    } catch {
        return [byte[]]@()
    } finally {
        if ($bmp) { $bmp.Dispose() }
        if ($src) { $src.Dispose() }
    }
}

function Invoke-EscPosTcpPrint {
    param(
        [string]$HostAddress,
        [int]$Port = 9100,
        [int]$PaperWidthMm = 80,
        [string[]]$Lines,
        [string]$TitleLine,
        [switch]$SkipLogo
    )

    $buf = New-Object 'System.Collections.Generic.List[byte]'
    # ESC @ init + ESC t 18 (PC857 Turkish)
    $buf.AddRange([byte[]]@(0x1B, 0x40, 0x1B, 0x74, 0x12))

    if (-not $SkipLogo) {
        $logoFile = Join-Path $scriptDir "bonj-logo.png"
        $raster = Convert-LogoToEscPosRaster -LogoPath $logoFile -PaperWidthMm $PaperWidthMm
        if ($raster.Length -gt 0) {
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01)) # Center
            $buf.AddRange($raster)
            $buf.Add(0x0A)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x00)) # Left
        } elseif ($TitleLine) {
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01, 0x1B, 0x45, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $TitleLine))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00, 0x1B, 0x61, 0x00))
        }
    } elseif ($TitleLine) {
        $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01, 0x1B, 0x45, 0x01))
        $buf.AddRange((ConvertTo-EscPosBytes -Text $TitleLine))
        $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00, 0x1B, 0x61, 0x00))
    }

    foreach ($line in $Lines) {
        if ($line -like "CENTERBIG:*") {
            $txt = $line.Substring(10)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01, 0x1D, 0x21, 0x11, 0x1B, 0x45, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $txt))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00, 0x1D, 0x21, 0x00, 0x1B, 0x61, 0x00))
        } elseif ($line -like "CENTERBOLD:*") {
            $txt = $line.Substring(11)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01, 0x1B, 0x45, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $txt))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00, 0x1B, 0x61, 0x00))
        } elseif ($line -like "CENTER:*") {
            $txt = $line.Substring(7)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $txt))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x61, 0x00))
        } elseif ($line -like "BIG:*") {
            $txt = $line.Substring(4)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x00, 0x1D, 0x21, 0x01, 0x1B, 0x45, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $txt))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00, 0x1D, 0x21, 0x00))
        } elseif ($line -like "BOLD:*") {
            $txt = $line.Substring(5)
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x00, 0x1B, 0x45, 0x01))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $txt))
            $buf.AddRange([byte[]]@(0x0A, 0x1B, 0x45, 0x00))
        } else {
            $buf.AddRange([byte[]]@(0x1B, 0x61, 0x00))
            $buf.AddRange((ConvertTo-EscPosBytes -Text $line))
            $buf.Add(0x0A)
        }
    }

    # 9 LFs (~3.6cm white margin) + 1-dot anchor (prevents firmware blank-skip) + 5 LFs (clears cutter offset) + cut
    $buf.AddRange([byte[]]@(0x1B, 0x61, 0x00, 0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00))
    for ($fi = 0; $fi -lt 9; $fi++) { $buf.Add(0x0A) }
    $buf.AddRange([byte[]]@(0x1B, 0x61, 0x01, 0x2E, 0x0A, 0x1B, 0x61, 0x00))
    for ($fi = 0; $fi -lt 5; $fi++) { $buf.Add(0x0A) }
    $buf.AddRange([byte[]]@(0x1D, 0x56, 0x42, 0x00))

    $payload = $buf.ToArray()
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $ar = $client.BeginConnect($HostAddress, $Port, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne(2500, $false)) {
            throw "Ag yazicisina baglanilamadi (${HostAddress}:${Port} zaman asimi)."
        }
        $client.EndConnect($ar)
        $stream = $client.GetStream()
        $stream.WriteTimeout = 4000
        $stream.Write($payload, 0, $payload.Length)
        $stream.Flush()
        Start-Sleep -Milliseconds 120
    } finally {
        $client.Close()
    }
}

$script:bridgeStartTime = Get-Date
$script:lastWatchdogRun = Get-Date
$script:lastCloudQueuePoll = [DateTime]::MinValue
$script:lastCustomerLaunchAt = [DateTime]::MinValue
$script:lastCashierLaunchAt = [DateTime]::MinValue

function Find-ChromePath {
    $candidates = @(
        (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
        (Join-Path $env:LocalAppData "Google\Chrome\Application\chrome.exe")
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    $cmd = Get-Command chrome.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Ensure-WindowFullscreen {
    param(
        [IntPtr]$Handle,
        [System.Windows.Forms.Screen]$Screen,
        [string]$Label
    )

    if ($Handle -eq [IntPtr]::Zero -or $null -eq $Screen) { return $false }

    $bx = $Screen.Bounds.X
    $by = $Screen.Bounds.Y
    $bw = $Screen.Bounds.Width
    $bh = $Screen.Bounds.Height

    if ([BonjBridgeWin32]::IsTrueFullscreen($Handle, $bx, $by, $bw, $bh)) {
        return $false
    }

    $ix = $bx + 30
    $iy = $by + 30
    $iw = [Math]::Max(800, $bw - 60)
    $ih = [Math]::Max(600, $bh - 60)

    if ([BonjBridgeWin32]::NeedsExitFullscreenForMove($Handle, $bx, $by)) {
        [BonjBridgeWin32]::ForceFocus($Handle)
        Start-Sleep -Milliseconds 120
        [BonjBridgeWin32]::SendF11()
        Start-Sleep -Milliseconds 300
    }

    for ($attempt = 1; $attempt -le 4; $attempt++) {
        if ([BonjBridgeWin32]::IsTrueFullscreen($Handle, $bx, $by, $bw, $bh)) {
            break
        }
        [BonjBridgeWin32]::ForceFocus($Handle)
        Start-Sleep -Milliseconds 120
        [void][BonjBridgeWin32]::MoveWindow($Handle, $ix, $iy, $iw, $ih, $true)
        Start-Sleep -Milliseconds 150
        [BonjBridgeWin32]::SendF11()

        for ($poll = 0; $poll -lt 6; $poll++) {
            Start-Sleep -Milliseconds 150
            if ([BonjBridgeWin32]::IsTrueFullscreen($Handle, $bx, $by, $bw, $bh)) {
                break
            }
        }
    }

    $ok = [BonjBridgeWin32]::IsTrueFullscreen($Handle, $bx, $by, $bw, $bh)
    Write-BridgeLog "$Label tam ekran zorlandi (Basarili: $ok)."
    return $true
}

function Launch-PosChromeWindow {
    param(
        [string]$Url,
        [System.Windows.Forms.Screen]$Screen,
        [string]$ProfileDir,
        [bool]$KioskPrinting,
        [string]$Label
    )

    $chromePath = Find-ChromePath
    if (-not $chromePath -or $null -eq $Screen) { return [IntPtr]::Zero }

    $before = New-Object 'System.Collections.Generic.HashSet[IntPtr]'
    foreach ($w in [BonjBridgeWin32]::GetChromeWindows()) {
        [void]$before.Add($w.Handle)
    }

    $bx = $Screen.Bounds.X
    $by = $Screen.Bounds.Y
    $bw = $Screen.Bounds.Width
    $bh = $Screen.Bounds.Height
    $ix = $bx + 30
    $iy = $by + 30
    $iw = [Math]::Max(800, $bw - 60)
    $ih = [Math]::Max(600, $bh - 60)

    $args = @(
        "--user-data-dir=`"$ProfileDir`"",
        "--app=`"$Url`"",
        "--new-window",
        "--window-position=$ix,$iy",
        "--window-size=$iw,$ih",
        "--touch-events=enabled",
        "--disable-pinch",
        "--overscroll-history-navigation=0",
        "--disable-features=TouchpadOverscrollHistoryNavigation",
        "--autoplay-policy=no-user-gesture-required",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-session-crashed-bubble"
    )
    if ($KioskPrinting) { $args += "--kiosk-printing" }

    Start-Process -FilePath $chromePath -ArgumentList ($args -join " ") | Out-Null

    $newHwnd = [IntPtr]::Zero
    $winDeadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $winDeadline) {
        Start-Sleep -Milliseconds 250
        foreach ($w in [BonjBridgeWin32]::GetChromeWindows()) {
            if (-not $before.Contains($w.Handle)) {
                $newHwnd = $w.Handle
                break
            }
        }
        if ($newHwnd -ne [IntPtr]::Zero) { break }
    }

    if ($newHwnd -eq [IntPtr]::Zero) {
        Write-BridgeLog "UYARI: $Label yeniden acilamadi (pencere bulunamadi)."
        return [IntPtr]::Zero
    }

    Start-Sleep -Milliseconds 450
    [void](Ensure-WindowFullscreen -Handle $newHwnd -Screen $Screen -Label $Label)
    return $newHwnd
}

function Apply-ScreenPlacement {
    param(
        [bool]$AllowReopen = $true,
        [bool]$IncludeCashier = $false
    )

    $cfg = Get-ConfigObject
    $screens = [System.Windows.Forms.Screen]::AllScreens
    if ($screens.Count -eq 0) { return }

    $cIdx = [int]$cfg.cashierScreenIndex
    $mIdx = [int]$cfg.customerScreenIndex
    if ($cIdx -lt 0 -or $cIdx -ge $screens.Count) { $cIdx = 0 }
    if ($mIdx -lt 0 -or $mIdx -ge $screens.Count) {
        $mIdx = if ($screens.Count -gt 1) { 1 } else { 0 }
    }
    if ($screens.Count -ge 2 -and $mIdx -eq $cIdx) {
        $mIdx = if ($cIdx -eq 0) { 1 } else { 0 }
    }

    $profileDir = if ($cfg.profileDir) { [string]$cfg.profileDir } else { "C:\BonjPOS\ChromeProfile" }
    $baseUrl = if ($cfg.baseUrl) { ([string]$cfg.baseUrl).TrimEnd("/") } else { "https://bonjcakestory.com" }
    $adminPath = if ($cfg.adminPath) { [string]$cfg.adminPath } else { "/admin?view=tables" }
    $customerPath = if ($cfg.customerPath) { [string]$cfg.customerPath } else { "/musteri-ekrani" }
    $kioskPrinting = [bool]$cfg.kioskPrinting

    $escapedProfile = [Regex]::Escape($profileDir)
    $posPids = New-Object 'System.Collections.Generic.HashSet[uint32]'
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -match $escapedProfile }
        foreach ($pr in $procs) {
            [void]$posPids.Add([uint32]$pr.ProcessId)
        }
    } catch {}

    $targetWins = @()
    if ($posPids.Count -gt 0) {
        $allWins = [BonjBridgeWin32]::GetChromeWindows()
        foreach ($w in $allWins) {
            if ($posPids.Contains($w.Pid)) {
                $targetWins += $w
            }
        }
    }

    $cashierWin = $null
    $customerWin = $null
    foreach ($w in $targetWins) {
        if ($w.Title -match "M\u00fc\u015fteri Ekran\u0131|Musteri Ekrani|musteri-ekrani") {
            $customerWin = $w
        } else {
            if (-not $cashierWin) { $cashierWin = $w }
        }
    }

    $prevFg = [BonjBridgeWin32]::GetForegroundWindow()
    $changed = $false
    $customerHandle = if ($customerWin) { $customerWin.Handle } else { [IntPtr]::Zero }

    # Only move/fullscreen Main Monitor (Admin POS) when explicitly triggered via /screens/apply, NEVER on watchdog
    if ($IncludeCashier) {
        if ($cashierWin) {
            $sc = $screens[$cIdx]
            $wa = $sc.WorkingArea
            [BonjBridgeWin32]::ForceFocus($cashierWin.Handle)
            Start-Sleep -Milliseconds 100
            [void][BonjBridgeWin32]::MoveWindow($cashierWin.Handle, $wa.X, $wa.Y, $wa.Width, $wa.Height, $true)
            [void][BonjBridgeWin32]::ShowWindow($cashierWin.Handle, 3) # SW_MAXIMIZE
            $changed = $true
        } elseif ($AllowReopen) {
            $now = Get-Date
            if (($now - $script:lastCashierLaunchAt).TotalSeconds -ge 20) {
                $script:lastCashierLaunchAt = $now
                Write-BridgeLog "Admin POS penceresi aciliyor..."
                $launched = Launch-PosChromeWindow -Url "$baseUrl$adminPath" -Screen $screens[$cIdx] -ProfileDir $profileDir -KioskPrinting $kioskPrinting -Label "Admin POS"
                if ($launched -ne [IntPtr]::Zero) {
                    $changed = $true
                }
            }
        }
    }

    # Customer Display (Screen 2) MUST always stay open and true fullscreen
    if ($screens.Count -ge 2 -and $mIdx -ne $cIdx) {
        if ($customerWin) {
            if (Ensure-WindowFullscreen -Handle $customerWin.Handle -Screen $screens[$mIdx] -Label "Musteri Ekrani") {
                $changed = $true
            }
        } elseif ($AllowReopen) {
            $now = Get-Date
            if (($now - $script:lastCustomerLaunchAt).TotalSeconds -ge 15) {
                $script:lastCustomerLaunchAt = $now
                Write-BridgeLog "Watchdog: Musteri Ekrani kapali, 2. ekranda tam ekran aciliyor..."
                $launchedCust = Launch-PosChromeWindow -Url "$baseUrl$customerPath" -Screen $screens[$mIdx] -ProfileDir $profileDir -KioskPrinting $kioskPrinting -Label "Musteri Ekrani"
                if ($launchedCust -ne [IntPtr]::Zero) {
                    $customerHandle = $launchedCust
                    $changed = $true
                }
            }
        }
    }

    if ($changed) {
        Start-Sleep -Milliseconds 120
        if ($prevFg -ne [IntPtr]::Zero -and $prevFg -ne $customerHandle) {
            [BonjBridgeWin32]::ForceFocus($prevFg)
        } elseif ($cashierWin) {
            [BonjBridgeWin32]::ForceFocus($cashierWin.Handle)
        }
    }
}

function Format-Money {
    param([int]$Kurus)
    $tl = $Kurus / 100.0
    return ($tl.ToString("N2") + " TL")
}

function Invoke-ThermalPrint {
    param(
        [string]$PrinterName,
        [int]$PaperWidthMm,
        [string[]]$Lines,
        [string]$TitleLine,
        [switch]$SkipLogo
    )

    if (-not $PrinterName) {
        throw "Yazici secilmedi."
    }

    $netPrinter = Resolve-NetworkPrinter -PrinterName $PrinterName
    if ($netPrinter) {
        $npPort = if ($netPrinter.port) { [int]$netPrinter.port } else { 9100 }
        Invoke-EscPosTcpPrint -HostAddress ([string]$netPrinter.host) -Port $npPort -PaperWidthMm $PaperWidthMm -TitleLine $TitleLine -Lines $Lines -SkipLogo:$SkipLogo
        return
    }

    $logoFile = Join-Path $scriptDir "bonj-logo.png"
    $logoImg = $null
    if ((-not $SkipLogo) -and (Test-Path $logoFile)) {
        try {
            $logoImg = [System.Drawing.Image]::FromFile($logoFile)
        } catch {
            $logoImg = $null
        }
    }

    $widthHundredths = if ($PaperWidthMm -eq 58) { 196 } else { 284 }
    $marginL = 2
    $marginR = 2
    $marginT = 0
    $marginB = 12
    $contentW = [float]($widthHundredths - $marginL - $marginR)

    $doc = New-Object System.Drawing.Printing.PrintDocument
    $doc.PrinterSettings.PrinterName = $PrinterName
    if (-not $doc.PrinterSettings.IsValid) {
        if ($logoImg) { $logoImg.Dispose() }
        throw "Yazici Windows'ta bulunamadi veya gecersiz: $PrinterName"
    }

    $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController

    $fontCenterBig = New-Object System.Drawing.Font("Consolas", 11.5, [System.Drawing.FontStyle]::Bold)
    $fontTitle = New-Object System.Drawing.Font("Consolas", 9.0, [System.Drawing.FontStyle]::Bold)
    $fontBody = New-Object System.Drawing.Font("Consolas", 7.2, [System.Drawing.FontStyle]::Regular)
    $fontBold = New-Object System.Drawing.Font("Consolas", 7.2, [System.Drawing.FontStyle]::Bold)

    $fmtCenter = New-Object System.Drawing.StringFormat
    $fmtCenter.Alignment = [System.Drawing.StringAlignment]::Center
    $fmtLeft = New-Object System.Drawing.StringFormat

    # Measure true height at 100 DPI (same 1/100 inch unit as PrintDocument)
    $measureBmp = New-Object System.Drawing.Bitmap(1, 1)
    $measureBmp.SetResolution(100, 100)
    $measureG = [System.Drawing.Graphics]::FromImage($measureBmp)
    $measureG.PageUnit = [System.Drawing.GraphicsUnit]::Display

    $measureY = [float]$marginT
    if ($logoImg) {
        $drawW = [Math]::Min($contentW * 0.50, 128.0)
        $drawH = $drawW * ($logoImg.Height / [double]$logoImg.Width)
        $measureY += ([float]$drawH + 2)
    } elseif ($TitleLine) {
        $titleSize = $measureG.MeasureString($TitleLine, $fontTitle, [int]$contentW, $fmtCenter)
        $measureY += ($titleSize.Height + 4)
    }

    foreach ($line in $Lines) {
        $f = $fontBody
        $fmt = $fmtLeft
        $txt = $line
        $minH = 13
        $padY = 1
        if ($line -like "CENTERBIG:*") {
            $txt = $line.Substring(10); $f = $fontCenterBig; $fmt = $fmtCenter; $minH = 22; $padY = 4
        } elseif ($line -like "CENTERBOLD:*") {
            $txt = $line.Substring(11); $f = $fontBold; $fmt = $fmtCenter; $minH = 15; $padY = 2
        } elseif ($line -like "CENTER:*") {
            $txt = $line.Substring(7); $f = $fontBody; $fmt = $fmtCenter; $minH = 13; $padY = 2
        } elseif ($line -like "BIG:*") {
            $txt = $line.Substring(4); $f = $fontTitle; $fmt = $fmtLeft; $minH = 18; $padY = 3
        } elseif ($line -like "BOLD:*") {
            $txt = $line.Substring(5); $f = $fontBold; $fmt = $fmtLeft; $minH = 15; $padY = 2
        }
        $sz = $measureG.MeasureString($txt, $f, [int]$contentW, $fmt)
        $h = [Math]::Max($minH, ($sz.Height + 2))
        $measureY += ($h + $padY)
    }

    $measureG.Dispose()
    $measureBmp.Dispose()

    $exactHeight = [int][Math]::Ceiling($measureY + 170)
    $paperSize = New-Object System.Drawing.Printing.PaperSize("BonjThermal", $widthHundredths, [Math]::Max(340, $exactHeight))
    $doc.DefaultPageSettings.PaperSize = $paperSize
    $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins($marginL, $marginR, $marginT, $marginB)
    $doc.OriginAtMargins = $false

    $doc.add_PrintPage({
        param($sender, $ev)
        $g = $ev.Graphics
        $x = [float]$marginL
        $y = [float]$marginT
        $w = [float]$contentW
        $brush = [System.Drawing.Brushes]::Black

        if ($logoImg) {
            $drawW = [Math]::Min($w * 0.50, 128.0)
            $drawH = $drawW * ($logoImg.Height / [double]$logoImg.Width)
            $drawX = $x + (($w - $drawW) / 2.0)
            $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $g.DrawImage($logoImg, [float]$drawX, [float]$y, [float]$drawW, [float]$drawH)
            $y += ([float]$drawH + 2)
        } elseif ($TitleLine) {
            $titleSize = $g.MeasureString($TitleLine, $fontTitle, [int]$w, $fmtCenter)
            $rect = New-Object System.Drawing.RectangleF($x, $y, $w, ($titleSize.Height + 4))
            $g.DrawString($TitleLine, $fontTitle, $brush, $rect, $fmtCenter)
            $y += ($titleSize.Height + 4)
        }

        foreach ($line in $Lines) {
            $f = $fontBody
            $fmt = $fmtLeft
            $txt = $line
            $minH = 13
            $padY = 1
            if ($line -like "CENTERBIG:*") {
                $txt = $line.Substring(10); $f = $fontCenterBig; $fmt = $fmtCenter; $minH = 22; $padY = 4
            } elseif ($line -like "CENTERBOLD:*") {
                $txt = $line.Substring(11); $f = $fontBold; $fmt = $fmtCenter; $minH = 15; $padY = 2
            } elseif ($line -like "CENTER:*") {
                $txt = $line.Substring(7); $f = $fontBody; $fmt = $fmtCenter; $minH = 13; $padY = 2
            } elseif ($line -like "BIG:*") {
                $txt = $line.Substring(4); $f = $fontTitle; $fmt = $fmtLeft; $minH = 18; $padY = 3
            } elseif ($line -like "BOLD:*") {
                $txt = $line.Substring(5); $f = $fontBold; $fmt = $fmtLeft; $minH = 15; $padY = 2
            }
            $sz = $g.MeasureString($txt, $f, [int]$w, $fmt)
            $h = [Math]::Max($minH, ($sz.Height + 2))
            $rect = New-Object System.Drawing.RectangleF($x, $y, $w, $h)
            $g.DrawString($txt, $f, $brush, $rect, $fmt)
            $y += ($h + $padY)
        }

        # Anchor >=3.6cm (142 hundredths) below footer so thermal cutters never clip bottom content
        $feedRect = New-Object System.Drawing.RectangleF($x, ($y + 142), $w, 12)
        $g.DrawString(".", $fontBody, $brush, $feedRect, $fmtCenter)

        $ev.HasMorePages = $false
    })

    try {
        $doc.Print()
    } finally {
        if ($logoImg) { $logoImg.Dispose() }
        $fmtCenter.Dispose()
        $fmtLeft.Dispose()
        $fontCenterBig.Dispose()
        $fontTitle.Dispose()
        $fontBody.Dispose()
        $fontBold.Dispose()
        $doc.Dispose()
    }
}

function Wrap-ReceiptText {
    param(
        [string]$Text,
        [int]$MaxCols = 48
    )
    if (-not $Text) { return @() }
    $clean = ($Text -replace "\s+", " ").Trim()
    if (-not $clean) { return @() }
    $out = New-Object 'System.Collections.Generic.List[string]'
    while ($clean.Length -gt $MaxCols) {
        $splitAt = $clean.LastIndexOf(" ", $MaxCols)
        if ($splitAt -le 0) { $splitAt = $MaxCols }
        $out.Add($clean.Substring(0, $splitAt).TrimEnd())
        $clean = $clean.Substring($splitAt).TrimStart()
    }
    if ($clean.Length -gt 0) {
        $out.Add($clean)
    }
    return $out.ToArray()
}

function Format-ReceiptTimestamp {
    param([string]$IsoValue)
    if ($IsoValue) {
        try {
            $dto = [DateTimeOffset]::Parse($IsoValue)
            return $dto.ToLocalTime().ToString("dd.MM.yyyy HH:mm")
        } catch {}
    }
    return (Get-Date).ToString("dd.MM.yyyy HH:mm")
}

function Build-ReceiptLines {
    param($Payload, [int]$PaperWidthMm)
    $isCounterPrep = ($Payload.target -eq "counter") -or ($Payload.prepStation -eq "counter")
    $isPrepSlip = ($Payload.target -eq "kitchen") -or $isCounterPrep
    $cols = if ($PaperWidthMm -eq 58) { 28 } else { 44 }
    $padL = "  "
    $eqSep = "CENTER:" + ("=" * $cols)
    $dashSep = "CENTER:" + ("-" * $cols)
    $lines = New-Object 'System.Collections.Generic.List[string]'

    $orderTimeStr = Format-ReceiptTimestamp -IsoValue ([string]$Payload.openedAt)
    $actorLabel = if ($Payload.actorName) { [string]$Payload.actorName } else { "Kasa" }

    if ($isPrepSlip) {
        $stationBanner = if ($isCounterPrep) { "BONJ TEZGAH" } else { "BONJ MUTFAK" }
        $stationTicketTitle = if ($isCounterPrep) { "TEZGAH FISI" } else { "MUTFAK FISI" }
        $stationFooter = if ($isCounterPrep) { "Bonj Tezgah - Hazirlama Fisi" } else { "Bonj Mutfak - Hazirlama Fisi" }

        $lines.Add("CENTERBIG:$stationBanner")
        $tableHeadline = if ($Payload.tableZone) { "$($Payload.tableName)  |  $($Payload.tableZone)" } else { "$($Payload.tableName)" }
        $lines.Add("CENTERBOLD:$tableHeadline")
        if ($Payload.ticketNumber) {
            $lines.Add("CENTERBOLD:$stationTicketTitle #$($Payload.ticketNumber)")
        }
        $lines.Add($eqSep)
        $lines.Add("${padL}Masa    : $($Payload.tableName) ($($Payload.tableZone))")
        $lines.Add("${padL}Garson  : $actorLabel")
        $lines.Add("${padL}Saat    : $orderTimeStr")
        if ([int]$Payload.guestCount -gt 0) {
            $lines.Add("${padL}Kisi    : $($Payload.guestCount)")
        }
        if ($Payload.customerName -and ([string]$Payload.customerName -ne $actorLabel) -and (-not ([string]$Payload.customerName).StartsWith("Garson:"))) {
            $lines.Add("${padL}Musteri : $($Payload.customerName)")
        }
        $lines.Add($eqSep)
        $lines.Add("CENTERBOLD:SIPARIS KALEMLERI")
        $lines.Add($dashSep)

        foreach ($item in $Payload.items) {
            $itemText = "{0}x {1}" -f $item.quantity, $item.productName
            foreach ($wrapped in (Wrap-ReceiptText -Text $itemText -MaxCols $cols)) {
                $lines.Add("BIG:${padL}$wrapped")
            }
            if ($item.note) {
                $noteLines = Wrap-ReceiptText -Text ("NOT: " + [string]$item.note) -MaxCols ($cols - 4)
                foreach ($nl in $noteLines) {
                    $lines.Add("BOLD:${padL}  >> $nl")
                }
            }
        }

        if ($Payload.note) {
            $lines.Add($dashSep)
            $lines.Add("BOLD:${padL}GENEL SIPARIS NOTU:")
            foreach ($gnl in (Wrap-ReceiptText -Text ([string]$Payload.note) -MaxCols ($cols - 2))) {
                $lines.Add("BOLD:${padL}  $gnl")
            }
        }

        $lines.Add($eqSep)
        $lines.Add("CENTER:Giris: $orderTimeStr")
        $lines.Add("CENTER:$stationFooter")
        return @{
            Title = ""
            SkipLogo = $true
            Lines = $lines.ToArray()
        }
    } else {
        $lines.Add("CENTERBOLD:MASA ADISYON FISI")
        $lines.Add("CENTERBOLD:$($Payload.tableZone) - $($Payload.tableName)")
        $lines.Add($eqSep)
        $lines.Add("${padL}Tarih   : $orderTimeStr")
        if ([int]$Payload.guestCount -gt 0) {
            $lines.Add("${padL}Kisi    : $($Payload.guestCount)")
        }
        if ($Payload.actorName) {
            $lines.Add("${padL}Personel: $($Payload.actorName)")
        }
        if ($Payload.customerName) {
            $lines.Add("${padL}Musteri : $($Payload.customerName)")
        }
        if ($Payload.paymentMethod) {
            $lines.Add("${padL}Odeme   : $($Payload.paymentMethod)")
        }
        $lines.Add($dashSep)
        foreach ($item in $Payload.items) {
            $qtyName = "{0}x {1}" -f $item.quantity, $item.productName
            $amt = Format-Money -Kurus ([int]$item.lineTotalInKurus)
            $pad = [Math]::Max(1, $cols - $qtyName.Length - $amt.Length)
            if ($qtyName.Length + $amt.Length + 1 -le $cols) {
                $lines.Add($padL + $qtyName + (" " * $pad) + $amt)
            } else {
                foreach ($wn in (Wrap-ReceiptText -Text $qtyName -MaxCols $cols)) {
                    $lines.Add($padL + $wn)
                }
                $lines.Add($padL + (" " * [Math]::Max(0, $cols - $amt.Length)) + $amt)
            }
            if ($item.note) {
                foreach ($nl in (Wrap-ReceiptText -Text ("Not: " + [string]$item.note) -MaxCols ($cols - 3))) {
                    $lines.Add("${padL}   $nl")
                }
            }
        }
        $lines.Add($dashSep)
        $subStr = Format-Money -Kurus ([int]$Payload.subtotalInKurus)
        $lines.Add($padL + "Ara Toplam" + (" " * [Math]::Max(1, $cols - 10 - $subStr.Length)) + $subStr)
        if ([int]$Payload.discountInKurus -gt 0) {
            $discStr = "-" + (Format-Money -Kurus ([int]$Payload.discountInKurus))
            $lines.Add($padL + "Indirim" + (" " * [Math]::Max(1, $cols - 7 - $discStr.Length)) + $discStr)
        }
        $totStr = Format-Money -Kurus ([int]$Payload.totalInKurus)
        $lines.Add("BOLD:" + $padL + "TOPLAM" + (" " * [Math]::Max(1, $cols - 6 - $totStr.Length)) + $totStr)
        if ($Payload.note) {
            $lines.Add($dashSep)
            foreach ($cnl in (Wrap-ReceiptText -Text ("Not: " + [string]$Payload.note) -MaxCols $cols)) {
                $lines.Add("BOLD:${padL}$cnl")
            }
        }
        $lines.Add($eqSep)
        $lines.Add("CENTER:Tesekkur ederiz - bonj")
        return @{
            Title = "bonj cake story"
            SkipLogo = $false
            Lines = $lines.ToArray()
        }
    }
}

function Invoke-CloudQueueJsonPost {
    param(
        [string]$Url,
        [string]$Token,
        $BodyObject,
        [int]$TimeoutMs = 4500
    )
    $reqWeb = [System.Net.HttpWebRequest]::Create($Url)
    $reqWeb.Method = "POST"
    $reqWeb.ContentType = "application/json; charset=utf-8"
    $reqWeb.Accept = "application/json"
    $reqWeb.Timeout = $TimeoutMs
    $reqWeb.ReadWriteTimeout = $TimeoutMs
    $reqWeb.Headers.Add("X-Bonj-Bridge-Token", $Token)

    $jsonStr = $BodyObject | ConvertTo-Json -Depth 6 -Compress
    $reqBytes = [System.Text.Encoding]::UTF8.GetBytes($jsonStr)
    $reqWeb.ContentLength = $reqBytes.Length

    $reqStream = $reqWeb.GetRequestStream()
    try {
        $reqStream.Write($reqBytes, 0, $reqBytes.Length)
    } finally {
        $reqStream.Close()
    }

    $respWeb = $reqWeb.GetResponse()
    try {
        $respStream = $respWeb.GetResponseStream()
        $sr = New-Object System.IO.StreamReader($respStream, [System.Text.Encoding]::UTF8)
        try {
            $respText = $sr.ReadToEnd()
        } finally {
            $sr.Close()
        }
        if (-not $respText) { return $null }
        return ($respText | ConvertFrom-Json)
    } finally {
        $respWeb.Close()
    }
}

function Invoke-CloudPrintQueuePoll {
    try {
        $cfg = Get-ConfigObject
        $token = if ($cfg.PSObject.Properties["bridgeToken"] -and $cfg.bridgeToken) {
            ([string]$cfg.bridgeToken).Trim()
        } else {
            ""
        }
        if (-not $token) { return }

        $base = if ($cfg.PSObject.Properties["baseUrl"] -and $cfg.baseUrl) {
            ([string]$cfg.baseUrl).TrimEnd("/")
        } else {
            "https://bonjcakestory.com"
        }
        if (-not $base) { return }

        $claimResp = Invoke-CloudQueueJsonPost -Url "$base/api/pos/print-queue" -Token $token -BodyObject @{ action = "claim" } -TimeoutMs 4500
        if (-not $claimResp -or -not $claimResp.ok -or -not $claimResp.jobs) { return }

        $jobsList = @($claimResp.jobs)
        if ($jobsList.Count -eq 0) { return }

        $printedTickets = @()
        $printedOrderKeys = @()
        $releaseTickets = @()
        $releaseOrderKeys = @()
        $defaultKitchen = if ($cfg.kitchenPrinterName) { ([string]$cfg.kitchenPrinterName).Trim() } else { "" }
        $defaultCashier = if ($cfg.cashierPrinterName) { ([string]$cfg.cashierPrinterName).Trim() } else { "" }

        foreach ($job in $jobsList) {
            $jobId = [int]$job.id
            $jobKind = [string]$job.kind
            $jobStation = if ($job.station -eq "counter") { "counter" } else { "kitchen" }
            $ordKey = if ($job.ackKey) { [string]$job.ackKey } else { "${jobId}:${jobStation}" }
            $pl = $job.payload
            $fallbackPrinter = if ($jobStation -eq "counter") { $defaultCashier } else { $defaultKitchen }
            $pName = if ($pl -and $pl.printerName) { ([string]$pl.printerName).Trim() } else { $fallbackPrinter }
            $pw = if ($pl -and $pl.paperWidthMm) { [int]$pl.paperWidthMm } elseif ($cfg.paperWidthMm) { [int]$cfg.paperWidthMm } else { 80 }

            if (-not $pName) {
                if ($jobKind -eq "ticket") { $releaseTickets += $jobId } else { $releaseOrderKeys += $ordKey }
                continue
            }

            try {
                $built = Build-ReceiptLines -Payload $pl -PaperWidthMm $pw
                Invoke-ThermalPrint -PrinterName $pName -PaperWidthMm $pw -TitleLine $built.Title -Lines $built.Lines -SkipLogo:([bool]$built.SkipLogo)
                if ($jobKind -eq "ticket") { $printedTickets += $jobId } else { $printedOrderKeys += $ordKey }
                Write-BridgeLog "Bulut hazirlik fisi yazdirildi ($jobStation): $($job.label) -> $pName"
            } catch {
                if ($jobKind -eq "ticket") { $releaseTickets += $jobId } else { $releaseOrderKeys += $ordKey }
                Write-BridgeLog "Bulut hazirlik fisi hatasi ($($job.label)): $($_.Exception.Message)"
            }
        }

        [void](Invoke-CloudQueueJsonPost -Url "$base/api/pos/print-queue" -Token $token -BodyObject @{
            action = "ack"
            printedTicketIds = $printedTickets
            printedOrderKeys = $printedOrderKeys
            releaseTicketIds = $releaseTickets
            releaseOrderKeys = $releaseOrderKeys
        } -TimeoutMs 4500)
    } catch {
        # Silent retry on next poll interval
    }
}

$cfgInit = Get-ConfigObject
$port = if ($cfgInit.bridgePort) { [int]$cfgInit.bridgePort } else { 4895 }
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$port/")

try {
    $listener.Start()
} catch {
    Write-BridgeLog "Dinleme baslatilamadi (port $port mesgul olabilir): $($_.Exception.Message)"
    exit 0
}

Write-BridgeLog "Bonj POS Donanim Koprusu baslatildi: http://127.0.0.1:$port/"

function Send-JsonResponse {
    param(
        [System.Net.HttpListenerContext]$Ctx,
        [int]$StatusCode,
        $BodyObject
    )
    $res = $Ctx.Response
    $res.StatusCode = $StatusCode
    $origin = $Ctx.Request.Headers["Origin"]
    if ($origin) {
        $res.Headers["Access-Control-Allow-Origin"] = $origin
    } else {
        $res.Headers["Access-Control-Allow-Origin"] = "*"
    }
    $res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    $res.Headers["Access-Control-Allow-Headers"] = "Content-Type"
    $res.Headers["Access-Control-Allow-Private-Network"] = "true"
    $res.ContentType = "application/json; charset=utf-8"

    $json = $BodyObject | ConvertTo-Json -Depth 6
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
    $res.OutputStream.Close()
}

$asyncCtx = $null
while ($listener.IsListening) {
    try {
        if ($null -eq $asyncCtx) {
            $asyncCtx = $listener.BeginGetContext($null, $null)
        }
        $signaled = $asyncCtx.AsyncWaitHandle.WaitOne(2500)
        $nowLoop = Get-Date
        if (($nowLoop - $script:lastCloudQueuePoll).TotalSeconds -ge 2.4) {
            $script:lastCloudQueuePoll = $nowLoop
            Invoke-CloudPrintQueuePoll
        }
        if (-not $signaled) {
            $now = Get-Date
            $pauseFile = Join-Path $scriptDir "watchdog.paused"
            if (-not (Test-Path $pauseFile)) {
                if ((($now - $script:bridgeStartTime).TotalSeconds -ge 15) -and (($now - $script:lastWatchdogRun).TotalSeconds -ge 12)) {
                    $script:lastWatchdogRun = $now
                    try {
                        Apply-ScreenPlacement -AllowReopen $true -IncludeCashier $false
                    } catch {
                        Write-BridgeLog "Watchdog hatasi: $($_.Exception.Message)"
                    }
                }
            }
            continue
        }

        $ctx = $listener.EndGetContext($asyncCtx)
        $asyncCtx = $null
        $req = $ctx.Request
        $path = $req.Url.AbsolutePath.TrimEnd("/").ToLowerInvariant()

        if ($req.HttpMethod -eq "OPTIONS") {
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{ ok = $true }
            continue
        }

        if ($req.HttpMethod -eq "GET" -and $path -eq "/health") {
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{
                ok = $true
                hostname = $env:COMPUTERNAME
                os = [System.Environment]::OSVersion.VersionString
            }
            continue
        }

        if ($req.HttpMethod -eq "GET" -and $path -eq "/hardware") {
            $cfg = Get-ConfigObject
            $monitors = Get-MonitorsList
            $printers = Get-PrintersList
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{
                ok = $true
                hostname = $env:COMPUTERNAME
                os = [System.Environment]::OSVersion.VersionString
                monitors = $monitors
                printers = $printers
                config = @{
                    cashierScreenIndex = [int]$cfg.cashierScreenIndex
                    customerScreenIndex = [int]$cfg.customerScreenIndex
                    cashierPrinterName = [string]$cfg.cashierPrinterName
                    kitchenPrinterName = [string]$cfg.kitchenPrinterName
                    paperWidthMm = if ([int]$cfg.paperWidthMm -eq 58) { 58 } else { 80 }
                    swapScreens = [bool]$cfg.swapScreens
                }
            }
            continue
        }

        $bodyObj = $null
        if ($req.HasEntityBody) {
            $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
            $rawBody = $reader.ReadToEnd()
            $reader.Close()
            if ($rawBody) {
                $bodyObj = $rawBody | ConvertFrom-Json
            }
        }

        if ($req.HttpMethod -eq "POST" -and $path -eq "/config") {
            $cfg = Get-ConfigObject
            if ($null -ne $bodyObj.cashierScreenIndex) { $cfg.cashierScreenIndex = [int]$bodyObj.cashierScreenIndex }
            if ($null -ne $bodyObj.customerScreenIndex) { $cfg.customerScreenIndex = [int]$bodyObj.customerScreenIndex }
            if ($null -ne $bodyObj.cashierPrinterName) { $cfg.cashierPrinterName = [string]$bodyObj.cashierPrinterName }
            if ($null -ne $bodyObj.kitchenPrinterName) { $cfg.kitchenPrinterName = [string]$bodyObj.kitchenPrinterName }
            if ($null -ne $bodyObj.paperWidthMm) {
                $cfg.paperWidthMm = if ([int]$bodyObj.paperWidthMm -eq 58) { 58 } else { 80 }
            }
            if ($bodyObj.PSObject.Properties["bridgeToken"] -and $bodyObj.bridgeToken) {
                $tokVal = ([string]$bodyObj.bridgeToken).Trim()
                if ($tokVal) {
                    $cfg | Add-Member -NotePropertyName "bridgeToken" -NotePropertyValue $tokVal -Force
                }
            }
            if ($bodyObj.PSObject.Properties["baseUrl"] -and $bodyObj.baseUrl) {
                $urlVal = ([string]$bodyObj.baseUrl).Trim().TrimEnd("/")
                if ($urlVal) {
                    $cfg | Add-Member -NotePropertyName "baseUrl" -NotePropertyValue $urlVal -Force
                }
            }
            $cfg.swapScreens = $false
            Save-ConfigObject -Config $cfg
            Write-BridgeLog "Config guncellendi."
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{ ok = $true }
            continue
        }

        if ($req.HttpMethod -eq "POST" -and $path -eq "/printers/network") {
            $npHost = ([string]$bodyObj.host).Trim()
            if (-not ($npHost -match "^[0-9]{1,3}(\.[0-9]{1,3}){3}$")) {
                throw "Gecerli bir IPv4 adresi girin (orn: 192.168.123.100)."
            }
            $npPort = if ($bodyObj.port) { [int]$bodyObj.port } else { 9100 }
            $npName = ([string]$bodyObj.name).Trim()
            if (-not $npName) {
                $npName = "Ethernet Yazici ($npHost)"
            }
            $reachable = Test-TcpPort -HostAddress $npHost -Port $npPort -TimeoutMs 1500
            if (-not $reachable -and -not [bool]$bodyObj.allowOffline) {
                throw "Yaziciya ag uzerinden ulasilamadi (${npHost}:${npPort}). PC ile yazici farkli alt agda ise AgYazicisiKur.bat'i calistirin."
            }

            $cfg = Get-ConfigObject
            $existingNet = @()
            if ($null -ne $cfg.networkPrinters) {
                foreach ($item in @($cfg.networkPrinters)) {
                    if ([string]$item.host -ne $npHost -and [string]$item.name -ne $npName) {
                        $existingNet += $item
                    }
                }
            }
            $newEntry = [PSCustomObject]@{
                name = $npName
                host = $npHost
                port = $npPort
            }
            $existingNet += $newEntry
            if ($cfg.PSObject.Properties["networkPrinters"]) {
                $cfg.networkPrinters = $existingNet
            } else {
                $cfg | Add-Member -NotePropertyName "networkPrinters" -NotePropertyValue $existingNet
            }
            if ($bodyObj.assignRole -eq "kitchen") {
                $cfg.kitchenPrinterName = $npName
            } elseif ($bodyObj.assignRole -eq "cashier") {
                $cfg.cashierPrinterName = $npName
            }
            Save-ConfigObject -Config $cfg
            Write-BridgeLog "Ag yazicisi eklendi: $npName (${npHost}:${npPort})"
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{
                ok = $true
                printer = $newEntry
                connected = [bool]$reachable
            }
            continue
        }

        if ($req.HttpMethod -eq "POST" -and $path -eq "/screens/apply") {
            Apply-ScreenPlacement -AllowReopen $true -IncludeCashier $true
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{ ok = $true }
            continue
        }

        if ($req.HttpMethod -eq "POST" -and $path -eq "/print/test") {
            $cfg = Get-ConfigObject
            $target = if ($bodyObj.target -eq "kitchen") { "kitchen" } else { "cashier" }
            $printerName = if ($bodyObj.printerName) {
                [string]$bodyObj.printerName
            } elseif ($target -eq "kitchen") {
                [string]$cfg.kitchenPrinterName
            } else {
                [string]$cfg.cashierPrinterName
            }
            $pw = if ($bodyObj.paperWidthMm) { [int]$bodyObj.paperWidthMm } elseif ($cfg.paperWidthMm) { [int]$cfg.paperWidthMm } else { 80 }
            $roleLabel = if ($target -eq "kitchen") { "MUTFAK YAZICISI TESTI" } else { "KASA YAZICISI TESTI" }
            $lines = @(
                "BOLD:$roleLabel",
                "Bilgisayar: $env:COMPUTERNAME",
                "Yazici    : $printerName",
                "Rulo      : ${pw}mm",
                "Tarih     : $((Get-Date).ToString('dd.MM.yyyy HH:mm:ss'))",
                "--------------------------------",
                "Baglanti basarili - bonj POS"
            )
            Invoke-ThermalPrint -PrinterName $printerName -PaperWidthMm $pw -TitleLine "bonj cake story" -Lines $lines
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{ ok = $true; printerName = $printerName }
            continue
        }

        if ($req.HttpMethod -eq "POST" -and $path -eq "/print/receipt") {
            $cfg = Get-ConfigObject
            $isCounterTarget = ($bodyObj.target -eq "counter") -or ($bodyObj.prepStation -eq "counter")
            $target = if ($isCounterTarget) { "counter" } elseif ($bodyObj.target -eq "kitchen") { "kitchen" } else { "cashier" }
            $printerName = if ($bodyObj.printerName) {
                [string]$bodyObj.printerName
            } elseif ($target -eq "kitchen") {
                [string]$cfg.kitchenPrinterName
            } else {
                [string]$cfg.cashierPrinterName
            }
            $pw = if ($bodyObj.paperWidthMm) { [int]$bodyObj.paperWidthMm } elseif ($cfg.paperWidthMm) { [int]$cfg.paperWidthMm } else { 80 }
            $built = Build-ReceiptLines -Payload $bodyObj -PaperWidthMm $pw
            Invoke-ThermalPrint -PrinterName $printerName -PaperWidthMm $pw -TitleLine $built.Title -Lines $built.Lines -SkipLogo:([bool]$built.SkipLogo)
            Send-JsonResponse -Ctx $ctx -StatusCode 200 -BodyObject @{ ok = $true; printerName = $printerName }
            continue
        }

        Send-JsonResponse -Ctx $ctx -StatusCode 404 -BodyObject @{ error = "Bilinmeyen endpoint." }
    } catch {
        Write-BridgeLog "Hata: $($_.Exception.Message)"
        try {
            Send-JsonResponse -Ctx $ctx -StatusCode 400 -BodyObject @{ error = $_.Exception.Message }
        } catch {}
    }
}
