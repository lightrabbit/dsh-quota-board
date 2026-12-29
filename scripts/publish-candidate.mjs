/**
 * 在人工审批后的 publish job 中处理「审批前已构建并锁定 SHA-256」的候选包：
 * 不重新构建、不运行包生命周期脚本，通过 npm Trusted Publisher（OIDC）执行 `npm stage publish`
 * 把候选包送入 npm 暂存区（带 provenance）；此时包尚未公开，须维护者在 npm 侧用 2FA 批准后才上架。
 * 若重跑时版本已在 npm 上架，则做完整性与签名幂等核对，一致才跳过重复上传。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';

/** 发布 job 固定的 npm CLI 版本（11.15.0 起支持 npm stage publish 与 OIDC provenance）。 */
export const RELEASE_NPM_SPEC = 'npm@11.15.0';

/**
 * 显式指定暂存包的 dist-tag：npm CLI 对 X.Y.Z-rc.N 预发布版本强制要求带 --tag（否则直接报错退出），
 * 本仓与 DSH 自身一致将 RC 发布在 latest（README 默认安装命令即解析 latest）。
 */
export const PUBLISH_DIST_TAG = 'latest';

/** 组装暂存命令：指向候选 .tgz 文件、带 provenance、显式 dist-tag，并以 JSON 输出 stageId 供核验与提示。 */
export function buildPublishArgs(candidatePath, distTag = PUBLISH_DIST_TAG) {
    return [
        'exec',
        '--yes',
        '--ignore-scripts',
        '--package',
        RELEASE_NPM_SPEC,
        '--',
        'npm',
        'stage',
        'publish',
        candidatePath,
        '--provenance',
        '--tag',
        distTag,
        '--json',
    ];
}

