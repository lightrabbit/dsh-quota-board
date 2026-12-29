/**
 * 发布辅助脚本的离线测试：版本推导、registry 查询、候选包哈希与清单校验。
 * 全部使用合成 fixture 与 fake fetch，绝不访问真实 npm registry 或触发 git 写操作。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { parseReleaseSpec, resolveNextVersion } from '../scripts/prepare-release.mjs';
import { buildPublishArgs, PUBLISH_DIST_TAG, parseStageResult, queryRegistryVersion, tarballFileName, verifyPackage } from '../scripts/publish-candidate.mjs';
import { checkPackedManifest, collectRelativeLinks, repositorySlug, verifyCandidateTarball } from '../scripts/verify-release.mjs';

// 造一个符合 npm 目录布局（package/...）的合成 tgz，避免测试触发真实 npm pack 或构建。
function makeFakeTarball(dir, name, version, files = ['package.json']) {
    const staging = join(dir, 'staging');
    for (const rel of files) {
        const full = join(staging, 'package', rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, rel === 'package.json' ? JSON.stringify({ name, version }) : `fixture: ${rel}\n`);
    }
    const tgz = join(dir, tarballFileName(name, version));
    execFileSync('tar', ['-czf', tgz, '-C', staging, 'package']);
    const bytes = readFileSync(tgz);
    return { tgz, sha256: createHash('sha256').update(bytes).digest('hex') };
}

test('发布脚本：参数解析兼容 pnpm 保留 -- 与 npm 去掉 -- 两种转发，拒绝缺参多参', () => {
    assert.equal(parseReleaseSpec(['0.3.0-rc.2']), '0.3.0-rc.2');
    assert.equal(parseReleaseSpec(['--', '0.3.0-rc.2']), '0.3.0-rc.2');
    assert.equal(parseReleaseSpec(['--', 'patch']), 'patch');
    assert.throws(() => parseReleaseSpec([]), /用法/);
    assert.throws(() => parseReleaseSpec(['--']), /用法/);
    assert.throws(() => parseReleaseSpec(['0.3.0-rc.2', 'extra']), /用法/);
});

test('发布脚本：版本号推导支持 bump 关键字、显式预发布号并拒绝回退、同版本与非法输入', () => {
    assert.equal(resolveNextVersion('0.2.2-rc.5', 'patch'), '0.2.3');
    assert.equal(resolveNextVersion('0.2.2-rc.5', 'minor'), '0.3.0');
    assert.equal(resolveNextVersion('0.2.2-rc.5', 'major'), '1.0.0');
    assert.equal(resolveNextVersion('0.3.0-rc.1', '0.3.0-rc.2'), '0.3.0-rc.2');
    assert.equal(resolveNextVersion('0.3.0-rc.9', '0.3.0-rc.10'), '0.3.0-rc.10');
    assert.equal(resolveNextVersion('0.3.0-rc.1', '0.3.0'), '0.3.0');
    assert.throws(() => resolveNextVersion('0.2.2', '0.2.1'), /必须高于当前版本/);
    assert.throws(() => resolveNextVersion('0.3.0-rc.2', '0.3.0-rc.1'), /必须高于当前版本/);
    assert.throws(() => resolveNextVersion('0.3.0-rc.2', '0.3.0-rc.2'), /必须高于当前版本/);
    assert.throws(() => resolveNextVersion('0.3.0', '0.3.0-rc.9'), /必须高于当前版本/);
    assert.throws(() => resolveNextVersion('0.2.2', 'latest'), /无法识别的版本参数/);
});

test('发布脚本：tarball 命名兼容 scoped 与普通包名', () => {
    assert.equal(tarballFileName('dsh-demo', '1.2.3'), 'dsh-demo-1.2.3.tgz');
    assert.equal(tarballFileName('@scope/dsh-demo', '1.2.3'), 'scope-dsh-demo-1.2.3.tgz');
});

test('发布脚本：npm stage publish 参数显式携带 --tag（预发布缺 --tag 会被 npm 拒绝）与 provenance', () => {
    assert.equal(PUBLISH_DIST_TAG, 'latest');
    const args = buildPublishArgs('/tmp/candidate/dsh-quota-board-0.3.0-rc.2.tgz');
    assert.deepEqual(args, [
        'exec',
        '--yes',
        '--ignore-scripts',
        '--package',
        'npm@11.15.0',
        '--',
        'npm',
        'stage',
        'publish',
        '/tmp/candidate/dsh-quota-board-0.3.0-rc.2.tgz',
        '--provenance',
        '--tag',
        'latest',
        '--json',
    ]);
    assert.deepEqual(buildPublishArgs('/tmp/candidate/x.tgz', 'next').slice(-3), ['--tag', 'next', '--json']);
});

test('发布脚本：暂存结果解析核对 stageId 与上传完整性，拒绝篡改或残缺输出', () => {
    const integrity = 'sha512-' + 'A'.repeat(86) + '==';
    const goodJson = JSON.stringify({ id: 'pkg@0.3.0-rc.2', version: '0.3.0-rc.2', integrity, shasum: 'abc123', stageId: 'stage-uuid-1' });
    // 外层 npm exec 可能在 JSON 前后打印额外提示行，解析器应只取 JSON 主体。
    const wrapped = `notice: running stage publish\n${goodJson}\n`;
    assert.deepEqual(parseStageResult(wrapped, integrity), { stageId: 'stage-uuid-1', integrity, shasum: 'abc123' });

    assert.throws(() => parseStageResult(goodJson, 'sha512-other'), /与审批候选 .* 不一致/);
    assert.throws(() => parseStageResult(JSON.stringify({ integrity }), integrity), /缺少有效的 stageId/);
    assert.throws(() => parseStageResult('没有 JSON 输出', integrity), /未找到 JSON 结果/);
    assert.throws(() => parseStageResult('{broken json}', integrity), /JSON 结果解析失败/);
});

test('发布脚本：registry 查询严格区分 404 未发布、200 已发布与其它异常状态码', async () => {
    const fake404 = async () => new Response('{"error":"Not found"}', { status: 404 });
    assert.equal(await queryRegistryVersion('pkg-x', '1.0.0', fake404), null);

    const dist = { integrity: 'sha512-abc', signatures: [{ keyid: 'k', sig: 's' }] };
    const fake200 = async (url) => {
        assert.equal(url, 'https://registry.npmjs.org/pkg-x/1.0.0');
        return Response.json({ name: 'pkg-x', version: '1.0.0', dist });
    };
    assert.deepEqual(await queryRegistryVersion('pkg-x', '1.0.0', fake200), dist);

    const fakeScoped = async (url) => {
        assert.equal(url, 'https://registry.npmjs.org/@scope%2fpkg/1.0.0');
        return Response.json({ name: '@scope/pkg', version: '1.0.0', dist });
    };
    assert.deepEqual(await queryRegistryVersion('@scope/pkg', '1.0.0', fakeScoped), dist);

    const fakeMismatch = async () => Response.json({ name: 'other-pkg', version: '1.0.0', dist });
    await assert.rejects(() => queryRegistryVersion('pkg-x', '1.0.0', fakeMismatch), /名称、版本或完整性字段不符/);

    const fake500 = async () => new Response('oops', { status: 500 });
    await assert.rejects(() => queryRegistryVersion('pkg-x', '1.0.0', fake500), /HTTP 500/);
});

test('发布脚本：候选包哈希、文件名与内部版本任何一项不符都会拒绝', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qb-release-test-'));
    try {
        const { tgz, sha256 } = makeFakeTarball(dir, 'dsh-demo', '1.0.0');
        const ok = verifyPackage(tgz, '1.0.0', sha256, 'dsh-demo');
        assert.ok(ok.integrity.startsWith('sha512-'));

        assert.throws(() => verifyPackage(tgz, '1.0.0', '0'.repeat(64), 'dsh-demo'), /SHA-256 与审批前记录不符/);
        assert.throws(() => verifyPackage(tgz, '1.0.1', sha256, 'dsh-demo'), /文件名与预期/);
        assert.throws(() => verifyPackage(join(dir, 'missing.tgz'), '1.0.0', sha256, 'dsh-demo'), /候选包不存在/);
        assert.throws(() => verifyPackage(tgz, '1.0.0', sha256, 'other-name'), /文件名与预期/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('发布脚本：仓库归属解析拒绝非 GitHub URL', () => {
    assert.equal(repositorySlug({ repository: { url: 'git+https://github.com/owner/repo.git' } }), 'owner/repo');
    assert.throws(() => repositorySlug({ repository: { url: 'https://example.com/a/b' } }), /repository/);
});

function goodPackFiles() {
    return [
        'dist/index.js',
        'dist/index.d.ts',
        'dist/client.js',
        'dist/contract/index.js',
        'cordis.patch.yml',
        'locale/zh.json',
        'locale/en.json',
        'icon.svg',
        'skills/quota-adapter-authoring/SKILL.md',
        'skills/quota-adapter-authoring/scripts/init-adapter.mjs',
        'skills/quota-adapter-authoring/scripts/verify-adapter.mjs',
        'package.json',
        'docs/API.md',
        'README.md',
        'LICENSE',
    ];
}

function goodPackFixture() {
    return {
        name: 'dsh-demo',
        version: '1.0.0',
        files: goodPackFiles().map(path => ({ path })),
    };
}

function goodPkgFixture() {
    return {
        name: 'dsh-demo',
        version: '1.0.0',
        exports: {
            '.': './dist/index.js',
            './contract': { default: './dist/contract/index.js' },
            './locale/*.json': './locale/*.json',
        },
    };
}

test('发布脚本：打包清单必须含运行时与 skill 文件、README 相对链接随包分发且不含禁带文件', () => {
    const pkg = goodPkgFixture();
    const readmeText = '安装见文档：[API](./docs/API.md)，许可证：[MIT](./LICENSE)。外链 [x](https://example.com/a) 不检查。';
    const repoFiles = new Set(['README.md', 'LICENSE', 'docs/API.md']);

    checkPackedManifest(goodPackFixture(), { pkg, readmeText, repoFiles });

    // 链接存在但对应文档未打进包 → 必须报错。
    const missingDocPack = goodPackFixture();
    missingDocPack.files = missingDocPack.files.filter(f => f.path !== 'docs/API.md');
    assert.throws(() => checkPackedManifest(missingDocPack, { pkg, readmeText, repoFiles }), /未随 npm 包分发/);

    // 链接指向仓库里根本不存在的死链 → 必须报错。
    assert.throws(
        () => checkPackedManifest(goodPackFixture(), { pkg, readmeText: '[死链](./docs/GONE.md)', repoFiles }),
        /仓库中不存在的路径/,
    );

    // 漏掉 skill 手册、脚手架或校验脚本 → 必须报错。
    for (const skillFile of ['skills/quota-adapter-authoring/SKILL.md', 'skills/quota-adapter-authoring/scripts/init-adapter.mjs', 'skills/quota-adapter-authoring/scripts/verify-adapter.mjs']) {
        const missingSkillPack = goodPackFixture();
        missingSkillPack.files = missingSkillPack.files.filter(f => f.path !== skillFile);
        assert.throws(() => checkPackedManifest(missingSkillPack, { pkg, readmeText, repoFiles }), /缺少必要文件/);
    }

    // exports 指向未打包文件 → 必须报错（通配符子路径不误报）。
    assert.throws(
        () => checkPackedManifest(goodPackFixture(), { pkg: { ...pkg, exports: { './x': './dist/x.js' } }, readmeText, repoFiles }),
        /exports 子路径 \.\/x/,
    );

    // 禁带 package-lock.json → 必须报错。
    const badLock = goodPackFixture();
    badLock.files.push({ path: 'package-lock.json' });
    assert.throws(() => checkPackedManifest(badLock, { pkg, readmeText, repoFiles }), /package-lock\.json/);

    assert.deepEqual(collectRelativeLinks('[a](./docs/API.md#a) [b](https://example.com) [c](../x)'), ['./docs/API.md', '../x']);
});

test('发布脚本：真实候选 .tgz 的 SHA-256 与包内文件列表被逐项核对', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qb-release-tgz-'));
    try {
        const pkg = goodPkgFixture();
        const { tgz, sha256 } = makeFakeTarball(dir, pkg.name, pkg.version, goodPackFiles());
        verifyCandidateTarball(tgz, pkg.version, sha256, pkg, new Set(['README.md', 'LICENSE']));
        assert.throws(() => verifyCandidateTarball(tgz, pkg.version, '0'.repeat(64), pkg, new Set(['README.md', 'LICENSE'])), /SHA-256 校验失败/);

        const brokenDir = join(dir, 'broken');
        mkdirSync(brokenDir, { recursive: true });
        const broken = makeFakeTarball(brokenDir, pkg.name, pkg.version, goodPackFiles().filter(f => f !== 'skills/quota-adapter-authoring/SKILL.md'));
        assert.throws(() => verifyCandidateTarball(broken.tgz, pkg.version, broken.sha256, pkg, new Set(['README.md', 'LICENSE'])), /缺少必要文件/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
