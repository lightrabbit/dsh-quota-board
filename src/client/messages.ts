/**
 * Client 侧词条字典（扁平 `Record<string, string>` 直接定义，按用途分组）。
 * 插件管理页显示的 `meta.title` / `meta.description` 单独放在
 * `locale/*.json` 由 Plugin Manager 直接读取；本文件字典只负责
 * 面板与设置表单的界面文案，zh 与 en 键名必须保持一致。
 *
 * @module dsh-quota-board/client/messages
 */

export const en: Record<string, string> = {
    'section.title': 'Quota panel',
    'section.githubLink': 'View dsh-quota-board on GitHub',
    'section.githubHideHint': 'You can turn this icon off in Plugins → Quota panel settings',
    'panel.loading': 'Loading quota…',
    'panel.error': 'Could not load quota: {message}',
    'panel.refresh': 'Refresh',
    'panel.refreshing': 'Refreshing…',
    'panel.updated': 'updated {seconds}s ago',
    'panel.updatedJustNow': 'updated just now',
    'panel.stale': 'stale data',
    'panel.noCredential': 'no credential',
    'panel.noApi': 'no quota API for this provider',
    'panel.noApiCount': '{count} provider(s) without a quota API',
    'panel.noCredentialCount': '{count} provider(s) without a credential',
    'panel.emptyUnconfigured': 'No quota rows yet; hover the panel title for unconfigured providers',
    'panel.credits': '{value} credits',
    'panel.resetsAt': 'resets {time}',
    'panel.resetsIn': 'resets in {duration}',
    'panel.noReset': 'no reset',
    'panel.showRelativeReset': 'Show countdown to reset (click)',
    'panel.showAbsoluteReset': 'Show absolute reset time (click)',
    'panel.paceHint': 'Used {used}% of the window; the pace line sits at {pace}%.',
    'panel.paceRemainingHint': 'Full view leaves {full}%; pace view leaves {paceLeft}%.',
    'panel.paceFallbackHint': 'No pace line for this window; showing the full-remaining view.',
    'panel.modeUsage': 'Usage',
    'panel.modeLeft': 'Left',
    'panel.modeFull': 'Full',
    'panel.modePace': 'Pace',
    'panel.modeGroupLabel': 'Reading',
    'panel.switchToLeft': 'Read as remaining (click)',
    'panel.switchToUsage': 'Read as usage (click)',
    'panel.switchToPace': 'Read against the pace budget (click)',
    'panel.switchToFull': 'Read the plain quota ratio (click)',
    'panel.paceAxisHint': 'Pace budget {paceLeft}% left, {paceSpent}% spent (used {used}% of the window; no pace line in this view).',
    'panel.exhausted': 'window exhausted',
    'panel.pricingTruncated': 'showing first {shown} of {total} models',
    'panel.rateMultipliers': 'Model multipliers',
    'panel.freeModel': 'free',
    'panel.collapse': 'Collapse {name}',
    'panel.expand': 'Expand {name}',
    'window.5h': '5-hour',
    'window.day': 'Day',
    'window.week': 'Week',
    'window.month': 'Month',
    'window.year': 'Year',
    'window.balance': 'Balance',
    'window.window': 'Window',
    'settings.title': 'Quota board',
    'settings.summary': 'Quietly checks every 15 minutes by default and only speeds up for providers you actively use (60s throttle, 60s quiet delay), so it never spams upstream APIs. Tune cadence or turn it off here.',
    'settings.enabled': 'Enable background polling',
    'settings.enabledHint': 'Off pauses background full-board polls and activity-driven refreshes. Turning it back on resumes without a restart.',
    'settings.activityRefresh': 'Refresh active provider on model use',
    'settings.activityRefreshHint': 'When a model call uses a provider, refresh only that provider row (shared account groups coalesce into one read) with throttle and quiet-delay limits below.',
    'settings.showGithubLink': 'Show GitHub icon in title',
    'settings.showGithubLinkHint': 'Show the repository link icon next to the Quota panel title in this browser. Turn off to hide it immediately (title hover summary stays); applies on click without Save.',
    'settings.pollIntervalSec.label': 'Background full-board interval (seconds)',
    'settings.pollIntervalSec.hint': 'Fixed interval between full-board background probes (range {min}–{max}s, default {default}s = 15 min). A change takes effect on the next scheduled cycle.',
    'settings.activityThrottleSec.label': 'Activity throttle interval (seconds)',
    'settings.activityThrottleSec.hint': 'Minimum interval between immediate probes of one provider while it is active (range {min}–{max}s, default {default}s). Keeps pressure on upstream providers bounded.',
    'settings.activityDebounceSec.label': 'Post-activity quiet delay (seconds)',
    'settings.activityDebounceSec.hint': 'Quiet time after the last model call before one trailing refresh of that provider to capture settled billing (range {min}–{max}s, default {default}s).',
    'settings.overridden': 'Overridden',
    'settings.resetDefault': 'Reset to default',
    'settings.invalidRange': 'Enter a whole number of seconds from {min} to {max}, or leave blank to use the default.',
    'settings.unavailable': 'The quota board plugin is not loaded right now, so its settings cannot be edited.',
    'settings.readOnly': 'Settings for this deployment are read-only.',
    'settings.saveFailed': 'These values were not accepted; your drafts are kept so you can adjust them.',
    'settings.save': 'Save',
    'settings.saving': 'Saving…',
};

