/**
 * 供应商标识色。
 *
 * 这些是**数据**色，不是界面装饰色：每个供应商系列保持稳定色相，
 * 让供应商表头的首字母标识与其行内色块读作同一系列（起图例作用）。
 * 界面装饰（行、进度条、文字）继续走 `--dsw-alias-*` 主题令牌；
 * 只有供应商色是字面量，并以 `--qb-provider-color` 自定义属性
 * 注入到样式块中。
 *
 * 未知 id 会从 8 色回退环里确定性地取色：同一个 id 永远哈希到
 * 同一个颜色，因此不必为用户新增的每个网关都维护表项，
 * 也能保证同一供应商各处展示颜色一致。
 *
 * @module dsh-quota-board/client/provider-colors
 */

/** 色表直接收录的已知供应商家族。 */
const KNOWN_PROVIDER_COLORS: Readonly<Record<string, string>> = {
    // Codex / ChatGPT 订阅。
    'openai-codex': '#10a37f',
    // DeepSeek（官方运行时路由、目录别名、App 账户）。
    'deepseek': '#4d6bfe',
    'deepseek-official': '#4d6bfe',
    'deepseek-account': '#4d6bfe',
    // Kimi / Moonshot For Coding。
    'kimi-coding': '#8b5cf6',
    // MiniMax Coding Plan（国内 + 国际）。
    'minimax-cn': '#ef4444',
    'minimax': '#ef4444',
    // QwenWork（国内 + 国际积分池）。
    'qwenwork': '#06b6d4',
    'qwenwork-intl': '#06b6d4',
    // Z.ai / GLM Coding Plan（各种路由拼写）。
    'zai': '#6366f1',
    'zai-coding': '#6366f1',
    'zai-coding-cn': '#6366f1',
    // 用户可能配置过的其他目录家族。
    'moonshotai': '#0ea5e9',
    'moonshotai-cn': '#0ea5e9',
    'openrouter': '#f97316',
    'siliconflow': '#22c55e',
    'siliconflow-cn': '#22c55e',
    'siliconflow-intl': '#22c55e',
    'zenmux': '#ec4899',
    'opencode-go': '#f472b6',
    'opencode': '#f472b6',
    'anthropic': '#d97706',
    'openai': '#10a37f',
    'google': '#4285f4',
    'amazon-bedrock': '#f59e0b',
    'xai': '#737373',
    'groq': '#f55036',
    'mistral': '#fa520f',
    'github-copilot': '#8b5cf6',
};

/**
 * 色表中未列出的 id 使用的 8 色回退环。
 *
 * 有意尽量避开已知色相，确保未知网关
 * 绝不会冒充已知家族。
 */
export const PROVIDER_COLOR_FALLBACK: readonly string[] = [
    '#f97316',
    '#8b5cf6',
    '#0ea5e9',
    '#22c55e',
    '#eab308',
    '#ec4899',
    '#14b8a6',
    '#f43f5e',
];

/** 对 UTF-16 码元做 FNV-1a 哈希：小巧、稳定、无依赖。 */
export function hashProviderId(id: string): number {
    let hash = 0x811c9dc5;
    for (let index = 0; index < id.length; index += 1) {
        hash ^= id.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/**
 * 取某个供应商 id 的标识色。
 *
 * 所有展示面（徽标、圆弧、图例）共用这一个函数——这正是
 * 图例可信的原因。空 id / 未知 id 也能得到确定性的颜色。
 */
export function providerColor(providerId: string): string {
    const normalized = providerId.trim().toLowerCase();
    const known = KNOWN_PROVIDER_COLORS[normalized];
    if (known !== undefined) return known;
    const index = hashProviderId(normalized) % PROVIDER_COLOR_FALLBACK.length;
    return PROVIDER_COLOR_FALLBACK[index] as string;
}

/** 该 id 是否有人工指定的颜色（区别于哈希回退色）。 */
export function hasKnownColor(providerId: string): boolean {
    return KNOWN_PROVIDER_COLORS[providerId.trim().toLowerCase()] !== undefined;
}

/** 不同人工指定色相的数量（诊断/测试用）。 */
export function knownColorCount(): number {
    return new Set(Object.values(KNOWN_PROVIDER_COLORS)).size;
}

/** 所有带人工指定颜色的路由 id，已排序（测试/诊断用）。 */
export const KNOWN_HUE_IDS: readonly string[] = Object.keys(KNOWN_PROVIDER_COLORS).sort();
