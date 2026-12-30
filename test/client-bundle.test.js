/**
 * Client bundle 不变量（DESIGN §9 第 6/9/10 条）：直接检查随包发布的产物，
 * 因为这些性质正是对源文件做代码评审
 * 无法证明的。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const CLIENT = new URL('../dist/client.js', import.meta.url);
const client = readFileSync(CLIENT, 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('client bundle: the module id equals the package name', () => {
    assert.equal(pkg.name, 'dsh-quota-board');
    const match = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(client) ?? /__ModuleLoader__\.load\(\{\s*id:\s*"([^"]+)"/.exec(client);
    assert.ok(match !== null, 'the bundle must carry the ModuleLoader wrapper');
    assert.equal(match[1], pkg.name);
});

test('client bundle: React and its JSX runtime are external requires, never bundled', () => {
    assert.match(client, /require\("react"\)/);
    assert.match(client, /require\("react\/jsx-runtime"\)/);
    // 若打包进第二份 React，其运行时源码会出现在产物里。
    assert.equal(client.includes('react.development'), false);
    assert.equal(client.includes('react.production'), false);
    assert.equal(client.includes('ReactCurrentDispatcher'), false);
});

test('client bundle: @floating-ui/react is bundled, not left as a runtime require', () => {
    assert.equal(client.includes('require("@floating-ui/react")'), false, 'floating-ui must be bundled into the client half');
    assert.equal(client.includes('require("@floating-ui/react-dom")'), false);
    assert.match(client, /FloatingPortal/, 'the Floating UI portal implementation is shipped');
    assert.match(client, /role:\s*"tooltip"/, 'the tooltip role wiring is shipped');
});

test('client bundle: quota paths are document-relative with no leading slash', () => {
    assert.match(client, /api\/dsh-quota-board\/overview/);
    assert.match(client, /api\/dsh-quota-board\/refresh/);
    assert.equal(client.includes('\'/api/dsh-quota-board'), false);
    assert.equal(client.includes('"/api/dsh-quota-board'), false);
});

test('client bundle: the board registers into the Session panel section slot, not the overlay', () => {
    assert.match(client, /conversation\.session\.panel\.section/);
    assert.match(client, /tool\.call\.toolview/, 'the dedicated query_model_quota tool view is registered');
    assert.equal(client.includes('shell.overlay'), false, 'the old frame-wide overlay seat is gone');
    assert.equal(client.includes('quota-board__fab'), false, 'the floating trigger is gone');
});

test('client bundle: every binding lives inside the factory (no top-level const)', () => {
    const factoryAt = client.indexOf('factory: (require) =>');
    assert.ok(factoryAt > 0);
    const beforeFactory = client.slice(0, factoryAt);
    assert.equal(/^\s*(?:const|let)\s/m.test(beforeFactory), false);
});

test('client chrome uses only theme tokens; the only literal colors are provider identity', () => {
    // 界面装饰（面板、进度条、文字）必须始终使用 --dsw-alias-* 令牌；硬编码十六进制色值
    // 只允许出现在供应商身份表里——那是图例（行色块 + 首字母标识）的数据色，
    // 不是界面装饰色。
    const css = readFileSync(new URL('../src/client/styles.ts', import.meta.url), 'utf8');
    assert.match(css, /var\(--dsw-alias-label-primary\)/);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'the stylesheet must not hardcode a color');
    const colors = readFileSync(new URL('../src/client/provider-colors.ts', import.meta.url), 'utf8');
    assert.match(colors, /'#10a37f'/);
    assert.match(client, /#10a37f/, 'the identity colors reach the shipped bundle');
    const toolCss = readFileSync(new URL('../src/client/quota-tool-styles.ts', import.meta.url), 'utf8');
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(toolCss), false, 'the tool card stylesheet must not hardcode a color');
});

test('locale resources: the JSON files carry exactly the Plugin Manager meta block', () => {
    // Harness 读取 `locale/*.json` 时不会激活插件，且只读取
    // `meta.title` / `meta.description`。运行时字典位于
    // `src/client/messages.ts`；在这里复制一份会让两边漂移（QA 曾发现一个失效的
    // `panel.pricingUnit` 键）。本文件只保留实际被读取的那部分内容。
    for (const locale of ['en', 'zh']) {
        const dictionary = JSON.parse(readFileSync(new URL(`../locale/${locale}.json`, import.meta.url), 'utf8'));
        assert.deepEqual(Object.keys(dictionary), ['meta'], `${locale}.json may only carry the meta block`);
        assert.deepEqual(Object.keys(dictionary.meta).sort(), ['description', 'title']);
        assert.equal(typeof dictionary.meta.title, 'string');
        assert.ok(dictionary.meta.title.length > 0);
        assert.equal(typeof dictionary.meta.description, 'string');
        assert.ok(dictionary.meta.description.length > 0);
    }
});

test('runtime dictionaries: en and zh carry the same keys and no empty text', async () => {
    const { en, zh } = await import('../dist-test/client/messages.js');
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    assert.deepEqual(zhKeys, enKeys, 'the two runtime dictionaries must stay key-identical');
    for (const key of enKeys) {
        assert.ok(en[key].trim().length > 0, `en[${key}] is empty`);
        assert.ok(zh[key].trim().length > 0, `zh[${key}] is empty`);
    }
    // 占位符在两种语言中必须一致，否则翻译会悄悄丢掉数据。
    for (const key of enKeys) {
        const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
        assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), `placeholder mismatch in ${key}`);
    }
});

test('manifest: client half declares its slot/locale packages, bundle declares its patch', () => {
    assert.deepEqual(pkg.dsh.bundle.patch, './cordis.patch.yml');
    assert.equal(pkg.dsh.client.platform, 'web');
    assert.equal(pkg.dsh.client.immediately, true);
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'));
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-renderer'));
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-tool'), 'tool card slot owner package is declared');
    assert.equal(pkg.exports['./client'], './dist/client.js');
    assert.equal(pkg.exports['./contract'].types, './dist/contract/index.d.ts');
});

test('manifest: the package supports DSH from 0.3.0-rc.1 across 0.3.x and 0.4.x and excludes 0.5.0 prereleases while dev dependencies stay pinned to 0.3.0-rc.4', () => {
    assert.equal(pkg.engines.dsh, '>=0.3.0-rc.1 <0.5.0-0');
    assert.equal(pkg.engines.node, undefined, '插件不声明 engines.node：Node 版本由宿主 DSH 自身约束，避免插件额外限制或随 DSH 演进脱节');
    assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '~4.2.0 || ~4.3.0');
    assert.equal(pkg.peerDependencies['@deepseek-ai/schemastery'], '~3.20.0 || ~3.21.0');
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-credentials'], '>=0.3.0-rc.1 <0.5.0-0');
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-tools'], '>=0.3.0-rc.1 <0.5.0-0');
    for (const [name, range] of Object.entries(pkg.devDependencies)) {
        if (!name.startsWith('@deepseek-ai/dsh-')) continue;
        assert.equal(range, '0.3.0-rc.4', `${name} must pin the 0.3.0-rc.4 harness packages`);
    }
    assert.equal(pkg.devDependencies['@deepseek-ai/cordis'], '4.2.1');
    assert.equal(pkg.devDependencies['@deepseek-ai/schemastery'], '3.20.1');
    assert.equal(pkg.devDependencies['@floating-ui/react'], '0.27.20');
    assert.equal(Object.values(pkg.devDependencies).includes('0.2.2-rc.5'), false);
});

test('dist: every runtime import is declared as a peer or dependency', () => {
    const distRoot = new URL('../dist/', import.meta.url);
    const hostFiles = [];
    const collect = (dir, prefix) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) collect(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`);
            else if (entry.name.endsWith('.js')) hostFiles.push(`${prefix}${entry.name}`);
        }
    };
    collect(distRoot, '');
    const declared = new Set([
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.dependencies ?? {}),
    ]);
    const imports = new Set();
    for (const file of hostFiles) {
        const source = readFileSync(new URL(`../dist/${file}`, import.meta.url), 'utf8');
        for (const match of source.matchAll(/^import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/gm)) {
            const specifier = match[1];
            if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
            // `pkg` 或 `@scope/pkg` / `@scope/pkg/sub`
            const parts = specifier.split('/');
            imports.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
        }
    }
    for (const specifier of imports) {
        assert.ok(declared.has(specifier), `${specifier} must be a dependency or peerDependency of the bundle`);
    }
});

test('P3 packaging: the bundle patch omits pollIntervalSec so the schema default applies', () => {
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
    const configLines = patch.split('\n').filter(line => !line.trimStart().startsWith('#'));
    assert.equal(configLines.some(line => /pollIntervalSec/.test(line)), false, 'the patch must not override the schema default');
    assert.match(patch, /- id: quota-board/);
    assert.match(patch, /enabled: true/);
});

test('P3 packaging: the bundle id in dist is read from package.json, not hardcoded', () => {
    const script = readFileSync(new URL('../scripts/build-client.mjs', import.meta.url), 'utf8');
    assert.match(script, /JSON\.parse\(await readFile\(join\(packageRoot, 'package\.json'\)/);
    assert.equal(script.includes('id: \'dsh-quota-board\''), false, 'the id must not be a second hardcoded copy');
});

test('P3 removal: dead locale keys and dead exports are gone', () => {
    const messages = readFileSync(new URL('../src/client/messages.ts', import.meta.url), 'utf8');
    for (const key of ['title', 'open', 'close', 'reset', 'ringWindowHint', 'shortTitle', 'subtitle', 'requestFailed', 'pricingUnit', 'credentialKind.']) {
        assert.equal(new RegExp(`'panel\\.${key.replace('.', '\\.')}'`).test(messages), false, `panel.${key} should have been removed`);
    }
    const throttle = readFileSync(new URL('../src/core/throttle.ts', import.meta.url), 'utf8');
    assert.equal(throttle.includes('snapshotIsCritical'), false, 'the zero-consumer helper is gone');
    const projection = readFileSync(new URL('../src/core/projection.ts', import.meta.url), 'utf8');
    assert.equal(projection.includes('CodexProjectedLimit'), false);
});

test('locale hygiene: every shipped message key is consumed by a component', () => {
    const messages = readFileSync(new URL('../src/client/messages.ts', import.meta.url), 'utf8');
    const consumers = [
        readFileSync(new URL('../src/client/main.tsx', import.meta.url), 'utf8'),
        readFileSync(new URL('../src/client/QuotaRow.tsx', import.meta.url), 'utf8'),
        readFileSync(new URL('../src/client/QuotaPanel.tsx', import.meta.url), 'utf8'),
        readFileSync(new URL('../src/client/SectionTitleExtras.tsx', import.meta.url), 'utf8'),
    ].join('\n');
    const keys = [...new Set([...messages.matchAll(/^\s*'(section|panel|window)\.[\w.-]+'/gm)].map(match => match[0].trim().replace(/^'|'$/g, '')))];
    assert.ok(keys.length > 10, 'the dictionary is non-trivial');
    // `window.*` 键以 `window.<id>` 的形式动态查找（见
    // QuotaRow.windowLabel），因此它们经由该模板消费，而不是以
    // 字面量形式。
    const unused = keys.filter(key => (key.startsWith('window.')
        ? !consumers.includes('`window.${window.id}`')
        : !consumers.includes(`'${key}'`)));
    assert.deepEqual(unused, [], `unconsumed message keys: ${unused.join(', ')}`);
});

/**
 * 所有随包发布、承载用户可见文案的表面。
 *
 * 由推导得出而非手工罗列：手写清单是单点故障——
 * 删掉一行，守护就会悄悄不再覆盖该文件，
 * `locale/en.json` 有一次正是这样漏扫的。下面两道守护保证这一点：
 * locale 一半从磁盘枚举，
 * 固定一半被断言仍点名每一类随包资源。
 */
