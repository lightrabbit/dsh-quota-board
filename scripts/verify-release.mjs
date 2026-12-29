/**
 * 发布包结构与发布身份校验：
 * - 本地 / 普通 CI：检查 npm pack 清单、exports 可达、skill 与运行时产物齐全、README 链接无死链；
 * - 发布 CI（--ci）：额外校验 tag、GitHub Verified 签名、离线 SSH 验签、远端 master HEAD 与 npm 版本未占用。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryRegistryVersion, tarballFileName } from './publish-candidate.mjs';

const TAG_PATTERN = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** 从 package.json 读取 GitHub 仓库归属（owner/repo）。 */
export function repositorySlug(pkg) {
    const match = pkg.repository?.url?.match(/github\.com\/([^/]+\/[^/.]+)(?:\.git)?$/);
    if (!match) throw new Error('package.json 缺少有效的 GitHub repository 字段');
    return match[1];
}

/** 提取 README 中所有包内相对链接路径（去掉锚点，忽略 http/https/mailto 外链）。 */
export function collectRelativeLinks(markdown) {
    const links = [...markdown.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)]
        .map(match => match[1])
        .filter(link => !/^(https?:|mailto:|#)/.test(link));
    return [...new Set(links)];
}

/** 校验包内清单：必要运行时文件、exports 目标、README 链接可达、无禁带文件。 */
export function checkPackedManifest(pack, { pkg, readmeText, repoFiles }) {
    if (!pack || pack.name !== pkg.name || pack.version !== pkg.version) {
        throw new Error('候选包清单的包名或版本与 package.json 不符');
    }
    const paths = new Set(pack.files.map(entry => (typeof entry === 'string' ? entry : entry.path)));

    const required = [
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
        'README.md',
        'LICENSE',
    ];
    for (const file of required) {
        if (!paths.has(file)) throw new Error(`发布包缺少必要文件：${file}`);
    }

    // 非通配的 exports 子路径目标必须在包内（防止导出指向未打包产物）。
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
        const value = typeof target === 'string' ? target : target?.default;
        if (subpath.includes('*') || typeof value !== 'string' || value.includes('*')) continue;
        const normalized = value.replace(/^\.\//, '');
        if (!paths.has(normalized)) throw new Error(`exports 子路径 ${subpath} 指向的文件未打进包：${normalized}`);
    }

    for (const forbidden of ['package-lock.json', '.env']) {
        if (paths.has(forbidden)) throw new Error(`发布包不得包含 ${forbidden}`);
    }

    // README 相对链接必须在仓库中存在且随包分发，避免 npm 页面与本地安装后出现死链。
    for (const link of collectRelativeLinks(readmeText)) {
        const normalized = link.replace(/^\.\//, '');
        if (repoFiles && !repoFiles.has(normalized)) {
            throw new Error(`README 链接指向仓库中不存在的路径：${link}`);
        }
        if (!paths.has(normalized) && ![...paths].some(file => file.startsWith(`${normalized}/`))) {
            throw new Error(`README 链接 ${link} 未随 npm 包分发，请在 package.json 的 files 中包含对应目录`);
        }
    }
}

/** 用 npm pack --dry-run 检查本地（非 CI）发布包结构，不触发构建脚本。 */
export function verifyLocalPack(root) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const file of ['dist/index.js', 'dist/client.js', 'dist/contract/index.js']) {
        if (!existsSync(join(root, file))) throw new Error(`缺少构建产物：${file}，请先运行 npm run build`);
    }
    const pack = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
    }))[0];
    const repoFiles = new Set(execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean));
    const readmeText = readFileSync(join(root, 'README.md'), 'utf8');
    checkPackedManifest(pack, { pkg, readmeText, repoFiles });
    console.log(`本地发布包结构检查通过：${pack.name}@${pack.version}，共 ${pack.files.length} 个文件`);
    return pack;
}

/** 校验已经打好的候选 .tgz 实际内容（从 tar 读出清单与文件列表，不信任 dry-run）。 */
export function verifyCandidateTarball(file, version, sha256, pkg, repoFiles) {
    const expected = tarballFileName(pkg.name, version);
    if (basename(file) !== expected) throw new Error(`候选包文件名应为 ${expected}`);
    const bytes = readFileSync(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== sha256.toLowerCase()) throw new Error('候选包 SHA-256 校验失败');
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', file, 'package/package.json'], { encoding: 'utf8' }));
    const fileList = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' })
        .split('\n')
        .filter(line => line.startsWith('package/') && !line.endsWith('/'))
        .map(line => line.slice('package/'.length));
    const readmeEntry = execFileSync('tar', ['-xOf', file, 'package/README.md'], { encoding: 'utf8' });
    checkPackedManifest({ name: manifest.name, version: manifest.version, files: fileList.map(path => ({ path })) }, { pkg, readmeText: readmeEntry, repoFiles });
    console.log(`候选包实包校验通过：${file}（SHA-256 ${digest}）`);
}

