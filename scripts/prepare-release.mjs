/**
 * 准备一次签名版本发布：在干净且已同步的 master 上跑完整门禁，核对远端 tag 与 npm 版本未占用，
 * 更新 package.json 版本号，生成 SSH 签名的 release 提交与 annotated tag（只落在本地，不推送）。
 *
 *   node scripts/prepare-release.mjs <patch|minor|major|X.Y.Z[-rc.N]>
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryRegistryVersion } from './publish-candidate.mjs';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** 按 SemVer 优先级比较预发布标识段（正式版高于同数字的预发布版，数值段按数值比）。 */
function comparePrerelease(a, b) {
    if (a === undefined && b === undefined) return 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    const pa = a.split('.');
    const pb = b.split('.');
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if (pa[i] === undefined) return -1;
        if (pb[i] === undefined) return 1;
        if (pa[i] === pb[i]) continue;
        const na = /^\d+$/.test(pa[i]);
        const nb = /^\d+$/.test(pb[i]);
        if (na && nb) return Number(pa[i]) < Number(pb[i]) ? -1 : 1;
        if (na) return -1;
        if (nb) return 1;
        return pa[i] < pb[i] ? -1 : 1;
    }
    return 0;
}

/** 返回负数表示 a 低于 b，0 表示相等，正数表示 a 高于 b。 */
function compareSemver(a, b) {
    const ma = a.match(SEMVER_RE);
    const mb = b.match(SEMVER_RE);
    if (!ma || !mb) throw new Error(`SemVer 格式异常：${a} / ${b}`);
    for (const i of [1, 2, 3]) {
        const diff = Number(ma[i]) - Number(mb[i]);
        if (diff !== 0) return diff < 0 ? -1 : 1;
    }
    return comparePrerelease(ma[4], mb[4]);
}

/** 根据 patch/minor/major 关键字或显式 SemVer 计算下一个版本号（支持预发布版本）。 */
export function resolveNextVersion(current, spec) {
    const match = current.match(SEMVER_RE);
    if (!match) throw new Error(`当前版本号格式异常：${current}`);
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (spec === 'patch') return `${major}.${minor}.${patch + 1}`;
    if (spec === 'minor') return `${major}.${minor + 1}.0`;
    if (spec === 'major') return `${major + 1}.0.0`;
    if (SEMVER_RE.test(spec)) {
        if (compareSemver(spec, current) <= 0) throw new Error(`新版本 ${spec} 必须高于当前版本 ${current}`);
        return spec;
    }
    throw new Error(`无法识别的版本参数「${spec}」，请用 patch | minor | major 或显式 SemVer（如 0.3.0-rc.2）`);
}

/**
 * 解析命令行版本参数：兼容 pnpm 保留字面量 `--`（`pnpm run release:prepare -- X.Y.Z`）
 * 与 npm 去掉 `--` 两种转发方式；只接受唯一一个参数，多传或漏传都拒绝。
 */
export function parseReleaseSpec(argv) {
    const args = argv[0] === '--' ? argv.slice(1) : argv;
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0] === '') {
        throw new Error('用法：pnpm run release:prepare -- <patch|minor|major|X.Y.Z[-rc.N]>');
    }
    return args[0];
}

function git(root, args, allowFailure = false) {
    try {
        return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    }
    catch (error) {
        if (allowFailure) return '';
        throw error;
    }
}

async function main() {
    const root = resolve(import.meta.dirname, '..');
    const spec = parseReleaseSpec(process.argv.slice(2));

    if (git(root, ['status', '--porcelain'])) throw new Error('工作区必须干净才能准备发布');
    if (git(root, ['branch', '--show-current']) !== 'master') throw new Error('必须从 master 分支准备发布');
    if (git(root, ['config', '--get', 'commit.gpgsign']) !== 'true') throw new Error('必须开启 commit.gpgsign=true');
    if (git(root, ['config', '--get', 'gpg.format']) !== 'ssh') throw new Error('本仓发布要求 SSH 签名（gpg.format=ssh）');

    git(root, ['fetch', 'origin', 'master', '--tags']);
    const divergence = git(root, ['rev-list', '--left-right', '--count', 'origin/master...HEAD']).split(/\s+/).map(Number);
    if (divergence[0] !== 0) throw new Error('远端 master 存在本地未包含的提交，请先同步');

    const localCommits = git(root, ['rev-list', 'HEAD', '--not', 'origin/master']).split('\n').filter(Boolean);
    for (const commit of [...localCommits, 'HEAD']) {
        if (!['G', 'U'].includes(git(root, ['show', '-s', '--format=%G?', commit]))) {
            throw new Error(`提交未通过签名验证：${commit}`);
        }
    }

    // 与 ci.yml 一致跳过生命周期脚本：避免 pnpm 11 因 esbuild postinstall 未在白名单报
    // ERR_PNPM_IGNORED_BUILDS，也避免根包 prepare 在随后的 verify 前重复构建一遍。
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: root, stdio: 'inherit' });
    execFileSync('pnpm', ['run', 'verify'], { cwd: root, stdio: 'inherit' });

    const pkgPath = resolve(root, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const next = resolveNextVersion(pkg.version, spec);
    const tag = `v${next}`;
    if (git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], true)) throw new Error(`本地已存在 tag：${tag}`);
    if (git(root, ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${tag}`], true)) throw new Error(`远端已存在 tag：${tag}`);
    if (await queryRegistryVersion(pkg.name, next)) throw new Error(`npm registry 已存在版本 ${pkg.name}@${next}`);

    // 本仓 lockfile 的 importer 不记录根包版本，只回写 package.json 且不改变其它字段顺序。
    pkg.version = next;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

    git(root, ['add', '--', 'package.json']);
    git(root, ['commit', '-S', '-m', `chore(release): 发布 ${tag}`, '-m', `- 将 package.json 版本更新为 ${next}。\n- 验证：pnpm run verify 全绿；签名与候选包字节由 tag 触发的 CI 复核。`]);
    git(root, ['tag', '-s', tag, '-m', `发布 ${tag}`]);
    git(root, ['verify-commit', 'HEAD']);
    git(root, ['verify-tag', tag]);

    console.log(`\n已创建签名版本提交与签名 tag ${tag}（尚未推送、尚未发布）。`);
    console.log(`请先本地核对：git log --show-signature -1 && git verify-tag ${tag}`);
    console.log(`按顺序分两次推送（必须先推 master 再推 tag）：\ngit push origin master\ngit push origin ${tag}`);
    console.log('tag 推送后只触发候选包构建；npm 发包必须在 GitHub Actions 的 npm-publish 环境人工审批通过。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