const USER_VISIBLE_SOURCES = {
    // Harness 无需激活插件即可读取的随包数据，也就是读取者看到的内容。
    locales: 'locale',
    other: ['README.md', 'docs/DETAIL.md', 'src/client/messages.ts'],
};

/** 磁盘上实际存在的每个 `locale/*.json`，以相对路径表示。 */
function localeFilesOnDisk() {
    const dir = new URL('../locale/', import.meta.url);
    return readdirSync(dir)
        .filter(name => name.endsWith('.json'))
        .sort()
        .map(name => `../locale/${name}`);
}

test('locale hygiene: the guard covers EVERY locale resource on disk (not a hand-picked few)', () => {
    const onDisk = localeFilesOnDisk();
    assert.ok(onDisk.length >= 2, 'both baseline locales must exist');
    // 新增 locale/ja.json 却不扩展表面清单必须在这里失败，
    // 而不是悄悄随包发布一个未经检查的资源。
    for (const file of onDisk) {
        assert.ok(file.startsWith('../locale/'), file);
        const text = readFileSync(new URL(file, import.meta.url), 'utf8');
        assert.equal(text.includes('黑线'), false, `${file} still contains the retired term`);
    }
    // 固定一半按类别断言非空，因此即使术语断言本身仍会通过，
    // 删掉某一项也会被下面的扫描抓到。
    assert.ok(USER_VISIBLE_SOURCES.other.length >= 3, 'the shipped-copy list lost an entry');
    for (const required of ['README.md', 'docs/DETAIL.md', 'src/client/messages.ts']) {
        assert.ok(USER_VISIBLE_SOURCES.other.includes(required), `the shipped-copy list must include ${required}`);
    }
});

