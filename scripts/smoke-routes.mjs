#!/usr/bin/env node
/**
 * 对真实构建产物的本地冒烟：把构建好的路由处理器挂到真实的 `node:http`
 * 服务器上，通过真实 socket 调用，配合合成的 Host 服务（LLM 路由列表、
 * 凭据 fixture 与 Host 连接栅栏）。不使用真实凭据、不使用 profile，
 * 网络出口仅限 127.0.0.1。
 *
 * 向 stdout 打印运行记录。
 *
 *   node scripts/smoke-routes.mjs
 */
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { QuotaService } = await import('../dist/host/quota-service.js');
const { makeOverviewRoute, makeRefreshRoute, OVERVIEW_PATH, REFRESH_PATH } = await import('../dist/host/routes.js');

const lines = [];
const log = (text) => {
    lines.push(text);
    console.log(text);
};

function syntheticCtx({ connection }) {
    const services = {
        llm: {
            listProviders: () => [
                { id: 'deepseek-official', name: 'DeepSeek' },
                { id: 'kimi-coding', name: 'Kimi For Coding' },
                { id: 'anthropic', name: 'Anthropic' },
            ],
            listConfigurableProviders: () => [],
        },
        credentials: {
            async readRecord(key) {
                if (key === 'llm-pi-ai/deepseek-official') return { kind: 'api-key', key: 'smoke-fixture' };
                return undefined;
            },
            async resolve() { return undefined; },
        },
        ...(connection === undefined ? {} : { connection }),
    };
    return { get: name => services[name] };
}

const responses = {
    'https://api.deepseek.com/user/balance': { status: 200, body: { balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] } },
    'https://api.kimi.com/coding/v1/usages': {
        status: 200,
        body: {
            limits: [{ detail: { name: 'Five hours', used: 7, remaining: 93, limit: 100, resetTime: 1796440875000 }, window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' } }],
            usage: { used: 32, remaining: 68, limit: 100, resetTime: 1798500000000 },
            user: { membership: { level: 'pro' } },
        },
    },
    // kimi 的 key 故意缺席，使该行成为无凭据行。
};

const fakeFetch = async (url) => {
    const entry = responses[url] ?? { status: 404, body: undefined };
    return { ok: entry.status === 200, status: entry.status, json: async () => entry.body };
};

async function serve(ctx, service, run) {
    const server = createServer((req, res) => {
        const path = (req.url ?? '/').split('?')[0];
        const handler = path === OVERVIEW_PATH ? makeOverviewRoute(ctx, service) : path === REFRESH_PATH ? makeRefreshRoute(ctx, service) : undefined;
        if (handler === undefined) {
            res.writeHead(404);
            res.end();
            return;
        }
        void handler.handler(req, res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${String(server.address().port)}`;
    try { await run(base); }
    finally { await new Promise(resolve => server.close(resolve)); }
}

const dir = await mkdtemp(join(tmpdir(), 'quota-board-smoke-'));
try {
    const openCtx = syntheticCtx({});
    const service = new QuotaService(openCtx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch });
    await service.refresh(true);
    log(`# smoke: 真实 dist 路由处理器跑在本地回环 HTTP 服务器上（快照目录 ${dir}）`);
    log('');

    // 1) Host 缺席（dev/桌面装配）：loopback 回退放行。
    await serve(openCtx, service, async (base) => {
        const response = await fetch(`${base}${OVERVIEW_PATH}`);
        const body = await response.json();
        log(`GET  ${OVERVIEW_PATH}  （Host 连接服务缺席，回环 socket）-> ${String(response.status)}`);
        log(`     providers: ${body.providers.map(p => `${p.providerId}[${p.status}]`).join(', ')}`);
        const deepseek = body.providers.find(p => p.providerId === 'deepseek-official');
        log(`     deepseek 余额窗口：${JSON.stringify(deepseek.windows[0])}`);
        const kimi = body.providers.find(p => p.providerId === 'kimi-coding');
        log(`     kimi 行：status=${kimi.status} credentialKind=${kimi.credentialKind} windows=${String(kimi.windows.length)}`);
        const post = await fetch(`${base}${OVERVIEW_PATH}`, { method: 'POST' });
        log(`POST ${OVERVIEW_PATH} -> ${String(post.status)} allow=${String(post.headers.get('allow'))}`);
        const refresh = await fetch(`${base}${REFRESH_PATH}`, { method: 'POST' });
        const refreshed = await refresh.json();
        log(`POST ${REFRESH_PATH} -> ${String(refresh.status)} generatedAtMs=${String(refreshed.generatedAtMs)} providers=${String(refreshed.providers.length)}`);
    });
    log('');

    // 2) Host 在场且拒绝：无 cookie => 被 Host 决定拒绝。
    const refusingCtx = syntheticCtx({ connection: { requestRejection: () => 401 } });
    const refusingService = new QuotaService(refusingCtx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch });
    await refusingService.refresh(true);
    await serve(refusingCtx, refusingService, async (base) => {
        const overview = await fetch(`${base}${OVERVIEW_PATH}`);
        log(`GET  ${OVERVIEW_PATH}  （Host 连接在场，无 cookie）-> ${String(overview.status)} body=${JSON.stringify(await overview.json())}`);
        const refresh = await fetch(`${base}${REFRESH_PATH}`, { method: 'POST' });
        log(`POST ${REFRESH_PATH}  （Host 连接在场，无 cookie）-> ${String(refresh.status)} body=${JSON.stringify(await refresh.json())}`);
    });
    log('');

    // 3) Host 在场且放行：有效的 cookie 决定予以放行。
    const admittingCtx = syntheticCtx({ connection: { requestRejection: () => undefined } });
    const admittingService = new QuotaService(admittingCtx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch });
    await admittingService.refresh(true);
    await serve(admittingCtx, admittingService, async (base) => {
        const overview = await fetch(`${base}${OVERVIEW_PATH}`);
        log(`GET  ${OVERVIEW_PATH}  （Host 连接在场，已放行）-> ${String(overview.status)}`);
    });

    const { readFile } = await import('node:fs/promises');
    const persisted = await readFile(join(dir, 'snapshot.json'), 'utf8');
    log('');
    log(`snapshot.json 已落盘：${String(persisted.length)} 字节，version=${String(JSON.parse(persisted).version)}`);
    log('冒烟通过');
}
finally {
    await rm(dir, { recursive: true, force: true });
}
