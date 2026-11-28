(function () {
    'use strict';

    const ADDON_NAME = 'YM Optimization';
    const ADDON_ID = 'ym-optimization';
    const LOG_PREFIX = '[YM Optimization]';
    const ORIG_MOD_STORAGE_KEY = 'ymopt_orig_mod_settings_v1';
    const SCROLL_BOOST_HOLD_MS = 150;

    // Ensure clean hot-reload / re-injection
    if (typeof window.__ymOptimizationDispose === 'function') {
        try {
            window.__ymOptimizationDispose();
        } catch {
            // ignore cleanup errors from previous instance
        }
    }

    /* @INJECT_CORE */

    const MOD_KEYS = {
        vibeDisable: 'modSettings.vibeAnimationEnhancement.disableRendering',
        vibeMaxFps: 'modSettings.vibeAnimationEnhancement.maxFPS',
        vibeResolution: 'modSettings.vibeAnimationEnhancement.canvasResolution',
        vibeDynamicEnergy: 'modSettings.vibeAnimationEnhancement.useDynamicEnergy',
        yaspChunkTap: 'modSettings.nativeAudioOutput.enableYaspChunkTap',
        modTelemetry: 'sendModAnonymizedMetrics',
        discordRpc: 'modSettings.discordRPC.enable',
        stationCast: 'modSettings.playerBarEnhancement.enableYandexStationCast',
        ynisonRemote: 'enableYnisonPlayerRemoteControl',
    };

    const ROOT_ATTRS = [
        'data-ymtb-no-blur',
        'data-ymtb-scrolling',
        'data-ymtb-no-filter',
        'data-ymtb-no-anim',
        'data-ymtb-cv',
        'data-ymtb-bg-paused',
        'data-ymtb-hide-vibe',
    ];

    const HIGH_RES_COVER_ANCESTORS =
        '[data-test-id="FULLSCREEN_PLAYER_MODAL"], [class*="FullscreenPlayer"], [class*="PageHeaderCover"], [class*="ArtistPage_cover"], [class*="AlbumPage_cover"]';
    const LIST_COVER_ANCESTORS =
        '[data-test-id="TRACK_LIST_ITEM"], [class*="CommonTrack_root"], [class*="HorizontalCardContainer"], [class*="PlaylistTrack"], [class*="ChartItem"], [class*="SearchTrack"], [class*="QueueTrack"], [class*="PlayerBarDesktop_cover"]';
    const CARD_COVER_ANCESTORS =
        '[class*="HorizontalCardContainer"], [class*="AlbumCard_root"], [class*="PlaylistCard_root"]';

    const cleanups = [];
    let disposed = false;
    let rawSettings = { ...DEFAULTS };
    let effective = computeEffective(rawSettings);
    let isWindowBlurred = false;
    let blurTimer = null;
    let scrollTimer = null;
    let passportTrimTimer = null;

    function log(...args) {
        if (effective.enableLogging) {
            console.log(LOG_PREFIX, ...args);
        }
    }

    function getActivityState() {
        return computeActivityState(effective, document.hidden, isWindowBlurred);
    }

    // =========================================================================
    // 1. Safe PulseSync Mod Settings Controller (with snapshot & full restore)
    // =========================================================================
    const originalModValues = new Map();
    const lastAppliedModValues = new Map();
    const unsupportedModKeys = new Set();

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

    function setOrRestoreModSetting(key, shouldApply, value) {
        if (shouldApply) {
            safeSetModSetting(key, value);
        } else {
            restoreModSetting(key);
        }
    }

    function syncModServicesAndVibe() {
        const state = getActivityState();
        const mode = effective.enabled ? effective.vibeCanvasMode : 'keep';
        const hideVibe = shouldHideVibe(effective, state);

        if (!effective.enabled || mode === 'keep') {
            restoreModSetting(MOD_KEYS.vibeDisable);
            restoreModSetting(MOD_KEYS.vibeMaxFps);
        } else if (hideVibe) {
            safeSetModSetting(MOD_KEYS.vibeDisable, true);
        } else if (state === 'unfocused' && (mode === 'smart' || mode === 'pause_bg')) {
            const softFps = Math.max(5, Math.min(effective.vibeActiveFps, effective.unfocusedFps));
            safeSetModSetting(MOD_KEYS.vibeDisable, false);
            safeSetModSetting(MOD_KEYS.vibeMaxFps, softFps);
        } else if (mode === 'smart') {
            safeSetModSetting(MOD_KEYS.vibeDisable, false);
            safeSetModSetting(MOD_KEYS.vibeMaxFps, effective.vibeActiveFps);
        } else {
            restoreModSetting(MOD_KEYS.vibeMaxFps);
            safeSetModSetting(MOD_KEYS.vibeDisable, false);
        }

        const resNum = Number(effective.vibeCanvasResolution);
        const applyRes =
            effective.enabled &&
            effective.vibeCanvasResolution !== 'native' &&
            Number.isFinite(resNum) &&
            resNum >= 128;
        setOrRestoreModSetting(MOD_KEYS.vibeResolution, applyRes, resNum);

        const disableEnergy = effective.enabled && effective.disableVibeDynamicEnergy;
        setOrRestoreModSetting(MOD_KEYS.vibeDynamicEnergy, disableEnergy, false);
        setOrRestoreModSetting(MOD_KEYS.yaspChunkTap, disableEnergy, false);

        setOrRestoreModSetting(MOD_KEYS.modTelemetry, effective.enabled && effective.disableModTelemetry, false);

        const disableUnused = effective.enabled && effective.disableUnusedModServices;
        setOrRestoreModSetting(MOD_KEYS.discordRpc, disableUnused, false);
        setOrRestoreModSetting(MOD_KEYS.stationCast, disableUnused, false);
        setOrRestoreModSetting(MOD_KEYS.ynisonRemote, disableUnused, false);
    }

    // =========================================================================
    // 2. Decorative <video> Wallpaper Auto-Pause Controller
    // =========================================================================
    function syncDecorativeVideos(rootNode) {
        const state = getActivityState();
        const pauseNow = shouldPauseVideos(effective, state);
        const scope = rootNode && typeof rootNode.querySelectorAll === 'function' ? rootNode : document;
        const videos =
            rootNode && rootNode.tagName === 'VIDEO' ? [rootNode] : scope.querySelectorAll('video');

        for (const video of videos) {
            if (pauseNow) {
                if (!video.paused && !video.ended) {
                    try {
                        video.dataset.ymoptVideoPaused = '1';
                        video.pause();
                        log('Paused background video');
                    } catch {
                        // ignore
                    }
                }
            } else if (video.dataset.ymoptVideoPaused === '1') {
                delete video.dataset.ymoptVideoPaused;
                try {
                    const p = video.play();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                    log('Resumed background video');
                } catch {
                    // ignore
                }
            }
        }
    }

    function resumeAllPausedVideos() {
        const videos = document.querySelectorAll('video[data-ymopt-video-paused="1"]');
        for (const video of videos) {
            delete video.dataset.ymoptVideoPaused;
            try {
                const p = video.play();
                if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch {
                // ignore
            }
        }
    }

    cleanups.push(resumeAllPausedVideos);

    // =========================================================================
    // 3. Root CSS Attribute Controller, Vibe Marker & Scroll Boost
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
                c.closest(
                    '[data-test-id="VIBE_ANIMATION"], [class*="VibeBlock"], [class*="VibeAnimation"], [class*="VibePage"]',
                )
            ) {
                c.dataset.ymtbVibeCanvas = '1';
            }
        }
    }

    function clearScrollBoost() {
        if (scrollTimer !== null) {
            window.clearTimeout(scrollTimer);
            scrollTimer = null;
        }
        document.documentElement?.removeAttribute('data-ymtb-scrolling');
    }

    function handleScroll() {
        if (disposed || !effective.enabled || !effective.scrollBoost || effective.disableBackdropBlur) {
            return;
        }
        const root = document.documentElement;
        if (!root) return;
        if (root.getAttribute('data-ymtb-scrolling') !== '1') {
            root.setAttribute('data-ymtb-scrolling', '1');
        }
        if (scrollTimer !== null) {
            window.clearTimeout(scrollTimer);
        }
        scrollTimer = window.setTimeout(() => {
            scrollTimer = null;
            document.documentElement?.removeAttribute('data-ymtb-scrolling');
        }, SCROLL_BOOST_HOLD_MS);
    }

    document.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    cleanups.push(() => {
        clearScrollBoost();
        document.removeEventListener('scroll', handleScroll, { capture: true });
    });

    function syncRootAttributes() {
        const root = document.documentElement;
        if (!root) return;

        const state = getActivityState();
        const freeze = shouldFreezeVisuals(effective, state);
        const hideVibe = shouldHideVibe(effective, state);

        const attrs = {
            'data-ymtb-no-blur': effective.disableBackdropBlur ? '1' : null,
            'data-ymtb-no-filter': effective.disableHeavyFilters ? '1' : null,
            'data-ymtb-no-anim': effective.disableCssAnimations ? '1' : null,
            'data-ymtb-cv': effective.enableContentVisibility ? '1' : null,
            'data-ymtb-bg-paused': freeze ? '1' : null,
            'data-ymtb-hide-vibe': hideVibe ? '1' : null,
        };

        for (const [key, val] of Object.entries(attrs)) {
            if (val === null) {
                root.removeAttribute(key);
            } else if (root.getAttribute(key) !== val) {
                root.setAttribute(key, val);
            }
        }

        if (!effective.enabled || !effective.scrollBoost || effective.disableBackdropBlur) {
            clearScrollBoost();
        }

        if (hideVibe) {
            tagVibeCanvases();
        }

        syncModServicesAndVibe();
        syncDecorativeVideos();
    }

    // =========================================================================
    // 4. requestAnimationFrame Throttler (Vsync-aligned + Hidden Fallback)
    // =========================================================================
    const origRAF = window.requestAnimationFrame.bind(window);
    const origCancelRAF = window.cancelAnimationFrame.bind(window);

    const rafController = createRafController({
        requestNative: origRAF,
        cancelNative: origCancelRAF,
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: id => window.clearTimeout(id),
        now: () => performance.now(),
        isHidden: () => document.hidden,
        getTargetFpsLimit: () => computeTargetFpsLimit(effective, getActivityState()),
        onError: err => console.error(LOG_PREFIX, 'rAF callback error:', err),
    });

    window.requestAnimationFrame = rafController.request;
    window.cancelAnimationFrame = rafController.cancel;
    cleanups.push(() => {
        window.requestAnimationFrame = origRAF;
        window.cancelAnimationFrame = origCancelRAF;
        rafController.dispose();
    });

    // =========================================================================
    // 5. Soft Background setInterval Throttler (>= 250ms UI pollers -> 3000ms)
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
            const state = getActivityState();
            if (
                effective.enabled &&
                effective.throttleBackgroundTimers &&
                (state === 'hidden' || state === 'unfocused')
            ) {
                const now = performance.now();
                if (now - lastRun < 3000) {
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
    // 6. Tracker Blocker & Optional Passport 0x0 Iframe Trimmer
    // =========================================================================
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
            log('Intercepted appendChild tracker:', child.getAttribute?.('src') || child.src);
            return child;
        }
        return origAppendChild.call(this, child);
    };

    Node.prototype.insertBefore = function (child, ref) {
        if (effective.blockTrackers && isTrackerNode(child)) {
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
                const rewritten = maybeDownscaleCoverUrl(this, String(value), false);
                if (rewritten !== value) {
                    return origSetAttribute.call(this, name, rewritten);
                }
            }
        }
        return origSetAttribute.call(this, name, value);
    };

    if (origSendBeacon) {
        navigator.sendBeacon = function (url, data) {
            if (effective.blockTrackers && isTrackerUrl(String(url))) {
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
    // 7. Image Optimizer + Smart DPR-Aware List Cover Downscaler
    // =========================================================================
    function maybeDownscaleCoverUrl(img, rawVal, allowLayoutRead = false) {
        if (!img || img.tagName !== 'IMG') return rawVal;
        if (!rawVal || !COVER_HOST_RE.test(rawVal) || !COVER_SIZE_TEST_RE.test(rawVal)) return rawVal;

        const inHighResAncestor = Boolean(img.closest?.(HIGH_RES_COVER_ANCESTORS));
        if (inHighResAncestor) return rawVal;

        const inListAncestor = Boolean(img.closest?.(LIST_COVER_ANCESTORS));
        const inCardAncestor = Boolean(img.closest?.(CARD_COVER_ANCESTORS));
        const attrWidth = Number(img.getAttribute('width')) || 0;
        const clientWidth = allowLayoutRead ? img.clientWidth || 0 : undefined;

        const targetSize = resolveCoverTargetSize({
            attrWidth,
            clientWidth,
            inHighResAncestor,
            inListAncestor,
            inCardAncestor,
            dpr: window.devicePixelRatio || 1,
        });
        return rewriteCoverUrl(rawVal, targetSize);
    }

    function optimizeImageNode(img, allowLayoutRead = true) {
        if (!img || img.tagName !== 'IMG') return;
        if (effective.optimizeImages) {
            if (!img.hasAttribute('loading')) origSetAttribute.call(img, 'loading', 'lazy');
            if (!img.hasAttribute('decoding')) origSetAttribute.call(img, 'decoding', 'async');
        }
        if (!effective.downscaleListCovers || img.dataset.ymoptScaled === '1') return;

        for (const attr of ['src', 'srcset']) {
            const current = img.getAttribute(attr);
            if (!current) continue;
            const next = maybeDownscaleCoverUrl(img, current, allowLayoutRead);
            if (next !== current) {
                img.dataset.ymoptScaled = '1';
                origSetAttribute.call(img, attr, next);
            }
        }
    }

    function optimizeExistingImages() {
        if (!effective.optimizeImages && !effective.downscaleListCovers) return;
        const imgs = document.querySelectorAll('img');
        for (const img of imgs) optimizeImageNode(img, true);
    }

    // Coalesce MutationObserver work: trackers/videos in microtask, images/canvas once per frame
    const pendingMicrotaskNodes = new Set();
    const pendingFrameNodes = new Set();
    let microtaskScheduled = false;
    let frameTimerId = null;
    let frameRafId = null;
    let needsVibeTagBatch = false;

    function flushMicrotaskBatch() {
        microtaskScheduled = false;
        if (disposed || !effective.enabled || pendingMicrotaskNodes.size === 0) {
            pendingMicrotaskNodes.clear();
            return;
        }
        const nodes = Array.from(pendingMicrotaskNodes);
        pendingMicrotaskNodes.clear();

        for (const node of nodes) {
            if (!node.isConnected) continue;
            if (effective.blockTrackers && isTrackerNode(node)) {
                neutralizeTrackerNode(node, 'mutation');
                continue;
            }
            if (node.tagName === 'VIDEO') {
                syncDecorativeVideos(node);
                continue;
            }
            if (node.childElementCount > 0) {
                if (effective.blockTrackers) {
                    for (const f of node.querySelectorAll('iframe, script')) {
                        if (isTrackerNode(f)) neutralizeTrackerNode(f, 'mutation-subtree');
                    }
                }
                if (node.querySelector('video')) {
                    syncDecorativeVideos(node);
                }
            }
        }
    }

    function flushFrameBatch() {
        frameRafId = null;
        frameTimerId = null;
        if (disposed || !effective.enabled) {
            pendingFrameNodes.clear();
            needsVibeTagBatch = false;
            return;
        }

        const imgsToOptimize = [];
        for (const node of pendingFrameNodes) {
            if (!node.isConnected) continue;
            if (node.tagName === 'IMG') {
                imgsToOptimize.push(node);
            } else if (node.tagName === 'CANVAS') {
                needsVibeTagBatch = true;
            } else if (node.childElementCount > 0) {
                if (effective.optimizeImages || effective.downscaleListCovers) {
                    for (const img of node.querySelectorAll('img')) {
                        imgsToOptimize.push(img);
                    }
                }
                if (node.querySelector('canvas')) {
                    needsVibeTagBatch = true;
                }
            }
        }
        pendingFrameNodes.clear();

        if (needsVibeTagBatch) {
            needsVibeTagBatch = false;
            tagVibeCanvases();
        }
        if (imgsToOptimize.length > 0 && (effective.optimizeImages || effective.downscaleListCovers)) {
            for (const img of imgsToOptimize) {
                optimizeImageNode(img, true);
            }
        }
    }

    function enqueueAddedNode(node) {
        if (!node || node.nodeType !== 1) return;

        // Neutralize direct tracker elements immediately before load
        if (effective.blockTrackers && isTrackerNode(node)) {
            neutralizeTrackerNode(node, 'mutation');
            return;
        }

        const tag = node.tagName;
        if (tag === 'VIDEO' || node.childElementCount > 0) {
            pendingMicrotaskNodes.add(node);
            if (!microtaskScheduled) {
                microtaskScheduled = true;
                queueMicrotask(flushMicrotaskBatch);
            }
        }

        if (tag === 'CANVAS') {
            needsVibeTagBatch = true;
        } else if (tag === 'IMG' || node.childElementCount > 0) {
            pendingFrameNodes.add(node);
        }

        if ((needsVibeTagBatch || pendingFrameNodes.size > 0) && frameRafId === null && frameTimerId === null) {
            if (document.hidden) {
                frameTimerId = window.setTimeout(flushFrameBatch, 50);
            } else {
                frameRafId = origRAF(flushFrameBatch);
            }
        }
    }

    let domObserver = null;
    function startDomObserver() {
        if (domObserver || !document.documentElement) return;
        domObserver = new MutationObserver(mutations => {
            if (disposed || !effective.enabled) return;
            for (const m of mutations) {
                if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
                for (const node of m.addedNodes) enqueueAddedNode(node);
            }
        });
        domObserver.observe(document.documentElement, { childList: true, subtree: true });
        cleanups.push(() => {
            domObserver?.disconnect();
            domObserver = null;
            pendingMicrotaskNodes.clear();
            pendingFrameNodes.clear();
            needsVibeTagBatch = false;
            if (frameRafId !== null) {
                origCancelRAF(frameRafId);
                frameRafId = null;
            }
            if (frameTimerId !== null) {
                window.clearTimeout(frameTimerId);
                frameTimerId = null;
            }
        });
    }

    // =========================================================================
    // 8. Window Focus / Visibility State Manager (Active / 2nd Monitor / Hidden)
    // =========================================================================
    function onActivityStateChange() {
        syncRootAttributes();
        rafController.syncState();
    }

    function handleVisibility() {
        if (!document.hidden) {
            if (blurTimer !== null) {
                window.clearTimeout(blurTimer);
                blurTimer = null;
            }
            isWindowBlurred = !document.hasFocus();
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
        rafController.syncState();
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
            for (const attr of ROOT_ATTRS) {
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
