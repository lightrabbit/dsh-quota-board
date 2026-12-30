#!/usr/bin/env node
/**
 * 打包检查：manifest 承诺的每个文件都存在于 `dist/`，且 `dist/` 中每个运行时
 * import 都已声明，源码/测试材料不会泄漏进
 * 发布文件清单。
 *
 *   node scripts/check-pack.mjs
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const problems = [];
const note = text => console.log(text);

// 1) manifest 点名的入口必须存在。
for (const [field, value] of Object.entries({
    'main': pkg.main,
    'types': pkg.types,
    'exports["."].default': pkg.exports['.'].default,
    'exports["."].types': pkg.exports['.'].types,
    'exports["./contract"].default': pkg.exports['./contract']?.default,
    'exports["./contract"].types': pkg.exports['./contract']?.types,
    'exports["./client"]': pkg.exports['./client'],
    'exports["./icon"]': pkg.exports['./icon'],
    'dsh.bundle.patch': pkg.dsh.bundle.patch,
})) {
    if (typeof value !== 'string') {
        problems.push(`${field} 不是字符串`);
        continue;
    }
    if (!existsSync(join(root, value))) problems.push(`${field} -> ${value} 缺失`);
}

// 2) 每条 `files` 条目都必须能解析到实际内容。
for (const entry of pkg.files) {
    const path = join(root, entry);
    if (!existsSync(path)) problems.push(`files 条目 ${entry} 缺失`);
}

// 3) exports 承诺的 locale 资源。
for (const locale of ['en', 'zh']) {
    const path = join(root, 'locale', `${locale}.json`);
    if (!existsSync(path)) problems.push(`locale/${locale}.json 缺失`);
    else {
        const dict = JSON.parse(await readFile(path, 'utf8'));
        if (typeof dict.meta?.title !== 'string') problems.push(`locale/${locale}.json 缺少 meta.title`);
        if (typeof dict.meta?.description !== 'string') problems.push(`locale/${locale}.json 缺少 meta.description`);
    }
}

// 3b) 随包内置的适配器编写 skill 资源必须存在、随包发布，并且能通过
// 包导出访问到。运行期注册把 resourceBase 指向这里。
if (pkg.exports['./skills/*'] !== './skills/*') problems.push('exports["./skills/*"] 必须等于 ./skills/*');
if (!pkg.files.includes('skills/')) problems.push('files 必须包含 skills/');
const skillRoot = join(root, 'skills', 'quota-adapter-authoring');
const requiredSkillFiles = [
    'SKILL.md',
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
];
for (const rel of requiredSkillFiles) {
    const path = join(skillRoot, rel);
    if (!existsSync(path)) problems.push(`skill 资源 skills/quota-adapter-authoring/${rel} 缺失`);
}
const skillMd = join(skillRoot, 'SKILL.md');
if (existsSync(skillMd)) {
    const lines = (await readFile(skillMd, 'utf8')).split(/\r?\n/).length;
    if (lines >= 200) problems.push(`skills/quota-adapter-authoring/SKILL.md 必须少于 200 行（当前 ${String(lines)} 行）`);
}

// 4) dist 里的运行时 import 必须已声明（dependency 或 peer）。
const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
const distFiles = [];
async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.name.endsWith('.js')) distFiles.push(path);
    }
}
await walk(join(root, 'dist'));
const imported = new Set();
for (const file of distFiles) {
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/^\s*import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/gm)) {
        const specifier = match[1];
        if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
        const parts = specifier.split('/');
        imported.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
    }
}
for (const specifier of imported) {
    if (!declared.has(specifier)) problems.push(`dist 引用了未声明的依赖包 ${specifier}`);
}

// 5) Client bundle 必须存在，且以包名包装。
const clientPath = join(root, 'dist', 'client.js');
if (!existsSync(clientPath)) problems.push('dist/client.js 缺失');
else {
    const client = await readFile(clientPath, 'utf8');
    if (!client.includes(`id: '${pkg.name}'`) && !client.includes(`id: "${pkg.name}"`)) {
        problems.push(`dist/client.js 的模块 id 不是 ${pkg.name}`);
    }
    for (const external of ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client']) {
        if (new RegExp(`require\\("${external.replace('/', '\\/')}"\\)`).test(client) === false && external !== 'react-dom' && external !== 'react-dom/client') {
            problems.push(`dist/client.js 未 require 外部依赖 ${external}`);
        }
    }
}

// 6) `files` 里不得包含源码、测试或文档材料。
for (const entry of pkg.files) {
    if (/^(src|test|docs?)\//.test(entry) || entry.startsWith('scripts/')) problems.push(`files 条目 ${entry} 不应随包发布`);
}

note(`dist 文件数：${String(distFiles.length)}；已声明的包：${[...imported].sort().join(', ') || '（无）'}`);
if (problems.length > 0) {
    for (const problem of problems) console.error(`  失败 ${problem}`);
    process.exit(1);
}
console.log('打包检查通过');
note(`根目录：${relative(process.cwd(), resolve(root)) || '.'}`);
