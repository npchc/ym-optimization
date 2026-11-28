import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
    const opts = {
        runs: 3,
        warmupSec: 15,
        sampleSec: 10,
        configs: ['baseline', 'balanced', 'ultra'],
        port: 9229,
        outPath: path.join(rootDir, 'dist', 'bench-results.json'),
        exePath: null,
        pulseSyncExe: null,
        forceKill: false,
    };
    for (const arg of argv) {
        if (arg.startsWith('--runs=')) opts.runs = Math.max(1, Number(arg.slice(7)) || 3);
        else if (arg.startsWith('--warmup=')) opts.warmupSec = Math.max(3, Number(arg.slice(9)) || 15);
        else if (arg.startsWith('--sample=')) opts.sampleSec = Math.max(4, Number(arg.slice(9)) || 10);
        else if (arg.startsWith('--configs=')) {
            opts.configs = arg
                .slice(10)
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
        } else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7)) || 9229;
        else if (arg.startsWith('--out=')) opts.outPath = path.resolve(rootDir, arg.slice(6));
        else if (arg.startsWith('--exe=')) opts.exePath = path.resolve(arg.slice(6));
        else if (arg.startsWith('--pulsesync=')) opts.pulseSyncExe = path.resolve(arg.slice(12));
        else if (arg === '--force-kill') opts.forceKill = true;
    }
    return opts;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function median(values) {
    if (!values || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(val, digits = 2) {
    const f = 10 ** digits;
    return Math.round((Number(val) || 0) * f) / f;
}

function runPsJson(script) {
    const wrapped = `$ProgressPreference='SilentlyContinue'; ${script}`;
    const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', wrapped],
        { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    ).trim();
    if (!out) return null;
    return JSON.parse(out);
}

/**
 * Minimal pure-Node RFC6455 WebSocket client for localhost CDP (compatible with Node >= 20).
 */
class CdpClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.socket = null;
        this.nextId = 1;
        this.pending = new Map();
        this.buffer = Buffer.alloc(0);
    }

    async connect() {
        const u = new URL(this.wsUrl);
        const port = Number(u.port) || 80;
        const host = u.hostname || '127.0.0.1';
        const key = crypto.randomBytes(16).toString('base64');

        await new Promise((resolve, reject) => {
            const sock = net.createConnection({ host, port });
            this.socket = sock;
            let upgraded = false;

            const onError = err => {
                if (!upgraded) reject(err);
            };
            sock.once('error', onError);

            sock.on('connect', () => {
                const req = [
                    `GET ${u.pathname}${u.search} HTTP/1.1`,
                    `Host: ${host}:${port}`,
                    'Upgrade: websocket',
                    'Connection: Upgrade',
                    `Sec-WebSocket-Key: ${key}`,
                    'Sec-WebSocket-Version: 13',
                    '',
                    '',
                ].join('\r\n');
                sock.write(req);
            });

            sock.on('data', chunk => {
                this.buffer = Buffer.concat([this.buffer, chunk]);
                if (!upgraded) {
                    const hdrEnd = this.buffer.indexOf('\r\n\r\n');
                    if (hdrEnd === -1) return;
                    const hdr = this.buffer.slice(0, hdrEnd).toString('utf8');
                    this.buffer = this.buffer.slice(hdrEnd + 4);
                    if (!hdr.includes('101')) {
                        reject(new Error(`WebSocket upgrade failed: ${hdr.split('\r\n')[0]}`));
                        return;
                    }
                    upgraded = true;
                    sock.removeListener('error', onError);
                    resolve();
                }
                this.drainFrames();
            });

            sock.on('close', () => {
                for (const [, { reject: rej }] of this.pending) {
                    rej(new Error('CDP socket closed'));
                }
                this.pending.clear();
            });
        });
    }

    drainFrames() {
        while (this.buffer.length >= 2) {
            const b0 = this.buffer[0];
            const b1 = this.buffer[1];
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f;
            let offset = 2;

            if (len === 126) {
                if (this.buffer.length < 4) return;
                len = this.buffer.readUInt16BE(2);
                offset = 4;
            } else if (len === 127) {
                if (this.buffer.length < 10) return;
                len = Number(this.buffer.readBigUInt64BE(2));
                offset = 10;
            }

            if (masked) offset += 4;
            if (this.buffer.length < offset + len) return;

            const payload = this.buffer.slice(offset, offset + len);
            this.buffer = this.buffer.slice(offset + len);

            if (opcode === 0x08) {
                this.close();
                return;
            }
            if (opcode === 0x09) {
                this.sendFrame(0x0a, payload);
                continue;
            }
            if (opcode === 0x01 || opcode === 0x00) {
                try {
                    const msg = JSON.parse(payload.toString('utf8'));
                    if (msg.id && this.pending.has(msg.id)) {
                        const { resolve, reject } = this.pending.get(msg.id);
                        this.pending.delete(msg.id);
                        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
                        else resolve(msg.result);
                    }
                } catch {
                    // ignore malformed frames
                }
            }
        }
    }

    sendFrame(opcode, payloadBuf) {
        const len = payloadBuf.length;
        const mask = crypto.randomBytes(4);
        let header;
        if (len < 126) {
            header = Buffer.alloc(6);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | len;
            mask.copy(header, 2);
        } else if (len < 65536) {
            header = Buffer.alloc(8);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
            mask.copy(header, 4);
        } else {
            header = Buffer.alloc(14);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 127;
            header.writeBigUInt64BE(BigInt(len), 2);
            mask.copy(header, 10);
        }

        const maskedPayload = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) {
            maskedPayload[i] = payloadBuf[i] ^ mask[i & 3];
        }
        this.socket.write(Buffer.concat([header, maskedPayload]));
    }

    send(method, params = {}) {
        const id = this.nextId++;
        const body = JSON.stringify({ id, method, params });
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.sendFrame(0x01, Buffer.from(body, 'utf8'));
        });
    }

    async evalExpr(expression) {
        const res = await this.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text || 'Runtime.evaluate exception');
        }
        return res.result?.value;
    }

    close() {
        try {
            this.socket?.destroy();
        } catch {
            // ignore
        }
        this.socket = null;
    }
}

