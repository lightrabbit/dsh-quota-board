/**
 * 在人工审批后的 publish job 中发布「审批前已构建并锁定 SHA-256」的候选包：
 * 不重新构建、不运行包生命周期脚本，通过 npm Trusted Publisher（OIDC）执行 --provenance 发布；
 * 已发布版本做完整性与签名幂等核对，防止重跑时重复上传或静默漂移。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';

/** 发布 job 固定的 npm CLI 版本（与已验证的 OIDC 发布链一致）。 */
export const RELEASE_NPM_SPEC = 'npm@11.15.0';

/**
 * 显式指定发布的 dist-tag：npm CLI 对 X.Y.Z-rc.N 预发布版本强制要求带 --tag（否则直接报错退出），
 * 本仓与 DSH 自身一致将 RC 发布在 latest（README 默认安装命令即解析 latest）。
 */
export const PUBLISH_DIST_TAG = 'latest';

/** 组装发布命令：指向候选 .tgz 文件、带 provenance、显式 dist-tag，且不执行包内生命周期脚本。 */
export function buildPublishArgs(candidatePath, distTag = PUBLISH_DIST_TAG) {
    return ['exec', '--yes', '--ignore-scripts', '--package', RELEASE_NPM_SPEC, '--', 'npm', 'publish', candidatePath, '--provenance', '--tag', distTag];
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
 * 逐版本查询 npm registry：HTTP 404 表示未发布，其它非 2xx 一律视为故障。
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
        console.log('npm 已存在相同内容的签名候选包，跳过重复上传');
        return;
    }
    // --ignore-scripts 与候选包路径参数让内层 npm publish 直接发布审批过的 tarball，不运行 prepare。
    execFileSync('npm', buildPublishArgs(candidate.path), { stdio: 'inherit' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
