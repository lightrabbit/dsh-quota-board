/**
 * 额度面板的官方插件设置表单：挂在插件管理器的 `plugins.bundle.config`
 * （`dsh-quota-board` 包自身详情页的「设置」区）与 `plugins.row.config`
 * （`quota-board` 行详情配置区）两个官方设置槽上。
 *
 * 不占用 `plugins.item`：该槽留给 DSH 官方内置插件设置页，本插件只是普通 bundle，
 * 挂在里面会出现在「内置插件」分组，造成误导。
 *
 * 使用 `@deepseek-ai/dsh-client-ui-primitives/client` 的官方 `SettingsForm` / `SettingsFormModel`：
 * - 编辑先在本地暂存（draft），点「保存」一次性走 revision-fenced `settings.mutate` 写入；
 * - 全部字段在 Host 侧都是 `volatile()`，保存后通过 `loader/volatile-update` 热生效、免重启；
 * - 支持单字段「恢复默认」（清空用户覆盖）与顶部「恢复/取消暂存」（`SettingsForm` 自带）；
 * - 表单数据来自共享 `configForms.get('quota-board')`，与 `settings.describe()` 的命名空间一致。
 * - 标题 GitHub 图标显隐是纯浏览器外观偏好，走 `localStorage` 共享偏好实例（`panel-prefs.ts`），
 *   作为独立开关放在表单上方，点击立即生效、不参与表单暂存与保存。
 *
 * @module dsh-quota-board/client/QuotaSettings
 */

