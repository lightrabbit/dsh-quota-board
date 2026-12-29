/**
 * 面板偏好设置（显示模式 + 重置时间模式 + 折叠供应商分栏）：
 * 所有持久化 UI 偏好共用同一套宽容的存储读写契约。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    COLLAPSE_STORAGE_KEY,
    DEFAULT_DISPLAY_MODE,
    DEFAULT_RESET_TIME_MODE,
    DEFAULT_SHOW_GITHUB_LINK,
    DISPLAY_MODE_STORAGE_KEY,
    RESET_TIME_MODE_STORAGE_KEY,
    SHOW_GITHUB_LINK_STORAGE_KEY,
    createShowGithubLinkPreference,
    flipAxis,
    flipResetTimeMode,
    flipScale,
    parseCollapsed,
    parseDisplayMode,
    parseResetTimeMode,
    parseShowGithubLink,
    readStoredCollapse,
    readStoredDisplayMode,
    readStoredResetTimeMode,
    readStoredShowGithubLink,
    writeStoredCollapse,
    writeStoredDisplayMode,
    writeStoredResetTimeMode,
    writeStoredShowGithubLink,
} from '../dist-test/client/panel-prefs.js';

/** 一个内存中的 storage 替身。 */
function memoryStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
    return {
        map,
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: (key) => { map.delete(key); },
    };
}

test('prefs: all storage keys carry a version suffix', () => {
    assert.equal(DISPLAY_MODE_STORAGE_KEY, 'dsh-quota-board.display-mode.v1');
    assert.equal(COLLAPSE_STORAGE_KEY, 'dsh-quota-board.collapse.v1');
    assert.equal(RESET_TIME_MODE_STORAGE_KEY, 'dsh-quota-board.reset-time-mode.v1');
    assert.equal(SHOW_GITHUB_LINK_STORAGE_KEY, 'dsh-quota-board.show-github-link.v1');
});

test('display mode: a reading is an axis × scale pair; the default is used/full', () => {
    assert.deepEqual(parseDisplayMode({ axis: 'used', scale: 'full' }), { axis: 'used', scale: 'full' });
    assert.deepEqual(parseDisplayMode({ axis: 'left', scale: 'pace' }), { axis: 'left', scale: 'pace' });
    for (const junk of [
        'USED',
        'remaining',
        1,
        null,
        undefined,
        {},
        { axis: 'used' }, // 只有半个读数（缺 scale）
        { scale: 'full' }, // 只有半个读数（缺 axis）
        { axis: 'USED', scale: 'full' }, // 大小写不符
        { axis: 'used', scale: 'PACE' },
        { axis: 'pace', scale: 'full' }, // `axis` 与 `scale` 值写反
    ]) {
        assert.equal(parseDisplayMode(junk), undefined, `${JSON.stringify(junk)} is not a reading`);
    }
    assert.deepEqual(DEFAULT_DISPLAY_MODE, { axis: 'used', scale: 'full' });
    assert.deepEqual(readStoredDisplayMode(undefined), { axis: 'used', scale: 'full' }, 'no storage ⇒ the default');
});

test('display mode: single-value modes from earlier versions map onto a pair', () => {
    // 旧的单值模式各自对应一个轴与口径组合；升级时必须保留用户
    // 上次选择的读数口径，而不是重置回默认值。
    assert.deepEqual(parseDisplayMode('used'), { axis: 'used', scale: 'full' });
    assert.deepEqual(parseDisplayMode('left'), { axis: 'left', scale: 'full' });
    assert.deepEqual(parseDisplayMode('pace'), { axis: 'left', scale: 'pace' });
    assert.deepEqual(parseDisplayMode('full'), { axis: 'left', scale: 'full' });
    // 通过 storage 读取时也遵循同样的映射。
    const storage = memoryStorage({ [DISPLAY_MODE_STORAGE_KEY]: '"pace"' });
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'left', scale: 'pace' });
});

test('display mode: the two switches are independent flips', () => {
    // 这是整个 2×2 组合成立的核心性质：在四种状态中的任意一种下，
    // 翻转其中一个开关都绝不能干扰另一个开关。
    for (const axis of ['used', 'left']) {
        for (const scale of ['full', 'pace']) {
            const reading = { axis, scale };
            assert.deepEqual(flipAxis(reading), { axis: axis === 'used' ? 'left' : 'used', scale }, 'scale preserved');
            assert.deepEqual(flipScale(reading), { axis, scale: scale === 'full' ? 'pace' : 'full' }, 'axis preserved');
            // 连续翻转两次应回到初始状态。
            assert.deepEqual(flipAxis(flipAxis(reading)), reading);
            assert.deepEqual(flipScale(flipScale(reading)), reading);
        }
    }
});

