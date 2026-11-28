// Pure, side-effect-free logic for YM Optimization.
// Imported directly by node:test and inlined into dist/ym-optimization/script.js by scripts/build.mjs.

export const DEFAULTS = {
    enabled: true,
    preset: 'balanced',
    scrollBoost: true,
    disableBackdropBlur: false,
    disableHeavyFilters: false,
    disableCssAnimations: false,
    vibeCanvasMode: 'smart',
    vibeActiveFps: 20,
    vibeCanvasResolution: '360',
    disableVibeDynamicEnergy: false,
    enableContentVisibility: true,
    backgroundThrottle: true,
    unfocusedFps: 10,
    backgroundFps: 0,
    pauseBackgroundVideos: 'hidden',
    foregroundFpsCap: 0,
    throttleBackgroundTimers: true,
    blockTrackers: true,
    downscaleListCovers: true,
    optimizeImages: true,
    trimPassportIframe: false,
    disableModTelemetry: true,
    disableUnusedModServices: false,
    enableLogging: false,
};

export const PRESET_MAP = {
    balanced: {
        scrollBoost: true,
        disableBackdropBlur: false,
        disableHeavyFilters: false,
        disableCssAnimations: false,
        vibeCanvasMode: 'smart',
        vibeActiveFps: 20,
        vibeCanvasResolution: '360',
        disableVibeDynamicEnergy: false,
        enableContentVisibility: true,
        backgroundThrottle: true,
        unfocusedFps: 10,
        backgroundFps: 0,
        pauseBackgroundVideos: 'hidden',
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
        scrollBoost: true,
        disableBackdropBlur: true,
        disableHeavyFilters: true,
        disableCssAnimations: true,
        vibeCanvasMode: 'disable',
        vibeActiveFps: 5,
        vibeCanvasResolution: '256',
        disableVibeDynamicEnergy: true,
        enableContentVisibility: true,
        backgroundThrottle: true,
        unfocusedFps: 0,
        backgroundFps: 0,
        pauseBackgroundVideos: 'unfocused',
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
        scrollBoost: false,
        disableBackdropBlur: false,
        disableHeavyFilters: false,
        disableCssAnimations: false,
        vibeCanvasMode: 'pause_bg',
        vibeActiveFps: 60,
        vibeCanvasResolution: 'native',
        disableVibeDynamicEnergy: false,
        enableContentVisibility: true,
        backgroundThrottle: true,
        unfocusedFps: 5,
        backgroundFps: 0,
        pauseBackgroundVideos: 'unfocused',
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

export const PRESET_OPTIONS = ['balanced', 'ultra', 'background', 'custom'];
export const VIBE_OPTIONS = ['smart', 'pause_bg', 'disable', 'keep'];
export const VIBE_RES_OPTIONS = ['360', '256', '512', 'native'];
export const VIDEO_PAUSE_OPTIONS = ['hidden', 'unfocused', 'off'];

export const TRACKER_URL_RE =
    /(?:^|\/\/)(?:[^/]*\.)?(?:mc\.yandex\.ru\/(?:metrika|watch)|googletagmanager\.com|google-analytics\.com|connect\.facebook\.net|facebook\.com\/tr)|\/tag-sandbox\/(?:gtag|fbq)-/i;

export const COVER_HOST_RE = /avatars\.yandex\.net\/get-music-content\//i;
export const COVER_SIZE_TEST_RE = /\/(?:300x300|400x400|600x600|800x800|1000x1000)(?=[/?,\s]|$)/i;
export const COVER_SIZE_REPLACE_RE = /\/(?:300x300|400x400|600x600|800x800|1000x1000)(?=[/?,\s]|$)/gi;

export function unwrapSetting(entry, fallback) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        if (entry.value !== undefined) return entry.value;
        if (entry.bool !== undefined) return entry.bool;
        if (entry.input !== undefined) return entry.input;
        if (entry.default !== undefined) return entry.default;
        if (entry.defaultParameter !== undefined) return entry.defaultParameter;
    }
    return entry !== undefined ? entry : fallback;
}

export function parseBool(obj, key, fallback) {
    const val = unwrapSetting(obj?.[key], fallback);
    return typeof val === 'boolean' ? val : Boolean(val);
}

