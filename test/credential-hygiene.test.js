/**
 * 快照边界的凭据卫生——结构性守护，不是简单的文本 grep。
 *
 * DESIGN §4 禁止在任何输出中出现凭据值，§9 第 6 条要求零泄漏。
 * 实现里从头到尾只把凭据的*种类*带出去，但「代码看起来是对的」
 * 并不是测试能够直接守护的性质：供应商行（或额度窗口）未来
 * 新增的字段可能把秘密持久化到磁盘，届时所有功能测试依然
 * 全绿，而 `snapshot.json` 里却已经记下了真正的密钥。
 *
 * 所以本文件在性质唯一可被观察的地方做断言——持久化到磁盘的
 * 文档，以及经路由与工具输出的投影——覆盖服务具备的**每一条**
 * 探测路径（适配器路由、环境变量回退路由、Codex RPC 路由），
 * 并且在正反两个方向上都进行检查：
 *
 * - 供应商行的任何字符串、快照文件、工具输出里，都不得包含
 *   已解析出的秘密值；
 * - 任何字段名都不许长得像秘密的载体；
 * - 凭据种类字段必须存在，防止靠删掉被检查的字段本身来让测试
 *   通过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaService } from '../dist/host/quota-service.js';
import { buildToolValue, renderToolText } from '../dist/core/format.js';

/** 每个凭据替身都会解析出的秘密值；绝不能出现在任何输出里。 */
const SECRET = 'sk-quota-board-hygiene-7f3c1d9e5a2b4c68';
/** Codex 账户 id 的第二个标记（同样不是应持久化的事实）。 */
const ACCOUNT_ID = 'acct-quota-hygiene-0f1e2d3c';
/** 会暴露秘密载体的字段名。 */
const SECRET_SHAPED_NAME = /(?:^|_)(?:api_?key|apikey|token|secret|cookie|credential_?value|value)$/i;

function collectStrings(value, out = []) {
    if (typeof value === 'string') {
        out.push(value);
        return out;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectStrings(item, out);
        return out;
    }
    if (value !== null && typeof value === 'object') {
        for (const item of Object.values(value)) collectStrings(item, out);
        return out;
    }
    return out;
}

function collectFieldNames(value, out = []) {
    if (Array.isArray(value)) {
        for (const item of value) collectFieldNames(item, out);
        return out;
    }
    if (value !== null && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            out.push(key);
            collectFieldNames(item, out);
        }
        return out;
    }
    return out;
}

/** 断言一行数据不含任何秘密值，也没有长得像秘密载体的字段名。 */
function assertRowIsClean(row, label) {
    for (const text of collectStrings(row)) {
        assert.equal(text.includes(SECRET), false, `${label}: the credential value leaked into a field: ${text}`);
        assert.equal(text.includes(ACCOUNT_ID), false, `${label}: the account id leaked into a field: ${text}`);
    }
    for (const name of collectFieldNames(row)) {
        assert.equal(SECRET_SHAPED_NAME.test(name), false, `${label}: suspicious field name ${name}`);
        assert.equal(/^(?:credentialValue|access|accountId)$/i.test(name), false, `${label}: secret-shaped field name ${name}`);
    }
}

/** 凭据替身：所有供应商都解析出同一个秘密值。 */
function credentialsDouble() {
    return {
        async readRecord(key) {
            const id = typeof key === 'string' ? key : JSON.stringify(key);
            if (id.includes('codex-subscription')) {
                return {
                    kind: 'grant',
                    payload: { accounts: [{ id: 'a1', credential: { type: 'oauth', access: SECRET, accountId: ACCOUNT_ID } }] },
                };
            }
            if (id.includes('kimi-coding')) return { kind: 'api-key', key: SECRET };
            // deepseek 留给它的环境变量回退路径处理。
            return undefined;
        },
        async resolve(_ref) {
            return { value: SECRET };
        },
    };
}

const KIMI_URL = 'https://api.kimi.com/coding/v1/usages';
const DEEPSEEK_URL = 'https://api.deepseek.com/user/balance';
/** HTTP 层替身：每个供应商端点都返回结构合法的模拟响应。 */
function fetchDouble() {
    return async (url) => {
        const target = String(url);
        if (target === KIMI_URL) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    limits: [{ detail: { name: '5h', used: 1, remaining: 9, limit: 10, resetTime: '2026-12-01T00:00:00Z' }, window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' } }],
                }),
            };
        }
        if (target === DEEPSEEK_URL) {
            return { ok: true, status: 200, json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] }) };
        }
        return { ok: false, status: 404, json: async () => undefined };
    };
}