/** 解析 `npm stage publish --json` 输出（容忍外层 npm exec 前后附加的非 JSON 提示行），并核对上传完整性。 */
export function parseStageResult(stdout, expectedIntegrity) {
    const text = String(stdout ?? '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('npm stage publish 输出中未找到 JSON 结果');
    let parsed;
    try {
        parsed = JSON.parse(text.slice(start, end + 1));
    }
    catch {
        throw new Error('npm stage publish 的 JSON 结果解析失败');
    }
    if (!parsed || typeof parsed.stageId !== 'string' || parsed.stageId.length === 0) {
        throw new Error('npm stage publish 结果缺少有效的 stageId');
    }
    if (parsed.integrity !== expectedIntegrity) {
        throw new Error(`暂存包完整性 ${String(parsed.integrity)} 与审批候选 ${expectedIntegrity} 不一致`);
    }
    return {
        stageId: parsed.stageId,
        integrity: parsed.integrity,
        shasum: typeof parsed.shasum === 'string' ? parsed.shasum : '',
    };
}

/** npm pack 对 scoped 包名会把 `@scope/pkg` 转成 `scope-pkg-<version>.tgz`。 */
export function tarballFileName(name, version) {
    const normalized = name.startsWith('@') ? name.slice(1).replace('/', '-') : name;
    return `${normalized}-${version}.tgz`;
}

/** registry 包路径（scoped 包的斜杠编码为 %2f，避免路径层级歧义）。 */
export function registryPackagePath(name) {
    return name.startsWith('@') ? `@${encodeURIComponent(name.slice(1).split('/')[0])}%2f${encodeURIComponent(name.split('/')[1])}` : encodeURIComponent(name);
}

/**
 * 逐版本查询 npm registry：HTTP 404 表示尚未上架（未发布或仍在暂存区），其它非 2xx 一律视为故障。
 * 不依赖 npm CLI 报错文本解析，避免日志格式差异造成误判。
 */
export async function queryRegistryVersion(name, version, fetchImpl = fetch) {
    const response = await fetchImpl(`https://registry.npmjs.org/${registryPackagePath(name)}/${encodeURIComponent(version)}`, {
        headers: { 'accept': 'application/json', 'user-agent': 'dsh-plugin-release' },
        signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`npm registry 查询失败：HTTP ${response.status}`);
    const result = await response.json();
    if (result.name !== name || result.version !== version || typeof result.dist?.integrity !== 'string') {
        throw new Error('npm registry 响应的名称、版本或完整性字段不符');
    }
    return result.dist;
}

/** 校验候选包文件名、SHA-256 与包内清单，返回用于比对 npm integrity 的 SHA-512 摘要。 */
export function verifyPackage(file, version, sha256, expectedName) {
    const path = resolve(file);
    if (!existsSync(path)) {
        throw new Error(`候选包不存在：${path}。请确认下载路径正确，且 checkout 没有清空候选包目录。`);
    }
    if (basename(path) !== tarballFileName(expectedName, version)) {
        throw new Error(`候选包文件名与预期 ${tarballFileName(expectedName, version)} 不符`);
    }
    const bytes = readFileSync(path);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== sha256.toLowerCase()) throw new Error('候选包 SHA-256 与审批前记录不符');
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8' }));
    if (manifest.name !== expectedName || manifest.version !== version) throw new Error('候选包内名称或版本不符');
    return { path, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
}

async function main() {
    const root = resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const args = process.argv.slice(2);
    if (args[0] === '--query-only') {
        const version = args[1];
        if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('用法：--query-only X.Y.Z');
        const result = await queryRegistryVersion(pkg.name, version);
        console.log(result ? `npm 已存在 ${version}` : `npm 尚无 ${version}，允许作为新版本`);
        return;
    }
    const [file, version, sha256] = args;
    const candidate = verifyPackage(file, version, sha256, pkg.name);
    if (process.env.RELEASE_NPM !== RELEASE_NPM_SPEC) throw new Error(`发布 npm CLI 必须固定为 ${RELEASE_NPM_SPEC}`);

    const existing = await queryRegistryVersion(pkg.name, version);
    if (existing) {
        if (existing.integrity !== candidate.integrity || !existing.signatures?.length) {
            throw new Error('npm 已有版本的字节不同或缺少发布签名，拒绝续跑');
        }
        console.log('npm 已存在相同内容的签名版本（此前已批准上架），跳过重复暂存');
        return;
    }

    let stdout;
    try {
        // --ignore-scripts 与候选包路径参数让内层 npm stage publish 直接上传审批过的 tarball，不运行 prepare。
        stdout = execFileSync('npm', buildPublishArgs(candidate.path), {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'inherit'],
        });
    }
    catch (error) {
        console.error([
            'npm stage publish 未成功。',
            '若该版本此前已经送入 npm 暂存区但尚未批准，npm 不允许同一版本号重复暂存（暂存包与已发布版本共用唯一版本索引），',
            '且 OIDC 短期 token 不能查询或批准暂存包。此时不要反复重跑 job：',
            '请维护者本人到 npm Staged Packages 核对并 2FA 批准已有暂存包；批准后若重跑本 job，会因 registry 完整性一致而幂等跳过。',
            '若要放弃旧暂存内容，请先在 npm 拒绝（reject）该暂存包（需 2FA）后，再决定是否升版本号重发。',
        ].join(''));
        throw error;
    }

    const staged = parseStageResult(stdout, candidate.integrity);
    console.log([
        '',
        `已将候选包送入 npm 暂存区：${pkg.name}@${version}（尚未公开上架）`,
        `  stageId：${staged.stageId}`,
        `  SHASUM：${staged.shasum}`,
        `  integrity：${staged.integrity}（与审批候选一致）`,
        '',
        '下一步（必须由维护者本人完成，需 2FA）：',
        '  方式一（网页）：登录 npmjs.com → 右上角头像 → Staged Packages，核对版本、dist-tag 与 SHASUM 后点击 Approve 并完成 2FA；',
        `  方式二（CLI，在已登录维护者本人账号的终端执行）：npm stage approve ${staged.stageId}`,
        '',
        `批准后验证已上架：npm view ${pkg.name}@${version} dist.integrity（应等于上方 integrity）`,
    ].join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