test('display mode: round trip, junk and a throwing storage face read as the default', () => {
    const storage = memoryStorage();
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'used', scale: 'full' });
    writeStoredDisplayMode(storage, { axis: 'left', scale: 'pace' });
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'left', scale: 'pace' });
    storage.setItem(DISPLAY_MODE_STORAGE_KEY, '{oops');
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'used', scale: 'full' });
    storage.setItem(DISPLAY_MODE_STORAGE_KEY, '"bogus"');
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'used', scale: 'full' });
    const hostile = {
        getItem() { throw new Error('blocked'); },
        setItem() { throw new Error('blocked'); },
        removeItem() { throw new Error('blocked'); },
    };
    assert.deepEqual(readStoredDisplayMode(hostile), { axis: 'used', scale: 'full' });
    assert.doesNotThrow(() => writeStoredDisplayMode(hostile, { axis: 'left', scale: 'full' }));
    assert.doesNotThrow(() => writeStoredDisplayMode(undefined, { axis: 'left', scale: 'full' }));
});

test('collapse: only non-empty strings survive, duplicates collapse', () => {
    assert.deepEqual(parseCollapsed(['a', '', 7, 'b', 'a']), ['a', 'b']);
    assert.deepEqual(parseCollapsed('nope'), []);
    assert.deepEqual(parseCollapsed(undefined), []);
});

test('collapse: round trip, junk ignored, storage failures swallowed', () => {
    const storage = memoryStorage();
    assert.deepEqual(readStoredCollapse(storage), []);
    writeStoredCollapse(storage, ['provider-b', 'provider-a', 'provider-a']);
    assert.deepEqual(readStoredCollapse(storage), ['provider-a', 'provider-b'], 'stored sorted for a stable diff');
    storage.setItem(COLLAPSE_STORAGE_KEY, '{oops');
    assert.deepEqual(readStoredCollapse(storage), []);
    const hostile = {
        getItem() { throw new Error('blocked'); },
        setItem() { throw new Error('blocked'); },
        removeItem() { throw new Error('blocked'); },
    };
    assert.deepEqual(readStoredCollapse(hostile), []);
    assert.doesNotThrow(() => writeStoredCollapse(hostile, ['x']));
    assert.doesNotThrow(() => writeStoredCollapse(undefined, ['x']));
});

test('reset-time mode: strict parse and absolute default', () => {
    assert.equal(DEFAULT_RESET_TIME_MODE, 'absolute');
    assert.equal(parseResetTimeMode('absolute'), 'absolute');
    assert.equal(parseResetTimeMode('relative'), 'relative');
    for (const junk of [
        'Absolute',
        'RELATIVE',
        'countdown',
        'short',
        '',
        '1',
        1,
        0,
        true,
        false,
        null,
        undefined,
        [],
        ['relative'],
        { mode: 'relative' },
        { resetTimeMode: 'relative' },
        { toString: () => 'relative' },
    ]) {
        assert.equal(parseResetTimeMode(junk), undefined, `${String(JSON.stringify(junk))} must not parse`);
    }
    assert.equal(readStoredResetTimeMode(undefined), 'absolute');
});

test('reset-time mode: flip is symmetric and independent of reading/collapse keys', () => {
    assert.equal(flipResetTimeMode('absolute'), 'relative');
    assert.equal(flipResetTimeMode('relative'), 'absolute');
    assert.equal(flipResetTimeMode(flipResetTimeMode('absolute')), 'absolute');

    const storage = memoryStorage();
    writeStoredDisplayMode(storage, { axis: 'left', scale: 'pace' });
    writeStoredCollapse(storage, ['p1']);
    writeStoredResetTimeMode(storage, 'relative');
    assert.equal(storage.getItem(RESET_TIME_MODE_STORAGE_KEY), '"relative"');
    assert.equal(readStoredResetTimeMode(storage), 'relative');
    assert.deepEqual(readStoredDisplayMode(storage), { axis: 'left', scale: 'pace' });
    assert.deepEqual(readStoredCollapse(storage), ['p1']);
});

test('reset-time mode: round trip, junk fallback and throwing storage faces', () => {
    const storage = memoryStorage();
    assert.equal(readStoredResetTimeMode(storage), 'absolute');
    writeStoredResetTimeMode(storage, 'relative');
    assert.equal(readStoredResetTimeMode(storage), 'relative');
    writeStoredResetTimeMode(storage, 'absolute');
    assert.equal(readStoredResetTimeMode(storage), 'absolute');

    for (const raw of ['{oops', '', '""', '"bogus"', '"Absolute"', '123', 'null', 'true', '[]', '{}', '{"mode":"relative"}']) {
        storage.setItem(RESET_TIME_MODE_STORAGE_KEY, raw);
        assert.equal(readStoredResetTimeMode(storage), 'absolute', `raw=${raw} must fall back to absolute`);
    }

    const throwingGet = {
        getItem() { throw new Error('denied'); },
        setItem() {},
        removeItem() {},
    };
    assert.equal(readStoredResetTimeMode(throwingGet), 'absolute');

    const throwingSet = memoryStorage();
    const hostile = {
        getItem: throwingSet.getItem,
        setItem() { throw new Error('quota exceeded'); },
        removeItem() {},
    };
    assert.doesNotThrow(() => writeStoredResetTimeMode(hostile, 'relative'));
    assert.doesNotThrow(() => writeStoredResetTimeMode(undefined, 'relative'));
});