function findYandexExe(explicitPath) {
    if (explicitPath) {
        if (!fs.existsSync(explicitPath)) throw new Error(`Executable not found: ${explicitPath}`);
        return explicitPath;
    }
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) throw new Error('LOCALAPPDATA is not set');
    const candidates = [
        path.join(localAppData, 'Programs', 'YandexMusic', 'Яндекс Музыка.exe'),
        path.join(localAppData, 'Programs', 'YandexMusicMod', 'Яндекс Музыка.exe'),
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    throw new Error(`Yandex Music executable not found. Checked: ${candidates.join(', ')}`);
}

function findPulseSyncExe(explicitPath) {
    if (explicitPath) {
        if (!fs.existsSync(explicitPath)) throw new Error(`PulseSync executable not found: ${explicitPath}`);
        return explicitPath;
    }
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) throw new Error('LOCALAPPDATA is not set');
    const psBase = path.join(localAppData, 'Programs', 'PulseSync');
    if (fs.existsSync(psBase)) {
        const appDirs = fs
            .readdirSync(psBase, { withFileTypes: true })
            .filter(d => d.isDirectory() && d.name.startsWith('app-'))
            .map(d => path.join(psBase, d.name, 'PulseSync.exe'))
            .filter(p => fs.existsSync(p))
            .sort()
            .reverse();
        if (appDirs.length > 0) return appDirs[0];
    }
    throw new Error(`PulseSync.exe not found under ${psBase}`);
}

function listInstalledPulseSyncAddons() {
    const appData = process.env.APPDATA;
    if (!appData) return [];
    const addonsDir = path.join(appData, 'PulseSync', 'addons');
    if (!fs.existsSync(addonsDir)) return [];
    const list = [];
    for (const entry of fs.readdirSync(addonsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.includes('__bench_bak')) continue;
        const metaPath = path.join(addonsDir, entry.name, 'metadata.json');
        if (!fs.existsSync(metaPath)) continue;
        try {
            const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            list.push({ id: m.id || entry.name, name: m.name || entry.name, type: m.type || 'unknown' });
        } catch {
            // ignore invalid addon metadata
        }
    }
    return list;
}