test('locale hygiene: user-visible copy never uses the retired term 黑线', () => {
    const files = [...localeFilesOnDisk(), ...USER_VISIBLE_SOURCES.other.map(file => `../${file}`)];
    for (const file of files) {
        const text = readFileSync(new URL(file, import.meta.url), 'utf8');
        assert.equal(text.includes('黑线'), false, `${file} still contains the retired term`);
    }
    // 随包发布的 bundle 同样不能携带它。
    assert.equal(client.includes('黑线'), false);
});

test('locale hygiene: the shipped bundle and manifest agree on what users can read', () => {
    // 随包发布却从未注册的 locale 文件是死重量；
    // 注册的命名空间必须与磁盘上的文件一致。
    const main = readFileSync(new URL('../src/client/main.tsx', import.meta.url), 'utf8');
    assert.match(main, /LOCALE_NAMESPACE = 'quotaBoard'/);
    assert.match(main, /client\.locale\.register\(LOCALE_NAMESPACE, 'zh', zh\)/);
    assert.match(main, /client\.locale\.register\(LOCALE_NAMESPACE, 'en', en\)/);
    const registered = [...main.matchAll(/locale\.register\(LOCALE_NAMESPACE, '([a-z-]+)'/g)].map(match => match[1]);
    assert.deepEqual(
        registered.sort(),
        localeFilesOnDisk().map(file => file.replace('../locale/', '').replace('.json', '')).sort(),
        'every shipped locale file is registered, and every registered locale ships',
    );
});
