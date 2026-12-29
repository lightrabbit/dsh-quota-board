/**
 * 插件图标由插件管理页以图片（data URL）方式加载，不继承页面文字颜色。
 * 这里守护图标的可移植性与明暗主题兼容性：一旦改回 `currentColor`，
 * 暗色主题下图标会渲染成黑色而几乎不可见。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const iconUrl = new URL(`../${pkg.exports['./icon']}`, import.meta.url);
const icon = readFileSync(iconUrl, 'utf8');

test('icon: manifest exports and ships the icon file', () => {
    assert.equal(pkg.exports['./icon'], './icon.svg');
    assert.ok(pkg.files.includes('icon.svg'));
    assert.ok(statSync(iconUrl).size <= 256 * 1024, 'icon must stay under the 256 KiB metadata limit');
});

test('icon: self-contained colors keep it visible on both light and dark themes', () => {
    // 独立图片无法解析 currentColor，也不应依赖宿主 CSS 变量。
    assert.doesNotMatch(icon, /currentColor/i);
    assert.doesNotMatch(icon, /var\(--/);
    // 按插件图标约定使用 36×36 画布，由插件管理页绘制外部底块。
    assert.match(icon, /viewBox="0 0 36 36"/);
    assert.match(icon, /width="36" height="36"/);
});