import type { ReactNode } from 'react';
import {
    SettingsForm,
    SettingsFormModel,
    SettingsValueField,
    Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
    SettingsFieldState,
    SettingsFormScope,
    SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { ShowGithubLinkPreference } from './panel-prefs.js';
import {
    NUMBER_FIELD_LIMITS,
    QUOTA_SETTINGS_BUNDLE_KEY,
    QUOTA_SETTINGS_NAMESPACE,
    QUOTA_SETTINGS_ROW_KEY,
    createQuotaFieldSpecs,
    switchChecked,
} from './settings-spec.js';

type Translate = (key: string, params?: Record<string, unknown>) => string;

type FieldView = SettingsFieldState;

interface QuotaSettingsProjection extends SettingsFormShell {
    enabled: FieldView;
    activityRefresh: FieldView;
    pollIntervalSec: FieldView;
    activityThrottleSec: FieldView;
    activityDebounceSec: FieldView;
}

interface StoreLike<S> {
    getSnapshot(): S;
    subscribe(listener: () => void): () => void;
}

interface QuotaSettingsInject {
    hooks: {
        quotaSettings: StoreLike<QuotaSettingsProjection>;
        showGithubLink?: ShowGithubLinkPreference;
    };
    edit: (field: string, text: string) => void;
    resetField: (field: string) => void;
    save: () => void;
    discard: () => void;
    toggle: (field: string, enabled: boolean) => void;
    setShowGithubLink?: (show: boolean) => void;
}

export class QuotaSettingsController {
    private readonly form: SettingsFormModel<Record<string, unknown>>;
    private readonly store: StoreLike<QuotaSettingsProjection>;
    private readonly showGithubLinkPref: ShowGithubLinkPreference | undefined;

    constructor(scope: SettingsFormScope<Record<string, unknown>>, showGithubLinkPref?: ShowGithubLinkPreference) {
        this.form = new SettingsFormModel(scope, createQuotaFieldSpecs());
        this.showGithubLinkPref = showGithubLinkPref;
        this.store = this.form.bind((): QuotaSettingsProjection => ({
            ...this.form.shell(),
            enabled: this.form.field('enabled'),
            activityRefresh: this.form.field('activityRefresh'),
            pollIntervalSec: this.form.field('pollIntervalSec'),
            activityThrottleSec: this.form.field('activityThrottleSec'),
            activityDebounceSec: this.form.field('activityDebounceSec'),
        }));
    }

    inject(): Record<string, unknown> {
        const actions = this.form.actions();
        const pref = this.showGithubLinkPref;
        const value: QuotaSettingsInject = {
            hooks: pref !== undefined
                ? { quotaSettings: this.store, showGithubLink: pref }
                : { quotaSettings: this.store },
            edit: actions.edit,
            resetField: actions.resetField,
            save: actions.save,
            discard: actions.discard,
            toggle: (field, enabled) => { actions.edit(field, String(enabled)); },
            ...(pref !== undefined ? { setShowGithubLink: (show: boolean) => { pref.setShow(show); } } : {}),
        };
        return value as unknown as Record<string, unknown>;
    }

    dispose(): void {
        this.form.dispose();
    }
}

interface QuotaSettingsPageProps {
    t: Translate;
    view?: string;
    edit: (field: string, text: string) => void;
    resetField: (field: string) => void;
    save: () => void;
    discard: () => void;
    toggle: (field: string, enabled: boolean) => void;
    useQuotaSettings: <S>(selector: (state: QuotaSettingsProjection) => S) => S;
    useShowGithubLink?: <S>(selector: (value: boolean) => S) => S;
    setShowGithubLink?: (show: boolean) => void;
}

function formLabels(t: Translate) {
    return {
        unavailable: t('settings.unavailable'),
        readOnly: t('settings.readOnly'),
        saveFailed: t('settings.saveFailed'),
        save: t('settings.save'),
        saving: t('settings.saving'),
    };
}

/**
 * 标题 GitHub 图标显隐开关（本地浏览器偏好，点击立即持久化并热生效，不走表单保存/放弃）。
 * 放在 `SettingsForm` 外层，使本地偏好在表单只读或暂不可用配置段时依然可用。
 */
function GithubLinkPreferenceSwitch(props: {
    t: Translate;
    useShowGithubLink: <S>(selector: (value: boolean) => S) => S;
    setShowGithubLink: (show: boolean) => void;
}): ReactNode {
    const { t } = props;
    const show = props.useShowGithubLink(value => value);
    const label = t('settings.showGithubLink');
    return (
        <div
            data-pref="show-github-link"
            style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 16,
                padding: '12px 0',
                borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
            }}
        >
            <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ color: 'var(--dsw-alias-label-primary)', fontSize: 13, fontWeight: 500, lineHeight: 1.5 }}>{label}</div>
                <p style={{ margin: '4px 0 0', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: 1.5 }}>{t('settings.showGithubLinkHint')}</p>
            </div>
            <Switch
                checked={show}
                onChange={(next) => { props.setShowGithubLink(next); }}
                label={label}
            />
        </div>
    );
}

/** 包详情 `plugins.bundle.config` 与行详情 `plugins.row.config` 摘要位的一句话说明（`view: 'summary'`）。 */
export function QuotaSettingsPage(props: QuotaSettingsPageProps): ReactNode {
    const state = props.useQuotaSettings(snapshot => snapshot);
    const { t, edit, resetField, toggle } = props;
    if (props.view === 'summary') return t('settings.summary');

    const switchRow = (field: 'enabled' | 'activityRefresh', label: string, hint: string, checked: boolean) => (
        <div
            key={field}
            style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 16,
                padding: '12px 0',
                borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
            }}
        >
            <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ color: 'var(--dsw-alias-label-primary)', fontSize: 13, fontWeight: 500, lineHeight: 1.5 }}>{label}</div>
                <p style={{ margin: '4px 0 0', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: 1.5 }}>{hint}</p>
            </div>
            <Switch
                checked={checked}
                onChange={(next) => { toggle(field, next); }}
                label={label}
                disabled={!state.writable}
            />
        </div>
    );

    return (
        <div>
            {props.useShowGithubLink !== undefined && props.setShowGithubLink !== undefined ? (
                <GithubLinkPreferenceSwitch
                    t={t}
                    useShowGithubLink={props.useShowGithubLink}
                    setShowGithubLink={props.setShowGithubLink}
                />
            ) : null}
            <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
                {switchRow('enabled', t('settings.enabled'), t('settings.enabledHint'), switchChecked(state.enabled.text))}
                {switchRow(
                    'activityRefresh',
                    t('settings.activityRefresh'),
                    t('settings.activityRefreshHint'),
                    switchChecked(state.activityRefresh.text),
                )}
                {NUMBER_FIELD_LIMITS.map((limit) => {
                    const fieldState = state[limit.field as 'pollIntervalSec' | 'activityThrottleSec' | 'activityDebounceSec'];
                    const label = t(`settings.${limit.field}.label`);
                    return (
                        <SettingsValueField
                            key={limit.field}
                            id={`plugin-config-quota-board-${limit.field}`}
                            label={label}
                            hint={t(`settings.${limit.field}.hint`, { min: limit.min, max: limit.max, default: limit.defaultSec })}
                            overriddenLabel={t('settings.overridden')}
                            resetLabel={t('settings.resetDefault')}
                            invalidLabel={t('settings.invalidRange', { min: limit.min, max: limit.max })}
                            numeric={true}
                            disabled={!state.writable}
                            {...fieldState}
                            onEdit={(text) => { edit(limit.field, text); }}
                            onReset={() => { resetField(limit.field); }}
                        />
                    );
                })}
            </SettingsForm>
        </div>
    );
}

