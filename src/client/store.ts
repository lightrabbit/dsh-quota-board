/**
 * Client 半的额度 store：一个外部 store（`useSyncExternalStore`
 * 形态），持有快照、请求阶段与轮询定时器。
 *
 * 轮询随 Client 半启动（`start()`），此后只要 Client 半存活就一直运行，
 * **无论 Session 面板是否打开**，这样读者第一次打开额度分栏时就已经
 * 有读数，而不必等第一次探测。
 * 分栏挂载会触发一次额外读取（`open()`），
 * 使新鲜度时间戳不至于落后一个轮询间隔。
 *
 * 看板还是空的时候 store 会更快地重试（`CLIENT_WARMUP_POLL_MS`），
 * 因为页面可能在 host 完成第一次探测之前就加载了；预热是有上限的，
 * 这样枚举不到任何路由的 profile 就不会永远轮询下去。
 *
 * host 自己按固定间隔轮询兜底，overview 路由只提供内存中的快照，
 * 所以 client 轮询只是一次廉价的本地读取。
 * 面板关闭时也不会对供应商网络产生额外压力。
 *
 * @module dsh-quota-board/client/store
 */

import type { QuotaSnapshot } from '../core/types.js';
import { emptySnapshot } from '../core/types.js';
import { fetchOverview, fetchRefresh } from './api.js';
import type { QuotaApiResult, QuotaRequestOptions } from './api.js';
import { pickLocale } from './messages.js';
import type { QuotaLocale } from './messages.js';

/** Client 半存活期间的轮询间隔。 */
export const CLIENT_POLL_MS = 30_000;
/**
 * host 还没产出任何一行时的重试间隔。
 *
 * 页面可能在 host 完成第一轮探测之前就加载了（host 启动后会先等
 * `FIRST_POLL_DELAY_MS`），而全新安装没有持久化快照可以填补这段空窗。
 * 若在这里干等一整个轮询间隔，就会画出 30 秒的空面板 ——
 * 这正是整个模块存在所要避免的缺陷。
 */
export const CLIENT_WARMUP_POLL_MS = 3_000;
/** 空看板在回落到正常轮询节奏之前允许的预热重试次数。 */
export const CLIENT_WARMUP_RETRIES = 10;

/** store 的请求阶段。 */
export type QuotaPhase = 'idle' | 'loading' | 'ready' | 'error';

/** 不可变的 store 状态。 */
export interface QuotaState {
    snapshot: QuotaSnapshot;
    phase: QuotaPhase;
    /** 上一次调用失败时的脱敏失败摘要。 */
    error?: string;
    /** 手动刷新在途时为 true。 */
    refreshing: boolean;
    locale: QuotaLocale;
}

/** store 订阅的服务（为测试而收窄）。 */
export interface QuotaStoreOptions {
    /** Host 的 locale 接口面：`getSnapshot().active` 加 `subscribe`。 */
    locale?: {
        getSnapshot(): { active: string };
        subscribe(listener: () => void): () => void;
    };
    now?: () => number;
    /** 请求覆盖（测试用）。 */
    loadOverview?: (options?: QuotaRequestOptions) => Promise<QuotaSnapshot | QuotaApiResult>;
    loadRefresh?: (options?: QuotaRequestOptions) => Promise<QuotaSnapshot | QuotaApiResult>;
}

/** 一个外部 store。 */
export interface QuotaStore {
    subscribe(listener: () => void): () => void;
    getSnapshot(): QuotaState;
    /**
   * 开始读取 host 快照。Client 半加载时调用一次，
   * 这样分栏无需被打开就有数字。幂等。
   */
    start(): void;
    /** 面板刚刚打开：不等下一个心跳再读一次。 */
    open(): void;
    /** 强制一次 host 探测周期。 */
    refresh(): Promise<void>;
    dispose(): void;
}

function errorMessage(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.slice(0, 200);
}

