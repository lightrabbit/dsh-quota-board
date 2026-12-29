/**
 * 设置表单纯规格、供应商友好默认值（900s / 60s / 60s）行为守卫与打包契约。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ActivityThrottle, DEFAULT_ACTIVITY_THROTTLE_MS, DEFAULT_ACTIVITY_DEBOUNCE_MS } from '../dist/core/activity-refresh.js';
import { DEFAULT_POLL_INTERVAL_SEC } from '../dist/core/throttle.js';
import { resolveConfig } from '../dist/config.js';
import {
    NUMBER_FIELD_LIMITS,
    QUOTA_SETTINGS_BUNDLE_KEY,
    QUOTA_SETTINGS_NAMESPACE,
    QUOTA_SETTINGS_ROW_KEY,
    createQuotaFieldSpecs,
    switchChecked,
} from '../dist-test/client/settings-spec.js';
import { createTranslator } from '../dist-test/client/messages.js';

async function flushMicro(times = 20) {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
}

test('settings specs: bounded whole-second fields, blank clears override, switch text strict', () => {
    const specs = createQuotaFieldSpecs();
    const byField = new Map(specs.map(s => [s.field, s]));
    assert.deepEqual([...byField.keys()].sort(), ['activityDebounceSec', 'activityRefresh', 'activityThrottleSec', 'enabled', 'pollIntervalSec']);

    const poll = byField.get('pollIntervalSec');
    assert.deepEqual(poll.parse(''), { kind: 'clear' }, 'blank draft clears user override back to default');
    assert.deepEqual(poll.parse(' 30 '), { kind: 'set', value: 30 });
    assert.deepEqual(poll.parse('900'), { kind: 'set', value: 900 });
    assert.deepEqual(poll.parse('3600'), { kind: 'set', value: 3600 });
    assert.equal(poll.parse('29'), undefined);
    assert.equal(poll.parse('3601'), undefined);
    assert.equal(poll.parse('15.5'), undefined, 'fractional seconds rejected');
    assert.equal(poll.parse('abc'), undefined);

    const throttle = byField.get('activityThrottleSec');
    assert.deepEqual(throttle.parse('1'), { kind: 'set', value: 1 });
    assert.equal(throttle.parse('0'), undefined);

    const debounce = byField.get('activityDebounceSec');
    assert.deepEqual(debounce.parse('0'), { kind: 'set', value: 0 }, 'zero quiet delay is allowed');
    assert.equal(debounce.parse('301'), undefined);

    const enabled = byField.get('enabled');
    assert.equal(enabled.format(true), 'true');
    assert.equal(enabled.format(false), 'false');
    assert.deepEqual(enabled.parse('false'), { kind: 'set', value: false });
    assert.deepEqual(enabled.parse('true'), { kind: 'set', value: true });
    assert.equal(enabled.parse('yes'), undefined);
    assert.equal(switchChecked('true'), true);
    assert.equal(switchChecked('false'), false);
});

test('supplier-friendly defaults: schema/resolve defaults are 900s poll, 60s throttle, 60s debounce', () => {
    assert.equal(DEFAULT_POLL_INTERVAL_SEC, 900);
    assert.equal(DEFAULT_ACTIVITY_THROTTLE_MS, 60_000);
    assert.equal(DEFAULT_ACTIVITY_DEBOUNCE_MS, 60_000);
    assert.deepEqual(resolveConfig(), {
        enabled: true,
        pollIntervalSec: 900,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
    assert.deepEqual(NUMBER_FIELD_LIMITS.map(l => l.defaultSec), [900, 60, 60]);
    assert.equal(QUOTA_SETTINGS_NAMESPACE, 'quota-board');
    assert.equal(QUOTA_SETTINGS_BUNDLE_KEY, 'dsh-quota-board');
    assert.equal(QUOTA_SETTINGS_ROW_KEY, 'dsh-quota-board#quota-board');
});

test('ActivityThrottle fallback defaults actually enforce 60s throttle and 60s debounce when callbacks return NaN', async (t) => {
    let nowMs = 100_000;
    const runs = [];
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const throttle = new ActivityThrottle({
        enabled: () => true,
        resolveKey: id => id,
        throttleMs: () => Number.NaN,
        debounceMs: () => Number.NaN,
        now: () => nowMs,
        run: (key) => { runs.push({ key, at: nowMs - 100_000 }); },
    });
    t.after(() => throttle.dispose());
    const advance = async (ms) => {
        nowMs += ms;
        t.mock.timers.tick(ms);
        await flushMicro();
    };

    throttle.poke('p');
    await flushMicro();
    assert.deepEqual(runs.map(r => r.at), [0], 'leading immediate run at t=0');

    // 25s 静默（超过旧 10s 默认，不足新 60s 默认）绝不应触发防抖收尾，证明默认防抖不是 10s。
    await advance(25_000);
    assert.equal(runs.length, 1, '25s quiet must not fire trailing when default debounce is 60s');
    await advance(34_999);
    assert.equal(runs.length, 1, '59.999s quiet still below 60s debounce');
    await advance(1);
    assert.equal(runs.length, 2, '60s quiet fires trailing debounce');
    assert.equal(runs[1].at, 60_000);
});

test('client bundle declares primitives external require and both settings slots', () => {
    const client = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.ok(
        client.includes('require("@deepseek-ai/dsh-client-ui-primitives/client")') || client.includes('require(\'@deepseek-ai/dsh-client-ui-primitives/client\')'),
        'client bundle must require primitives from host module table, not bundle it',
    );
    assert.ok(pkg.dsh.client.external.includes('@deepseek-ai/dsh-client-ui-primitives/client'), 'manifest declares dsh.client.external');
    assert.equal(pkg.devDependencies['@deepseek-ai/dsh-client-ui-primitives'], '0.3.0-rc.4');
    assert.ok(client.includes('plugins.bundle.config'), 'registers plugins.bundle.config bundle settings slot');
    assert.ok(client.includes('plugins.row.config'), 'registers plugins.row.config row settings slot');
    assert.equal(client.includes('plugins.item'), false, 'must not register plugins.item: that slot belongs to official built-in settings pages');
    assert.ok(client.includes('dsh-quota-board'), 'bundle config key matches package name');
    assert.ok(client.includes('dsh-quota-board#quota-board'), 'row config key matches bundle#rowId');
    assert.ok(client.includes('settings.pollIntervalSec.label'), 'ships settings labels');

    const settingsJs = readFileSync(new URL('../dist-test/client/QuotaSettings.js', import.meta.url), 'utf8');
    assert.match(settingsJs, /name: 'plugins\.bundle\.config'/, 'bundle config registers on the package own page slot');
    assert.match(settingsJs, /key: QUOTA_SETTINGS_BUNDLE_KEY/, 'bundle config is keyed by the package name');
    assert.match(settingsJs, /name: 'plugins\.row\.config'/, 'row config registers on the row detail slot');
    assert.match(settingsJs, /key: QUOTA_SETTINGS_ROW_KEY/, 'row config is keyed by bundle#rowId');
    assert.equal(settingsJs.includes('plugins.item'), false, 'settings module never touches the official built-in item slot');
});

test('settings locale strings resolve ranges and defaults in zh and en', () => {
    for (const locale of ['zh', 'en']) {
        const t = createTranslator(locale);
        const invalid = t('settings.invalidRange', { min: 30, max: 3600 });
        assert.ok(invalid.includes('30') && invalid.includes('3600'), `invalid range interpolates min/max in ${locale}`);
        const hint = t('settings.pollIntervalSec.hint', { min: 30, max: 3600, default: 900 });
        assert.ok(hint.includes('900'), `poll hint interpolates default in ${locale}`);
        assert.ok(t('settings.save').length > 0);
        assert.notEqual(t('settings.title'), 'settings.title', `settings.title translated in ${locale}`);
        assert.notEqual(t('settings.showGithubLink'), 'settings.showGithubLink');
        assert.notEqual(t('settings.showGithubLinkHint'), 'settings.showGithubLinkHint');
        assert.ok(t('settings.showGithubLink').includes('GitHub'), `showGithubLink label names GitHub in ${locale}`);
    }
    assert.equal(createTranslator('zh')('settings.showGithubLink'), '显示标题 GitHub 图标');
    assert.equal(createTranslator('en')('settings.showGithubLink'), 'Show GitHub icon in title');
    assert.ok(createTranslator('zh')('settings.showGithubLinkHint').includes('无需保存'));
    assert.ok(createTranslator('en')('settings.showGithubLinkHint').includes('without Save'));
});

test('GitHub title icon switch is wired as an immediate local-preference switch above the staged SettingsForm', () => {
    const settingsJs = readFileSync(new URL('../dist-test/client/QuotaSettings.js', import.meta.url), 'utf8');
    assert.ok(settingsJs.includes('"data-pref": "show-github-link"'), 'switch row carries stable data-pref marker');
    assert.match(
        settingsJs,
        /_jsx\(Switch, \{ checked: show, onChange: \(next\) => \{ props\.setShowGithubLink\(next\); \}, label: label \}\)/,
        'Switch checked follows live show value and onChange delegates to setShowGithubLink (no Save needed)',
    );
    assert.match(settingsJs, /showGithubLink: pref/, 'hooks compartment exposes showGithubLink store for useShowGithubLink');
    assert.match(settingsJs, /setShowGithubLink: \(show\) => \{ pref\.setShow\(show\); \}/, 'inject exposes setShowGithubLink delegating to shared preference store');
    assert.match(
        settingsJs,
        /props\.useShowGithubLink !== undefined && props\.setShowGithubLink !== undefined \? \(_jsx\(GithubLinkPreferenceSwitch,/,
        'page renders the local preference switch when injected',
    );
    assert.ok(
        settingsJs.indexOf('_jsx(GithubLinkPreferenceSwitch, {') < settingsJs.lastIndexOf('_jsxs(SettingsForm,'),
        'local preference switch renders above SettingsForm so it is independent of form save/discard',
    );
});
