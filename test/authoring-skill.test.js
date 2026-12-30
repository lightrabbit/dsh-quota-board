/**
 * 随包内置的 quota-adapter-authoring skill：
 * - 资源卫生：简短的中文 SKILL.md，带清晰的契约与凭据安全边界、
 *   不含实验期限制或供应商专属接口素材；
 * - 运行时通过真实 Cordis `skills` 注册表完成发现，带
 *   `enabled: false`、modelInvocable 元数据、正文与 resourceBase；
 * - 通用 init 脚本生成完全合成的仅 Host 半 bundle，它运行
 *   自己的生产 Cordis fixture 并通过机械式 verify 脚本；
 * - init 拒绝非空目标、指向宿主插件目录内的目标以及缺失 rowGroup 元数据；
 * - 在模拟「从发布包安装、无 .git 无 src/」的纯包目录里也能离线完成生成与验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Context } from '@deepseek-ai/cordis';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as pluginModule from '../dist/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = join(ROOT, 'skills', 'quota-adapter-authoring');
const SKILL_MD = join(SKILL_DIR, 'SKILL.md');
const INIT_SCRIPT = join(SKILL_DIR, 'scripts', 'init-adapter.mjs');
const VERIFY_SCRIPT = join(SKILL_DIR, 'scripts', 'verify-adapter.mjs');
const SKILL_NAME = 'quota-adapter-authoring';

// 构造禁用词，但不把它们原样写进本测试文件。
const FORBIDDEN = [
    ['c', 'p', 'a'].join(''),
    ['hot', 'u'].join(''),
    ['deep', 'seek'].join(''),
    ['open', 'ai'].join(''),
    ['anth', 'ropic'].join(''),
    'moonshot',
    'kimi',
    'minimax',
    'glm',
    'qwen',
    'openrouter',
    'siliconflow',
    'zenmux',
    'codex',
];

async function walkFiles(dir, prefix = '') {
    const files = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const rel = prefix === '' ? entry.name : join(prefix, entry.name);
        const full = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...await walkFiles(full, rel));
        else files.push({ rel, full });
    }
    return files;
}

function runNode(script, args, options = {}) {
    return spawnSync(process.execPath, [script, ...args], {
        cwd: options.cwd ?? ROOT,
        env: { ...process.env, ...(options.env ?? {}) },
        encoding: 'utf8',
        timeout: options.timeout ?? 120_000,
    });
}

function initArgs(target, overrides = {}) {
    const values = {
        package: 'quota-adapter-synthetic',
        adapter: 'synthetic-adapter',
        display: 'Synthetic Adapter',
        route: ['synthetic-a', 'synthetic-b'],
        env: 'SYNTHETIC_API_KEY',
        rowGroup: 'synthetic-shared-account',
        ...overrides,
    };
    const args = [
        '--target',
        target,
        '--package',
        values.package,
        '--adapter',
        values.adapter,
        '--display',
        values.display,
        '--env',
        values.env,
    ];
    for (const route of Array.isArray(values.route) ? values.route : [values.route]) {
        args.push('--route', route);
    }
    if (values.rowGroup !== undefined) args.push('--rowGroup', values.rowGroup);
    return args;
}

test('skill resources: short Chinese manual, hard stop conditions, no supplier-specific interface data', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.exports['./skills/*'], './skills/*');
    assert.equal(pkg.files.includes('skills/'), true);
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-skill'], '>=0.3.0-rc.1 <0.5.0-0');
    assert.equal(pkg.devDependencies['@deepseek-ai/dsh-skill'], '0.3.0-rc.4');

    const files = await walkFiles(SKILL_DIR);
    assert.equal(files.some(file => file.rel === 'SKILL.md'), true);
    for (const required of [
        'scripts/init-adapter.mjs',
        'scripts/verify-adapter.mjs',
        'references/contract.md',
        'references/testing.md',
        'references/upstream-change.md',
        'assets/templates/package.json.tpl',
        'assets/templates/cordis.patch.yml.tpl',
        'assets/templates/src/index.js.tpl',
        'assets/templates/src/http.js.tpl',
        'assets/templates/src/adapter.js.tpl',
        'assets/templates/test/fixture.test.mjs.tpl',
        'assets/templates/README.md.tpl',
    ]) {
        assert.equal(files.some(file => file.rel === required), true, `missing skill resource ${required}`);
    }

    const manual = await readFile(SKILL_MD, 'utf8');
    assert.ok(manual.split(/\r?\n/).length < 200, 'SKILL.md must stay under 200 lines');
    for (const phrase of [
        '不凭空编造',
        '--rowGroup',
        'dist/core/providers',
        '不要修改已安装的宿主插件目录',
        'references/upstream-change.md',
        '外部优先于内置',
        '未经用户允许绝不点赞或评论',
    ]) {
        assert.ok(manual.includes(phrase), `SKILL.md is missing expected guidance: ${phrase}`);
    }
    for (const retired of [
        '没有独立供应商 API 文档则停止',
        '不得从主仓历史寻找供应商实现',
        '只改两处',
        '主仓',
    ]) {
        assert.equal(manual.includes(retired), false, `SKILL.md must not carry retired test-only constraint: ${retired}`);
    }
    assert.ok(manual.includes('--rowGroup'), 'SKILL.md must explain the rowGroup option');
    assert.ok(manual.includes('scripts/init-adapter.mjs'));
    assert.ok(manual.includes('scripts/verify-adapter.mjs'));

    for (const file of files) {
        const content = await readFile(file.full, 'utf8');
        for (const word of FORBIDDEN) {
            assert.equal(
                new RegExp(`\\b${word}\\b`, 'i').test(content),
                false,
                `${file.rel} contains a forbidden built-in adapter/supplier word`,
            );
        }
        for (const match of content.matchAll(/https?:\/\/[^\s)'"`]+/g)) {
            const host = new URL(match[0]).hostname;
            // 允许本插件上游仓库自身的 issue/PR 链接（社区协同流程需要），但仍禁止任何供应商或第三方 URL。
            const isUpstreamRepoUrl = host === 'github.com'
                && match[0].startsWith('https://github.com/lightrabbit/dsh-quota-board');
            const isUpstreamApiUrl = host === 'api.github.com'
                && (match[0].startsWith('https://api.github.com/repos/lightrabbit/dsh-quota-board')
                    || match[0].startsWith('https://api.github.com/search/issues'));
            assert.ok(
                host === 'api.example.test' || host.endsWith('.test') || isUpstreamRepoUrl || isUpstreamApiUrl,
                `${file.rel} contains non-synthetic and non-upstream URL ${match[0]}`,
            );
        }
    }
});

test('skill registry: enabled=false root plugin registers the skill; list/get exposes modelInvocable, content and resourceBase', async () => {
    const root = new Context();
    const skillsFiber = await root.plugin(SkillRegistry);
    const pluginFiber = await root.plugin(pluginModule, { enabled: false });
    try {
        const skills = root.get('skills');
        const list = await skills.list();
        const summary = list.find(entry => entry.name === SKILL_NAME);
        assert.ok(summary !== undefined, 'quota-adapter-authoring must be discoverable while polling is disabled');
        assert.equal(summary.invocation.modelInvocable, true);
        assert.equal(summary.invocation.userInvocable, true);
        assert.equal(summary.source, 'bundled');
        assert.equal(summary.resourceBase?.kind, 'directory');
        assert.equal(resolve(summary.resourceBase.path), SKILL_DIR);
        assert.equal(resolve(summary.resourceBase.path, 'SKILL.md'), SKILL_MD);
        assert.equal(summary.path, SKILL_MD);

        const definition = await skills.get(SKILL_NAME);
        assert.ok(definition !== undefined);
        assert.equal(definition.content, await readFile(SKILL_MD, 'utf8'));
        assert.ok(definition.content.includes('scripts/verify-adapter.mjs'));
        assert.equal(definition.content.includes('不得从主仓历史寻找供应商实现'), false);
        assert.equal(resolve(definition.resourceBase.path), SKILL_DIR);

        await pluginFiber.dispose();
        const after = await skills.list();
        assert.equal(after.some(entry => entry.name === SKILL_NAME), false, 'skill is withdrawn with the plugin fiber');
    }
    finally {
        await skillsFiber.dispose();
        await root.fiber.dispose();
    }
});

test('skill registry: a skills service mounted after the plugin still receives the authoring skill', async () => {
    const root = new Context();
    const pluginFiber = await root.plugin(pluginModule, { enabled: false });
    const skillsFiber = await root.plugin(SkillRegistry);
    try {
        const list = await root.get('skills').list();
        assert.equal(list.some(entry => entry.name === SKILL_NAME), true);
    }
    finally {
        await skillsFiber.dispose();
        await pluginFiber.dispose();
        await root.fiber.dispose();
    }
});

test('skill init: generates a fully synthetic Host-only bundle whose production fixture and verify pass', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-init-'));
    const target = join(dir, 'synthetic-bundle');
    try {
        const init = runNode(INIT_SCRIPT, initArgs(target));
        assert.equal(init.status, 0, `init failed:\n${init.stdout}\n${init.stderr}`);
        for (const rel of [
            'package.json',
            'cordis.patch.yml',
            'src/index.js',
            'src/http.js',
            'src/adapter.js',
            'test/fixture.test.mjs',
            'README.md',
        ]) {
            assert.equal(existsSync(join(target, rel)), true, `generated missing ${rel}`);
        }
        const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
        assert.equal(pkg.name, 'quota-adapter-synthetic');
        assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
        assert.equal(pkg.dsh.client, undefined);
        assert.equal(pkg.engines.dsh, '>=0.3.0-rc.1 <0.5.0-0', 'generated manifest inherits host engines.dsh for DSH version gate');
        assert.equal(pkg.peerDependencies['dsh-quota-board'] !== undefined, true);
        assert.match(pkg.peerDependencies['dsh-quota-board'], /^>=\d+\.\d+\.\d+.* <1\.0\.0$/, 'peer range follows the host version without a hardcoded ceiling');
        const adapter = await readFile(join(target, 'src/adapter.js'), 'utf8');
        assert.ok(adapter.includes('"synthetic-adapter"'));
        assert.ok(adapter.includes('["synthetic-a","synthetic-b"]'));
        assert.ok(adapter.includes('"synthetic-shared-account"'));
        assert.ok(adapter.includes('"SYNTHETIC_API_KEY"'));
        assert.ok(adapter.includes('https://api.example.test/v1/quota'));
        const patch = await readFile(join(target, 'cordis.patch.yml'), 'utf8');
        assert.ok(patch.includes(pkg.name));

        const generatedTest = spawnSync(process.execPath, ['--test', 'test/fixture.test.mjs'], {
            cwd: target,
            env: { ...process.env, DSH_QUOTA_BOARD_ROOT: ROOT },
            encoding: 'utf8',
            timeout: 120_000,
        });
        assert.equal(generatedTest.status, 0, `generated project tests failed:\n${generatedTest.stdout}\n${generatedTest.stderr}`);

        const verify = runNode(VERIFY_SCRIPT, ['--target', target], { env: { DSH_QUOTA_BOARD_ROOT: ROOT } });
        assert.equal(verify.status, 0, `verify failed:\n${verify.stdout}\n${verify.stderr}`);
        assert.match(verify.stdout, /verify-adapter: 校验通过/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('skill override: generated bundle overrides a single-route built-in adapter and restores it after unload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-override-one-'));
    const target = join(dir, 'override-one');
    try {
        const init = runNode(INIT_SCRIPT, initArgs(target, {
            package: 'quota-adapter-override-one',
            adapter: 'kimi-coding',
            display: 'Kimi For Coding Hotfix',
            route: ['kimi-coding'],
            env: 'QUOTA_API_KEY',
            rowGroup: undefined,
        }));
        assert.equal(init.status, 0, `init failed:\n${init.stdout}\n${init.stderr}`);

        const verify = runNode(VERIFY_SCRIPT, ['--target', target], { env: { DSH_QUOTA_BOARD_ROOT: ROOT } });
        assert.equal(verify.status, 0, `override verify failed:\n${verify.stdout}\n${verify.stderr}`);
        assert.match(verify.stdout, /verify-adapter: 校验通过/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('skill override: expanding a non-rowGroup built-in multi-route match in adapter.js still passes verify', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-override-multi-'));
    const target = join(dir, 'override-multi');
    try {
        const init = runNode(INIT_SCRIPT, initArgs(target, {
            package: 'quota-adapter-override-multi',
            adapter: 'deepseek',
            display: 'DeepSeek Hotfix',
            route: ['deepseek'],
            env: 'DEEPSEEK_API_KEY',
            rowGroup: undefined,
        }));
        assert.equal(init.status, 0, `init failed:\n${init.stdout}\n${init.stderr}`);

        // 模拟创作者按 SKILL.md 指引把单路由骨架扩展为内置完整的非 rowGroup 多路由声明。
        const adapterPath = join(target, 'src', 'adapter.js');
        const originalAdapter = await readFile(adapterPath, 'utf8');
        assert.ok(originalAdapter.includes('export const ROUTE_IDS = ["deepseek"]'));
        await writeFile(adapterPath, originalAdapter.replace(
            'export const ROUTE_IDS = ["deepseek"]',
            'export const ROUTE_IDS = ["deepseek", "deepseek-official"]',
        ));

        const verify = runNode(VERIFY_SCRIPT, ['--target', target], { env: { DSH_QUOTA_BOARD_ROOT: ROOT } });
        assert.equal(verify.status, 0, `multi-route override verify failed:\n${verify.stdout}\n${verify.stderr}`);
        assert.match(verify.stdout, /verify-adapter: 校验通过/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('skill init: refuses non-empty targets, targets inside the plugin package, and multi-route without rowGroup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-refuse-'));
    try {
        const nonEmpty = join(dir, 'non-empty');
        await mkdir(nonEmpty, { recursive: true });
        await writeFile(join(nonEmpty, 'placeholder'), 'x');
        const first = runNode(INIT_SCRIPT, initArgs(nonEmpty));
        assert.notEqual(first.status, 0);
        assert.match(first.stderr, /非空|拒绝覆盖/);
        assert.deepEqual(await readdir(nonEmpty), ['placeholder'], 'refused init must not modify the non-empty target');
        assert.equal(existsSync(join(nonEmpty, 'package.json')), false);

        const inside = runNode(INIT_SCRIPT, initArgs(ROOT));
        assert.notEqual(inside.status, 0);
        assert.match(inside.stderr, /插件包目录内部/);

        const missingGroup = join(dir, 'missing-group');
        const noGroup = runNode(INIT_SCRIPT, initArgs(missingGroup, { rowGroup: undefined }));
        assert.notEqual(noGroup.status, 0);
        assert.match(noGroup.stderr, /--rowGroup/);
        assert.equal(existsSync(missingGroup), false);

        const unknown = runNode(INIT_SCRIPT, [...initArgs(join(dir, 'unknown')), '--bogus', 'x']);
        assert.notEqual(unknown.status, 0);
        assert.match(unknown.stderr, /未知参数/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('skill verify: rejects a credential-shaped literal without echoing its value', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-verify-negative-'));
    const target = join(dir, 'bundle');
    try {
        const init = runNode(INIT_SCRIPT, initArgs(target));
        assert.equal(init.status, 0, init.stderr);
        const syntheticKeyShape = ['sk-', 'QAONLY', '0123456789abcdef'].join('');
        await writeFile(join(target, 'test', 'leaked-fixture.txt'), `credential: ${syntheticKeyShape}\n`);
        const verify = runNode(VERIFY_SCRIPT, ['--target', target], { env: { DSH_QUOTA_BOARD_ROOT: ROOT } });
        assert.notEqual(verify.status, 0);
        assert.match(verify.stderr, /疑似凭据/);
        assert.equal(verify.stderr.includes(syntheticKeyShape), false, 'verify must not echo the matched value');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('skill published shape: init + verify work from an installed package with no .git, no src and no NODE_PATH', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    const dir = await mkdtemp(join(tmpdir(), 'quota-authoring-published-'));
    try {
        const fakeProfile = join(dir, 'profile');
        const fakePkg = join(fakeProfile, 'node_modules', pkg.name);
        await mkdir(fakePkg, { recursive: true });
        for (const rel of ['package.json', 'cordis.patch.yml', 'dist', 'skills', 'locale']) {
            await cp(join(ROOT, rel), join(fakePkg, rel), { recursive: true });
        }
        // 模拟 profile 给插件包提供的 peerDependencies 解析（不依赖全局 NODE_PATH）。
        for (const dep of Object.keys(pkg.peerDependencies ?? {})) {
            const source = join(ROOT, 'node_modules', dep);
            if (!existsSync(source)) continue;
            const destination = join(fakeProfile, 'node_modules', dep);
            await mkdir(dirname(destination), { recursive: true });
            await symlink(source, destination, 'dir');
        }
        assert.equal(existsSync(join(fakePkg, '.git')), false);
        assert.equal(existsSync(join(fakePkg, 'src')), false, 'published package must not contain src/');

        // 模拟一个用户的普通工作区（与插件包目录完全不同、也不在 checkout 内）。
        const userWorkspace = join(dir, 'user-workspace');
        await mkdir(userWorkspace, { recursive: true });
        const cleanEnv = { ...process.env };
        delete cleanEnv.DSH_QUOTA_BOARD_ROOT;
        delete cleanEnv.NODE_PATH;

        const target = join(userWorkspace, 'generated-adapter');
        const fakeScripts = join(fakePkg, 'skills', 'quota-adapter-authoring', 'scripts');
        const init = spawnSync(process.execPath, [join(fakeScripts, 'init-adapter.mjs'), ...initArgs('generated-adapter')], {
            cwd: userWorkspace,
            env: cleanEnv,
            encoding: 'utf8',
            timeout: 120_000,
        });
        assert.equal(init.status, 0, `init from published package failed:\n${init.stdout}\n${init.stderr}`);

        const verify = spawnSync(process.execPath, [join(fakeScripts, 'verify-adapter.mjs'), '--target', target], {
            cwd: userWorkspace,
            env: cleanEnv,
            encoding: 'utf8',
            timeout: 180_000,
        });
        assert.equal(verify.status, 0, `verify from published package failed:\n${verify.stdout}\n${verify.stderr}`);
        assert.match(verify.stdout, /verify-adapter: 校验通过/);

        // 反向护栏：若宿主路径环境变量被误指到 $HOME/父目录（无 dist/index.js），应立即明确拒绝而不是全盘哈希误伤。
        const badRoot = spawnSync(process.execPath, [join(fakeScripts, 'verify-adapter.mjs'), '--target', target], {
            cwd: userWorkspace,
            env: { ...cleanEnv, DSH_QUOTA_BOARD_ROOT: dir },
            encoding: 'utf8',
            timeout: 30_000,
        });
        assert.notEqual(badRoot.status, 0);
        assert.match(badRoot.stderr, /不是已构建的插件包根目录/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