/** 创建额度 store。 */
export function createQuotaStore(options: QuotaStoreOptions = {}): QuotaStore {
    const listeners = new Set<() => void>();
    const now = options.now ?? Date.now;
    const loadOverview = options.loadOverview ?? fetchOverview;
    const loadRefresh = options.loadRefresh ?? fetchRefresh;
    const disposers: Array<() => void> = [];
    const requestAbort = new AbortController();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    /** 一次 overview 读取运行中为 true；第二次触发会加入这次读取。 */
    let reading = false;
    /** 空看板已消耗的预热重试次数（有行之后重置）。 */
    let warmupRetries = 0;
    /**
   * 快照写入的单调递增序号。
   *
   * `load()`（轮询）与 `refresh()`（按钮）是两条独立的写入路径；
   * 较慢的早期请求不得覆盖更新的答复，
   * 在手动刷新之前启动的轮询也不得让旧文档复活。
   * 此序号只守护快照/阶段的写入。
   */
    let requestSeq = 0;
    /**
   * 最近一次手动刷新的 id。
   *
   * `refreshing` 是 UI 生命周期，绝不能与 `requestSeq` 绑定：
   * 后台 `load()`/`open()` 调用会在刷新 POST 仍在途时推进
   * `requestSeq`。只有最近一次手动刷新可以清除 `refreshing`，
   * 而且即使它的快照因过期被丢弃，
   * 也必须要在 `finally` 里清除。
   */
    let refreshSeq = 0;
    let etag: string | undefined;
    let state: QuotaState = {
        snapshot: emptySnapshot(now()),
        phase: 'idle',
        refreshing: false,
        locale: pickLocale(options.locale?.getSnapshot().active),
    };

    const publish = (patch: Partial<QuotaState>): void => {
        if (disposed) return;
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
    };

    /**
   * 下一次读取的等待间隔。
   *
   * 空看板按预热节奏重试，且有上限：确实枚举不到任何路由的
   * profile 不得以 3 秒的间隔永远轮询下去。
   */
    const nextDelayMs = (): number => {
        const empty = state.snapshot.providers.length === 0;
        if (empty && warmupRetries < CLIENT_WARMUP_RETRIES) {
            warmupRetries += 1;
            return CLIENT_WARMUP_POLL_MS;
        }
        return CLIENT_POLL_MS;
    };

    const schedule = (continuous = false): void => {
        if (disposed || !started) return;
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = undefined;
            void load();
        }, continuous ? 0 : nextDelayMs());
    };

    /** 兼容测试中的旧 load mock；生产结果同时携带快照与 HTTP ETag。 */
    const adoptTransport = (result: QuotaSnapshot | QuotaApiResult): {
        snapshot: QuotaSnapshot | undefined;
        etag: string | undefined;
        continuous: boolean;
    } => {
        const apiResult = 'snapshot' in result || 'etag' in result ? result as QuotaApiResult : undefined;
        if (apiResult !== undefined) {
            return { snapshot: apiResult.snapshot, etag: apiResult.etag, continuous: apiResult.etag !== undefined };
        }
        return { snapshot: result as QuotaSnapshot, etag: undefined, continuous: false };
    };

    /** 读取一次 host 快照；失败时保留上一份好数据。 */
    const load = async (): Promise<void> => {
        if (disposed || reading) return;
        reading = true;
        const seq = ++requestSeq;
        let continuous = false;
        publish({ phase: state.snapshot.providers.length === 0 ? 'loading' : state.phase });
        try {
            const result = adoptTransport(await loadOverview({
                ...(etag !== undefined ? { ifNoneMatch: etag } : {}),
                signal: requestAbort.signal,
            }));
            continuous = result.continuous;
            if (disposed || seq !== requestSeq) return;
            if (result.etag !== undefined) etag = result.etag;
            if (result.snapshot !== undefined) {
                // 只要存在任何一行（哪怕是失败或占位的行），看板就算热起来了：
                // 此后正常节奏就足够了。
                if (result.snapshot.providers.length > 0) warmupRetries = 0;
                publish({ snapshot: result.snapshot, phase: 'ready', ...(state.error === undefined ? {} : { error: undefined }) });
            }
            else {
                publish({ phase: 'ready', ...(state.error === undefined ? {} : { error: undefined }) });
            }
        }
        catch (error) {
            if (disposed || seq !== requestSeq) return;
            publish({ phase: 'error', error: errorMessage(error) });
        }
        finally {
            reading = false;
            schedule(continuous);
        }
    };

    const store: QuotaStore = {
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getSnapshot() {
            return state;
        },
        start() {
            if (disposed || started) return;
            started = true;
            void load();
        },
        open() {
            // 周期性定时器本来就在跑；这里只关乎面板打开瞬间显示的
            // 数字是否新鲜。`load()` 会加入已在途的读取，
            // 而不是再发起第二个。
            void load();
        },
        async refresh() {
            if (disposed) return;
            const seq = ++requestSeq;
            const refreshId = ++refreshSeq;
            publish({ refreshing: true });
            try {
                const result = adoptTransport(await loadRefresh({ signal: requestAbort.signal }));
                if (disposed || seq !== requestSeq) return;
                if (result.etag !== undefined) etag = result.etag;
                publish({
                    ...(result.snapshot !== undefined ? { snapshot: result.snapshot } : {}),
                    phase: 'ready',
                    refreshing: false,
                    ...(state.error === undefined ? {} : { error: undefined }),
                });
            }
            catch (error) {
                if (disposed || seq !== requestSeq) return;
                publish({ refreshing: false, phase: 'error', error: errorMessage(error) });
            }
            finally {
                // 当前这次手动刷新始终负责指示器的清理，即使后台读取
                // 推进了 requestSeq 并让快照过期。已被取代的手动刷新
                // 不得清除更新一次的指示器。
                if (refreshId === refreshSeq && state.refreshing && !disposed) publish({ refreshing: false });
            }
        },
        dispose() {
            disposed = true;
            requestAbort.abort();
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            for (const dispose of disposers) dispose();
            disposers.length = 0;
            listeners.clear();
        },
    };

    if (options.locale !== undefined) {
        disposers.push(options.locale.subscribe(() => {
            const locale = pickLocale(options.locale?.getSnapshot().active);
            if (locale !== state.locale) publish({ locale });
        }));
    }
    return store;
}