/** 最小窄接口：由入口 `main.tsx` 注入真实上下文。 */
export interface QuotaSettingsHost {
    slots: {
        inject(name: string, callback: () => unknown): unknown;
        register(options: {
            name: string;
            id?: string;
            key?: string;
            order?: number;
            label?: string | (() => string);
            locale?: string;
            inject?: () => Record<string, unknown>;
        }, component: (props: never) => ReactNode): unknown;
    };
    configForms: {
        get(ns: string): SettingsFormScope<Record<string, unknown>>;
        whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => void): () => void;
    };
    effect(fn: () => unknown, label?: string): unknown;
}

/**
 * 注册双入口设置表单：
 * 1. `plugins.bundle.config`（key `dsh-quota-board`）：`dsh-quota-board` 包自身详情页
 *    的「设置」区（DSH 0.3.x 该页直接内联展示，0.4.x 在「设置」标签页内）；
 * 2. `plugins.row.config`（key `dsh-quota-board#quota-board`）：`quota-board` 行详情页配置区。
 * 两者共享同一个 `SettingsFormModel` 暂存实例；`SettingsForm` 在离开页面时自动 `discard` 未保存草稿。
 * 另在表单上方挂载独立的标题 GitHub 图标显隐开关（由 `showGithubLinkPref` 驱动，本地立即生效）。
 */
export function registerQuotaSettings(
    host: QuotaSettingsHost,
    localeNamespace: string,
    showGithubLinkPref?: ShowGithubLinkPreference,
): void {
    const controller = new QuotaSettingsController(host.configForms.get(QUOTA_SETTINGS_NAMESPACE), showGithubLinkPref);
    host.effect(() => () => { controller.dispose(); }, 'quota-board: settings form model');

    host.effect(
        () => host.configForms.whileServed([QUOTA_SETTINGS_NAMESPACE], () =>
            host.slots.inject('plugins.bundle.config', () =>
                host.slots.register({
                    name: 'plugins.bundle.config',
                    key: QUOTA_SETTINGS_BUNDLE_KEY,
                    locale: localeNamespace,
                    inject: () => controller.inject(),
                }, QuotaSettingsPage as (props: never) => ReactNode))),
        'quota-board: plugins.bundle.config settings form',
    );

    host.effect(
        () => host.configForms.whileServed([QUOTA_SETTINGS_NAMESPACE], () =>
            host.slots.inject('plugins.row.config', () =>
                host.slots.register({
                    name: 'plugins.row.config',
                    key: QUOTA_SETTINGS_ROW_KEY,
                    locale: localeNamespace,
                    inject: () => controller.inject(),
                }, QuotaSettingsPage as (props: never) => ReactNode))),
        'quota-board: plugins.row.config settings form',
    );
}
