import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    DEFAULTS,
    normalizeSettings,
    computeEffective,
    computeActivityState,
    computeTargetFpsLimit,
    shouldFreezeVisuals,
    shouldHideVibe,
    shouldPauseVideos,
    isTrackerUrl,
    pickCoverTargetSize,
    resolveCoverTargetSize,
    rewriteCoverUrl,
    createRafController,
} from '../src/core.js';

test('balanced default preset is Theme-Safe (keeps blur/filters, enables Scroll Boost)', () => {
    const eff = computeEffective(normalizeSettings({}));
    assert.equal(eff.preset, 'balanced');
    assert.equal(eff.scrollBoost, true);
    assert.equal(eff.disableBackdropBlur, false);
    assert.equal(eff.disableHeavyFilters, false);
    assert.equal(eff.disableCssAnimations, false);
    assert.equal(eff.vibeCanvasResolution, '360');
    assert.equal(eff.unfocusedFps, 10);
    assert.equal(eff.backgroundFps, 0);
    assert.equal(eff.pauseBackgroundVideos, 'hidden');
});

test('ultra preset disables blur/filters/vibe and freezes on unfocused', () => {
    const eff = computeEffective(normalizeSettings({ preset: 'ultra' }));
    assert.equal(eff.disableBackdropBlur, true);
    assert.equal(eff.disableHeavyFilters, true);
    assert.equal(eff.vibeCanvasMode, 'disable');
    assert.equal(eff.unfocusedFps, 0);
    assert.equal(eff.pauseBackgroundVideos, 'unfocused');
});

test('disabled addon neutralizes all optimizations', () => {
    const eff = computeEffective(normalizeSettings({ enabled: false, preset: 'ultra' }));
    assert.equal(eff.scrollBoost, false);
    assert.equal(eff.disableBackdropBlur, false);
    assert.equal(eff.vibeCanvasMode, 'keep');
    assert.equal(eff.pauseBackgroundVideos, 'off');
    assert.equal(eff.blockTrackers, false);
});

test('3-state activity distinguishes active, 2nd-monitor unfocused, and hidden', () => {
    const eff = computeEffective(DEFAULTS);
    assert.equal(computeActivityState(eff, false, false), 'active');
    assert.equal(computeActivityState(eff, false, true), 'unfocused');
    assert.equal(computeActivityState(eff, true, false), 'hidden');
    assert.equal(computeActivityState(eff, true, true), 'hidden');

    assert.equal(computeTargetFpsLimit(eff, 'active'), 0);
    assert.equal(computeTargetFpsLimit(eff, 'unfocused'), 10);
    assert.equal(computeTargetFpsLimit(eff, 'hidden'), -1);

    assert.equal(shouldFreezeVisuals(eff, 'active'), false);
    assert.equal(shouldFreezeVisuals(eff, 'unfocused'), false);
    assert.equal(shouldFreezeVisuals(eff, 'hidden'), true);
});

test('video auto-pause respects hidden / unfocused / off modes', () => {
    const hiddenOnly = computeEffective(
        normalizeSettings({ preset: 'custom', pauseBackgroundVideos: 'hidden' }),
    );
    assert.equal(shouldPauseVideos(hiddenOnly, 'active'), false);
    assert.equal(shouldPauseVideos(hiddenOnly, 'unfocused'), false);
    assert.equal(shouldPauseVideos(hiddenOnly, 'hidden'), true);

    const onUnfocused = computeEffective(
        normalizeSettings({ preset: 'custom', pauseBackgroundVideos: 'unfocused' }),
    );
    assert.equal(shouldPauseVideos(onUnfocused, 'active'), false);
    assert.equal(shouldPauseVideos(onUnfocused, 'unfocused'), true);
    assert.equal(shouldPauseVideos(onUnfocused, 'hidden'), true);

    const off = computeEffective(
        normalizeSettings({ preset: 'custom', pauseBackgroundVideos: 'off' }),
    );
    assert.equal(shouldPauseVideos(off, 'hidden'), false);
});

