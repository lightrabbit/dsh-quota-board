/**
 * Client 半：注册面板的词典，并把额度看板作为
 * DSH 0.3.0 Session 面板的一个分栏
 * （`conversation.session.panel.section`）贡献进去。
 * Session 面板拥有浮层容器、分栏标题与行样式；
 * 本文件只递给它一个分栏组件和一个本地化标签。
 *
 * Client bundle 经 Host 的模块表加载，因此 React 来自
 * `require('react')`（见 `scripts/build-client.mjs`），
 * 所有绑定都住在工厂函数内部。
 *
 * @module dsh-quota-board/client/main
 */

import { useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import { QuotaPanel } from './QuotaPanel.js';
import { QuotaToolRow } from './QuotaToolRow.js';
import type { QuotaToolRowProps } from './QuotaToolRow.js';
import { createTranslator, en, pickLocale, zh } from './messages.js';
import type { ClientStorage } from './panel-prefs.js';
import { createQuotaStore } from './store.js';
import { createShowGithubLinkPreference, SHOW_GITHUB_LINK_STORAGE_KEY } from './panel-prefs.js';
import type { QuotaSettingsHost } from './QuotaSettings.js';

/**
 * Client 服务依赖：渲染器拥有槽位注册表，locale 运行时拥有词典。
 * 页面只在两者都存在时才被激活，包的 `dsh.client.inject`
 * 列表声明的也正是这一点。
 */
export const inject = ['slots', 'locale'];

/** Session 面板分栏 id；也是其标题操作区的 key。 */
export const SECTION_ID = 'quota-board';
/** Session 面板分栏顺序：紧跟内置的 Environment 分栏之后。 */
export const SECTION_ORDER = 50;
/** Session 面板为静态环境/上下文分栏声明的槽位。 */
export const SECTION_SLOT = 'conversation.session.panel.section';
/** 本插件文案的 locale 命名空间。 */
export const LOCALE_NAMESPACE = 'quotaBoard';
/** 工具调用卡片槽位：按 wire 工具名匹配（`keyed`，session 作用域）。 */
export const TOOL_VIEW_SLOT = 'tool.call.toolview';
/** 本插件唯一 agent 工具的 wire 名，也是工具卡槽位的 key。 */
export const TOOL_VIEW_KEY = 'query_model_quota';

/** 本半部分消费的 locale 接口面。 */
interface LocaleFace {
    register(ns: string, locale: string, dict: Record<string, string>): () => void;
    getSnapshot(): { active: string };
    subscribe(listener: () => void): () => void;
}

/** 本半部分消费的槽位接口面。 */
interface SlotsFace {
    inject(name: string, callback: () => void | (() => void)): void;
    register(
        options: {
            name: string;
            id?: string;
            key?: string;
            order?: number;
            label?: string | (() => string);
            locale?: string;
        },
        component: (props: never) => React.ReactElement,
    ): () => void;
}

/** 本半部分读取的窄化 client 上下文形态。 */
interface QuotaClientContext {
    locale: LocaleFace;
    slots: SlotsFace;
}

/**
 * 探测一次存储可用性：有些嵌入环境暴露了 `localStorage`
 * 但写入时抛错（隐私模式），丢掉第一条偏好比
 * 干脆不持久化运行还要糟。
 */
function browserStorage(): ClientStorage | undefined {
    try {
        const storage = globalThis.localStorage;
        if (storage === undefined || storage === null) return undefined;
        const probe = '__dsh_quota_board_probe__';
        storage.setItem(probe, '1');
        storage.removeItem(probe);
        return storage;
    }
    catch {
        return undefined;
    }
}

/**
 * 激活 Client 半。
 *
 * @param ctx Cordis client 上下文。
 */
export function apply(ctx: Context): void {
    const client = ctx as unknown as QuotaClientContext;
    ctx.effect(() => {
        const offZh = client.locale.register(LOCALE_NAMESPACE, 'zh', zh);
        const offEn = client.locale.register(LOCALE_NAMESPACE, 'en', en);
        return () => {
            offZh();
            offEn();
        };
    }, 'quota-board: dictionaries');

    const storage = browserStorage();
    const store = createQuotaStore({ locale: client.locale });
    ctx.effect(() => () => store.dispose(), 'quota-board: store');
    // 在这里就开始读取，而不是等 Session 面板首次打开：
    // 这样首次打开时已有的就是 host 快照，而不是空分栏。
    store.start();

    // 标题 GitHub 图标显隐是本浏览器内的外观偏好（localStorage，与读数口径/折叠同列）：
    // 面板与设置卡片共享同一偏好实例，设置里点击开关立即显隐，无需 Host 配置写入或保存表单。
    const githubLinkPref = createShowGithubLinkPreference(storage);
    ctx.effect(() => {
        if (typeof window === 'undefined') return () => undefined;
        const onStorage = (event: StorageEvent) => {
            if (event.key === null || event.key === SHOW_GITHUB_LINK_STORAGE_KEY) githubLinkPref.refresh();
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, 'quota-board: github link preference storage sync');

    const Section = () => {
        const showGithubLink = useSyncExternalStore(
            githubLinkPref.subscribe,
            githubLinkPref.getSnapshot,
            githubLinkPref.getSnapshot,
        );
        return (
            <QuotaPanel
                store={store}
                showGithubLink={showGithubLink}
                {...(storage !== undefined ? { storage } : {})}
            />
        );
    };

    // label 是函数，这样活动 locale 变化时
    // Session 面板会重新解析分栏标题。
    const label = (): string => createTranslator(pickLocale(client.locale.getSnapshot().active))('section.title');

    client.slots.inject(SECTION_SLOT, () => client.slots.register({
        name: SECTION_SLOT,
        id: SECTION_ID,
        order: SECTION_ORDER,
        label,
    }, Section));

    // `query_model_quota` 的专用工具卡：keyed 槽位按 wire 工具名匹配，
    // 通过 `locale` 声明拿到随 locale revision 刷新的 `t` 座位；
    // 注册包装器在每次渲染时读取当前激活 locale，供卡片格式化本地时间。
    const ToolView = (props: QuotaToolRowProps) => (
        <QuotaToolRow {...props} locale={client.locale.getSnapshot().active} />
    );
    client.slots.inject(TOOL_VIEW_SLOT, () => client.slots.register({
        name: TOOL_VIEW_SLOT,
        key: TOOL_VIEW_KEY,
        locale: LOCALE_NAMESPACE,
    }, ToolView));

    // 官方插件设置槽（plugins.item 顶部「额度面板」卡片 + plugins.row.config 行详情配置区）：
    // 通过 Cordis 服务注入按需获取 `configForms` 后动态加载表单模块；没有 `ctx.inject` 的精简 mock 上下文跳过。
    const cordisHost = ctx as unknown as {
        inject?: (deps: readonly string[], callback: (inner: unknown) => void) => unknown;
    };
    if (typeof cordisHost.inject === 'function') {
        cordisHost.inject(['configForms'], (inner) => {
            const innerWithEffect = inner as { effect: (fn: () => unknown, label?: string) => unknown };
            innerWithEffect.effect(() => {
                let disposed = false;
                void import('./QuotaSettings.js')
                    .then(({ registerQuotaSettings }) => {
                        if (disposed) return;
                        const settingsLabel = (): string =>
                            createTranslator(pickLocale(client.locale.getSnapshot().active))('settings.title');
                        registerQuotaSettings(inner as unknown as QuotaSettingsHost, LOCALE_NAMESPACE, settingsLabel, githubLinkPref);
                    })
                    .catch(() => undefined);
                return () => { disposed = true; };
            }, 'quota-board: settings slots');
        });
    }
}
