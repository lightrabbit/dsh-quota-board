/**
 * Host 信任栅栏（DESIGN §5）——12 个行为用例，外加当初让 dsh-usage 补丁
 * 成为必需的**防假绿**断言：
 *
 * 栅栏在这里以副本形式受测，用错服务键的副本会自洽且一直绿，
 * 而真实 Host 查找落空。因此随包 bundle 被**独立**断言：
 * 它必须以 `connection` 查找该服务，
 * 且**绝不**得包含 `client-connection`。
 *
 * 关键性质是否定的：栅栏绝不能打开路由。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
    isConnectionAccess,
    isLoopbackAddress,
    isLoopbackRequest,
    isRequestAllowed,
    lookupConnection,
} from '../dist/core/fence.js';

const SERVICE_KEY = 'connection';
const require = createRequire(import.meta.url);

/** 真实 Host：拒绝未认证请求，接受有效 cookie。 */
const hostService = {
    requestRejection(request) {
        const cookie = request.headers.cookie;
        if (typeof cookie === 'string' && cookie.includes('dsh_session=')) return undefined;
        return 401;
    },
};

/** 服务查找与 Host 保持一致的 ctx：键为 'connection'。 */
function ctxWithService(service) {
    return { get: name => (name === SERVICE_KEY ? service : undefined) };
}
function ctxWithoutService() {
    return { get: () => undefined };
}
/** 访问未注入服务的属性时会抛错的 ctx。 */
const hostileCtx = {
    get() { return undefined; },
    get connection() { throw new Error('cannot get property "connection" without inject'); },
};

const LAN = { socket: { remoteAddress: '192.0.2.10' }, headers: { host: '192.0.2.10:3080' } };
const LOOPBACK = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' } };

const cases = [
    {
        name: 'Host present + valid cookie + LAN address => ALLOW',
        ctx: ctxWithService(hostService),
        request: { socket: { remoteAddress: '192.0.2.10' }, headers: { host: '192.0.2.10:3080', cookie: 'dsh_session=abc' } },
        expect: true,
    },
    {
        name: 'Host present + NO cookie + LAN address => REFUSE (not an open door)',
        ctx: ctxWithService(hostService),
        request: LAN,
        expect: false,
    },
    {
        name: 'Host present + Host says 403 (DNS-rebinding fence) => REFUSE',
        ctx: ctxWithService({ requestRejection: () => 403 }),
        request: { socket: { remoteAddress: '192.0.2.10' }, headers: { host: 'evil.example.com' } },
        expect: false,
    },
    {
        name: 'Host present + loopback + NO cookie => REFUSE (the Host decision wins over loopback)',
        ctx: ctxWithService(hostService),
        request: LOOPBACK,
        expect: false,
    },
    {
        name: 'Host ABSENT + loopback => ALLOW (the original local path is preserved)',
        ctx: ctxWithoutService(),
        request: LOOPBACK,
        expect: true,
    },
    {
        name: 'Host ABSENT + LAN => REFUSE (the fence never opens the routes wide)',
        ctx: ctxWithoutService(),
        request: LAN,
        expect: false,
    },
    {
        name: 'Host lookup throws => REFUSE, no exception escapes',
        ctx: hostileCtx,
        request: LAN,
        expect: false,
    },
    {
        name: 'lookup under the PLUGIN name "client-connection" finds nothing => REFUSE',
        ctx: { get: name => (name === 'client-connection' ? hostService : undefined) },
        request: { socket: { remoteAddress: '192.0.2.10' }, headers: { host: '192.0.2.10:3080', cookie: 'dsh_session=abc' } },
        expect: false,
    },
    {
        name: 'Host present + throwing requestRejection => REFUSE',
        ctx: ctxWithService({ requestRejection: () => { throw new Error('boom'); } }),
        request: { socket: { remoteAddress: '192.0.2.10' }, headers: { host: '192.0.2.10:3080', cookie: 'dsh_session=abc' } },
        expect: false,
    },
    {
        name: 'Host ABSENT + loopback socket but non-loopback Host header => REFUSE',
        ctx: ctxWithoutService(),
        request: { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'evil.example.com' } },
        expect: false,
    },
    {
        name: 'Host ABSENT + loopback but cross-site fetch => REFUSE',
        ctx: ctxWithoutService(),
        request: { socket: { remoteAddress: '127.0.0.1' }, headers: { 'host': '127.0.0.1:3080', 'sec-fetch-site': 'cross-site' } },
        expect: false,
    },
    {
        name: 'Host ABSENT + IPv4-mapped loopback + localhost Host => ALLOW',
        ctx: ctxWithoutService(),
        request: { socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { host: 'localhost:3080' } },
        expect: true,
    },
];