test('GitHub title icon preference: strict boolean parse, lenient storage read, default shown', () => {
    assert.equal(DEFAULT_SHOW_GITHUB_LINK, true);
    assert.equal(parseShowGithubLink(true), true);
    assert.equal(parseShowGithubLink(false), false);
    for (const junk of ['false', 'true', 0, 1, null, undefined, {}, [], 'yes']) {
        assert.equal(parseShowGithubLink(junk), undefined, `non-boolean ${String(junk)} rejected`);
    }

    const storage = memoryStorage();
    assert.equal(readStoredShowGithubLink(storage), true, 'unset defaults to shown');
    assert.equal(readStoredShowGithubLink(undefined), true);

    writeStoredShowGithubLink(storage, false);
    assert.equal(storage.getItem(SHOW_GITHUB_LINK_STORAGE_KEY), 'false');
    assert.equal(readStoredShowGithubLink(storage), false);
    writeStoredShowGithubLink(storage, true);
    assert.equal(readStoredShowGithubLink(storage), true);

    for (const raw of ['{oops', '', '""', '0', '1', 'null', '"false"', '[]', '{}', '[false]']) {
        storage.setItem(SHOW_GITHUB_LINK_STORAGE_KEY, raw);
        assert.equal(readStoredShowGithubLink(storage), true, `corrupt/non-boolean raw=${raw} falls back to shown`);
    }

    const throwingGet = {
        getItem() { throw new Error('denied'); },
        setItem() {},
        removeItem() {},
    };
    assert.equal(readStoredShowGithubLink(throwingGet), true);
    const hostile = {
        getItem: () => null,
        setItem() { throw new Error('quota exceeded'); },
        removeItem() {},
    };
    assert.doesNotThrow(() => writeStoredShowGithubLink(hostile, false));
    assert.doesNotThrow(() => writeStoredShowGithubLink(undefined, false));
});

test('GitHub title icon preference store: shared live updates, persistence, dedupe, unsubscribe and refresh', () => {
    const storage = memoryStorage({ [SHOW_GITHUB_LINK_STORAGE_KEY]: 'false' });
    const pref = createShowGithubLinkPreference(storage);
    assert.equal(pref.getSnapshot(), false, 'initial value comes from stored preference');

    let firstCount = 0;
    let secondCount = 0;
    const offFirst = pref.subscribe(() => { firstCount += 1; });
    pref.subscribe(() => { secondCount += 1; });

    pref.setShow(false);
    assert.equal(firstCount, 0, 'setting the same value does not re-notify');
    assert.equal(secondCount, 0);

    pref.setShow(true);
    assert.equal(pref.getSnapshot(), true);
    assert.equal(firstCount, 1);
    assert.equal(secondCount, 1);
    assert.equal(storage.getItem(SHOW_GITHUB_LINK_STORAGE_KEY), 'true', 'setShow persists to localStorage');
    assert.equal(createShowGithubLinkPreference(storage).getSnapshot(), true, 'a fresh consumer on same storage sees persisted value');

    offFirst();
    pref.setShow(false);
    assert.equal(pref.getSnapshot(), false);
    assert.equal(firstCount, 1, 'unsubscribed listener is not called');
    assert.equal(secondCount, 2);

    // 模拟另一个标签页直接改写 localStorage：refresh 后本标签页同步。
    storage.setItem(SHOW_GITHUB_LINK_STORAGE_KEY, 'true');
    assert.equal(pref.getSnapshot(), false, 'external write does not change snapshot until refresh');
    pref.refresh();
    assert.equal(pref.getSnapshot(), true);
    assert.equal(secondCount, 3, 'refresh notifies when external value differs');
    pref.refresh();
    assert.equal(secondCount, 3, 'refresh on unchanged storage stays silent');

    // 无存储环境（隐私模式）仍在内存中正常切换。
    const memoryOnly = createShowGithubLinkPreference(undefined);
    assert.equal(memoryOnly.getSnapshot(), true);
    memoryOnly.setShow(false);
    assert.equal(memoryOnly.getSnapshot(), false);
});
