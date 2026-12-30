#!/usr/bin/env node
/**
 * 变异检查：测试套件是否真的守护住这些接线？
 *
 * 每个用例就地修改构建产物（`dist/` / `dist-test/`），运行归属的
 * 测试文件，然后还原产物。某个用例改完测试仍然全绿，说明该属性
 * 处于无人守护状态——这正是信任栅栏教训所记录的「自洽副本」
 * 失效模式。
 *
 * 脚本最后会从源码重建并重跑完整套件，因此即使中途崩溃，
 * 留下的树仍然是一致的。
 *
 *   node scripts/mutation-check.mjs [--out <file>]
 *
 * 退出码 0 = 每个变异都让归属测试变红，且还原后的套件全绿。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outIndex = process.argv.indexOf('--out');
const outPath = outIndex === -1 ? undefined : process.argv[outIndex + 1];

const lines = [];
const log = (text) => {
    lines.push(text);
    console.log(text);
};

function runTests(files) {
    const result = spawnSync(process.execPath, ['--test', ...files.split(' ')], { cwd: root, encoding: 'utf8' });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const failures = [...output.matchAll(/^✖ (.+?) \(\d/gm)].map(match => match[1].trim());
    const pass = /^ℹ pass (\d+)/m.exec(output)?.[1];
    const fail = /^ℹ fail (\d+)/m.exec(output)?.[1];
    return { code: result.status ?? 1, pass, fail, failures: [...new Set(failures)].slice(0, 6) };
}

const cases = [
    {
        desc: 'G1 kimi：窗口长度回退为 `duration * WEEK_MS`（靠猜的单位）',
        file: 'dist/core/providers/kimi.js',
        from: 'const periodMs = duration !== undefined && unitMs !== undefined ? duration * unitMs : undefined;',
        to: 'const periodMs = duration !== undefined ? duration * 7 * 86400000 : undefined;',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：忽略 `usages`，旧的 `usage` 桩又以 Weekly 形式回来了',
        file: 'dist/core/providers/kimi.js',
        from: '    if (typeof usages === \'object\' && usages !== null && !Array.isArray(usages)) {',
        to: '    if (false) {',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：无法识别的 `usages` 不再回退到自描述的 limits[]',
        file: 'dist/core/providers/kimi.js',
        from: `        if (quotas.length === 0)
            quotas.push(...kimiLimitRows(root.limits));`,
        to: `        if (false)
            quotas.push(...kimiLimitRows(root.limits));`,
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：缺席的键（如 limit_7d）被凭空造成一个 0% 的窗口',
        file: 'dist/core/providers/kimi.js',
        from: '            const raw = map[key];',
        to: '            const raw = map[key] ?? { used_ratio: 0 };',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：limit_month_code 作为额外窗口与 month_total 一起露出',
        file: 'dist/core/providers/kimi.js',
        from: '    [\'limit_month_total\', \'month\', \'Monthly\', MONTH_MS],',
        to: '    [\'limit_month_total\', \'month\', \'Monthly\', MONTH_MS],\n    [\'limit_month_code\', \'month_code\', \'Code\', MONTH_MS],',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：月度行读的是 limit_month_code 份额而不是 limit_month_total 池',
        file: 'dist/core/providers/kimi.js',
        from: '    [\'limit_month_total\', \'month\', \'Monthly\', MONTH_MS],',
        to: '    [\'limit_month_code\', \'month\', \'Monthly\', MONTH_MS],',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'kimi usages：used_ratio 被当成百分比用却没有 ×100 换算',
        file: 'dist/core/providers/kimi.js',
        from: '                usedPercent: clampPercent(ratio * 100),',
        to: '                usedPercent: clampPercent(ratio),',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'G2 密钥：精确字面量脱敏被关掉（只剩模式匹配）',
        file: 'dist/core/redaction.js',
        from: `export function redactLiteral(text, secret) {
    if (secret === undefined || secret === '')
        return text;
    return text.split(secret).join('[redacted]');
}`,
        to: `export function redactLiteral(text, secret) {
    return text;
}`,
        tests: 'test/adapters.test.js test/credential-hygiene.test.js',
    },
    {
        desc: 'G2 密钥：sanitizeError 里的 JWT / 平台 hk_ / GLM 原文模式被删掉',
        file: 'dist/core/redaction.js',
        from: String.raw`    [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]'],
`,
        to: '',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'cadence：固定后台间隔丢掉了 30s 下限/固定值（快速轮询偷偷回来）',
        file: 'dist/core/throttle.js',
        from: 'return Math.max(MIN_POLL_INTERVAL_SEC, Math.min(MAX_POLL_INTERVAL_SEC, configured)) * 1000;',
        to: 'return 5_000;',
        tests: 'test/throttle.test.js',
    },
    {
        desc: 'cadence：QuotaService 后台定时器忽略固定的 pollIntervalDelayMs，每 5 秒轮询一次',
        file: 'dist/host/quota-service.js',
        from: 'const delayMs = pollIntervalDelayMs(this.pollIntervalSec());',
        to: 'const delayMs = 5_000;',
        tests: 'test/throttle.test.js',
    },
    {
        desc: '栅栏：CODE 里的服务键「connection」→「client-connection」（历史上的 bug）',
        file: 'dist/core/fence.js',
        from: 'const viaGet = ctx.get(\'connection\', false);',
        to: 'const viaGet = ctx.get(\'client-connection\', false);',
        tests: 'test/fence.test.js',
    },
    {
        desc: '栅栏：忽略 Host 的判定（只剩回环兜底会跑）',
        file: 'dist/core/fence.js',
        from: '    if (connection !== undefined) {',
        to: '    if (false) {',
        tests: 'test/fence.test.js',
    },
    {
        desc: 'pace：上界钳位被移除（标记可能越过刻度条）',
        file: 'dist/core/pace.js',
        from: `    if (value > 1)
        return 1;`,
        to: '',
        tests: 'test/pace.test.js',
    },
    {
        desc: 'pace：paceRatio 失去有限值/退化区间保护（NaN 漏进标记）',
        file: 'dist/core/pace.js',
        from: `    if (!Number.isFinite(nowMs) || !Number.isFinite(windowStartMs) || !Number.isFinite(resetAtMs))
        return undefined;
    if (resetAtMs <= windowStartMs)
        return undefined;`,
        to: '',
        tests: 'test/pace.test.js',
    },
    {
        desc: 'tool 上限：供应商上限抬到 4000（输出无界）',
        file: 'dist/core/format.js',
        from: 'export const MAX_TOOL_PROVIDERS = 40;',
        to: 'export const MAX_TOOL_PROVIDERS = 4000;',
        tests: 'test/format.test.js',
    },
    {
        desc: 'codex：按位置猜测标签，而不是用 ±5% 秒数容差',
        file: 'dist/core/providers/codex.js',
        from: '    for (const [expected, key] of known) {',
        to: '    return \'week\';\n    for (const [expected, key] of known) {',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'routes：信任栅栏这道门被拆除（门大开了）',
        file: 'dist/host/routes.js',
        from: `            if (!requestAllowed(ctx, req)) {
                refuse(res);
                return;
            }
            if (!allowMethod(res, req, ['GET', 'HEAD']))`,
        to: `            if (!allowMethod(res, req, ['GET', 'HEAD']))`,
        tests: 'test/routes.test.js',
    },
    {
        desc: 'service：没有凭据也照样探测（发一次调用，再出一行）',
        file: 'dist/host/quota-service.js',
        from: '            if (resolved.kind === \'none\' || resolved.key === undefined) {',
        to: '            if (false) {',
        tests: 'test/routes.test.js',
    },
    {
        desc: 'K2 qwenwork：瞬时失败被误判为未登录（此前的数字被清空）',
        file: 'dist/host/quota-service.js',
        from: '            if (isCredentialMissingFailure(error)) {',
        to: '            if (true) {',
        tests: 'test/wiring.test.js',
    },
    {
        desc: 'K3 codex：payload.force 恒发或恒不发（供应商缓存被绕过或永不刷新）',
        file: 'dist/host/codex-rpc.js',
        from: 'payload: options.force === true ? { force: true } : {},',
        to: 'payload: {},',
        tests: 'test/wiring.test.js',
    },
    {
        desc: 'K5 中止：提交快照前的已销毁检查被删掉',
        file: 'dist/host/quota-service.js',
        from: '        if (this.disposed || controller.signal.aborted || epoch !== this.registryEpoch)',
        to: '        if (false)',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'K1 脱敏：投影告警绕过脱敏/钳制（原始辅助行存活下来）',
        file: 'dist/core/projection.js',
        from: '        const warning = nonEmptyText(entry, FIELD_LIMITS.warning, secret);',
        to: '        const warning = typeof entry === "string" ? entry.trim() : undefined;',
        tests: 'test/review-round2.test.js test/adapter-contract.test.js',
    },
    {
        desc: 'K6 解析器：供应商白名单重建被换成原样透传',
        file: 'dist/core/types.js',
        from: '    if (providerId === undefined || status === undefined || !Array.isArray(value.windows))',
        to: '    if (false)',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'K8 框架：截断丢掉了页脚，于是「仅显示 N / M 个供应商」这行消失',
        file: 'dist/core/format.js',
        from: '    return `${headText}\\n${body.slice(0, budget)}${marker}${footerText}`;',
        to: '    return `${headText}\\n${body.slice(0, budget)}${marker}`;',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'K8 框架：截断丢掉了表头而不是数据段',
        file: 'dist/core/format.js',
        from: '    return `${headText}\\n${body.slice(0, budget)}${marker}${footerText}`;',
        to: '    return `${body.slice(0, budget)}${marker}${footerText}`;',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'K8 上限：工具文本上限被移除（一个超大字段就把模型上下文撑爆）',
        file: 'dist/core/format.js',
        from: '    if (whole.length <= MAX_TOOL_TEXT_CHARS)',
        to: '    if (true)',
        tests: 'test/review-round2.test.js',
    },
    // ── release-prep P3 后续项 ────────────────────────────────────────────
    {
        desc: 'P3-1：空的价格列表又被塞进工具 JSON',
        file: 'dist/core/format.js',
        from: '...(budget > 0 && pricing.length > 0 ? { pricing } : {}),',
        to: '...(budget > 0 ? { pricing } : {}),',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'P3-3：一次失败的 codex 探测把当前抓取时间盖在保留的数字上',
        file: 'dist/host/quota-service.js',
        from: String.raw`                error: redactError(error, readCredential.key),
                fetchedAtMs: now,
            };
            return withStaleNumbers(base, previous);`,
        to: String.raw`                error: redactError(error, readCredential.key),
                fetchedAtMs: now,
            };
            return base;`,
        tests: 'test/review-round2.test.js test/wiring.test.js',
    },
    // ── v0.2.4 配速预算比例与重置倒计时 ───────────────────────────
    {
        desc: 'v0.2.4：配速比率用第二套公式重算（注定与面板漂移）',
        file: 'dist/core/format.js',
        from: 'projected.paceUsedPercent = round2(spent.fillPercent);',
        // 经典漂移写法：直接用 used/100 而不是 used/pace。
        to: 'projected.paceUsedPercent = round2((window.usedPercent ?? 0));',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.4：剩余配速比率不再是已用比率那枚镜像',
        file: 'dist/core/format.js',
        from: 'projected.paceRemainingPercent = round2(left.fillPercent ?? 100 - spent.fillPercent);',
        to: 'projected.paceRemainingPercent = round2((100 - (window.usedPercent ?? 0)));',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.4：resetInMs 没有钳制（已过的重置点报出负数时间）',
        file: 'dist/core/format.js',
        from: 'projected.resetInMs = Math.max(0, Math.round(resetAtMs - nowMs));',
        to: 'projected.resetInMs = Math.round(resetAtMs - nowMs);',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.4：没有重置时间的窗口也算出了 resetInMs',
        file: 'dist/core/format.js',
        from: '    if (resetAtMs !== undefined) {',
        to: '    if (true) {',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.4：配速预算那行把已用量当成剩余量来报',
        file: 'dist/core/format.js',
        from: 'parts.push(`配速预算剩余 ${String(round1(window.paceRemainingPercent))}%`);',
        to: 'parts.push(`配速预算剩余 ${String(round1(window.paceUsedPercent))}%`);',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.4：倒计时的取整方向反了（把原始毫秒当分钟报）',
        file: 'dist/core/format.js',
        from: 'const total = Math.max(0, Math.floor(safeMs / 60_000));',
        to: 'const total = Math.max(0, Math.floor(safeMs / 1_000));',
        tests: 'test/format.test.js',
    },
    // ── v0.2.3 价格走渐进披露 ──────────────────────────────
    {
        desc: 'v0.2.3：价格泄漏进默认视图（概览变成了价格表）',
        file: 'dist/core/format.js',
        from: 'const pricingBudget = options.includePricing === true',
        to: 'const pricingBudget = true',
        tests: 'test/format.test.js test/plugin-entry.test.js',
    },
    {
        desc: 'v0.2.3：点名某个供应商的请求也拿不到更深的价格预算',
        file: 'dist/core/format.js',
        from: '? (named !== undefined ? MAX_TOOL_PRICING_FOCUSED : MAX_TOOL_PRICING)',
        to: '? MAX_TOOL_PRICING',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.3：「有价格可展开」的提示被丢掉（模型永远不会知道有价格）',
        file: 'dist/core/format.js',
        from: 'notes.push(\'有模型价格与倍率数据可展开，传 include_pricing:true 查看\');',
        to: 'notes.push(\'\');',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.3：倍率默认仍然可见（只有价格被门禁挡住）',
        // 真正把它们藏起来的是预算切片；emit 处 `budget > 0` 的守护
        // 只是防御性的，变异它属于等价变异。
        file: 'dist/core/format.js',
        from: 'const multiplierBudget = budget === 0 ? 0 : MAX_TOOL_MULTIPLIERS;',
        to: 'const multiplierBudget = MAX_TOOL_MULTIPLIERS;',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.3：定向预算的截断提示被丢掉',
        file: 'dist/core/format.js',
        from: 'notes.push(`价格明细每个供应商最多显示 ${String(pricingBudget)} 行`);',
        to: '',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.3：工具忽略 include_pricing 参数（这个开关根本到不了投影层）',
        file: 'dist/host/tool.js',
        from: '...(args.include_pricing === true ? { includePricing: true } : {}),',
        to: '...{},',
        tests: 'test/plugin-entry.test.js test/format.test.js',
    },
    // ── v0.2.2 QwenWork 倍率（K7 经 Host LLM 注册表交付）──
    {
        desc: 'v0.2.2：qwenwork 倍率被归到价格而不是倍率列表（倍率不是价格）',
        file: 'dist/core/providers/qwenwork.js',
        from: '                ...(rateMultipliers.length > 0 ? { rateMultipliers } : {}),',
        to: '                ...(rateMultipliers.length > 0 ? { pricing: rateMultipliers.map((entry) => ({ model: entry.model, inputPer1M: entry.rate, outputPer1M: 0, unit: "x" })) } : {}),',
        tests: 'test/wiring.test.js',
    },
    {
        desc: 'v0.2.2：整个跳过 QwenWork 倍率读取（该行永远不带倍率）',
        file: 'dist/core/providers/qwenwork.js',
        from: '            const rateMultipliers = await connector.readRateMultipliers(ctx.route.id);',
        to: '            const rateMultipliers = [];',
        tests: 'test/wiring.test.js',
    },
    {
        desc: 'v0.2.2：注册表读取失败会让整个 qwenwork 行失败（装饰拖垮主体）',
        file: 'dist/host/qwenwork-multipliers.js',
        from: `    catch {
        // 刻意静默：行的额度才是正主，倍率只是装饰，
        // 调用方不会为缺失的列表记录错误。
        return [];
    }`,
        to: `    catch (error) {
        throw error;
    }`,
        tests: 'test/qwenwork-multipliers.test.js test/wiring.test.js',
    },
    {
        desc: 'v0.2.2：解析不了的标签给出一个猜出来的倍率而不是空值',
        file: 'dist/host/qwenwork-multipliers.js',
        from: String.raw`    }
    return undefined;
}
/** 模型的展示标签`,
        to: String.raw`    }
    return 1;
}
/** 模型的展示标签`,
        tests: 'test/qwenwork-multipliers.test.js',
    },
    {
        desc: 'v0.2.2：面板把倍率画成每 token 单价（两种事实混为一谈）',
        file: 'dist-test/client/QuotaRow.js',
        from: '_jsx("span", { className: "quota-board__pricing-price", children: formatRateMultiplier(row.rate, t) })',
        to: '_jsx("span", { className: "quota-board__pricing-price", children: `${row.rate} / 1M USD` })',
        tests: 'test/panel-render.test.js',
    },
    // ── v0.2 QA 第二轮守护缺口（守护强度，非行为）──
    {
        desc: 'v0.2 守护：语言覆盖漏掉一个随包文件（术语扫描跳过它）',
        file: 'test/client-bundle.test.js',
        from: '        .filter(name => name.endsWith(\'.json\'))',
        to: '        .filter(name => name === \'zh.json\')',
        tests: 'test/client-bundle.test.js',
    },
    {
        desc: 'v0.2 守护：随包文案清单漏掉一个文件（README/DETAIL 不再被扫描）',
        file: 'test/client-bundle.test.js',
        from: '  other: [\'README.md\', \'docs/DETAIL.md\', \'src/client/messages.ts\'],',
        to: '  other: [\'README.md\', \'docs/DETAIL.md\'],',
        tests: 'test/client-bundle.test.js',
    },
    {
        desc: 'v0.2 折叠：面板把失败的供应商也折叠掉了（真实故障消失）',
        file: 'dist-test/client/QuotaPanel.js',
        from: 'const listedProviders = providers.filter(provider => provider.status === \'ok\' || provider.status === \'error\');',
        to: 'const listedProviders = providers.filter(provider => provider.status === \'ok\');',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'v0.2 折叠：失败的供应商列出来了，但它的错误文本被吞掉',
        file: 'dist-test/client/QuotaRow.js',
        from: 'provider.error === undefined ? null : _jsx("p", { className: "quota-board__provider-error", children: provider.error })',
        to: 'null',
        tests: 'test/panel-render.test.js',
    },
    // ── v0.2.1 工具默认过滤 ────────────────────────────────────────────
    {
        desc: 'v0.2.1：默认视图不再过滤未配置的供应商（占位行淹没了模型）',
        file: 'dist/core/format.js',
        from: 'identifiable.filter(provider => !isUnconfiguredProvider(provider))',
        to: 'identifiable',
        tests: 'test/format.test.js test/plugin-entry.test.js',
    },
    {
        desc: 'v0.2.1：显式点名的供应商也被过滤掉（点名占位行无法查看）',
        file: 'dist/core/format.js',
        from: `    const selected = named
        ?? (options.includeUnconfigured === true`,
        to: `    const selected = (named === undefined
        ? undefined
        : named.filter((provider) => !isUnconfiguredProvider(provider)))
        ?? (options.includeUnconfigured === true`,
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.1：隐藏数量提示被丢掉（模型不知道有行被省略）',
        file: 'dist/core/format.js',
        from: '    if (hidden > 0) {',
        to: '    if (false) {',
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.1：include_unconfigured 被忽略（这道逃生门永远打不开）',
        file: 'dist/core/format.js',
        from: String.raw`        ?? (options.includeUnconfigured === true`,
        to: String.raw`        ?? (false`,
        tests: 'test/format.test.js',
    },
    {
        desc: 'v0.2.1：只隐藏无凭据的（无额度接口的占位行漏了过来）',
        file: 'dist/core/format.js',
        from: 'export const UNCONFIGURED_STATUSES = [\'no-credential\', \'no-api\'];',
        to: 'export const UNCONFIGURED_STATUSES = [\'no-credential\'];',
        tests: 'test/format.test.js',
    },
    {
        desc: 'locale：已废弃的术语又爬回 en 资源里（第一版守护只扫了 zh）',
        file: 'locale/en.json',
        from: '"description": "All provider',
        to: '"description": "黑线 All provider',
        tests: 'test/client-bundle.test.js',
    },
    {
        desc: '2x2：配速刻度把标记画在了已用轴上（一根条里塞了两根轴）',
        file: 'dist/core/pace.js',
        from: '            fillPercent: spent === undefined ? undefined : spent * 100,\n            linePercent: undefined,',
        to: '            fillPercent: spent === undefined ? undefined : spent * 100,\n            linePercent: pace === undefined ? undefined : pace * 100,',
        tests: 'test/pace.test.js test/panel-render.test.js',
    },
    {
        desc: '2x2：已用+配速用剩余量填充而不是已用份额（这一对不再是镜像）',
        file: 'dist/core/pace.js',
        from: '        const spent = paceSpentRatio(window, nowMs);',
        to: '        const spent = remainingView(window, nowMs, \'pace\').ratio;',
        tests: 'test/pace.test.js test/panel-render.test.js',
    },
    {
        desc: '2x2：两个开关被耦合在一起（翻转轴也会翻转刻度）',
        file: 'dist-test/client/panel-prefs.js',
        from: '    return { axis: reading.axis === \'used\' ? \'left\' : \'used\', scale: reading.scale };',
        to: '    return { axis: reading.axis === \'used\' ? \'left\' : \'used\', scale: reading.scale === \'full\' ? \'pace\' : \'full\' };',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'axis：标记不会随填充翻转（剩余填充配已用标记）',
        file: 'dist/core/pace.js',
        from: 'linePercent: pace === undefined ? undefined : mirrorPace(pace) * 100,',
        to: 'linePercent: pace === undefined ? undefined : pace * 100,',
        tests: 'test/pace.test.js test/panel-render.test.js',
    },
    {
        desc: 'axis：左侧模式用已用量填充而不是剩余（两个值落在不同的轴上）',
        file: 'dist/core/pace.js',
        from: '            fillPercent: 100 - usedPercent,',
        to: '            fillPercent: usedPercent,',
        tests: 'test/pace.test.js test/panel-render.test.js',
    },
    {
        desc: '轴：该行永远画用量轴（按钮不再改变读数）',
        file: 'dist-test/client/QuotaRow.js',
        from: 'const axis = rowAxisView(window, nowMs, mode);',
        to: 'const axis = rowAxisView(window, nowMs, \'used\');',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'axis：「领先」判定被写死成一个方向（在左轴上是错的）',
        file: 'dist/core/pace.js',
        from: 'return axis === \'left\' ? view.fillPercent < view.linePercent : view.fillPercent > view.linePercent;',
        to: 'return view.fillPercent > view.linePercent;',
        tests: 'test/pace.test.js',
    },
    {
        desc: 'v0.2 模式 b：配速视图退化成完整视图',
        file: 'dist/core/pace.js',
        from: 'return clampRatio((pace - used / 100) / Math.max(pace, 1e-6));',
        to: 'return clampRatio((100 - used) / 100);',
        tests: 'test/pace.test.js test/panel-render.test.js',
    },
    {
        desc: 'v0.2 折叠：无凭据行又被逐行列出而不是汇总成一行',
        file: 'dist-test/client/QuotaPanel.js',
        from: 'const listedProviders = providers.filter(provider => provider.status === \'ok\' || provider.status === \'error\');',
        to: 'const listedProviders = providers.filter(provider => provider.status !== \'no-api\');',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'v0.2 提示：悬停名称列表从不截断（title 无上限）',
        file: 'dist-test/client/notices.js',
        from: 'if (cleaned.length <= bound)',
        to: 'if (true)',
        tests: 'test/notices.test.js test/panel-render.test.js',
    },
    {
        desc: '2x2 开关：激活态标记从不标在左轴上',
        file: 'dist-test/client/QuotaPanel.js',
        from: '"data-active": mode.axis === \'left\' ? \'true\' : \'false\'',
        to: '"data-active": \'false\'',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '轴标记：配速线按填充位置摆放而不是按它自己的轴值',
        file: 'dist-test/client/QuotaRow.js',
        from: 'style: { left: `${String(Math.round(axis.linePercent * 10) / 10)}%` },',
        to: 'style: { left: `${String(axis.fillPercent ?? 0)}%` },',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'P3-1 家族范围：DeepSeek baseURL 兜底被扩大到所有路由',
        file: 'dist/host/quota-service.js',
        from: 'return registry.familyForRoute(provider) === \'deepseek\' ? deepseekFallback() : undefined;',
        to: 'return deepseekFallback();',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'P3-1 家族范围：DEEPSEEK_API_KEY 环境变量兜底被扩大到所有路由',
        file: 'dist/host/quota-service.js',
        from: String.raw`        return resolveProviderCredential(this.ctx, provider, {
            ...(policy?.envFallback !== undefined ? { envFallback: policy.envFallback } : {}),
            ...(policy?.allowOAuth !== undefined ? { allowOauth: policy.allowOAuth } : {}),
            ...(piAiSection !== undefined ? { piAiSection } : {}),
        });`,
        to: String.raw`        return resolveProviderCredential(this.ctx, provider, {
            envFallback: ['DEEPSEEK_API_KEY'],
            ...(policy?.allowOAuth !== undefined ? { allowOauth: policy.allowOAuth } : {}),
            ...(piAiSection !== undefined ? { piAiSection } : {}),
        });`,
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'G5 过期：失败的行被打上了当前抓取时间',
        file: 'dist/host/quota-service.js',
        from: '        fetchedAtMs: previous.fetchedAtMs,',
        to: '        fetchedAtMs: row.fetchedAtMs,',
        tests: 'test/review-round2.test.js',
    },
    {
        desc: 'G11 折叠：家族只按精确 id 解析（自定义 id 会让行翻倍）',
        file: 'dist/core/fold.js',
        from: '        return !routes.some(other => other.live && resolver.familyForRoute(other.id, other.baseURL) === family);',
        to: '        return !routes.some(other => other.live && resolver.familyForRoute(other.id) === family);',
        tests: 'test/review-round2.test.js test/adapters.test.js',
    },
    {
        desc: 'adapters：MiniMax 保留剩余百分比而没有取反',
        file: 'dist/core/providers/minimax.js',
        from: 'usedPercent: clampPercent(100 - intervalRemaining),',
        to: 'usedPercent: clampPercent(intervalRemaining),',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'adapters：GLM 鉴权加上了 Bearer 前缀（文档里记录的 401 陷阱）',
        file: 'dist/core/providers/glm.js',
        from: 'headers: { \'authorization\': apiKey, \'accept-language\': \'en-US,en\' }',
        to: 'headers: { \'authorization\': `Bearer ${apiKey}`, \'accept-language\': \'en-US,en\' }',
        tests: 'test/adapters.test.js',
    },
    {
        desc: '凭据卫生：解析出的凭据值被挂到了成功的适配器行上',
        file: 'dist/host/quota-service.js',
        from: `                status: 'ok',
                credentialKind,
                windows: projected.windows,`,
        to: `                status: 'ok',
                credentialKind,
                credentialValue: readCredential.key,
                windows: projected.windows,`,
        tests: 'test/credential-hygiene.test.js',
    },
    {
        desc: '凭据卫生：解析出的凭据值被挂到了失败的适配器行上',
        file: 'dist/host/quota-service.js',
        from: `                credentialKind,
                windows: [],
                error: redactError(error, readCredential.key),`,
        to: `                credentialKind,
                credentialValue: readCredential.key,
                windows: [],
                error: redactError(error, readCredential.key),`,
        tests: 'test/credential-hygiene.test.js',
    },
    {
        desc: 'client：余额型窗口被强行塞进限额路径（会凭空造出一根条）',
        file: 'dist-test/client/QuotaRow.js',
        from: 'if (window.kind === \'balance\') {',
        to: 'if (false) {',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'client bundle：随包的概览路径被加了前导斜杠（子路径部署会坏）',
        file: 'dist/client.js',
        from: 'api/dsh-quota-board/overview',
        to: '/api/dsh-quota-board/overview',
        tests: 'test/client-bundle.test.js',
    },
    {
        desc: 'client 入口：加载时从不启动 store（面板打开前入口一直空白）',
        file: 'dist-test/client/main.js',
        from: '    store.start();',
        to: '',
        tests: 'test/client-entry.test.js',
    },
    {
        desc: 'store：start() 设了标志却从不读取（入口关闭时拿不到数字）',
        file: 'dist-test/client/store.js',
        from: `        start() {
            if (disposed || started)
                return;
            started = true;
            void load();
        },`,
        to: `        start() {
            if (disposed || started)
                return;
            started = true;
        },`,
        tests: 'test/client-entry.test.js test/store.test.js',
    },
    {
        desc: 'store：空看板按常规节奏轮询（比首次探测更快的页面会一直空白）',
        file: 'dist-test/client/store.js',
        from: `        if (empty && warmupRetries < CLIENT_WARMUP_RETRIES) {
            warmupRetries += 1;
            return CLIENT_WARMUP_POLL_MS;
        }`,
        to: '',
        tests: 'test/store.test.js',
    },
    {
        desc: 'client bundle：移除了全部 React JSX runtime 的 require（否则会打出第二份 React）',
        file: 'dist/client.js',
        from: 'require("react/jsx-runtime")',
        to: '({ jsx: 1, jsxs: 1 })',
        tests: 'test/client-bundle.test.js',
        all: true,
    },
    // ── 注册表生命周期 / 投影契约 / 徽标 / QwenWork 降级 ──
    {
        desc: 'registry：适配器 id 重复检查被关掉（重复注册静默通过）',
        file: 'dist/core/adapter-registry.js',
        from: '            if (existing.id === shape.id) {',
        to: '        if (false) {',
        tests: 'test/registry.test.js',
    },
    {
        desc: 'registry：路由冲突检查被关掉（两个适配器争抢同一条路由）',
        file: 'dist/core/adapter-registry.js',
        from: '                if (existing.routeIds.includes(routeId) || existing.familyOnlyRouteIds.includes(routeId)) {',
        to: '            if (false) {',
        tests: 'test/registry.test.js',
    },
    {
        desc: 'registry：重叠的 baseURLRules 被放行而不是 fail-closed',
        file: 'dist/core/adapter-registry.js',
        from: '                    if (rulesOverlap(rule, existingRule)) {',
        to: '                    if (false) {',
        tests: 'test/registry.test.js',
    },
    {
        desc: '覆盖：跨层重叠也被当成同层冲突拒绝（外部无法覆盖内置适配器）',
        file: 'dist/core/adapter-registry.js',
        from: '            if (existing.builtin !== builtin)\n                continue;\n',
        to: '',
        tests: 'test/adapter-override.test.js',
    },
    {
        desc: '覆盖：内置排在外部前面（重叠路由/规则优先解析到内置而非外部补丁）',
        file: 'dist/core/adapter-registry.js',
        from: [
            '            ...this.entries.filter(entry => !entry.builtin),',
            '            ...this.entries.filter(entry => entry.builtin),',
        ].join('\n'),
        to: [
            '            ...this.entries.filter(entry => entry.builtin),',
            '            ...this.entries.filter(entry => !entry.builtin),',
        ].join('\n'),
        tests: 'test/adapter-override.test.js',
    },
    {
        desc: '覆盖：外部注销后不重建索引（卸载补丁后内置路由/baseURL 不能恢复生效）',
        file: 'dist/core/adapter-registry.js',
        from: `            this.rebuildIndexes();\n            this.publish('unregister', entry);`,
        to: `            this.publish('unregister', entry);`,
        tests: 'test/adapter-override.test.js',
    },
    {
        desc: 'registry service：register 没绑到调用方 fiber effect（卸载后适配器残留）',
        file: 'dist/host/quota-adapters.js',
        from: '            effectDispose = this.ctx.effect(() => () => { dispose(); }, `quotaAdapters.register(${adapter.id})`);',
        to: '            effectDispose = () => { dispose(); };',
        tests: 'test/registry.test.js',
    },
    {
        desc: 'projection：缺少用量字段的额度条目被接受而不是被拒绝',
        file: 'dist/core/projection.js',
        from: '    if (used.value === undefined && remaining.value === undefined && reportedPercent.value === undefined) {',
        to: '    if (false) {',
        tests: 'test/adapter-contract.test.js',
    },
    {
        desc: 'projection：徽标白名单/脱敏被绕过（适配器原始徽标对象进入了该行）',
        file: 'dist/core/projection.js',
        from: '            const badge = projectBadge(entry, secret);',
        to: '            const badge = entry;',
        tests: 'test/adapter-contract.test.js',
    },
    {
        desc: 'tool 文本：徽标文本没有出现在供应商表头行里',
        file: 'dist/core/format.js',
        from: '        for (const badge of provider.badges ?? [])\n            flags.push(badge.text);',
        to: '        for (const badge of provider.badges ?? [])\n            void badge;',
        tests: 'test/format.test.js test/plugin-entry.test.js',
    },
    {
        desc: 'qwenwork 降级：只报百分比时又把剩余量伪造成 0',
        file: 'dist/core/providers/qwenwork.js',
        from: '        ...(remaining !== undefined ? { remaining } : {}),',
        to: '        remaining: remaining !== undefined ? remaining : 0,',
        tests: 'test/qwenwork.test.js test/adapter-contract.test.js',
    },
    // ── task-3：徽标 tooltip / 徽标表格 / DeepSeek 与 GLM 精简内容 ──
    {
        desc: '徽标 tooltip：触发元素又带上了原生 title（整行悬停都会漏出提示）',
        file: 'dist-test/client/BadgeTooltip.js',
        from: 'className: "quota-board__badge", "data-badge-id": badge.id, tabIndex: 0,',
        to: 'className: "quota-board__badge", "data-badge-id": badge.id, title: badge.tooltip, tabIndex: 0,',
        tests: 'test/badge-tooltip.test.js test/panel-render.test.js',
    },
    {
        desc: '徽标提示：浮动元素角色从 tooltip 降级为 dialog',
        file: 'dist-test/client/BadgeTooltip.js',
        from: '    const role = useRole(context, { role: \'tooltip\' });',
        to: '    const role = useRole(context, { role: \'dialog\' });',
        tests: 'test/badge-tooltip.test.js',
    },
    {
        desc: '徽标 tooltip：键盘聚焦不再打开提示（visibleOnly 翻成了 true）',
        file: 'dist-test/client/BadgeTooltip.js',
        from: '    const focus = useFocus(context, { visibleOnly: false });',
        to: '    const focus = useFocus(context, { visibleOnly: true });',
        tests: 'test/badge-tooltip.test.js',
    },
    {
        desc: '徽标 tooltip：按 Escape 关闭被禁用',
        file: 'dist-test/client/BadgeTooltip.js',
        from: '    const dismiss = useDismiss(context, { enabled: open, escapeKey: true, outsidePress: true });',
        to: '    const dismiss = useDismiss(context, { enabled: open, escapeKey: false, outsidePress: true });',
        tests: 'test/badge-tooltip.test.js',
    },
    {
        desc: '徽标 tooltip：浮层挂载期间不再附加 autoUpdate',
        file: 'dist-test/client/BadgeTooltip.js',
        from: '        whileElementsMounted: autoUpdate,',
        to: '        whileElementsMounted: undefined,',
        tests: 'test/badge-tooltip.test.js',
    },
    {
        desc: '徽标 tooltip：FloatingPortal 被换成了内联渲染',
        file: 'dist-test/client/BadgeTooltip.js',
        from: 'FloatingPortal',
        to: 'InlinePortal',
        tests: 'test/badge-tooltip.test.js',
        all: true,
    },
    {
        desc: '徽标提示：表头按钮的 aria-label 又漏出了徽标提示',
        file: 'dist-test/client/QuotaRow.js',
        from: `"aria-label": headerSummaryTitle, title: headerSummaryTitle ??`,
        to: `"aria-label": "官方窗口", title: headerSummaryTitle ??`,
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '徽标表格：投影单元格的脱敏/钳制被绕过',
        file: 'dist/core/projection.js',
        from: '            row.push(redactCredentialText(cellValue.trim(), FIELD_LIMITS.badgeCell, secret));',
        to: '            row.push(cellValue.trim());',
        tests: 'test/adapter-contract.test.js',
    },
    {
        desc: '徽标表格：行数上限被移除（超大表格直达客户端与工具）',
        file: 'dist/core/projection.js',
        from: `        if (rows.length >= MAX_BADGE_TABLE_ROWS)
            break;`,
        to: `        if (false)
            break;`,
        tests: 'test/adapter-contract.test.js',
    },
    {
        desc: '徽标表格：列数上限被移除',
        file: 'dist/core/projection.js',
        from: '    for (const entry of rawColumns.slice(0, MAX_BADGE_TABLE_COLUMNS)) {',
        to: '    for (const entry of rawColumns) {',
        tests: 'test/adapter-contract.test.js',
    },
    {
        desc: 'tool 文本：徽标表格行没有被渲染进 agent 文本',
        file: 'dist/core/format.js',
        from: `                for (const row of badge.table.rows)
                    lines.push(\`      \${row.join(' | ')}\`);`,
        to: `                for (const row of badge.table.rows)
                    void row;`,
        tests: 'test/format.test.js test/plugin-entry.test.js',
    },
    {
        desc: 'tool schema：徽标表格属性被删掉（运行时会拒绝表格输出）',
        file: 'dist/host/tool.js',
        from: `                    table: {
                        type: 'object',
                        properties: {
                            caption: { type: 'string' },
                            columns: { type: 'array', required: true, items: { type: 'string' } },
                            rows: { type: 'array', required: true, items: { type: 'array', items: { type: 'string' } } },
                        },`,
        to: `                    badgeTable: {
                        type: 'object',
                        properties: {
                            caption: { type: 'string' },
                            columns: { type: 'array', required: true, items: { type: 'string' } },
                            rows: { type: 'array', required: true, items: { type: 'array', items: { type: 'string' } } },
                        },`,
        tests: 'test/plugin-entry.test.js',
    },
    {
        desc: 'DeepSeek 提示：已删掉的源行又被加回来了（长提示回归）',
        file: 'dist/core/providers/deepseek.js',
        from: '\'当前：谷（工作日高峰窗口外）\'',
        to: '\'当前：谷（工作日高峰窗口外）\\n来源：api-docs.deepseek.com\'',
        tests: 'test/adapters.test.js',
    },
    {
        desc: 'GLM 提示：已删掉的源行又被加回来了（长提示回归）',
        file: 'dist/core/providers/glm.js',
        from: '\'积分倍率因套餐版本/模型而异\'',
        to: '\'积分倍率因套餐版本/模型而异\\n来源：docs.bigmodel.cn\'',
        tests: 'test/adapters.test.js',
    },
    {
        desc: '徽标 CSS：紧凑的 16px 高度回退成 20px',
        file: 'dist-test/client/styles.js',
        from: '  height: 16px;',
        to: '  height: 20px;',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '徽标 CSS：提示表格的滚动保护被移除（窄布局会溢出）',
        file: 'dist-test/client/styles.js',
        from: '  overflow-x: auto;',
        to: '  overflow-x: visible;',
        tests: 'test/panel-render.test.js',
    },
    // ── task-5：通用公开 rowGroup / 去掉内置共享账号特例 ──
    {
        desc: 'rowGroup：跳过注册校验（空值/带空格/非字符串分组都被接受）',
        file: 'dist/core/adapter-registry.js',
        from: '    if (adapter.rowGroup !== undefined) {',
        to: '    if (false) {',
        tests: 'test/registry.test.js',
    },
    {
        desc: 'rowGroup：重复分组冲突检查被关掉（两个适配器争抢同一分组）',
        file: 'dist/core/adapter-registry.js',
        from: '        if (shape.rowGroup !== undefined) {',
        to: '        if (false) {',
        tests: 'test/registry.test.js',
    },
    {
        desc: 'rowGroup：Host 不按 rowGroup 合并路由（两次读取/两行）',
        file: 'dist/host/quota-service.js',
        from: '            if (adapter !== undefined && rowGroup !== undefined) {',
        to: '            if (false) {',
        tests: 'test/row-group.test.js',
    },
    {
        desc: 'rowGroup：组内路由顺序忽略 adapter.match.routeIds（规范 id 会变化）',
        file: 'dist/host/quota-service.js',
        from: '    for (const routeId of adapter.match.routeIds) {',
        to: '    for (const routeId of [...adapter.match.routeIds].reverse()) {',
        tests: 'test/row-group.test.js',
    },
    {
        desc: 'rowGroup：旧行查找只回退到直接 id（路由集变化后丢失共享账户）',
        file: 'dist/host/quota-service.js',
        from: '        for (const routeId of routeIds) {',
        to: '        for (const routeId of [rowId]) {',
        tests: 'test/row-group.test.js',
    },
    // ── task-8：手动刷新生命周期 / API 超时 / 适配器看门狗 ──
    {
        desc: 'store 刷新：finally 清理又与 requestSeq 耦合（后台加载让 refreshing 卡住）',
        file: 'dist-test/client/store.js',
        from: `                if (refreshId === refreshSeq && state.refreshing && !disposed)
                    publish({ refreshing: false });`,
        to: `                if (seq === requestSeq && refreshId === refreshSeq && state.refreshing && !disposed)
                    publish({ refreshing: false });`,
        tests: 'test/refresh-watchdog.test.js test/store.test.js',
    },
    {
        desc: 'store 刷新：已被取代的手动刷新提前清掉了更新的刷新指示',
        file: 'dist-test/client/store.js',
        from: '                if (refreshId === refreshSeq && state.refreshing && !disposed)',
        to: '                if (state.refreshing && !disposed)',
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'client api：概览超时从 20s 回退到 60s',
        file: 'dist-test/client/api.js',
        from: 'export const OVERVIEW_TIMEOUT_MS = 20_000;',
        to: 'export const OVERVIEW_TIMEOUT_MS = 60_000;',
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'client api：手动刷新超时从 60s 回退到 20s',
        file: 'dist-test/client/api.js',
        from: 'export const REFRESH_TIMEOUT_MS = 60_000;',
        to: 'export const REFRESH_TIMEOUT_MS = 20_000;',
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'client api：超时/中止不再包装成可读的超时错误',
        file: 'dist-test/client/api.js',
        from: '        if (name === \'TimeoutError\' || name === \'AbortError\') {',
        to: '        if (false) {',
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'Host 看门狗：默认 45s 预算回退了',
        file: 'dist/host/quota-service.js',
        from: 'export const DEFAULT_ADAPTER_TIMEOUT_MS = 45_000;',
        to: 'export const DEFAULT_ADAPTER_TIMEOUT_MS = 0;',
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'Host 看门狗：超时没有中止已超时的适配器信号',
        file: 'dist/host/quota-service.js',
        from: `                reject(timeoutError);
                abort.abort(timeoutError);`,
        to: `                reject(timeoutError);`,
        tests: 'test/refresh-watchdog.test.js',
    },
    {
        desc: 'Host 看门狗：超时丢弃过期数字而不是保留上一行',
        file: 'dist/host/quota-service.js',
        from: `            const base = {
                providerId: rowId,
                displayName,
                status: 'error',
                credentialKind,
                windows: [],
                error: redactError(error, readCredential.key),
                fetchedAtMs: now,
            };
            return withStaleNumbers(base, previous);`,
        to: `            const base = {
                providerId: rowId,
                displayName,
                status: 'error',
                credentialKind,
                windows: [],
                error: redactError(error, readCredential.key),
                fetchedAtMs: now,
            };
            return base;`,
        tests: 'test/refresh-watchdog.test.js test/review-round2.test.js',
    },
    // ── 插件生命周期 + 条件长轮询 ──────────────────────────
    {
        desc: '生命周期：成功的适配器注册不再发布变更',
        file: 'dist/core/adapter-registry.js',
        from: '        this.publish(\'register\', entry);',
        to: '',
        tests: 'test/lifecycle-live.test.js',
    },
    {
        desc: 'lifecycle：反注册不再中止已被取代的在途周期',
        file: 'dist/host/quota-service.js',
        from: `        this.registryEpoch += 1;
        const cycle = this.cycleAbort;
        this.cycleAbort = undefined;
        cycle?.abort();
        if (change.type === 'unregister')`,
        to: `        this.registryEpoch += 1;
        if (change.type === 'unregister')`,
        tests: 'test/lifecycle-live.test.js',
    },
    {
        desc: 'lifecycle：反注册后旧的所属行仍留在可见快照里',
        file: 'dist/host/quota-service.js',
        from: '        if (change.type === \'unregister\') {\n            this.hydrationRemovals?.push(change);\n            this.removeAdapterRows(change);\n        }',
        to: '        if (change.type === \'unregister\') {\n            this.hydrationRemovals?.push(change);\n        }',
        tests: 'test/lifecycle-live.test.js',
    },
    {
        desc: '长轮询：revision 未变化时错误地返回 200 而不是 304',
        file: 'dist/host/routes.js',
        from: '            if (!changed) {',
        to: '            if (false) {',
        tests: 'test/long-poll.test.js',
    },
    {
        desc: '长轮询：ETag 响应成功后退回普通 30s 定时器',
        file: 'dist-test/client/store.js',
        from: '        }, continuous ? 0 : nextDelayMs());',
        to: '        }, nextDelayMs());',
        tests: 'test/long-poll.test.js',
    },
    {
        desc: '长轮询：客户端销毁不再中止进行中的请求',
        file: 'dist-test/client/store.js',
        from: '        requestAbort.abort();',
        to: '',
        tests: 'test/long-poll.test.js',
    },
    {
        desc: '长轮询：没有 ETag 的 304 丢掉快照判别符，变成假的行文档',
        file: 'dist-test/client/api.js',
        from: '        return { snapshot: undefined, ...(etag !== undefined ? { etag } : {}) };',
        to: '        return { ...(etag !== undefined ? { etag } : {}) };',
        tests: 'test/long-poll.test.js',
    },
    {
        desc: 'hydration：持久化快照被丢弃而不是在晚到的注册间保留',
        file: 'dist/host/quota-service.js',
        from: '                    this.commitSnapshot(loaded);',
        to: '',
        tests: 'test/lifecycle-live.test.js',
    },
    {
        desc: 'lifecycle：持久化写入绕过 FIFO 队列，旧写入可能覆盖反注册',
        file: 'dist/host/quota-service.js',
        from: '        const write = this.persistQueue.then(() => this.store.save(snapshot));',
        to: '        const write = this.store.save(snapshot);',
        tests: 'test/lifecycle-live.test.js',
    },
    // ── 模型活动节流 + 防抖 + llm/stream 钩子 + 定向分组刷新 ──
    {
        desc: 'activity：前置节流在 poke 时从不触发（首次请求没有即时额度读取）',
        file: 'dist/core/activity-refresh.js',
        from: 'if (!state.inFlight && this.throttleElapsed(state.lastStartMs))',
        to: 'if (false)',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: 'activity：新的 poke 没有清除防抖定时器（静默期语义被破坏）',
        file: 'dist/core/activity-refresh.js',
        from: '        const state = this.stateFor(key);\n        this.clearDebounce(state);',
        to: '        const state = this.stateFor(key);',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: 'activity：慢读取仍在途中就触发防抖（同一供应商出现重叠运行）',
        file: 'dist/core/activity-refresh.js',
        from: 'if (state.inFlight) {',
        to: 'if (false) {',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: 'activity：待触发的防抖定时器忽略 enabled=false（关闭 activityRefresh 后仍会运行）',
        file: 'dist/core/activity-refresh.js',
        from: '            state.debounceTimer = undefined;\n            if (this.disposed || !this.isEnabled())\n                return;',
        to: '            state.debounceTimer = undefined;\n            if (this.disposed)\n                return;',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: 'activity 钩子：llm/stream 监听器不再是全局的（漏掉子作用域/子 agent 调用）',
        file: 'dist/host/activity-hook.js',
        from: '}, { global: true });',
        to: '});',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: 'activity 钩子：settle 通知被丢掉（流结束/中断时后置防抖不再重置）',
        file: 'dist/host/activity-hook.js',
        from: '    finally {\n        try {\n            onSettle();',
        to: '    finally {\n        try {\n            void onSettle;',
        tests: 'test/activity-refresh.test.js',
    },
    {
        desc: '定向刷新：分组查找忽略 rowKey 并探测第一个分组（刷新了错误的供应商）',
        file: 'dist/host/quota-service.js',
        from: 'const group = this.routeIndex().byRowKey.get(rowKey);',
        to: 'const group = this.routeIndex().byRowKey.values().next().value;',
        tests: 'test/activity-refresh.test.js',
    },
    // ── 百分比精度：Kimi 月度 2 位小数，5h/周均 1 位小数，去尾随零 ──
    {
        desc: 'precision：Kimi 月度丢失两位小数精度，退回整数取整',
        file: 'dist-test/client/QuotaRow.js',
        from: 'if (providerId === \'kimi-coding\' && (window.id === \'month\' || byLength === \'month\'))\n        return 2;',
        to: 'if (false)\n        return 2;',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'precision：5 小时/周窗口丢失一位小数精度',
        file: 'dist-test/client/QuotaRow.js',
        from: 'if (byLength === \'5h\' || byLength === \'week\')\n        return 1;',
        to: 'if (false)\n        return 1;',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'precision：固定小数位格式保留末尾零（12.80% 而不是 12.8%）',
        file: 'dist-test/client/QuotaRow.js',
        from: 'return String(Number(value.toFixed(decimals)));',
        to: 'return value.toFixed(decimals);',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'precision：5 小时/周的 id 片段回退（无 windowLengthMs 的窗口）被禁用',
        file: 'dist-test/client/QuotaRow.js',
        from: 'if (segments.includes(\'5h\') || segments.includes(\'week\') || segments.includes(\'7d\'))\n        return 1;',
        to: 'if (false)\n        return 1;',
        tests: 'test/panel-render.test.js',
    },
    // ── 热路径命名空间与路由索引性能守护 ──
    {
        desc: 'hot-path 命名空间：loader 分支被禁用，readNamespace 总落到 settings.describe',
        file: 'dist/host/namespace.js',
        from: 'if (!matchesLoaderNamespace(entry.options?.id, entry.options?.name, ns))\n                    continue;',
        to: 'if (true)\n                    continue;',
        tests: 'test/namespace-hotpath.test.js test/review-round2.test.js',
    },
    {
        desc: 'hot-path 命名空间：readNamespace 读原始 fiber.config 而非 effectiveConfig（丢失 schema 默认值）',
        file: 'dist/host/namespace.js',
        from: 'const raw = entry.fiber?.effectiveConfig ?? entry.fiber?.config ?? entry.options?.config;',
        to: 'const raw = entry.fiber?.config;',
        tests: 'test/namespace-hotpath.test.js',
    },
    {
        desc: 'hot-path 命名空间：loader 分支失败会中止 settings 兜底而不是继续',
        file: 'dist/host/namespace.js',
        from: '    catch {\n        // loader 分支失败不阻断 settings / configEditor 兜底。\n    }',
        to: '    catch { return undefined; }',
        tests: 'test/namespace-hotpath.test.js',
    },
    {
        desc: 'hot-path 路由索引：缓存被禁用，每次 poke 都重建 collectRouteGroups',
        file: 'dist/host/quota-service.js',
        from: 'if (cached !== undefined && cached.epoch === this.registryEpoch',
        to: 'if (false && cached !== undefined && cached.epoch === this.registryEpoch',
        tests: 'test/namespace-hotpath.test.js',
    },
    // ── 供应商友好的公开默认值：900s 全量轮询 / 60s 节流 / 60s 防抖 ──
    {
        desc: 'defaults：后台全量轮询默认值漂回 300s（5 分钟），而非对供应商友好的 900s',
        file: 'dist/core/throttle.js',
        from: 'export const DEFAULT_POLL_INTERVAL_SEC = 900;',
        to: 'export const DEFAULT_POLL_INTERVAL_SEC = 300;',
        tests: 'test/throttle.test.js test/settings-form.test.js',
    },
    {
        desc: 'defaults：活动节流默认值从 60s 降到 10s（对上游压力更大）',
        file: 'dist/core/activity-refresh.js',
        from: 'export const DEFAULT_ACTIVITY_THROTTLE_MS = 60_000;',
        to: 'export const DEFAULT_ACTIVITY_THROTTLE_MS = 10_000;',
        tests: 'test/settings-form.test.js',
    },
    {
        desc: 'defaults：活动防抖默认值从 60s 降到 10s',
        file: 'dist/core/activity-refresh.js',
        from: 'export const DEFAULT_ACTIVITY_DEBOUNCE_MS = 60_000;',
        to: 'export const DEFAULT_ACTIVITY_DEBOUNCE_MS = 10_000;',
        tests: 'test/settings-form.test.js',
    },
    {
        desc: 'defaults：pollIntervalSec 的 schema 默认值被改成偏离共享 900s 常量',
        file: 'dist/config.js',
        from: '.default(DEFAULT_POLL_INTERVAL_SEC)',
        to: '.default(300)',
        tests: 'test/plugin-entry.test.js',
    },
    {
        desc: '标题汇总 tooltip：无凭据分组过滤错状态（把无接口供应商算成无凭据）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'const withoutCredential = providers.filter(provider => provider.status === \'no-credential\');',
        to: 'const withoutCredential = providers.filter(provider => provider.status === \'no-api\');',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '标题汇总 tooltip：无额度接口分组被吞掉（红框第二条提示消失）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'if (withoutApi.length > 0) {',
        to: 'if (false) {',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '块间距统一：末行进度条丢失归零修饰类（块底残留 4px 内部行距破坏统一间距）',
        file: 'dist-test/client/QuotaRow.js',
        from: 'className: isLastWindow && window.blocked !== true ? \'quota-board__bar quota-board__bar--last\' : \'quota-board__bar\'',
        to: 'className: \'quota-board__bar\'',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '块间距统一：价格/倍率列表上方进度条也错误加末行归零类',
        file: 'dist-test/client/QuotaRow.js',
        from: 'index === provider.windows.length - 1 && !hasFooterAfterWindows',
        to: 'index === provider.windows.length - 1',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '标题 tooltip：Escape 退回冒泡阶段监听（overlay 下会把整个面板一起关掉）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'window.addEventListener(\'keydown\', onKeyDown, true);',
        to: 'window.addEventListener(\'keydown\', onKeyDown);',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '百分比自定义 tooltip：行组件不再把正文传给 PercentTooltip（悬停无内容）',
        file: 'dist-test/client/QuotaRow.js',
        from: 'text: tooltipText,',
        to: 'text: undefined,',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '百分比自定义 tooltip：触发器重新带上原生 title（浏览器 alt 提示框回归）',
        file: 'dist-test/client/PercentTooltip.js',
        from: 'className: "quota-board__row-percent",',
        to: 'className: "quota-board__row-percent", title: text,',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '百分比自定义 tooltip：Escape 退回 document 冒泡监听（overlay 下连面板一起关）',
        file: 'dist-test/client/PercentTooltip.js',
        from: 'window.addEventListener(\'keydown\', onKeyDown, true);',
        to: 'window.addEventListener(\'keydown\', onKeyDown);',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: '供应商箭头一致性：折叠与展开的官方 chevron 方向接反',
        file: 'dist-test/client/QuotaRow.js',
        from: 'const iconId = collapsed ? \'dsw-icon-chevron-right-outline-regular\' : \'dsw-icon-chevron-down-outline-regular\';',
        to: 'const iconId = collapsed ? \'dsw-icon-chevron-down-outline-regular\' : \'dsw-icon-chevron-right-outline-regular\';',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标偏好：解析器把非布尔真值也当成合法布尔（脏存储误判为显示）',
        file: 'dist-test/client/panel-prefs.js',
        from: 'return typeof value === \'boolean\' ? value : undefined;',
        to: 'return Boolean(value);',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'GitHub 图标偏好：读取存储时忽略 false 永远返回默认显示（刷新后隐藏失效）',
        file: 'dist-test/client/panel-prefs.js',
        from: 'return parseShowGithubLink(JSON.parse(raw)) ?? DEFAULT_SHOW_GITHUB_LINK;',
        to: 'return DEFAULT_SHOW_GITHUB_LINK;',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'GitHub 图标偏好：setShow 不写 localStorage（重开浏览器后隐藏选择丢失）',
        file: 'dist-test/client/panel-prefs.js',
        from: 'writeStoredShowGithubLink(storage, show);',
        to: 'if (false) writeStoredShowGithubLink(storage, show);',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'GitHub 图标偏好：切换时不通知订阅者（设置里点了但面板标题不动）',
        file: 'dist-test/client/panel-prefs.js',
        from: 'for (const listener of listeners)',
        to: 'for (const listener of [])',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'GitHub 图标偏好：refresh 不从存储重读（跨标签页同步失效）',
        file: 'dist-test/client/panel-prefs.js',
        from: 'update(readStoredShowGithubLink(storage));',
        to: 'update(current);',
        tests: 'test/panel-prefs.test.js',
    },
    {
        desc: 'GitHub 图标偏好：标题 portal 忽略 showGithubLink=false（隐藏后图标仍在）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'targets !== null && showGithubLink ?',
        to: 'targets !== null ?',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标偏好：QuotaPanel 写死传 true 给标题组件（忽略偏好）',
        file: 'dist-test/client/QuotaPanel.js',
        from: 'showGithubLink: showGithubLink',
        to: 'showGithubLink: true',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标偏好：main 不把共享偏好实例传给设置卡片（两边失联）',
        file: 'dist-test/client/main.js',
        from: 'registerQuotaSettings(inner, LOCALE_NAMESPACE, githubLinkPref);',
        to: 'registerQuotaSettings(inner, LOCALE_NAMESPACE);',
        tests: 'test/client-entry.test.js',
    },
    {
        desc: '设置槽：包详情配置挂回 plugins.item（额度面板重新混进内置插件分组）',
        file: 'dist-test/client/QuotaSettings.js',
        from: 'name: \'plugins.bundle.config\',',
        to: 'name: \'plugins.item\',',
        tests: 'test/settings-form.test.js',
    },
    {
        desc: '设置槽：包详情配置 key 写成行 key（包详情页找不到自己的配置）',
        file: 'dist-test/client/QuotaSettings.js',
        from: 'key: QUOTA_SETTINGS_BUNDLE_KEY,',
        to: 'key: QUOTA_SETTINGS_ROW_KEY,',
        tests: 'test/settings-form.test.js',
    },
    {
        desc: 'GitHub 图标偏好：设置 Switch 的 checked 写死 true（开关拨不动）',
        file: 'dist-test/client/QuotaSettings.js',
        from: 'checked: show, onChange: (next) => { props.setShowGithubLink(next); }',
        to: 'checked: true, onChange: (next) => { props.setShowGithubLink(next); }',
        tests: 'test/settings-form.test.js',
    },
    {
        desc: 'GitHub 图标 tooltip：链接重新带上原生 title（自定义双行提示与浏览器提示双重弹出）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'className: "quota-board__github-link", href: url,',
        to: 'className: "quota-board__github-link", title: label, href: url,',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标 tooltip：关闭引导副行永远不渲染（用户看不到在哪关闭图标）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'hint === undefined || hint === \'\' ? null :',
        to: 'true ? null :',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标 tooltip：标题组件不把 githubHint 传给链接 tooltip（副行丢失）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'createPortal(_jsx(TitleGithubLink, { label: githubLabel, hint: githubHint }), targets.heading)',
        to: 'createPortal(_jsx(TitleGithubLink, { label: githubLabel }), targets.heading)',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标 tooltip：QuotaPanel 不传本地化关闭引导词条',
        file: 'dist-test/client/QuotaPanel.js',
        from: 'githubHint: t(\'section.githubHideHint\'),',
        to: 'githubHint: undefined,',
        tests: 'test/panel-render.test.js',
    },
    {
        desc: 'GitHub 图标 tooltip：自身 Escape 退回冒泡监听（overlay 下按 Esc 连面板一起关）',
        file: 'dist-test/client/SectionTitleExtras.js',
        from: 'window.addEventListener(\'keydown\', onLinkKeyDown, true);',
        to: 'window.addEventListener(\'keydown\', onLinkKeyDown);',
        tests: 'test/panel-render.test.js',
    },
];

log(`# 变异检查 —— 测试真的守住了这些接线吗？（${new Date().toISOString()}）`);
log('');
log('每个变异都会就地改写一份构建产物（dist/ 或 dist-test/），运行归属的测试文件，然后还原产物。变异后测试仍然全绿，说明该属性无人守护。最后一步会从源码重建并重跑整套测试。');
log('');

let unguarded = 0;
let skipped = 0;
for (const testCase of cases) {
    const path = join(root, testCase.file);
    const original = readFileSync(path, 'utf8');
    log(`## ${testCase.desc}`);
    log(`   file: ${testCase.file}`);
    if (!original.includes(testCase.from)) {
        log('   已跳过（在编译产物中未找到匹配模式）');
        log('');
        skipped += 1;
        continue;
    }
    const mutated = testCase.all === true
        ? original.split(testCase.from).join(testCase.to)
        : original.replace(testCase.from, testCase.to);
    writeFileSync(path, mutated, 'utf8');
    try {
        const result = runTests(testCase.tests);
        log(`   exit=${result.code} pass=${result.pass ?? '?'} fail=${result.fail ?? '?'}`);
        for (const failure of result.failures) log(`   变红：${failure}`);
        if (result.code === 0) unguarded += 1;
    }
    finally {
        writeFileSync(path, original, 'utf8');
    }
    log('');
}

log('## 还原：从源码全量重建 + 跑完整测试套件');
// 这里用 npm：本检出的 node_modules/@deepseek-ai 是指向 staging 发布版
// 的符号链接。pnpm 的依赖校验可能经由该符号链接自动安装本包的
// 0.2.x devDependencies，覆盖正在运行的 0.3.0 发布版；
// npm run 只执行脚本本身。
const rebuild = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
const rebuildTest = spawnSync('npm', ['run', 'build:test'], { cwd: root, encoding: 'utf8' });
const final = spawnSync(process.execPath, ['--test', 'test/**/*.test.js'], { cwd: root, encoding: 'utf8' });
const finalOutput = `${final.stdout ?? ''}${final.stderr ?? ''}`;
if (rebuild.status !== 0 || rebuildTest.status !== 0) log('   重建失败');
for (const line of finalOutput.split('\n').filter(entry => /^ℹ (tests|pass|fail)/.test(entry))) log(line);

log('');
log(`用例数：${String(cases.length)}；未被守护：${String(unguarded)}；已跳过：${String(skipped)}`);
log(unguarded === 0 && skipped === 0 && final.status === 0 ? '全部变异均被测试捕获' : '存在未被测试捕获的变异');

if (outPath !== undefined) {
    // 创建父目录：记录文件的位置由调用方选择，
    // 目录缺失不应让一次全绿运行变成崩溃。
    const target = join(root, outPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${lines.join('\n')}\n`, 'utf8');
}
process.exit(unguarded === 0 && skipped === 0 && final.status === 0 ? 0 : 1);