export const zh: Record<string, string> = {
    'section.title': '额度面板',
    'section.githubLink': '在 GitHub 查看 dsh-quota-board',
    'section.githubHideHint': '可在「插件 → 额度面板」设置中关闭此图标',
    'panel.loading': '正在读取额度…',
    'panel.error': '读取额度失败：{message}',
    'panel.refresh': '刷新',
    'panel.refreshing': '刷新中…',
    'panel.updated': '{seconds} 秒前更新',
    'panel.updatedJustNow': '刚刚更新',
    'panel.stale': '数据已过期',
    'panel.noCredential': '无凭据',
    'panel.noApi': '该供应商没有额度接口',
    'panel.noApiCount': '{count} 个供应商没有额度接口',
    'panel.noCredentialCount': '{count} 个供应商无凭据',
    'panel.emptyUnconfigured': '暂无可展示的额度行，悬停标题查看未配置供应商',
    'panel.credits': '{value} 积分',
    'panel.resetsAt': '{time} 重置',
    'panel.resetsIn': '{duration}后重置',
    'panel.noReset': '无重置',
    'panel.showRelativeReset': '切换为相对倒计时',
    'panel.showAbsoluteReset': '切换为绝对重置时间',
    'panel.paceHint': '窗口已用 {used}%，配速线在 {pace}%。',
    'panel.paceRemainingHint': '完整口径剩余 {full}%，配速口径剩余 {paceLeft}%。',
    'panel.paceFallbackHint': '此窗口无配速线，显示完整口径。',
    'panel.modeUsage': '用量',
    'panel.modeLeft': '剩余',
    'panel.modeFull': '完整',
    'panel.modePace': '配速',
    'panel.modeGroupLabel': '读数口径',
    'panel.switchToLeft': '切换为剩余读数',
    'panel.switchToUsage': '切换为用量读数',
    'panel.switchToPace': '按配速预算读数',
    'panel.switchToFull': '按原始额度比例读数',
    'panel.paceAxisHint': '配速预算剩 {paceLeft}%、已花 {paceSpent}%（窗口已用 {used}%；此视图不画配速线）。',
    'panel.exhausted': '窗口已用尽',
    'panel.pricingTruncated': '仅显示前 {shown} 个（共 {total} 个模型）',
    'panel.rateMultipliers': '模型倍率',
    'panel.freeModel': '免费',
    'panel.collapse': '收起「{name}」',
    'panel.expand': '展开「{name}」',
    'window.5h': '5 小时',
    'window.day': '每日',
    'window.week': '每周',
    'window.month': '每月',
    'window.year': '年',
    'window.balance': '余额',
    'window.window': '窗口',
    'settings.title': '额度面板',
    'settings.summary': '平时每 15 分钟安静兜底一次，只有正在调用模型的供应商才会自动加速查询（60 秒节流 / 60 秒防抖），不打扰你也不给上游添压力；在这里调整频率或开关。',
    'settings.enabled': '启用后台轮询',
    'settings.enabledHint': '关闭后暂停后台全量轮询与模型活动刷新；重新开启免重启恢复。',
    'settings.activityRefresh': '模型调用时定向刷新对应供应商',
    'settings.activityRefreshHint': '某供应商发生模型调用时，只刷新该供应商行（共享账户合并组算一次），按下方节流与防抖间隔限制频率，不扫全板。',
    'settings.showGithubLink': '显示标题 GitHub 图标',
    'settings.showGithubLinkHint': '在当前浏览器中显示「额度面板」标题旁的 GitHub 图标；关闭后立即隐藏（标题悬停汇总不受影响），点击即生效、无需保存。',
    'settings.pollIntervalSec.label': '后台全量兜底间隔（秒）',
    'settings.pollIntervalSec.hint': '两次全量后台探测之间的固定间隔（{min}–{max} 秒，默认 {default} 秒 = 15 分钟）。修改从下一轮后台定时器起生效。',
    'settings.activityThrottleSec.label': '活动节流间隔（秒）',
    'settings.activityThrottleSec.hint': '同一供应商活跃期间两次节流探测的最小间隔（{min}–{max} 秒，默认 {default} 秒）。限制对上游的请求频率。',
    'settings.activityDebounceSec.label': '活动结束防抖静默（秒）',
    'settings.activityDebounceSec.hint': '最后一次模型活动后保持安静多久再补一次收尾探测，拿到扣费后的最新额度（{min}–{max} 秒，默认 {default} 秒）。',
    'settings.overridden': '已覆盖',
    'settings.resetDefault': '恢复默认',
    'settings.invalidRange': '请填 {min} 到 {max} 之间的整数秒数；留空表示恢复默认值。',
    'settings.unavailable': '额度面板插件当前未加载，暂时无法配置。',
    'settings.readOnly': '本部署的设置当前为只读。',
    'settings.saveFailed': '本部署没有接受这些值，已保留你的修改供调整。',
    'settings.save': '保存',
    'settings.saving': '保存中…',
};