test('tracker matcher and cover URL downscaler behave accurately', () => {
    assert.equal(isTrackerUrl('https://mc.yandex.ru/metrika/tag.js'), true);
    assert.equal(isTrackerUrl('https://music.yandex.ru/api/v2.1/tracks'), false);

    assert.equal(pickCoverTargetSize(48, 1, false), '/100x100');
    assert.equal(pickCoverTargetSize(48, 2, false), '/100x100');
    assert.equal(pickCoverTargetSize(80, 2, false), '/200x200');
    assert.equal(
        rewriteCoverUrl('https://avatars.yandex.net/get-music-content/123/abc/1000x1000', '/200x200'),
        'https://avatars.yandex.net/get-music-content/123/abc/200x200',
    );
    assert.equal(
        rewriteCoverUrl('https://avatars.yandex.net/get-music-content/123/abc/100x100', '/200x200'),
        'https://avatars.yandex.net/get-music-content/123/abc/100x100',
    );
});

test('resolveCoverTargetSize avoids layout reads on setAttribute hot path', () => {
    assert.equal(
        resolveCoverTargetSize({ inHighResAncestor: true, inListAncestor: true, attrWidth: 48, dpr: 2 }),
        null,
    );
    assert.equal(
        resolveCoverTargetSize({ inListAncestor: true, dpr: 1 }),
        '/100x100',
    );
    assert.equal(
        resolveCoverTargetSize({ inListAncestor: true, inCardAncestor: true, dpr: 1 }),
        '/200x200',
    );
    assert.equal(
        resolveCoverTargetSize({ attrWidth: 80, inListAncestor: false, dpr: 2 }),
        '/200x200',
    );
    assert.equal(
        resolveCoverTargetSize({ attrWidth: 400, inListAncestor: false, dpr: 1 }),
        null,
    );
    assert.equal(
        resolveCoverTargetSize({ attrWidth: 0, inListAncestor: false, dpr: 1 }),
        null,
    );
    assert.equal(
        resolveCoverTargetSize({ attrWidth: 0, clientWidth: 64, inListAncestor: false, dpr: 1 }),
        '/100x100',
    );
});

test('createRafController pauses when limit=-1 and flushes on resume', () => {
    let limit = -1;
    let ran = 0;
    const nativeQueue = [];
    const ctrl = createRafController({
        requestNative: cb => {
            nativeQueue.push(cb);
            return nativeQueue.length;
        },
        cancelNative: () => {},
        setTimer: () => 1,
        clearTimer: () => {},
        now: () => 100,
        isHidden: () => true,
        getTargetFpsLimit: () => limit,
    });

    ctrl.request(() => {
        ran++;
    });
    assert.equal(ctrl.getQueuedCount(), 1);
    assert.equal(ran, 0);

    limit = 0;
    ctrl.syncState();
    assert.equal(nativeQueue.length, 1);
    nativeQueue[0](200);
    assert.equal(ran, 1);
    assert.equal(ctrl.getQueuedCount(), 0);
});

test('shouldHideVibe handles smart, pause_bg, disable, and keep modes', () => {
    const balanced = computeEffective(DEFAULTS);
    assert.equal(shouldHideVibe(balanced, 'active'), false);
    assert.equal(shouldHideVibe(balanced, 'unfocused'), false);
    assert.equal(shouldHideVibe(balanced, 'hidden'), true);

    const ultra = computeEffective(normalizeSettings({ preset: 'ultra' }));
    assert.equal(shouldHideVibe(ultra, 'active'), true);

    const keep = computeEffective(normalizeSettings({ preset: 'custom', vibeCanvasMode: 'keep' }));
    assert.equal(shouldHideVibe(keep, 'hidden'), false);
});

test('settings schema stays 1:1 synchronized across core DEFAULTS, pulsesync.settings.json, and handleEvents.json', () => {
    const defaultKeys = Object.keys(DEFAULTS).sort();
    const settingsJson = JSON.parse(fs.readFileSync(new URL('../addon/pulsesync.settings.json', import.meta.url), 'utf8'));
    const handleEvents = JSON.parse(fs.readFileSync(new URL('../addon/handleEvents.json', import.meta.url), 'utf8'));

    const settingsKeys = Object.keys(settingsJson).sort();
    const uiKeys = handleEvents.sections.flatMap(s => s.items.map(i => i.id)).sort();

    assert.deepEqual(settingsKeys, defaultKeys);
    assert.deepEqual(uiKeys, defaultKeys);
});
