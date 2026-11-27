(function () {
    'use strict';

    const ADDON_NAME = 'YM Optimization';
    const ADDON_ID = 'ym-optimization';
    const LOG_PREFIX = '[YM Optimization]';
    const HUD_POS_KEY = 'ymopt_hud_pos_v1';
    const HUD_COLLAPSED_KEY = 'ymopt_hud_collapsed_v1';
    const ORIG_MOD_STORAGE_KEY = 'ymopt_orig_mod_settings_v1';

    // Ensure clean hot-reload / re-injection
    if (typeof window.__ymOptimizationDispose === 'function') {
        try {
            window.__ymOptimizationDispose();
        } catch {
            // ignore cleanup errors from previous instance
        }
    }
    if (typeof window.__ymTurboBoostDispose === 'function') {
        try {
            window.__ymTurboBoostDispose();
        } catch {
            // migrate cleanly from v1.0
        }
    }

    const DEFAULTS = {
        enabled: true,
        preset: 'balanced',
        disableBackdropBlur: true,
        disableHeavyFilters: true,
        disableCssAnimations: false,
        vibeCanvasMode: 'smart',
        vibeActiveFps: 15,
        vibeCanvasResolution: '360',
        disableVibeDynamicEnergy: false,
        enableContentVisibility: true,
        backgroundThrottle: true,
        backgroundFps: 2,
        foregroundFpsCap: 0,
        throttleBackgroundTimers: true,
        blockTrackers: true,
        downscaleListCovers: true,
        optimizeImages: true,
        trimPassportIframe: false,
        disableModTelemetry: true,
        disableUnusedModServices: false,
        showHud: true,
        enableLogging: false,
    };

    const PRESET_MAP = {
        balanced: {
            disableBackdropBlur: true,
            disableHeavyFilters: true,
            disableCssAnimations: false,
            vibeCanvasMode: 'smart',
            vibeActiveFps: 15,
            vibeCanvasResolution: '360',
            disableVibeDynamicEnergy: false,
            enableContentVisibility: true,
            backgroundThrottle: true,
            backgroundFps: 2,
            foregroundFpsCap: 0,
            throttleBackgroundTimers: true,
            blockTrackers: true,
            downscaleListCovers: true,
            optimizeImages: true,
            trimPassportIframe: false,
            disableModTelemetry: true,
            disableUnusedModServices: false,
        },
        ultra: {
            disableBackdropBlur: true,
            disableHeavyFilters: true,
            disableCssAnimations: true,
            vibeCanvasMode: 'disable',
            vibeActiveFps: 5,
            vibeCanvasResolution: '256',
            disableVibeDynamicEnergy: true,
            enableContentVisibility: true,
            backgroundThrottle: true,
            backgroundFps: 0,
            foregroundFpsCap: 30,
            throttleBackgroundTimers: true,
            blockTrackers: true,
            downscaleListCovers: true,
            optimizeImages: true,
            trimPassportIframe: true,
            disableModTelemetry: true,
            disableUnusedModServices: false,
        },
        background: {
            disableBackdropBlur: false,
            disableHeavyFilters: false,
            disableCssAnimations: false,
            vibeCanvasMode: 'pause_bg',
            vibeActiveFps: 60,
            vibeCanvasResolution: 'native',
            disableVibeDynamicEnergy: false,
            enableContentVisibility: true,
            backgroundThrottle: true,
            backgroundFps: 0,
            foregroundFpsCap: 0,
            throttleBackgroundTimers: true,
            blockTrackers: true,
            downscaleListCovers: false,
            optimizeImages: true,
            trimPassportIframe: false,
            disableModTelemetry: true,
            disableUnusedModServices: false,
        },
    };

    const PRESET_OPTIONS = ['balanced', 'ultra', 'background', 'custom'];
    const VIBE_OPTIONS = ['smart', 'pause_bg', 'disable', 'keep'];
    const VIBE_RES_OPTIONS = ['360', '256', '512', 'native'];

    const TRACKER_URL_RE =
        /(?:^|\/\/)(?:[^/]*\.)?(?:mc\.yandex\.ru\/(?:metrika|watch)|googletagmanager\.com|google-analytics\.com|connect\.facebook\.net|facebook\.com\/tr)|\/tag-sandbox\/(?:gtag|fbq)-/i;

    const COVER_HOST_RE = /avatars\.yandex\.net\/get-music-content\//i;
    const COVER_SIZE_RE = /\/(?:300x300|400x400|600x600|800x800|1000x1000)(?=[/?]|$)/i;
    const HIGH_RES_COVER_ANCESTORS =
        '[data-test-id="FULLSCREEN_PLAYER_MODAL"], [class*="FullscreenPlayer"], [class*="PageHeaderCover"], [class*="ArtistPage_cover"], [class*="AlbumPage_cover"]';
    const LIST_COVER_ANCESTORS =
        '[data-test-id="TRACK_LIST_ITEM"], [class*="CommonTrack_root"], [class*="HorizontalCardContainer"], [class*="PlaylistTrack"], [class*="ChartItem"], [class*="SearchTrack"], [class*="QueueTrack"], [class*="PlayerBarDesktop_cover"]';

    const cleanups = [];
    let disposed = false;
    let rawSettings = { ...DEFAULTS };
    let effective = computeEffective(rawSettings);
    let isWindowBlurred = false;
    let blurTimer = null;
    let passportTrimTimer = null;
    let blockedTrackers = 0;
    let downscaledCovers = 0;
    let throttledTimerTicks = 0;

    function log(...args) {
        if (effective.enableLogging) {
            console.log(LOG_PREFIX, ...args);
        }
    }

    function unwrapSetting(entry, fallback) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            if (entry.value !== undefined) return entry.value;
            if (entry.bool !== undefined) return entry.bool;
            if (entry.input !== undefined) return entry.input;
            if (entry.default !== undefined) return entry.default;
            if (entry.defaultParameter !== undefined) return entry.defaultParameter;
        }
        return entry !== undefined ? entry : fallback;
    }

    function parseBool(obj, key, fallback) {
        const val = unwrapSetting(obj?.[key], fallback);
        return typeof val === 'boolean' ? val : Boolean(val);
    }

    function parseNum(obj, key, fallback, min, max) {
        const raw = unwrapSetting(obj?.[key], fallback);
        const n = typeof raw === 'number' ? raw : Number(raw);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    }

    function parseSelect(obj, key, fallback, allowed) {
        const raw = unwrapSetting(obj?.[key], fallback);
        if (typeof raw === 'string' && allowed.includes(raw)) return raw;
        if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < allowed.length) {
            return allowed[raw];
        }
        if (typeof raw === 'string' && /^\d+$/.test(raw)) {
            const idx = Number(raw);
            if (idx >= 0 && idx < allowed.length) return allowed[idx];
        }
        return fallback;
    }

    function normalizeSettings(raw) {
        if (!raw || typeof raw !== 'object') return { ...DEFAULTS };
        return {
            enabled: parseBool(raw, 'enabled', DEFAULTS.enabled),
            preset: parseSelect(raw, 'preset', DEFAULTS.preset, PRESET_OPTIONS),
            disableBackdropBlur: parseBool(raw, 'disableBackdropBlur', DEFAULTS.disableBackdropBlur),
            disableHeavyFilters: parseBool(raw, 'disableHeavyFilters', DEFAULTS.disableHeavyFilters),
            disableCssAnimations: parseBool(raw, 'disableCssAnimations', DEFAULTS.disableCssAnimations),
            vibeCanvasMode: parseSelect(raw, 'vibeCanvasMode', DEFAULTS.vibeCanvasMode, VIBE_OPTIONS),
            vibeActiveFps: parseNum(raw, 'vibeActiveFps', DEFAULTS.vibeActiveFps, 5, 60),
            vibeCanvasResolution: parseSelect(
                raw,
                'vibeCanvasResolution',
                DEFAULTS.vibeCanvasResolution,
                VIBE_RES_OPTIONS,
            ),
            disableVibeDynamicEnergy: parseBool(
                raw,
                'disableVibeDynamicEnergy',
                DEFAULTS.disableVibeDynamicEnergy,
            ),
            enableContentVisibility: parseBool(
                raw,
                'enableContentVisibility',
                DEFAULTS.enableContentVisibility,
            ),
            backgroundThrottle: parseBool(raw, 'backgroundThrottle', DEFAULTS.backgroundThrottle),
            backgroundFps: parseNum(raw, 'backgroundFps', DEFAULTS.backgroundFps, 0, 15),
            foregroundFpsCap: parseNum(raw, 'foregroundFpsCap', DEFAULTS.foregroundFpsCap, 0, 60),
            throttleBackgroundTimers: parseBool(
                raw,
                'throttleBackgroundTimers',
                DEFAULTS.throttleBackgroundTimers,
            ),
            blockTrackers: parseBool(raw, 'blockTrackers', DEFAULTS.blockTrackers),
            downscaleListCovers: parseBool(raw, 'downscaleListCovers', DEFAULTS.downscaleListCovers),
            optimizeImages: parseBool(raw, 'optimizeImages', DEFAULTS.optimizeImages),
            trimPassportIframe: parseBool(raw, 'trimPassportIframe', DEFAULTS.trimPassportIframe),
            disableModTelemetry: parseBool(raw, 'disableModTelemetry', DEFAULTS.disableModTelemetry),
            disableUnusedModServices: parseBool(
                raw,
                'disableUnusedModServices',
                DEFAULTS.disableUnusedModServices,
            ),
            showHud: parseBool(raw, 'showHud', DEFAULTS.showHud),
            enableLogging: parseBool(raw, 'enableLogging', DEFAULTS.enableLogging),
        };
    }

    function computeEffective(settings) {
        if (!settings.enabled) {
            return {
                ...settings,
                disableBackdropBlur: false,
                disableHeavyFilters: false,
                disableCssAnimations: false,
                vibeCanvasMode: 'keep',
                vibeCanvasResolution: 'native',
                disableVibeDynamicEnergy: false,
                enableContentVisibility: false,
                backgroundThrottle: false,
                backgroundFps: 60,
                foregroundFpsCap: 0,
                throttleBackgroundTimers: false,
                blockTrackers: false,
                downscaleListCovers: false,
                optimizeImages: false,
                trimPassportIframe: false,
                disableModTelemetry: false,
                disableUnusedModServices: false,
            };
        }
        const presetOverrides = PRESET_MAP[settings.preset];
        if (presetOverrides) {
            return {
                ...settings,
                ...presetOverrides,
                showHud: settings.showHud,
                enableLogging: settings.enableLogging,
            };
        }
        return { ...settings };
    }

    function isBackgroundActive() {
        return effective.enabled && effective.backgroundThrottle && (document.hidden || isWindowBlurred);
    }

    // =========================================================================
    // 1. Safe PulseSync Mod Settings Controller (with snapshot & full restore)
    // =========================================================================
    const originalModValues = new Map();
    const lastAppliedModValues = new Map();
    const unsupportedModKeys = new Set();
    let currentVibeHudLabel = 'AUTO';

    function loadPersistedOriginals() {
        try {
            const raw = JSON.parse(sessionStorage.getItem(ORIG_MOD_STORAGE_KEY) || 'null');
            if (raw && typeof raw === 'object') {
                for (const [k, v] of Object.entries(raw)) {
                    if (!originalModValues.has(k)) originalModValues.set(k, v);
                }
            }
        } catch {
            // ignore
        }
    }

    function persistOriginals() {
        try {
            const obj = Object.fromEntries(originalModValues.entries());
            sessionStorage.setItem(ORIG_MOD_STORAGE_KEY, JSON.stringify(obj));
        } catch {
            // ignore
        }
    }

    function readModSettingSnapshot(key) {
        const api = window.pulsesyncApi;
        if (!api || typeof api.getModSettingSnapshot !== 'function') return undefined;
        try {
            return api.getModSettingSnapshot(key);
        } catch {
            return undefined;
        }
    }

    function safeSetModSetting(key, value) {
        const api = window.pulsesyncApi;
        if (!api || typeof api.setModSetting !== 'function' || unsupportedModKeys.has(key)) return;
        if (lastAppliedModValues.get(key) === value) return;

        if (!originalModValues.has(key)) {
            const snap = readModSettingSnapshot(key);
            if (snap !== undefined) {
                originalModValues.set(key, snap);
                persistOriginals();
            }
        }

        lastAppliedModValues.set(key, value);
        Promise.resolve()
            .then(() => api.setModSetting(key, value))
            .catch(err => {
                const msg = String(err?.message || err);
                if (msg.includes('unsupported key')) {
                    unsupportedModKeys.add(key);
                }
                lastAppliedModValues.delete(key);
                log(`setModSetting(${key}) skipped:`, msg);
            });
    }

    function restoreModSetting(key) {
        const api = window.pulsesyncApi;
        if (!api || typeof api.setModSetting !== 'function' || !originalModValues.has(key)) return;
        if (!lastAppliedModValues.has(key)) return;
        const orig = originalModValues.get(key);
        lastAppliedModValues.delete(key);
        Promise.resolve()
            .then(() => api.setModSetting(key, orig))
            .catch(() => {});
    }

    function restoreAllModSettings() {
        for (const key of Array.from(lastAppliedModValues.keys())) {
            restoreModSetting(key);
        }
    }

    loadPersistedOriginals();
    cleanups.push(restoreAllModSettings);

    function syncModServicesAndVibe() {
        const bg = isBackgroundActive();
        const mode = effective.enabled ? effective.vibeCanvasMode : 'keep';
        const hideVibe =
            effective.enabled &&
            (mode === 'disable' || ((mode === 'pause_bg' || mode === 'smart') && bg));

        // 1. Vibe WebGL Worker controls
        if (!effective.enabled || mode === 'keep') {
            restoreModSetting('modSettings.vibeAnimationEnhancement.disableRendering');
            restoreModSetting('modSettings.vibeAnimationEnhancement.maxFPS');
            currentVibeHudLabel = 'NATIVE';
        } else if (hideVibe) {
            safeSetModSetting('modSettings.vibeAnimationEnhancement.disableRendering', true);
            currentVibeHudLabel = '0% OFF';
        } else if (mode === 'smart') {
            safeSetModSetting('modSettings.vibeAnimationEnhancement.disableRendering', false);
            safeSetModSetting('modSettings.vibeAnimationEnhancement.maxFPS', effective.vibeActiveFps);
            const resSuffix = effective.vibeCanvasResolution !== 'native' ? ` ${effective.vibeCanvasResolution}px` : '';
            currentVibeHudLabel = `${effective.vibeActiveFps}fps${resSuffix}`;
        } else {
            restoreModSetting('modSettings.vibeAnimationEnhancement.maxFPS');
            safeSetModSetting('modSettings.vibeAnimationEnhancement.disableRendering', false);
            currentVibeHudLabel = '60fps';
        }

        // 2. Vibe WebGL Canvas Resolution
        if (effective.enabled && effective.vibeCanvasResolution !== 'native') {
            const resNum = Number(effective.vibeCanvasResolution);
            if (Number.isFinite(resNum) && resNum >= 128) {
                safeSetModSetting('modSettings.vibeAnimationEnhancement.canvasResolution', resNum);
            }
        } else {
            restoreModSetting('modSettings.vibeAnimationEnhancement.canvasResolution');
        }

        // 3. Dynamic audio energy + YASP chunk tap
        if (effective.enabled && effective.disableVibeDynamicEnergy) {
            safeSetModSetting('modSettings.vibeAnimationEnhancement.useDynamicEnergy', false);
            safeSetModSetting('modSettings.nativeAudioOutput.enableYaspChunkTap', false);
        } else {
            restoreModSetting('modSettings.vibeAnimationEnhancement.useDynamicEnergy');
            restoreModSetting('modSettings.nativeAudioOutput.enableYaspChunkTap');
        }

        // 4. Mod telemetry
        if (effective.enabled && effective.disableModTelemetry) {
            safeSetModSetting('sendModAnonymizedMetrics', false);
        } else {
            restoreModSetting('sendModAnonymizedMetrics');
        }

        // 5. Optional unused background mod services
        if (effective.enabled && effective.disableUnusedModServices) {
            safeSetModSetting('modSettings.discordRPC.enable', false);
            safeSetModSetting('modSettings.playerBarEnhancement.enableYandexStationCast', false);
            safeSetModSetting('enableYnisonPlayerRemoteControl', false);
        } else {
            restoreModSetting('modSettings.discordRPC.enable');
            restoreModSetting('modSettings.playerBarEnhancement.enableYandexStationCast');
            restoreModSetting('enableYnisonPlayerRemoteControl');
        }
    }

    // =========================================================================
    // 2. Root CSS Attribute Controller & Vibe Canvas Marker
    // =========================================================================
    function tagVibeCanvases() {
        const canvases = document.querySelectorAll('canvas');
        for (const c of canvases) {
            if (c.dataset.ymtbVibeCanvas === '1') continue;
            const w = c.width || 0;
            const h = c.height || 0;
            const parentCls = String(c.parentElement?.className || '');
            if (
                (w >= 250 && h >= 250) ||
                parentCls.includes('Vibe') ||
                c.closest('[data-test-id="VIBE_ANIMATION"], [class*="VibeBlock"], [class*="VibeAnimation"], [class*="VibePage"]')
            ) {
                c.dataset.ymtbVibeCanvas = '1';
            }
        }
    }

    function syncRootAttributes() {
        const root = document.documentElement;
        if (!root) return;

        const bg = isBackgroundActive();
        const mode = effective.enabled ? effective.vibeCanvasMode : 'keep';
        const hideVibe =
            effective.enabled &&
            (mode === 'disable' || ((mode === 'pause_bg' || mode === 'smart') && bg));

        const attrs = {
            'data-ymtb-no-blur': effective.disableBackdropBlur ? '1' : null,
            'data-ymtb-no-filter': effective.disableHeavyFilters ? '1' : null,
            'data-ymtb-no-anim': effective.disableCssAnimations ? '1' : null,
            'data-ymtb-cv': effective.enableContentVisibility ? '1' : null,
            'data-ymtb-bg-paused': bg ? '1' : null,
            'data-ymtb-hide-vibe': hideVibe ? '1' : null,
        };

        for (const [key, val] of Object.entries(attrs)) {
            if (val === null) {
                root.removeAttribute(key);
            } else if (root.getAttribute(key) !== val) {
                root.setAttribute(key, val);
            }
        }

        if (hideVibe) {
            tagVibeCanvases();
        }

        syncModServicesAndVibe();
    }

    // =========================================================================
    // 3. requestAnimationFrame Throttler (Background Pause/Throttle + FG Cap)
    // =========================================================================
    const origRAF = window.requestAnimationFrame.bind(window);
    const origCancelRAF = window.cancelAnimationFrame.bind(window);

    let nextSyntheticId = 1;
    const rafEntries = new Map();
    const queuedIds = [];
    let throttleTimer = null;
    let lastBatchTime = 0;
    let hudFrameCount = 0;

    function clearThrottleTimer() {
        if (throttleTimer !== null) {
            window.clearTimeout(throttleTimer);
            throttleTimer = null;
        }
    }

    function flushQueuedFrames(forceNative) {
        clearThrottleTimer();
        if (queuedIds.length === 0) return;

        const idsToRun = queuedIds.splice(0, queuedIds.length);
        const runBatch = ts => {
            lastBatchTime = performance.now();
            hudFrameCount++;
            for (const id of idsToRun) {
                const entry = rafEntries.get(id);
                if (!entry) continue;
                rafEntries.delete(id);
                try {
                    entry.cb(ts);
                } catch (err) {
                    console.error(LOG_PREFIX, 'rAF callback error:', err);
                }
            }
        };

        if (forceNative) {
            origRAF(runBatch);
        } else {
            runBatch(performance.now());
        }
    }

    function getTargetFpsLimit() {
        if (!effective.enabled) return 0;
        if (isBackgroundActive()) {
            return effective.backgroundFps === 0 ? -1 : effective.backgroundFps;
        }
        return effective.foregroundFpsCap > 0 && effective.foregroundFpsCap < 60
            ? effective.foregroundFpsCap
            : 0;
    }

    function scheduleQueuedTimer(fpsLimit) {
        if (throttleTimer !== null || queuedIds.length === 0) return;
        const interval = Math.max(16, Math.round(1000 / fpsLimit));
        const elapsed = performance.now() - lastBatchTime;
        const delay = Math.max(0, interval - elapsed);
        throttleTimer = window.setTimeout(() => {
            throttleTimer = null;
            if (disposed) return;
            const limitNow = getTargetFpsLimit();
            if (limitNow === -1) return;
            if (limitNow === 0) {
                flushQueuedFrames(true);
                return;
            }
            flushQueuedFrames(false);
            if (queuedIds.length > 0) {
                scheduleQueuedTimer(limitNow);
            }
        }, delay);
    }

    function patchedRAF(cb) {
        if (typeof cb !== 'function') return origRAF(cb);

        const limit = getTargetFpsLimit();
        if (limit === 0) {
            const id = nextSyntheticId++;
            const nativeId = origRAF(ts => {
                rafEntries.delete(id);
                hudFrameCount++;
                cb(ts);
            });
            rafEntries.set(id, { type: 'native', nativeId });
            return id;
        }

        const id = nextSyntheticId++;
        rafEntries.set(id, { type: 'queued', cb });
        queuedIds.push(id);

        if (limit > 0) {
            scheduleQueuedTimer(limit);
        }
        return id;
    }

    function patchedCancelRAF(id) {
        const entry = rafEntries.get(id);
        if (!entry) {
            origCancelRAF(id);
            return;
        }
        rafEntries.delete(id);
        if (entry.type === 'native') {
            origCancelRAF(entry.nativeId);
        }
    }

    window.requestAnimationFrame = patchedRAF;
    window.cancelAnimationFrame = patchedCancelRAF;
    cleanups.push(() => {
        clearThrottleTimer();
        window.requestAnimationFrame = origRAF;
        window.cancelAnimationFrame = origCancelRAF;
        flushQueuedFrames(true);
    });

    // =========================================================================
    // 4. Soft Background setInterval Throttler (>= 250ms UI pollers -> 3000ms)
    // =========================================================================
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);

    function patchedSetInterval(handler, timeout, ...args) {
        const ms = Number(timeout) || 0;
        if (typeof handler !== 'function' || ms < 250 || ms >= 3000) {
            return origSetInterval(handler, timeout, ...args);
        }
        let lastRun = performance.now();
        const wrapped = () => {
            if (effective.enabled && effective.throttleBackgroundTimers && isBackgroundActive()) {
                const now = performance.now();
                if (now - lastRun < 3000) {
                    throttledTimerTicks++;
                    return;
                }
                lastRun = now;
            } else {
                lastRun = performance.now();
            }
            handler(...args);
        };
        return origSetInterval(wrapped, ms);
    }

    window.setInterval = patchedSetInterval;
    cleanups.push(() => {
        window.setInterval = origSetInterval;
        window.clearInterval = origClearInterval;
    });

    // =========================================================================
    // 5. Tracker Blocker & Optional Passport 0x0 Iframe Trimmer
    // =========================================================================
    function isTrackerUrl(url) {
        return typeof url === 'string' && url.length > 0 && TRACKER_URL_RE.test(url);
    }

    function isTrackerNode(node) {
        if (!node || node.nodeType !== 1) return false;
        const tag = node.tagName;
        if (tag !== 'IFRAME' && tag !== 'SCRIPT') return false;
        const src = node.getAttribute('src') || node.src || '';
        return isTrackerUrl(src);
    }

    function neutralizeTrackerNode(node, reason) {
        try {
            const src = node.getAttribute?.('src') || node.src || '';
            if (node.tagName === 'IFRAME') {
                node.src = 'about:blank';
            }
            if (node.parentNode) {
                node.parentNode.removeChild(node);
            }
            blockedTrackers++;
            log(`Blocked tracker (${reason}):`, src);
        } catch {
            // ignore
        }
    }

    function purgeExistingTrackers() {
        if (!effective.blockTrackers) return;
        const nodes = document.querySelectorAll('iframe, script');
        for (const n of nodes) {
            if (isTrackerNode(n)) {
                neutralizeTrackerNode(n, 'existing-dom');
            }
        }
    }

    function schedulePassportIframeTrim() {
        if (passportTrimTimer !== null) {
            window.clearTimeout(passportTrimTimer);
            passportTrimTimer = null;
        }
        if (!effective.enabled || !effective.trimPassportIframe) return;
        // Wait 8s after load/toggle to ensure auth handshake is complete
        passportTrimTimer = window.setTimeout(() => {
            passportTrimTimer = null;
            if (disposed || !effective.enabled || !effective.trimPassportIframe) return;
            const iframes = document.querySelectorAll('iframe[src*="yandex.ru/user-id"]');
            for (const f of iframes) {
                const rect = f.getBoundingClientRect();
                // Only remove hidden 0x0 background passport iframe, never visible login dialogs
                if (rect.width <= 2 && rect.height <= 2) {
                    f.src = 'about:blank';
                    f.remove();
                    blockedTrackers++;
                    log('Trimmed hidden 0x0 Passport iframe (freed extra renderer process)');
                }
            }
        }, 8000);
    }

    cleanups.push(() => {
        if (passportTrimTimer !== null) {
            window.clearTimeout(passportTrimTimer);
            passportTrimTimer = null;
        }
    });

    function installTrackerStubs() {
        if (typeof window.gtag !== 'function') window.gtag = function () {};
        if (typeof window.fbq !== 'function') window.fbq = function () {};
        if (typeof window.ym !== 'function') window.ym = function () {};
    }

    const origAppendChild = Node.prototype.appendChild;
    const origInsertBefore = Node.prototype.insertBefore;
    const origSetAttribute = Element.prototype.setAttribute;
    const origSendBeacon =
        typeof navigator.sendBeacon === 'function' ? navigator.sendBeacon.bind(navigator) : null;

    Node.prototype.appendChild = function (child) {
        if (effective.blockTrackers && isTrackerNode(child)) {
            blockedTrackers++;
            log('Intercepted appendChild tracker:', child.getAttribute?.('src') || child.src);
            return child;
        }
        return origAppendChild.call(this, child);
    };

    Node.prototype.insertBefore = function (child, ref) {
        if (effective.blockTrackers && isTrackerNode(child)) {
            blockedTrackers++;
            log('Intercepted insertBefore tracker:', child.getAttribute?.('src') || child.src);
            return child;
        }
        return origInsertBefore.call(this, child, ref);
    };

    Element.prototype.setAttribute = function (name, value) {
        if (typeof name === 'string') {
            const lower = name.toLowerCase();
            if (
                effective.blockTrackers &&
                lower === 'src' &&
                (this.tagName === 'IFRAME' || this.tagName === 'SCRIPT') &&
                isTrackerUrl(String(value))
            ) {
                blockedTrackers++;
                log('Intercepted setAttribute tracker:', value);
                if (this.tagName === 'IFRAME' && this.parentNode) {
                    this.parentNode.removeChild(this);
                }
                return;
            }
            if (
                effective.downscaleListCovers &&
                this.tagName === 'IMG' &&
                (lower === 'src' || lower === 'srcset')
            ) {
                const rewritten = maybeDownscaleCoverUrl(this, String(value));
                if (rewritten !== value) {
                    downscaledCovers++;
                    return origSetAttribute.call(this, name, rewritten);
                }
            }
        }
        return origSetAttribute.call(this, name, value);
    };

    if (origSendBeacon) {
        navigator.sendBeacon = function (url, data) {
            if (effective.blockTrackers && isTrackerUrl(String(url))) {
                blockedTrackers++;
                return true;
            }
            return origSendBeacon(url, data);
        };
    }

    cleanups.push(() => {
        Node.prototype.appendChild = origAppendChild;
        Node.prototype.insertBefore = origInsertBefore;
        Element.prototype.setAttribute = origSetAttribute;
        if (origSendBeacon) {
            navigator.sendBeacon = origSendBeacon;
        }
    });

    // =========================================================================
    // 6. Image Optimizer + Smart List Cover Downscaler
    // =========================================================================
    function isSmallListCover(img) {
        if (!img || img.tagName !== 'IMG') return false;
        if (img.closest?.(HIGH_RES_COVER_ANCESTORS)) return false;
        if (img.closest?.(LIST_COVER_ANCESTORS)) return true;
        const w = img.clientWidth || Number(img.getAttribute('width')) || 0;
        return w > 0 && w <= 120;
    }

    function maybeDownscaleCoverUrl(img, rawVal) {
        if (!rawVal || !COVER_HOST_RE.test(rawVal) || !COVER_SIZE_RE.test(rawVal)) return rawVal;
        if (!isSmallListCover(img)) return rawVal;
        const targetSize = (img.clientWidth || 0) <= 64 ? '/100x100' : '/200x200';
        return rawVal.replace(COVER_SIZE_RE, targetSize);
    }

    function optimizeImageNode(img) {
        if (!img || img.tagName !== 'IMG') return;
        if (effective.optimizeImages) {
            if (!img.hasAttribute('loading')) origSetAttribute.call(img, 'loading', 'lazy');
            if (!img.hasAttribute('decoding')) origSetAttribute.call(img, 'decoding', 'async');
        }
        if (effective.downscaleListCovers && img.dataset.ymoptScaled !== '1') {
            const src = img.getAttribute('src');
            if (src) {
                const nextSrc = maybeDownscaleCoverUrl(img, src);
                if (nextSrc !== src) {
                    img.dataset.ymoptScaled = '1';
                    downscaledCovers++;
                    origSetAttribute.call(img, 'src', nextSrc);
                }
            }
            const srcset = img.getAttribute('srcset');
            if (srcset) {
                const nextSrcset = maybeDownscaleCoverUrl(img, srcset);
                if (nextSrcset !== srcset) {
                    img.dataset.ymoptScaled = '1';
                    origSetAttribute.call(img, 'srcset', nextSrcset);
                }
            }
        }
    }

    function optimizeExistingImages() {
        if (!effective.optimizeImages && !effective.downscaleListCovers) return;
        const imgs = document.querySelectorAll('img');
        for (const img of imgs) optimizeImageNode(img);
    }

    // Lightweight childList observer
    let domObserver = null;
    function startDomObserver() {
        if (domObserver || !document.documentElement) return;
        domObserver = new MutationObserver(mutations => {
            if (disposed || !effective.enabled) return;
            for (const m of mutations) {
                if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (effective.blockTrackers && isTrackerNode(node)) {
                        neutralizeTrackerNode(node, 'mutation');
                        continue;
                    }
                    if (node.tagName === 'IMG') {
                        optimizeImageNode(node);
                    } else if (node.tagName === 'CANVAS') {
                        tagVibeCanvases();
                    } else if (node.childElementCount > 0) {
                        if (effective.blockTrackers) {
                            const iframes = node.querySelectorAll('iframe, script');
                            for (const f of iframes) {
                                if (isTrackerNode(f)) neutralizeTrackerNode(f, 'mutation-subtree');
                            }
                        }
                        if (effective.optimizeImages || effective.downscaleListCovers) {
                            const imgs = node.querySelectorAll('img');
                            for (const img of imgs) optimizeImageNode(img);
                        }
                        if (node.querySelector('canvas')) {
                            tagVibeCanvases();
                        }
                    }
                }
            }
        });
        domObserver.observe(document.documentElement, { childList: true, subtree: true });
        cleanups.push(() => {
            domObserver?.disconnect();
            domObserver = null;
        });
    }

    // =========================================================================
    // 7. Window Focus / Visibility State Manager
    // =========================================================================
    function onActivityStateChange() {
        syncRootAttributes();
        const limit = getTargetFpsLimit();
        if (limit === 0) {
            flushQueuedFrames(true);
        } else if (limit > 0) {
            scheduleQueuedTimer(limit);
        }
        updateHud();
    }

    function handleVisibility() {
        if (!document.hidden) {
            if (blurTimer !== null) {
                window.clearTimeout(blurTimer);
                blurTimer = null;
            }
            isWindowBlurred = false;
        }
        onActivityStateChange();
    }

    function handleBlur() {
        if (blurTimer !== null) window.clearTimeout(blurTimer);
        blurTimer = window.setTimeout(() => {
            blurTimer = null;
            if (!document.hasFocus()) {
                isWindowBlurred = true;
                onActivityStateChange();
            }
        }, 1200);
    }

    function handleFocus() {
        if (blurTimer !== null) {
            window.clearTimeout(blurTimer);
            blurTimer = null;
        }
        if (isWindowBlurred) {
            isWindowBlurred = false;
            onActivityStateChange();
        }
    }

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    cleanups.push(() => {
        if (blurTimer !== null) window.clearTimeout(blurTimer);
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('blur', handleBlur);
        window.removeEventListener('focus', handleFocus);
    });

    // =========================================================================
    // 8. Minimalist Performance HUD (1 Hz update via native interval, draggable)
    // =========================================================================
    let hudEl = null;
    let hudTimer = null;
    let hudVals = null;
    let lastHudTick = performance.now();

    function removeHud() {
        if (hudTimer !== null) {
            origClearInterval(hudTimer);
            hudTimer = null;
        }
        hudEl?.remove();
        hudEl = null;
        hudVals = null;
    }

    function createHud() {
        if (hudEl || !document.body) return;
        const el = document.createElement('div');
        el.id = 'ymtb-hud';
        el.setAttribute('data-state', 'active');

        const collapsed = localStorage.getItem(HUD_COLLAPSED_KEY) === '1';
        if (collapsed) el.classList.add('ymtb-collapsed');

        try {
            const saved = JSON.parse(localStorage.getItem(HUD_POS_KEY) || 'null');
            if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
                el.style.left = `${Math.max(8, Math.min(window.innerWidth - 120, saved.left))}px`;
                el.style.top = `${Math.max(8, Math.min(window.innerHeight - 40, saved.top))}px`;
                el.style.right = 'auto';
                el.style.bottom = 'auto';
            }
        } catch {
            // ignore
        }

        el.innerHTML = `
            <div class="ymtb-header">
                <span class="ymtb-brand"><span class="ymtb-dot"></span><span>YM Opt</span></span>
                <span class="ymtb-badge" data-k="mode">BALANCED</span>
            </div>
            <div class="ymtb-rows">
                <span class="ymtb-label">Vibe WebGL</span><span class="ymtb-val ymtb-good" data-k="vibe">--</span>
                <span class="ymtb-label">rAF</span><span class="ymtb-val" data-k="fps">--</span>
                <span class="ymtb-label">JS Heap</span><span class="ymtb-val" data-k="heap">--</span>
                <span class="ymtb-label">DOM</span><span class="ymtb-val" data-k="dom">--</span>
                <span class="ymtb-label">Trackers</span><span class="ymtb-val ymtb-good" data-k="trackers">0</span>
                <span class="ymtb-label">Covers</span><span class="ymtb-val ymtb-good" data-k="covers">0</span>
            </div>
        `;

        hudVals = {
            mode: el.querySelector('[data-k="mode"]'),
            vibe: el.querySelector('[data-k="vibe"]'),
            fps: el.querySelector('[data-k="fps"]'),
            heap: el.querySelector('[data-k="heap"]'),
            dom: el.querySelector('[data-k="dom"]'),
            trackers: el.querySelector('[data-k="trackers"]'),
            covers: el.querySelector('[data-k="covers"]'),
        };

        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let origLeft = 0;
        let origTop = 0;

        el.addEventListener('pointerdown', e => {
            if (e.button !== 0) return;
            dragging = true;
            moved = false;
            const rect = el.getBoundingClientRect();
            startX = e.clientX;
            startY = e.clientY;
            origLeft = rect.left;
            origTop = rect.top;
            el.setPointerCapture?.(e.pointerId);
        });

        el.addEventListener('pointermove', e => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
            if (!moved) return;
            const left = Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, origLeft + dx));
            const top = Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, origTop + dy));
            el.style.left = `${Math.round(left)}px`;
            el.style.top = `${Math.round(top)}px`;
            el.style.right = 'auto';
            el.style.bottom = 'auto';
        });

        el.addEventListener('pointerup', () => {
            if (!dragging) return;
            dragging = false;
            if (moved) {
                const rect = el.getBoundingClientRect();
                try {
                    localStorage.setItem(HUD_POS_KEY, JSON.stringify({ left: rect.left, top: rect.top }));
                } catch {
                    // ignore
                }
            } else {
                const nextCollapsed = !el.classList.contains('ymtb-collapsed');
                el.classList.toggle('ymtb-collapsed', nextCollapsed);
                try {
                    localStorage.setItem(HUD_COLLAPSED_KEY, nextCollapsed ? '1' : '0');
                } catch {
                    // ignore
                }
            }
        });

        document.body.appendChild(el);
        hudEl = el;
        lastHudTick = performance.now();
        hudFrameCount = 0;
        updateHud();

        hudTimer = origSetInterval(updateHud, 1000);
    }

    function updateHud() {
        if (!hudEl || !hudVals) return;
        const now = performance.now();
        const elapsedSec = Math.max(0.2, (now - lastHudTick) / 1000);
        const fps = Math.round(hudFrameCount / elapsedSec);
        hudFrameCount = 0;
        lastHudTick = now;

        const bg = isBackgroundActive();
        const state = !effective.enabled ? 'off' : bg ? 'bg' : 'active';
        hudEl.setAttribute('data-state', state);

        if (!effective.enabled) {
            hudVals.mode.textContent = 'OFF';
        } else if (bg) {
            hudVals.mode.textContent = effective.backgroundFps === 0 ? 'BG PAUSE' : `BG ${effective.backgroundFps}FPS`;
        } else {
            hudVals.mode.textContent = effective.preset.toUpperCase();
        }

        hudVals.vibe.textContent = currentVibeHudLabel;
        hudVals.fps.textContent = bg && effective.backgroundFps === 0 ? 'PAUSED' : `${fps} fps`;

        const mem = performance.memory;
        if (mem && Number.isFinite(mem.usedJSHeapSize)) {
            hudVals.heap.textContent = `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB`;
        } else {
            hudVals.heap.textContent = 'n/a';
        }

        hudVals.dom.textContent = String(document.getElementsByTagName('*').length);
        hudVals.trackers.textContent = String(blockedTrackers);
        hudVals.covers.textContent = String(downscaledCovers);
    }

    function syncHudVisibility() {
        if (effective.showHud) {
            createHud();
            updateHud();
        } else {
            removeHud();
        }
    }

    cleanups.push(removeHud);

    // =========================================================================
    // 9. Apply Settings & Connect PulseSync Settings API
    // =========================================================================
    function applyAll(nextRaw) {
        rawSettings = normalizeSettings(nextRaw);
        effective = computeEffective(rawSettings);
        log('Applied settings:', effective);

        if (effective.blockTrackers) {
            installTrackerStubs();
            purgeExistingTrackers();
        }
        if (effective.optimizeImages || effective.downscaleListCovers) {
            optimizeExistingImages();
        }
        schedulePassportIframeTrim();
        tagVibeCanvases();
        syncRootAttributes();
        syncHudVisibility();

        const limit = getTargetFpsLimit();
        if (limit === 0) {
            flushQueuedFrames(true);
        } else if (limit > 0) {
            scheduleQueuedTimer(limit);
        }
    }

    function bindPulseSyncSettings(attempt = 0) {
        if (disposed) return;
        const api = window.pulsesyncApi;
        if (!api || typeof api.getSettings !== 'function') {
            if (attempt < 20) {
                const retryId = window.setTimeout(() => bindPulseSyncSettings(attempt + 1), 1000);
                cleanups.push(() => window.clearTimeout(retryId));
            }
            return;
        }

        const handle = api.getSettings(ADDON_NAME) || api.getSettings(ADDON_ID);
        if (!handle || typeof handle.getCurrent !== 'function') return;

        try {
            const current = handle.getCurrent();
            if (current && Object.keys(current).length > 0) {
                applyAll(current);
            }
            if (typeof handle.onChange === 'function') {
                const unsub = handle.onChange(updated => {
                    if (!disposed) applyAll(updated);
                });
                if (typeof unsub === 'function') cleanups.push(unsub);
            }
        } catch (err) {
            console.error(LOG_PREFIX, 'Failed to bind PulseSync settings:', err);
        }
    }

    function init() {
        if (disposed) return;
        applyAll(DEFAULTS);
        startDomObserver();
        bindPulseSyncSettings();
        const sweepId = window.setTimeout(() => {
            if (disposed) return;
            if (effective.blockTrackers) purgeExistingTrackers();
            if (effective.optimizeImages || effective.downscaleListCovers) optimizeExistingImages();
            tagVibeCanvases();
            syncRootAttributes();
        }, 2500);
        cleanups.push(() => window.clearTimeout(sweepId));
    }

    window.__ymOptimizationDispose = function dispose() {
        if (disposed) return;
        disposed = true;
        for (const fn of cleanups.reverse()) {
            try {
                fn();
            } catch {
                // ignore
            }
        }
        cleanups.length = 0;
        const root = document.documentElement;
        if (root) {
            for (const attr of [
                'data-ymtb-no-blur',
                'data-ymtb-no-filter',
                'data-ymtb-no-anim',
                'data-ymtb-cv',
                'data-ymtb-bg-paused',
                'data-ymtb-hide-vibe',
            ]) {
                root.removeAttribute(attr);
            }
        }
        delete window.__ymOptimizationDispose;
    };

    window.addEventListener('pagehide', () => window.__ymOptimizationDispose?.(), { once: true });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