/** Host 连接替身：应答 Codex 额度 RPC。 */
function connectionDouble() {
    return {
        createSharedFetchHandler() {
            return {
                async fetch() {
                    return Response.json({
                        type: 'server-response',
                        rpcId: 'probe',
                        result: {
                            ok: true,
                            value: { rateLimits: [{ id: 'codex', name: 'Codex', windows: [{ usedPercent: 8, windowSeconds: 604800, resetsAt: 1796440875 }] }], planType: 'pro' },
                        },
                    });
                },
            };
        },
        createPeer() {
            return { async dispose() {} };
        },
    };
}

/** 上下文替身：LLM 路由，加上凭据/连接替身。 */
function ctxWith(routes) {
    return {
        get(name) {
            if (name === 'llm') {
                return {
                    listProviders: () => routes.map(id => ({ id, name: id })),
                    listConfigurableProviders: () => [],
                };
            }
            if (name === 'credentials') return credentialsDouble();
            if (name === 'connection') return connectionDouble();
            if (name === 'settings') {
                return {
                    get(ns) {
                        // DeepSeek 计费族的环境变量引用。
                        if (ns === 'llm-deepseek') return { apiKeyEnv: 'DEEPSEEK_API_KEY' };
                        return undefined;
                    },
                };
            }
            return undefined;
        },
    };
}

const ALL_ROUTES = ['kimi-coding', 'deepseek-official', 'openai-codex'];

test('hygiene: no probe path persists a credential value (row, file and tool output)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-hygiene-'));
    try {
        const service = new QuotaService(ctxWith(ALL_ROUTES), { snapshotDir: dir, manual: true, fetchImpl: fetchDouble() });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers.length, 3, 'one row per adapter/Codex family');

        // 1) 每一行都是干净的，且每一行仍然上报自己的凭据种类。
        const kinds = new Map();
        for (const row of snapshot.providers) {
            assertRowIsClean(row, row.providerId);
            assert.equal(row.status, 'ok', `${row.providerId} should have been probed successfully`);
            assert.ok(row.credentialKind !== undefined && row.credentialKind !== 'none', `${row.providerId} must report a credential kind`);
            kinds.set(row.providerId, row.credentialKind);
        }
        assert.equal(kinds.get('kimi-coding'), 'api-key', 'an api-key record reports its kind');
        assert.equal(kinds.get('deepseek-official'), 'env', 'an env fallback reports its kind');
        assert.equal(kinds.get('openai-codex'), 'oauth', 'the Codex row reports its kind');

        // 2) 持久化文档——落盘可见、长期留存的事实——也是干净的。
        const text = await readFile(service.snapshotPath, 'utf8');
        assert.equal(text.includes(SECRET), false, 'the snapshot file must not carry the credential value');
        assert.equal(text.includes(ACCOUNT_ID), false, 'the snapshot file must not carry the account id');
        assert.equal(text.includes('sk-'), false, 'no key-shaped prefix may reach the snapshot file');
        assert.equal(text.includes('credentialKind'), true, 'the KIND is deliberately persisted');

        // 3) 由同一份快照派生的 agent 工具投影也是干净的。
        const value = buildToolValue(snapshot);
        assertRowIsClean(value, 'tool value');
        assert.equal(JSON.stringify(value).includes(SECRET), false);
        assert.equal(renderToolText(value).includes(SECRET), false);
        assert.equal(renderToolText(value).includes(ACCOUNT_ID), false);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('hygiene: a failing probe keeps numbers but never a credential in the error line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-hygiene-error-'));
    try {
        const failingFetch = async (url) => {
            const body = await fetchDouble()(url);
            if (String(url) === KIMI_URL) return body;
            // 供应商把调用方的 header 原样回显在错误体里，是现实中很
            // 可能的泄漏路径；服务必须对其脱敏。
            return { ok: false, status: 401, json: async () => ({ message: `bad credential: ${SECRET}` }) };
        };
        const service = new QuotaService(ctxWith(['kimi-coding']), { snapshotDir: dir, manual: true, fetchImpl: failingFetch });
        const snapshot = await service.refresh(true);
        const text = await readFile(service.snapshotPath, 'utf8');
        assert.equal(text.includes(SECRET), false, 'an error body echo is sanitized before persisting');
        const row = snapshot.providers[0];
        assert.equal(row.status, 'ok');
        assertRowIsClean(row, 'row');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('hygiene: an error row (no stale numbers) carries neither the credential value nor secret-shaped fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-hygiene-failed-row-'));
    try {
        const service = new QuotaService(ctxWith(['kimi-coding']), {
            snapshotDir: dir,
            manual: true,
            fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: `bad credential: ${SECRET}` }) }),
        });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'error');
        assert.ok(row.error.includes('[redacted]'));
        assertRowIsClean(row, 'failed row');
        assert.equal(JSON.stringify(snapshot).includes(SECRET), false);
        assert.equal((await readFile(service.snapshotPath, 'utf8')).includes(SECRET), false);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