function collectHardwareMetadata(exePath) {
    const safeExe = exePath.replace(/'/g, "''");
    const hw = runPsJson(`
        $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, NumberOfCores, NumberOfLogicalProcessors;
        $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { [PSCustomObject]@{ Name = $_.Name; Driver = $_.DriverVersion } });
        $os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version;
        $ver = (Get-Item -LiteralPath '${safeExe}').VersionInfo.ProductVersion;
        [PSCustomObject]@{ cpu = $cpu; gpus = $gpus; os = $os; exeVersion = $ver } | ConvertTo-Json -Depth 4 -Compress
    `);
    return {
        hostname: os.hostname(),
        nodeVersion: process.version,
        totalRamGb: round(os.totalmem() / 1024 ** 3, 1),
        exePath,
        exeVersion: hw?.exeVersion || 'unknown',
        os: hw?.os ? `${hw.os.Caption} (${hw.os.Version})` : `${os.type()} ${os.release()}`,
        cpu: hw?.cpu?.Name?.trim() || 'unknown',
        cores: hw?.cpu?.NumberOfCores || 0,
        logicalProcessors: hw?.cpu?.NumberOfLogicalProcessors || os.cpus().length,
        gpus: hw?.gpus || [],
        addonsPresent: listInstalledPulseSyncAddons(),
    };
}

function checkExistingProcesses() {
    const procs = runPsJson(`
        $p = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Яндекс Музыка.exe' -or $_.Name -eq 'PulseSync.exe' } | Select-Object ProcessId, Name);
        ConvertTo-Json -InputObject $p -Compress
    `);
    return Array.isArray(procs) ? procs : [];
}

function killPidTree(rootPid) {
    if (!rootPid) return;
    try {
        execFileSync('taskkill', ['/PID', String(rootPid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
        // ignore if already exited
    }
}

function spawnFocusStealer() {
    const script = `
        Add-Type -AssemblyName System.Windows.Forms;
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class FocusApi {
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
            [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
            [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
            [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
        }
"@
        $f = New-Object System.Windows.Forms.Form;
        $f.Text = 'YM Bench Focus Target';
        $f.Width = 240;
        $f.Height = 90;
        $f.StartPosition = 'Manual';
        $f.Left = 20;
        $f.Top = 20;
        $f.TopMost = $true;
        $f.ShowInTaskbar = $false;
        $f.Add_Shown({
            $fg = [FocusApi]::GetForegroundWindow();
            $dummy = 0;
            $fgTid = [FocusApi]::GetWindowThreadProcessId($fg, [ref]$dummy);
            $curTid = [FocusApi]::GetCurrentThreadId();
            if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
                [void][FocusApi]::AttachThreadInput($curTid, $fgTid, $true);
                [void][FocusApi]::BringWindowToTop($f.Handle);
                [void][FocusApi]::SetForegroundWindow($f.Handle);
                [void][FocusApi]::AttachThreadInput($curTid, $fgTid, $false);
            } else {
                [void][FocusApi]::SetForegroundWindow($f.Handle);
            }
            $f.Activate();
        });
        [void][System.Windows.Forms.Application]::Run($f);
    `;
    return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-Command', script], {
        stdio: 'ignore',
    });
}

function setWindowState(rootPid, mode) {
    // mode: 'foreground' | 'blur' | 'minimize'
    return runPsJson(`
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class WinApi {
            [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
            [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
            [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
            [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        }
"@
        $all = Get-CimInstance Win32_Process -Filter "Name='Яндекс Музыка.exe'" | Select-Object ProcessId, ParentProcessId;
        $tree = New-Object System.Collections.Generic.HashSet[int];
        [void]$tree.Add(${rootPid});
        $changed = $true;
        while ($changed) {
            $changed = $false;
            foreach ($row in $all) {
                if ($tree.Contains([int]$row.ParentProcessId) -and -not $tree.Contains([int]$row.ProcessId)) {
                    [void]$tree.Add([int]$row.ProcessId);
                    $changed = $true;
                }
            }
        }
        $hwnd = [IntPtr]::Zero;
        foreach ($procId in $tree) {
            $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue;
            if ($proc -and $proc.MainWindowHandle -ne [IntPtr]::Zero) {
                $hwnd = $proc.MainWindowHandle;
                break;
            }
        }
        if ($hwnd -eq [IntPtr]::Zero) {
            [PSCustomObject]@{ ok = $false } | ConvertTo-Json -Compress;
            exit 0;
        }
        if ('${mode}' -eq 'minimize') {
            [void][WinApi]::PostMessage($hwnd, 0x0112, [IntPtr]0xF020, [IntPtr]0);
        } elseif ('${mode}' -eq 'blur') {
            [void][WinApi]::ShowWindow($hwnd, 0);
            Start-Sleep -Milliseconds 150;
            [void][WinApi]::ShowWindow($hwnd, 4);
        } elseif ('${mode}' -eq 'foreground') {
            [void][WinApi]::ShowWindow($hwnd, 9);
            $fg = [WinApi]::GetForegroundWindow();
            $dummy = 0;
            $fgTid = [WinApi]::GetWindowThreadProcessId($fg, [ref]$dummy);
            $curTid = [WinApi]::GetCurrentThreadId();
            if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
                [void][WinApi]::AttachThreadInput($curTid, $fgTid, $true);
                [void][WinApi]::SetForegroundWindow($hwnd);
                [void][WinApi]::AttachThreadInput($curTid, $fgTid, $false);
            } else {
                [void][WinApi]::SetForegroundWindow($hwnd);
            }
        }
        [PSCustomObject]@{ ok = $true; hwnd = $hwnd.ToInt64() } | ConvertTo-Json -Compress
    `);
}

function sampleProcessAndGpu(rootPid, samples = 5, intervalMs = 1500) {
    return runPsJson(`
        $samples = ${samples};
        $intervalMs = ${intervalMs};

        function Get-TreeSnapshot($root) {
            $all = Get-CimInstance Win32_Process -Filter "Name='Яндекс Музыка.exe'";
            $byPid = @{};
            foreach ($r in $all) { $byPid[[int]$r.ProcessId] = $r; }
            $tree = New-Object System.Collections.Generic.HashSet[int];
            [void]$tree.Add([int]$root);
            $changed = $true;
            while ($changed) {
                $changed = $false;
                foreach ($r in $all) {
                    if ($tree.Contains([int]$r.ParentProcessId) -and -not $tree.Contains([int]$r.ProcessId)) {
                        [void]$tree.Add([int]$r.ProcessId);
                        $changed = $true;
                    }
                }
            }
            $rows = @();
            foreach ($procId in $tree) {
                $cim = $byPid[$procId];
                if (-not $cim) { continue; }
                $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue;
                $cpuMs = if ($proc) { $proc.TotalProcessorTime.TotalMilliseconds } else { 0 };
                $wsMb = if ($proc) { $proc.WorkingSet64 / 1MB } else { [double]$cim.WorkingSetSize / 1MB };
                $privMb = if ($proc) { $proc.PrivateMemorySize64 / 1MB } else { [double]$cim.PrivatePageCount / 1MB };
                $cmd = [string]$cim.CommandLine;
                $ptype = 'browser';
                if ($cmd -match '--type=gpu-process') { $ptype = 'gpu'; }
                elseif ($cmd -match '--type=renderer') { $ptype = 'renderer'; }
                elseif ($cmd -match '--type=utility') { $ptype = 'utility'; }
                $rows += [PSCustomObject]@{
                    pid = $procId;
                    type = $ptype;
                    cpuMs = $cpuMs;
                    wsMb = $wsMb;
                    privMb = $privMb;
                };
            }
            return ,$rows;
        }

        function Get-Gpu3dForPids($pidSet) {
            $total = 0.0;
            $c = Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction SilentlyContinue;
            if ($c -and $c.CounterSamples) {
                foreach ($s in $c.CounterSamples) {
                    if ($s.Path -match 'pid_(\\d+)_') {
                        $matchedPid = [int]$matches[1];
                        if ($pidSet.Contains($matchedPid)) {
                            $total += [double]$s.CookedValue;
                        }
                    }
                }
            }
            return $total;
        }

        $prev = Get-TreeSnapshot ${rootPid};
        $prevTime = [DateTime]::UtcNow;
        $cpuTotals = @();
        $gpuCpuTotals = @();
        $gpu3dSamples = @();
        $wsSamples = @();
        $privSamples = @();
        $procCounts = @();
        $rendererCounts = @();

        for ($i = 0; $i -lt $samples; $i++) {
            Start-Sleep -Milliseconds $intervalMs;
            $now = [DateTime]::UtcNow;
            $dtMs = ($now - $prevTime).TotalMilliseconds;
            $curr = Get-TreeSnapshot ${rootPid};

            $prevMap = @{};
            foreach ($r in $prev) { $prevMap[$r.pid] = $r; }

            $sumCpuDelta = 0.0;
            $sumGpuCpuDelta = 0.0;
            $sumWs = 0.0;
            $sumPriv = 0.0;
            $renderers = 0;
            $pidSet = New-Object System.Collections.Generic.HashSet[int];

            foreach ($r in $curr) {
                [void]$pidSet.Add($r.pid);
                $sumWs += $r.wsMb;
                $sumPriv += $r.privMb;
                if ($r.type -eq 'renderer') { $renderers++; }
                if ($prevMap.ContainsKey($r.pid)) {
                    $delta = [Math]::Max(0.0, $r.cpuMs - $prevMap[$r.pid].cpuMs);
                    $sumCpuDelta += $delta;
                    if ($r.type -eq 'gpu') { $sumGpuCpuDelta += $delta; }
                }
            }

            if ($dtMs -gt 50) {
                $cpuTotals += ($sumCpuDelta / $dtMs) * 100.0;
                $gpuCpuTotals += ($sumGpuCpuDelta / $dtMs) * 100.0;
            }
            $gpu3dSamples += (Get-Gpu3dForPids $pidSet);
            $wsSamples += $sumWs;
            $privSamples += $sumPriv;
            $procCounts += $curr.Count;
            $rendererCounts += $renderers;

            $prev = $curr;
            $prevTime = $now;
        }

        [PSCustomObject]@{
            cpuSamples = $cpuTotals;
            gpuCpuSamples = $gpuCpuTotals;
            gpu3dSamples = $gpu3dSamples;
            wsSamples = $wsSamples;
            privSamples = $privSamples;
            procCounts = $procCounts;
            rendererCounts = $rendererCounts;
        } | ConvertTo-Json -Depth 4 -Compress
    `);
}

async function waitForCdpTarget(port, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/list`);
            if (res.ok) {
                const targets = await res.json();
                const page =
                    targets.find(
                        t =>
                            t.type === 'page' &&
                            t.webSocketDebuggerUrl &&
                            !String(t.url).startsWith('devtools://') &&
                            (String(t.url).includes('music.yandex') ||
                                String(t.url).startsWith('music-application://') ||
                                String(t.url).startsWith('http')),
                    ) || targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
                if (page) return page;
            }
        } catch {
            // port not ready yet
        }
        await sleep(500);
    }
    throw new Error(`Timed out waiting for CDP target on port ${port}`);
}

async function waitForAppReady(cdp, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const ready = await cdp.evalExpr(`(() => {
            const hasContent = Boolean(
                document.querySelector('[data-test-id="VIBE_BLOCK"], [class*="VibeBlock"], [class*="MainPage"], [data-test-id="TRACK_LIST_ITEM"], main [class*="Card"]')
            );
            const hasScroll = Array.from(document.querySelectorAll('*')).some(el => el.scrollHeight > el.clientHeight + 120 && el.clientHeight > 200);
            return hasContent || hasScroll;
        })()`).catch(() => false);
        if (ready) return true;
        await sleep(700);
    }
    return false;
}

async function getPerfSnapshot(cdp) {
    const res = await cdp.send('Performance.getMetrics');
    const map = {};
    for (const m of res.metrics || []) {
        map[m.name] = m.value;
    }
    return map;
}

async function runScrollDriver(cdp, durationMs) {
    return cdp.evalExpr(`(function() {
        return new Promise(resolve => {
            function findScrollable() {
                const preferred = document.querySelector('[data-test-id="SCROLLABLE_CONTENT"], [class*="CommonLayout_content"], [class*="MainPage_root"], main');
                if (preferred && preferred.scrollHeight > preferred.clientHeight + 80) return preferred;
                let best = document.scrollingElement || document.documentElement;
                let bestArea = 0;
                for (const el of document.querySelectorAll('*')) {
                    if (el.scrollHeight <= el.clientHeight + 100 || el.clientHeight < 150) continue;
                    const st = getComputedStyle(el);
                    if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') continue;
                    const area = el.clientWidth * el.clientHeight;
                    if (area > bestArea) {
                        bestArea = area;
                        best = el;
                    }
                }
                return best;
            }

            const target = findScrollable();
            const startTop = target.scrollTop || 0;
            const maxScroll = Math.max(400, target.scrollHeight - target.clientHeight);
            const deltas = [];
            let last = performance.now();
            const start = last;
            let scrollBoostHits = 0;
            let dir = 1;

            function tick(now) {
                if (done) return;
                const dt = now - last;
                if (dt > 0) deltas.push(dt);
                last = now;

                if (document.documentElement.getAttribute('data-ymtb-scrolling') === '1') {
                    scrollBoostHits++;
                }

                const step = Math.max(10, Math.round((dt || 16) * 0.9));
                const next = (target.scrollTop || 0) + dir * step;
                if (next >= maxScroll) dir = -1;
                else if (next <= 0) dir = 1;
                target.scrollTop = Math.max(0, Math.min(maxScroll, next));
                target.dispatchEvent(new Event('scroll', { bubbles: false }));

                if (now - start < ${durationMs}) {
                    requestAnimationFrame(tick);
                } else {
                    finish();
                }
            }
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                target.scrollTop = startTop;
                const sorted = [...deltas].sort((a, b) => a - b);
                const totalSec = Math.max(0.1, (performance.now() - start) / 1000);
                const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
                const jank = deltas.filter(d => d > 33.4).length;
                resolve({
                    frames: deltas.length,
                    fps: deltas.length / totalSec,
                    p95FrameMs: p95,
                    jankFrames: jank,
                    scrollBoostHits,
                    scrollHeight: target.scrollHeight,
                    clientHeight: target.clientHeight,
                    targetTag: target.tagName,
                });
            };
            setTimeout(finish, ${durationMs} + 800);
            requestAnimationFrame(tick);
        });
    })()`);
}

async function measureRafRate(cdp, durationMs) {
    return cdp.evalExpr(`(function() {
        return new Promise(resolve => {
            let count = 0;
            let done = false;
            const start = performance.now();
            const finish = () => {
                if (done) return;
                done = true;
                const sec = Math.max(0.1, (performance.now() - start) / 1000);
                resolve({ frames: count, rafFps: count / sec });
            };
            setTimeout(finish, ${durationMs} + 500);
            function tick(now) {
                if (done) return;
                count++;
                if (now - start < ${durationMs}) {
                    requestAnimationFrame(tick);
                } else {
                    finish();
                }
            }
            requestAnimationFrame(tick);
        });
    })()`);
}

async function runScenario({ cdp, rootPid, scenario, sampleSec }) {
    let focusStealer = null;
    try {
        if (scenario === 'active_idle') {
            setWindowState(rootPid, 'foreground');
            await sleep(1500);
        } else if (scenario === 'active_scroll') {
            setWindowState(rootPid, 'foreground');
            await sleep(1000);
        } else if (scenario === 'unfocused') {
            setWindowState(rootPid, 'blur');
            await sleep(600);
            const stillFocused = await cdp.evalExpr('document.hasFocus()').catch(() => true);
            if (stillFocused) {
                focusStealer = spawnFocusStealer();
                for (let i = 0; i < 8; i++) {
                    await sleep(400);
                    const focused = await cdp.evalExpr('document.hasFocus()').catch(() => true);
                    if (!focused) break;
                }
            }
            // Wait past 1200ms blurTimer in src/script.js
            await sleep(1600);
        } else if (scenario === 'hidden') {
            for (let i = 0; i < 4; i++) {
                setWindowState(rootPid, 'minimize');
                await sleep(800);
                const isHidden = await cdp.evalExpr('document.hidden').catch(() => false);
                if (isHidden) break;
            }
            await sleep(1000);
        }

        const domState = await cdp.evalExpr(`({
            hidden: document.hidden,
            hasFocus: document.hasFocus(),
            dpr: window.devicePixelRatio || 1,
            noBlurAttr: document.documentElement.getAttribute('data-ymtb-no-blur'),
            bgPausedAttr: document.documentElement.getAttribute('data-ymtb-bg-paused'),
            hideVibeAttr: document.documentElement.getAttribute('data-ymtb-hide-vibe'),
        })`);

        const sampleMs = sampleSec * 1000;
        const samplesCount = Math.max(4, Math.floor(sampleSec / 1.5));
        const intervalMs = Math.floor(sampleMs / samplesCount);

        const perfStart = await getPerfSnapshot(cdp);
        const t0 = performance.now();

        let scrollStats = null;
        let rafStats = null;
        const osPromise = Promise.resolve().then(() => sampleProcessAndGpu(rootPid, samplesCount, intervalMs));

        if (scenario === 'active_scroll') {
            const wheelTask = (async () => {
                const steps = Math.floor(sampleMs / 32);
                for (let i = 0; i < steps; i++) {
                    const dy = i % 80 < 40 ? 180 : -180;
                    await cdp
                        .send('Input.dispatchMouseEvent', {
                            type: 'mouseWheel',
                            x: 520,
                            y: 420,
                            deltaX: 0,
                            deltaY: dy,
                        })
                        .catch(() => {});
                    await sleep(32);
                }
            })();
            const [stats] = await Promise.all([runScrollDriver(cdp, sampleMs), wheelTask]);
            scrollStats = stats;
        } else if (scenario === 'unfocused') {
            rafStats = await measureRafRate(cdp, sampleMs);
        } else {
            await sleep(sampleMs);
        }

        const osData = await osPromise;
        const elapsedSec = Math.max(0.5, (performance.now() - t0) / 1000);
        const perfEnd = await getPerfSnapshot(cdp);

        const recalcPerSec =
            ((perfEnd.RecalcStyleCount || 0) - (perfStart.RecalcStyleCount || 0)) / elapsedSec;
        const layoutPerSec =
            ((perfEnd.LayoutCount || 0) - (perfStart.LayoutCount || 0)) / elapsedSec;
        const taskMsPerSec =
            (((perfEnd.TaskDuration || 0) - (perfStart.TaskDuration || 0)) * 1000) / elapsedSec;

        return {
            scenario,
            domState,
            cpuPct: round(median(osData?.cpuSamples || []), 1),
            gpuCpuPct: round(median(osData?.gpuCpuSamples || []), 1),
            gpu3dAvgPct: round(
                (osData?.gpu3dSamples || []).reduce((a, b) => a + b, 0) /
                    Math.max(1, (osData?.gpu3dSamples || []).length),
                2,
            ),
            gpu3dPeakPct: round(Math.max(0, ...(osData?.gpu3dSamples || [0])), 2),
            wsMb: round(median(osData?.wsSamples || []), 1),
            privMb: round(median(osData?.privSamples || []), 1),
            procCount: Math.round(median(osData?.procCounts || [0])),
            rendererCount: Math.round(median(osData?.rendererCounts || [0])),
            recalcPerSec: round(recalcPerSec, 1),
            layoutPerSec: round(layoutPerSec, 1),
            taskMsPerSec: round(taskMsPerSec, 1),
            jsHeapMb: round((perfEnd.JSHeapUsedSize || 0) / 1024 / 1024, 1),
            scrollFps: scrollStats ? round(scrollStats.fps, 1) : null,
            scrollP95Ms: scrollStats ? round(scrollStats.p95FrameMs, 1) : null,
            scrollJankFrames: scrollStats ? scrollStats.jankFrames : null,
            scrollBoostHits: scrollStats ? scrollStats.scrollBoostHits : null,
            rafFps: rafStats ? round(rafStats.rafFps, 1) : null,
        };
    } finally {
        if (focusStealer) {
            killPidTree(focusStealer.pid);
        }
    }
}

function aggregateRuns(runs) {
    const keys = [
        'cpuPct',
        'gpuCpuPct',
        'gpu3dAvgPct',
        'gpu3dPeakPct',
        'wsMb',
        'privMb',
        'procCount',
        'rendererCount',
        'recalcPerSec',
        'layoutPerSec',
        'taskMsPerSec',
        'jsHeapMb',
        'scrollFps',
        'scrollP95Ms',
        'scrollJankFrames',
        'scrollBoostHits',
        'rafFps',
    ];
    const summary = {};
    for (const k of keys) {
        const vals = runs.map(r => r[k]).filter(v => v !== null && v !== undefined && Number.isFinite(v));
        if (vals.length === 0) {
            summary[k] = null;
            continue;
        }
        summary[k] = {
            median: round(median(vals), k.includes('gpu3d') ? 2 : 1),
            min: round(Math.min(...vals), k.includes('gpu3d') ? 2 : 1),
            max: round(Math.max(...vals), k.includes('gpu3d') ? 2 : 1),
        };
    }
    return summary;
}

function killByName(names) {
    for (const name of names) {
        try {
            execFileSync('taskkill', ['/IM', name, '/T', '/F'], { stdio: 'ignore' });
        } catch {
            // ignore if not running
        }
    }
}

async function runSingleLaunch({ psExe, exePath, port, warmupSec, sampleSec, configName }) {
    spawn(psExe, [], { detached: false, stdio: 'ignore' });
    await sleep(8000);

    const child = spawn(exePath, [`--remote-debugging-port=${port}`], {
        detached: false,
        stdio: 'ignore',
    });

    let cdp = null;
    try {
        const target = await waitForCdpTarget(port);
        cdp = new CdpClient(target.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send('Runtime.enable');
        await cdp.send('Performance.enable');

        await waitForAppReady(cdp, 25000);

        if (configName === 'baseline') {
            // Ensure stock WebGL Vibe modSettings are restored and active for true baseline
            const resetNeeded = await cdp.evalExpr(`(async () => {
                const api = window.pulsesyncApi;
                if (!api || typeof api.setModSetting !== 'function') return false;
                const d = api.getModSettingSnapshot?.('modSettings.vibeAnimationEnhancement.disableRendering');
                const r = api.getModSettingSnapshot?.('modSettings.vibeAnimationEnhancement.canvasResolution');
                const f = api.getModSettingSnapshot?.('modSettings.vibeAnimationEnhancement.maxFPS');
                if (d === true || (r && r !== 1400) || (f && f < 60)) {
                    await api.setModSetting('modSettings.vibeAnimationEnhancement.disableRendering', false);
                    await api.setModSetting('modSettings.vibeAnimationEnhancement.maxFPS', 60);
                    await api.setModSetting('modSettings.vibeAnimationEnhancement.canvasResolution', 1400);
                    await api.setModSetting('modSettings.vibeAnimationEnhancement.useDynamicEnergy', true);
                    return true;
                }
                return false;
            })()`).catch(() => false);
            if (resetNeeded) {
                await cdp.send('Page.reload', { ignoreCache: false }).catch(() => {});
                await sleep(3000);
                await waitForAppReady(cdp, 25000);
            }
        }

        await sleep(warmupSec * 1000);

        const clientInfo = await cdp.evalExpr(`({
            url: location.href,
            title: document.title,
            dpr: window.devicePixelRatio || 1,
            hasPulseSyncApi: Boolean(window.pulsesyncApi),
            hasYmOpt: typeof window.__ymOptimizationDispose === 'function',
            vibeCanvases: Array.from(document.querySelectorAll('canvas')).map(c => ({ w: c.width, h: c.height })),
            addonKeys: window.pulsesyncApi?._addonSettings instanceof Map
                ? Array.from(window.pulsesyncApi._addonSettings.keys())
                : Object.keys(window.pulsesyncApi?._addonSettings || {}),
        })`);

        if (configName === 'baseline' && clientInfo.hasYmOpt) {
            throw new Error('YM Optimization was still loaded during baseline run!');
        }
        if (configName !== 'baseline' && !clientInfo.hasYmOpt) {
            throw new Error(
                `YM Optimization did not inject during config=${configName}! Ensure "YM Optimization" is enabled in PulseSync Client -> Addons.`,
            );
        }

        const scenarios = ['active_idle', 'active_scroll', 'unfocused', 'hidden'];
        const results = {};
        for (const sc of scenarios) {
            console.log(`  [${configName}] scenario: ${sc}...`);
            results[sc] = await runScenario({ cdp, rootPid: child.pid, scenario: sc, sampleSec });
        }

        return { configName, clientInfo, results };
    } finally {
        if (cdp) {
            await cdp.evalExpr('window.__ymOptimizationDispose?.()').catch(() => {});
            await sleep(800);
            cdp.close();
        }
        killPidTree(child.pid);
        killByName(['Яндекс Музыка.exe', 'PulseSync.exe']);
        await sleep(1500);
    }
}

function formatSummaryTable(aggregated) {
    const rows = [];
    const order = [
        ['baseline', 'active_idle', 'Baseline — Active Idle'],
        ['balanced', 'active_idle', 'Balanced — Active Idle'],
        ['ultra', 'active_idle', 'Ultra — Active Idle'],
        ['baseline', 'active_scroll', 'Baseline — Scroll'],
        ['balanced', 'active_scroll', 'Balanced — Scroll Boost'],
        ['ultra', 'active_scroll', 'Ultra — Scroll'],
        ['baseline', 'unfocused', 'Baseline — 2nd Monitor (Unfocused)'],
        ['balanced', 'unfocused', 'Balanced — 2nd Monitor (10 FPS)'],
        ['ultra', 'unfocused', 'Ultra — 2nd Monitor (Freeze)'],
        ['baseline', 'hidden', 'Baseline — Minimized'],
        ['balanced', 'hidden', 'Balanced — Minimized'],
        ['ultra', 'hidden', 'Ultra — Minimized'],
    ];

    rows.push(
        '| Конфигурация и сценарий | CPU (1 ядро) | `gpu-process` CPU | GPU 3D (мед. / пик) | Working Set | Private RAM | Процессы (`renderer`) | `RecalcStyle/s` | Scroll FPS / p95 |',
    );
    rows.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');

    for (const [cfg, sc, label] of order) {
        const s = aggregated?.[cfg]?.[sc];
        if (!s) continue;
        const scrollCol =
            s.scrollFps !== null
                ? `${s.scrollFps.median} FPS (${s.scrollP95Ms.median} мс)`
                : s.rafFps !== null
                  ? `rAF ${s.rafFps.median} FPS`
                  : '—';
        rows.push(
            `| ${label} | ${s.cpuPct.median}% | ${s.gpuCpuPct.median}% | ${s.gpu3dAvgPct.median}% (${s.gpu3dPeakPct.median}%) | ${s.wsMb.median} МБ | ${s.privMb.median} МБ | ${s.procCount.median} (${s.rendererCount.median}) | ${s.recalcPerSec.median} | ${scrollCol} |`,
        );
    }
    return rows.join('\n');
}

async function main() {
    if (process.platform !== 'win32') {
        throw new Error('scripts/bench.mjs currently supports Windows only.');
    }

    const opts = parseArgs(process.argv.slice(2));
    const exePath = findYandexExe(opts.exePath);
    const psExe = findPulseSyncExe(opts.pulseSyncExe);
    const existing = checkExistingProcesses();
    if (existing.length > 0) {
        if (!opts.forceKill) {
            throw new Error(
                `Yandex Music / PulseSync is already running (${existing.length} processes). Close them or pass --force-kill.`,
            );
        }
        for (const p of existing) killPidTree(p.ProcessId);
        await sleep(1500);
    }

    const pulseSyncRoot = path.join(process.env.APPDATA, 'PulseSync');
    const addonsBase = path.join(pulseSyncRoot, 'addons');
    const addonDir = path.join(addonsBase, 'ym-optimization');
    const settingsPath = path.join(addonDir, 'pulsesync.settings.json');
    const scriptPath = path.join(addonDir, 'script.js');
    const cssPath = path.join(addonDir, 'script.css');
    const defaultSettingsPath = path.join(rootDir, 'addon', 'pulsesync.settings.json');

    if (!fs.existsSync(addonDir)) {
        throw new Error(`Installed addon not found at ${addonDir}. Run "npm run install:addon" first.`);
    }

    const originalSettings = fs.readFileSync(settingsPath, 'utf8');
    const originalScript = fs.readFileSync(scriptPath, 'utf8');
    const originalCss = fs.readFileSync(cssPath, 'utf8');
    const baseDefaults = JSON.parse(fs.readFileSync(defaultSettingsPath, 'utf8'));
    const metadata = collectHardwareMetadata(exePath);

    const rawRuns = {};
    for (const cfg of opts.configs) rawRuns[cfg] = [];

    console.log(
        `Starting benchmark: configs=${opts.configs.join(',')}, runs=${opts.runs}, warmup=${opts.warmupSec}s, sample=${opts.sampleSec}s`,
    );

    try {
        for (let runIdx = 0; runIdx < opts.runs; runIdx++) {
            for (const cfg of opts.configs) {
                console.log(`[Run ${runIdx + 1}/${opts.runs}] Launching config: ${cfg}...`);

                if (cfg === 'baseline') {
                    // Keep folder intact so PulseSync does not mark addon uninstalled; neutralize payload
                    fs.writeFileSync(scriptPath, '/* ym-optimization benchmark baseline noop */\n', 'utf8');
                    fs.writeFileSync(cssPath, '/* ym-optimization benchmark baseline noop */\n', 'utf8');
                } else {
                    fs.writeFileSync(scriptPath, originalScript, 'utf8');
                    fs.writeFileSync(cssPath, originalCss, 'utf8');
                    const nextSettings = {
                        ...baseDefaults,
                        enabled: true,
                        preset: cfg,
                    };
                    fs.writeFileSync(settingsPath, JSON.stringify(nextSettings, null, 2) + '\n', 'utf8');
                }

                const runResult = await runSingleLaunch({
                    psExe,
                    exePath,
                    port: opts.port,
                    warmupSec: opts.warmupSec,
                    sampleSec: opts.sampleSec,
                    configName: cfg,
                });
                rawRuns[cfg].push(runResult);
            }
        }
    } finally {
        fs.writeFileSync(scriptPath, originalScript, 'utf8');
        fs.writeFileSync(cssPath, originalCss, 'utf8');
        fs.writeFileSync(settingsPath, originalSettings, 'utf8');
    }

    const aggregated = {};
    for (const cfg of opts.configs) {
        aggregated[cfg] = {};
        for (const sc of ['active_idle', 'active_scroll', 'unfocused', 'hidden']) {
            aggregated[cfg][sc] = aggregateRuns(rawRuns[cfg].map(r => r.results[sc]));
        }
    }

    const report = {
        generatedAt: new Date().toISOString(),
        options: opts,
        metadata,
        aggregated,
        rawRuns,
    };

    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

    console.log('\n=== Benchmark Summary (Median across runs) ===\n');
    console.log(formatSummaryTable(aggregated));
    console.log(`\nSaved full report -> ${opts.outPath}`);
}

main().catch(err => {
    console.error('[bench] Failed:', err);
    process.exit(1);
});