for (const testCase of cases) {
    test(`fence: ${testCase.name}`, () => {
        let actual;
        let threw = false;
        try {
            actual = isRequestAllowed(testCase.ctx, testCase.request);
        }
        catch (error) {
            threw = true;
            actual = `threw: ${error.message}`;
        }
        assert.equal(threw, false);
        assert.equal(actual, testCase.expect);
    });
}

test('fence: service duck-typing requires requestRejection', () => {
    assert.equal(isConnectionAccess({ requestRejection: () => undefined }), true);
    assert.equal(isConnectionAccess({ requestRejection: 401 }), false);
    assert.equal(isConnectionAccess(undefined), false);
    assert.equal(lookupConnection({ get: () => ({ requestRejection: () => undefined }) }) !== undefined, true);
    assert.equal(lookupConnection(ctxWithoutService()), undefined);
});

test('fence: the property fallback is used only when the get() lookup misses', () => {
    const service = { requestRejection: () => undefined };
    assert.equal(lookupConnection({ get: () => undefined, connection: service }) !== undefined, true);
    // 属性读取抛出的异常必须被解读为「不存在」，而不能逃逸。
    assert.equal(lookupConnection(hostileCtx), undefined);
});

test('fence: loopback address parsing covers 127/8, ::1 and mapped forms only', () => {
    assert.equal(isLoopbackAddress('127.0.0.1'), true);
    assert.equal(isLoopbackAddress('127.9.9.9'), true);
    assert.equal(isLoopbackAddress('::1'), true);
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackAddress('192.0.2.10'), false);
    assert.equal(isLoopbackAddress('128.0.0.1'), false);
    assert.equal(isLoopbackAddress(undefined), false);
});

test('fence: a request with no Host header is not loopback-admissible', () => {
    assert.equal(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }), false);
});

// ── 针对随包 bundle 的独立断言 ──────────────────────────────────────────────
// 这些断言不经过副本：它们直接读构建产物，所以发生漂移的副本
// （或用错了键的构建）没法保持常绿。
/** 拼接所有 dist Host 模块（栅栏就在其中之一）。 */
function distHostSource() {
    const files = [
        'index.js',
        'core/fence.js',
        'host/routes.js',
        'host/credentials.js',
        'host/codex-rpc.js',
        'host/qwenwork-seam.js',
        'host/quota-service.js',
    ];
    return files.map(file => readFileSync(new URL(`../dist/${file}`, import.meta.url), 'utf8')).join('\n');
}

test('bundle: the fence looks the Host service up as "connection"', () => {
    assert.match(distHostSource(), /get\(['"]connection['"],\s*false\)/, 'dist must call ctx.get("connection", false)');
});

test('bundle: nothing in dist mentions "client-connection" (plugin name ≠ service key)', () => {
    assert.equal(distHostSource().includes('client-connection'), false);
});

test('bundle: the fence module defers to requestRejection (Host decision, not a second guess)', () => {
    const fencePath = require.resolve('../dist/core/fence.js');
    const source = readFileSync(fencePath, 'utf8');
    assert.match(source, /requestRejection/);
    // 兜底必须仍然存在，路由才不会成了敞开的大门。
    assert.match(source, /isLoopbackRequest/);
});