function git(root, args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** 使用维护者登记在 GitHub 的 SSH 签名公钥离线验签提交与 tag。 */
function verifySshSignature(root, kind, ref, owner) {
    const keys = JSON.parse(execFileSync('gh', ['api', `users/${owner}/ssh_signing_keys`], { encoding: 'utf8' }));
    if (!Array.isArray(keys) || keys.length === 0) throw new Error('维护者在 GitHub 未登记 SSH 签名公钥');
    const identity = kind === 'tag'
        ? git(root, ['for-each-ref', `refs/tags/${ref}`, '--format=%(taggeremail:trim)'])
        : git(root, ['show', '-s', '--format=%ce', ref]);
    if (!/^[^@\s]+@[^@\s]+$/.test(identity)) throw new Error(`无法识别签名邮箱身份：${identity}`);
    const dir = mkdtempSync(join(tmpdir(), 'release-signers-'));
    try {
        const signers = join(dir, 'allowed_signers');
        writeFileSync(signers, `${identity} ${[...new Set(keys.map(entry => entry.key))].join('\n')}\n`, { mode: 0o600 });
        execFileSync('git', ['-c', 'gpg.ssh.program=ssh-keygen', '-c', `gpg.ssh.allowedsignersfile=${signers}`, `verify-${kind}`, ref], {
            cwd: root,
            stdio: 'inherit',
        });
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** 发布 CI 专用身份链校验：tag 格式、GitHub verified、SSH 签名、master HEAD 与 npm 版本占用。 */
export async function verifyCiIdentity(root, env = process.env) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const repository = repositorySlug(pkg);
    const tag = env.GITHUB_REF_NAME ?? '';
    if (!TAG_PATTERN.test(tag)) throw new Error(`非法发布 tag：${tag}（须形如 v1.2.3 或 v1.2.3-rc.1）`);
    if (pkg.version !== tag.slice(1)) throw new Error(`package.json 版本 ${pkg.version} 与 tag ${tag} 不一致`);
    if (env.GITHUB_REF_TYPE !== 'tag' || env.GITHUB_REPOSITORY !== repository) {
        throw new Error('发布工作流只能由本仓库的版本 tag 触发');
    }

    const head = git(root, ['rev-parse', 'HEAD']);
    const remoteCommit = JSON.parse(execFileSync('gh', ['api', `repos/${repository}/commits/${head}`], { encoding: 'utf8' }));
    if (remoteCommit.sha !== head || remoteCommit.commit?.verification?.verified !== true) {
        throw new Error('GitHub 未确认 HEAD 签名有效，拒绝构建候选包');
    }
    if (remoteCommit.commit.verification.reason !== 'valid') throw new Error(`GitHub 签名状态异常：${remoteCommit.commit.verification.reason}`);
    if (remoteCommit.commit?.author?.email !== remoteCommit.commit?.committer?.email) {
        throw new Error('提交作者与提交者邮箱不一致，拒绝发布');
    }

    verifySshSignature(root, 'commit', 'HEAD', repository.split('/')[0]);
    verifySshSignature(root, 'tag', tag, repository.split('/')[0]);
    if (git(root, ['cat-file', '-t', tag]) !== 'tag') throw new Error('只允许带签名的 annotated tag');
    if (git(root, ['rev-parse', `${tag}^{}`]) !== head) throw new Error('tag 必须指向 HEAD 提交');
    if (git(root, ['for-each-ref', `refs/tags/${tag}`, '--format=%(taggeremail:trim)']) !== git(root, ['show', '-s', '--format=%ce', 'HEAD'])) {
        throw new Error('tag 签名者与提交者身份必须一致');
    }
    git(root, ['merge-base', '--is-ancestor', 'HEAD', 'origin/master']);
    if (head !== git(root, ['rev-parse', 'origin/master'])) throw new Error('版本提交必须先成为远端 master 的 HEAD');

    const existing = await queryRegistryVersion(pkg.name, pkg.version);
    if (existing) throw new Error(`npm 上已存在 ${pkg.name}@${pkg.version}，禁止覆盖已发布版本`);
    console.log('发布身份、tag、SSH 签名、master HEAD 与 npm 版本未占用校验全部通过');
}

async function main() {
    const root = resolve(import.meta.dirname, '..');
    const args = process.argv.slice(2);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (args.includes('--ci')) {
        await verifyCiIdentity(root);
        if (args.includes('--identity-only')) return;
    }
    const packIdx = args.indexOf('--pack-file');
    if (packIdx >= 0) {
        const file = args[packIdx + 1];
        const version = args[packIdx + 2] ?? pkg.version;
        const sha256 = args[packIdx + 3] ?? '';
        const repoFiles = new Set(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean));
        verifyCandidateTarball(resolve(file), version, sha256, pkg, repoFiles);
        return;
    }
    verifyLocalPack(root);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