/** 本插件随包发布的 locale id。 */
export type QuotaLocale = 'zh' | 'en';

/** 从任意的当前激活 locale id 中挑出一个随包发布的 locale。 */
export function pickLocale(active: string | undefined): QuotaLocale {
    return active?.toLowerCase().startsWith('zh') === true ? 'zh' : 'en';
}

/** 基于一份随包发布字典的翻译器。 */
export interface Translator {
    (key: string, variables?: Record<string, string | number>): string;
    /** 该 locale（或英文回退字典）是否定义了此 key。 */
    has(key: string): boolean;
}

/**
 * 为某个随包发布的 locale 创建翻译器。
 *
 * 提供 `has()` 是为了让动态 key（`window.<id>`）能被查询，而不必把查询
 * 结果与 key 本身比较——若某个 locale 恰好把某个 key 译成了它自己的名字，
 * 那种比较就会失效。
 */
export function createTranslator(locale: QuotaLocale): Translator {
    const dictionary = locale === 'zh' ? zh : en;
    const translate = ((key: string, variables?: Record<string, string | number>) => {
        const text = dictionary[key] ?? en[key] ?? key;
        if (variables === undefined) return text;
        let resolved = text;
        for (const [name, value] of Object.entries(variables)) resolved = resolved.replaceAll(`{${name}}`, String(value));
        return resolved;
    }) as Translator;
    translate.has = (key: string) => dictionary[key] !== undefined || en[key] !== undefined;
    return translate;
}
