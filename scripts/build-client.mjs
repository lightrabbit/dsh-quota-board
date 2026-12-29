/**
 * 仅构建 Client：src/client/main.tsx → dist/client.js。
 * Host 继续由 tsc 直出 ESM；本脚本绝不清理或改写其他 dist 产物。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
// bundle id 必须等于包名（Host 模块表以它为键）；
// 在这里直接读取包名正是为了防止两者漂移。
const { name: packageName } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
if (typeof packageName !== 'string' || packageName === '') throw new Error('build-client: package.json 缺少 name 字段');
const distDir = resolve(packageRoot, 'dist');
const target = join(distDir, 'client.js');
const temporary = `${target}.${String(process.pid)}.tmp`;

try {
    const result = await build({
        entryPoints: [resolve(packageRoot, 'src', 'client', 'main.tsx')],
        bundle: true,
        format: 'cjs',
        platform: 'browser',
        target: ['chrome100'],
        jsx: 'automatic',
        // React 及 JSX runtime 由宿主模块表提供，不能打入第二份 React；
        // UI primitives 的 SettingsForm 也来自宿主客户端模块表（声明于 dsh.client.external）。
        external: [
            'react',
            'react-dom',
            'react/jsx-runtime',
            'react-dom/client',
            '@deepseek-ai/dsh-client-ui-primitives/client',
        ],
        write: false,
        legalComments: 'none',
        charset: 'utf8',
        logLevel: 'warning',
    });
    const bundled = result.outputFiles?.[0]?.text;
    if (!bundled) throw new Error('build-client: esbuild 没有产出任何输出文件');

    // require('react') 必须位于 factory 内，才能取得宿主注入的模块实现。
    const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(packageName)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${bundled}
    return module.exports;
  }
});
`;
    await mkdir(distDir, { recursive: true });
    await writeFile(temporary, wrapped, 'utf8');
    await rename(temporary, target);
    console.log(`build-client: dist/client.js（${String(Buffer.byteLength(wrapped))} 字节）`);
}
catch (error) {
    await rm(temporary, { force: true });
    throw error;
}