export function parseNum(obj, key, fallback, min, max) {
    const raw = unwrapSetting(obj?.[key], fallback);
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

export function parseSelect(obj, key, fallback, allowed) {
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

export function normalizeSettings(raw) {
    if (!raw || typeof raw !== 'object') return { ...DEFAULTS };
    return {
        enabled: parseBool(raw, 'enabled', DEFAULTS.enabled),
        preset: parseSelect(raw, 'preset', DEFAULTS.preset, PRESET_OPTIONS),
        scrollBoost: parseBool(raw, 'scrollBoost', DEFAULTS.scrollBoost),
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
        unfocusedFps: parseNum(raw, 'unfocusedFps', DEFAULTS.unfocusedFps, 0, 30),
        backgroundFps: parseNum(raw, 'backgroundFps', DEFAULTS.backgroundFps, 0, 15),
        pauseBackgroundVideos: parseSelect(
            raw,
            'pauseBackgroundVideos',
            DEFAULTS.pauseBackgroundVideos,
            VIDEO_PAUSE_OPTIONS,
        ),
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
        enableLogging: parseBool(raw, 'enableLogging', DEFAULTS.enableLogging),
    };
}

export function computeEffective(settings) {
    if (!settings.enabled) {
        return {
            ...settings,
            scrollBoost: false,
            disableBackdropBlur: false,
            disableHeavyFilters: false,
            disableCssAnimations: false,
            vibeCanvasMode: 'keep',
            vibeCanvasResolution: 'native',
            disableVibeDynamicEnergy: false,
            enableContentVisibility: false,
            backgroundThrottle: false,
            unfocusedFps: 60,
            backgroundFps: 60,
            pauseBackgroundVideos: 'off',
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
            enableLogging: settings.enableLogging,
        };
    }
    return { ...settings };
}

/**
 * Returns window activity state: 'active' | 'unfocused' | 'hidden'.
 * Distinguishes a visible unfocused window (e.g. 2nd monitor while gaming)
 * from a minimized/occluded window (document.hidden).
 */
export function computeActivityState(effective, isHidden, isBlurred) {
    if (!effective.enabled || !effective.backgroundThrottle) return 'active';
    if (isHidden) return 'hidden';
    if (isBlurred) return 'unfocused';
    return 'active';
}

export function computeTargetFpsLimit(effective, activityState) {
    if (!effective.enabled) return 0;
    if (activityState === 'hidden') {
        return effective.backgroundFps === 0 ? -1 : effective.backgroundFps;
    }
    if (activityState === 'unfocused') {
        return effective.unfocusedFps === 0 ? -1 : effective.unfocusedFps;
    }
    return effective.foregroundFpsCap > 0 && effective.foregroundFpsCap < 60
        ? effective.foregroundFpsCap
        : 0;
}

export function shouldFreezeVisuals(effective, activityState) {
    if (!effective.enabled) return false;
    if (activityState === 'hidden') return true;
    if (activityState === 'unfocused' && effective.unfocusedFps === 0) return true;
    return false;
}

export function shouldHideVibe(effective, activityState) {
    if (!effective.enabled) return false;
    const mode = effective.vibeCanvasMode;
    if (mode === 'disable') return true;
    return (mode === 'pause_bg' || mode === 'smart') && shouldFreezeVisuals(effective, activityState);
}

export function shouldPauseVideos(effective, activityState) {
    if (!effective.enabled || effective.pauseBackgroundVideos === 'off') return false;
    if (effective.pauseBackgroundVideos === 'hidden') return activityState === 'hidden';
    if (effective.pauseBackgroundVideos === 'unfocused') {
        return activityState === 'hidden' || activityState === 'unfocused';
    }
    return false;
}

export function isTrackerUrl(url) {
    return typeof url === 'string' && url.length > 0 && TRACKER_URL_RE.test(url);
}

export function pickCoverTargetSize(clientWidth, dpr = 1, isCard = false) {
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(2, Math.max(1, dpr)) : 1;
    const width = Number.isFinite(clientWidth) && clientWidth > 0 ? clientWidth : 0;

    if (width > 0) {
        const physicalPx = width * safeDpr;
        if (physicalPx <= 100) return '/100x100';
        if (physicalPx <= 200) return '/200x200';
        if (physicalPx <= 300) return '/300x300';
        return null;
    }

    if (isCard) return '/200x200';
    return safeDpr > 1.25 ? '/200x200' : '/100x100';
}

/**
 * Pure, layout-free cover size decision.
 * When clientWidth is omitted (e.g. inside Element.prototype.setAttribute),
 * avoids forcing synchronous layout and relies on attrWidth + DOM ancestors.
 */
export function resolveCoverTargetSize({
    attrWidth = 0,
    clientWidth,
    inHighResAncestor = false,
    inListAncestor = false,
    inCardAncestor = false,
    dpr = 1,
}) {
    if (inHighResAncestor) return null;

    const safeAttr = Number.isFinite(attrWidth) && attrWidth > 0 ? attrWidth : 0;
    if (safeAttr > 0) {
        if (!inListAncestor && safeAttr > 120) return null;
        return pickCoverTargetSize(safeAttr, dpr, inCardAncestor);
    }

    if (clientWidth !== undefined) {
        const safeClient = Number.isFinite(clientWidth) && clientWidth > 0 ? clientWidth : 0;
        if (safeClient > 0) {
            if (!inListAncestor && safeClient > 120) return null;
            return pickCoverTargetSize(safeClient, dpr, inCardAncestor);
        }
    }

    if (inListAncestor) {
        return pickCoverTargetSize(0, dpr, inCardAncestor);
    }

    return null;
}

export function rewriteCoverUrl(rawVal, targetSize) {
    if (typeof rawVal !== 'string' || !rawVal || !targetSize) return rawVal;
    if (!COVER_HOST_RE.test(rawVal) || !COVER_SIZE_TEST_RE.test(rawVal)) return rawVal;
    const targetNum = Number(String(targetSize).replace(/^\//, '').split('x')[0]);
    if (!Number.isFinite(targetNum) || targetNum <= 0) return rawVal;

    return rawVal.replace(COVER_SIZE_REPLACE_RE, match => {
        const currentNum = Number(match.slice(1).split('x')[0]);
        return Number.isFinite(currentNum) && currentNum > targetNum ? targetSize : match;
    });
}

export function createRafController({
    requestNative,
    cancelNative,
    setTimer,
    clearTimer,
    now,
    isHidden,
    getTargetFpsLimit,
    onError,
}) {
    let nextSyntheticId = 1;
    const rafEntries = new Map();
    const queuedIds = new Set();
    let throttleTimer = null;
    let nativeTickId = null;
    let lastBatchTime = 0;
    let disposed = false;

    function clearPendingSchedulers() {
        if (throttleTimer !== null) {
            clearTimer(throttleTimer);
            throttleTimer = null;
        }
        if (nativeTickId !== null) {
            cancelNative(nativeTickId);
            nativeTickId = null;
        }
    }

    function runBatch(ts) {
        if (queuedIds.size === 0) return;
        const idsToRun = Array.from(queuedIds);
        queuedIds.clear();
        lastBatchTime = ts;
        for (const id of idsToRun) {
            const entry = rafEntries.get(id);
            if (!entry) continue;
            rafEntries.delete(id);
            try {
                entry.cb(ts);
            } catch (err) {
                if (typeof onError === 'function') onError(err);
            }
        }
    }

    function flushQueued(forceNative) {
        clearPendingSchedulers();
        if (queuedIds.size === 0) return;
        if (forceNative) {
            requestNative(ts => runBatch(ts));
        } else {
            runBatch(now());
        }
    }

    function scheduleTick(fpsLimit) {
        if (disposed || queuedIds.size === 0) return;
        if (throttleTimer !== null || nativeTickId !== null) return;

        if (!isHidden()) {
            // Vsync-aligned frame pacing for visible windows (no setTimeout jitter)
            nativeTickId = requestNative(ts => {
                nativeTickId = null;
                if (disposed) return;
                const limitNow = getTargetFpsLimit();
                if (limitNow === -1) return;
                if (limitNow === 0) {
                    runBatch(ts);
                    return;
                }
                const minInterval = 1000 / limitNow;
                if (lastBatchTime === 0 || ts - lastBatchTime >= minInterval - 1) {
                    runBatch(ts);
                }
                if (queuedIds.size > 0) {
                    scheduleTick(limitNow);
                }
            });
            return;
        }

        // Hidden window fallback: Chromium pauses native rAF while hidden
        const interval = Math.max(16, Math.round(1000 / fpsLimit));
        const elapsed = lastBatchTime > 0 ? now() - lastBatchTime : interval;
        const delay = Math.max(0, interval - elapsed);
        throttleTimer = setTimer(() => {
            throttleTimer = null;
            if (disposed) return;
            const limitNow = getTargetFpsLimit();
            if (limitNow === -1) return;
            if (limitNow === 0) {
                flushQueued(true);
                return;
            }
            runBatch(now());
            if (queuedIds.size > 0) {
                scheduleTick(limitNow);
            }
        }, delay);
    }

    function request(cb) {
        if (typeof cb !== 'function') return requestNative(cb);

        const limit = getTargetFpsLimit();
        if (limit === 0) {
            const id = nextSyntheticId++;
            const nativeId = requestNative(ts => {
                rafEntries.delete(id);
                cb(ts);
            });
            rafEntries.set(id, { type: 'native', nativeId });
            return id;
        }

        const id = nextSyntheticId++;
        rafEntries.set(id, { type: 'queued', cb });
        queuedIds.add(id);

        if (limit > 0) {
            scheduleTick(limit);
        }
        return id;
    }

    function cancel(id) {
        const entry = rafEntries.get(id);
        if (!entry) {
            cancelNative(id);
            return;
        }
        rafEntries.delete(id);
        if (entry.type === 'native') {
            cancelNative(entry.nativeId);
        } else {
            queuedIds.delete(id);
            if (queuedIds.size === 0) {
                clearPendingSchedulers();
            }
        }
    }

    function syncState() {
        const limit = getTargetFpsLimit();
        if (limit === 0) {
            flushQueued(true);
        } else if (limit === -1) {
            clearPendingSchedulers();
        } else if (limit > 0) {
            clearPendingSchedulers();
            scheduleTick(limit);
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        flushQueued(true);
    }

    function getQueuedCount() {
        return queuedIds.size;
    }

    return { request, cancel, syncState, dispose, getQueuedCount };
}
