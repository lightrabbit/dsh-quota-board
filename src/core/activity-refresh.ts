/**
 * 活动驱动的按 key 节流 + 防抖调度器（纯逻辑，不依赖 DSH / 网络）。
 *
 * 用于「模型补全钩子触发额度刷新」：
 * - 每次 `poke`（请求开始 / 流结束或中止）都重置该 key 的防抖倒计时；
 * - 若距该 key 上次实际启动读取已间隔 `throttleMs` 且当前没有在途读取，
 *   立即执行一次节流读取（首次立即触发）；
 * - 防抖倒计时到期（连续 `debounceMs` 无新 `poke`）时再补一次收尾读取
 *   （静默后收尾触发），保证拿到活动真正结束后的最新额度；
 * - 同一 key 的读取**绝不并发重叠**；慢读取期间到期的防抖收尾合并为当前
 *   读取结束后最多一次追赶读取，且追赶自身不会无限自触发；
 * - 不同 key 之间互不影响；`run` 的拒绝被吞掉（额度探测失败由适配器层投影成
 *   行内 `error`/`stale` 状态，调度器绝不产生未处理的 Promise rejection）。
 *
 * @module dsh-quota-board/core/activity-refresh
 */

/** 供应商友好的默认节流/防抖（60s）：限制公开发布后对单一上游的活动驱动请求频率。 */
export const DEFAULT_ACTIVITY_THROTTLE_MS = 60_000;
export const DEFAULT_ACTIVITY_DEBOUNCE_MS = 60_000;

export interface ActivityThrottleOptions {
    /** 同一 key 两次节流启动的最小间隔（ms）。 */
    throttleMs: () => number;
    /** 最后一次活动后需要保持安静的时长（ms）。 */
    debounceMs: () => number;
    /** 活动刷新当前是否启用（关闭时忽略 poke 且不执行到期收尾）。 */
    enabled: () => boolean;
    /** 把钩子传入的 id（如路由 id）映射为节流 key；返回 undefined 表示该 id 不需要刷新。 */
    resolveKey: (id: string) => string | undefined;
    /** 执行一次定向读取（返回值忽略）；`signal` 在 cancel/dispose 时中止。 */
    run: (key: string, signal: AbortSignal) => unknown;
    /** 时钟注入（测试用）。 */
    now?: () => number;
}

interface KeyState {
    lastStartMs: number | undefined;
    inFlight: boolean;
    debounceTimer: ReturnType<typeof setTimeout> | undefined;
    pendingAfterRun: boolean;
    controller: AbortController | undefined;
}

function nonNegativeMs(value: number, fallback: number): number {
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export class ActivityThrottle {
    private readonly options: ActivityThrottleOptions;
    private readonly now: () => number;
    private readonly states = new Map<string, KeyState>();
    private disposed = false;

    constructor(options: ActivityThrottleOptions) {
        this.options = options;
        this.now = options.now ?? Date.now;
    }

    /** 上报一次钩子活动（非阻塞、永不抛错）。 */
    poke(id: string): void {
        if (this.disposed || !this.isEnabled()) return;
        if (typeof id !== 'string' || id === '') return;
        let key: string | undefined;
        try {
            key = this.options.resolveKey(id);
        }
        catch {
            return;
        }
        if (key === undefined || key === '') return;

        const state = this.stateFor(key);
        this.clearDebounce(state);
        if (!state.inFlight && this.throttleElapsed(state.lastStartMs)) {
            this.startRun(key, state);
        }
        // 每次 poke 都重排静默收尾：即使刚做了节流启动，也要保证最后一次活动
        // 结束 debounceMs 后还有一轮拿到最新扣费结果的收尾读取。
        this.scheduleDebounce(key, state);
    }

    /**
   * 取消指定 key（或省略时取消全部 key）的待执行防抖与在途读取。
   * 实例仍可继续使用（用于配置热关闭/暂停）。
   */
    cancel(key?: string): void {
        const entries = key === undefined
            ? [...this.states.entries()]
            : this.states.has(key) ? [[key, this.states.get(key) as KeyState] as const] : [];
        for (const [entryKey, state] of entries) {
            this.clearDebounce(state);
            state.pendingAfterRun = false;
            state.controller?.abort(new Error('活动刷新已取消'));
            state.controller = undefined;
            this.states.delete(entryKey);
        }
    }

    /** 永久释放：中止全部在途请求并清空所有定时器。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.cancel();
    }

    /** 测试观测用：指定 key 是否有在途读取或待执行防抖。 */
    isPending(key: string): boolean {
        const state = this.states.get(key);
        return state !== undefined && (state.inFlight || state.debounceTimer !== undefined || state.pendingAfterRun);
    }

    private isEnabled(): boolean {
        try {
            return this.options.enabled();
        }
        catch {
            return false;
        }
    }

    private throttleMs(): number {
        return nonNegativeMs(this.options.throttleMs(), DEFAULT_ACTIVITY_THROTTLE_MS);
    }

    private debounceMs(): number {
        return nonNegativeMs(this.options.debounceMs(), DEFAULT_ACTIVITY_DEBOUNCE_MS);
    }

    private throttleElapsed(lastStartMs: number | undefined): boolean {
        if (lastStartMs === undefined) return true;
        return this.now() - lastStartMs >= this.throttleMs();
    }

    private stateFor(key: string): KeyState {
        let state = this.states.get(key);
        if (state === undefined) {
            state = {
                lastStartMs: undefined,
                inFlight: false,
                debounceTimer: undefined,
                pendingAfterRun: false,
                controller: undefined,
            };
            this.states.set(key, state);
        }
        return state;
    }

    private clearDebounce(state: KeyState): void {
        if (state.debounceTimer !== undefined) {
            clearTimeout(state.debounceTimer);
            state.debounceTimer = undefined;
        }
    }

    private scheduleDebounce(key: string, state: KeyState): void {
        state.debounceTimer = setTimeout(() => {
            state.debounceTimer = undefined;
            if (this.disposed || !this.isEnabled()) return;
            if (state.inFlight) {
                // 慢读取尚未结束时收尾不丢弃、也不重叠，合并为读完后一次追赶。
                state.pendingAfterRun = true;
                return;
            }
            this.startRun(key, state);
        }, this.debounceMs());
        state.debounceTimer.unref?.();
    }

    private startRun(key: string, state: KeyState): void {
        state.inFlight = true;
        state.lastStartMs = this.now();
        state.pendingAfterRun = false;
        const controller = new AbortController();
        state.controller = controller;
        void Promise.resolve()
            .then(() => this.options.run(key, controller.signal))
            .catch(() => undefined)
            .finally(() => {
                state.inFlight = false;
                if (state.controller === controller) state.controller = undefined;
                // cancel() 会把 state 从 map 删除；只有 state 仍存活时才继续追赶。
                if (this.states.get(key) !== state) return;
                if (this.disposed || !this.isEnabled()) {
                    state.pendingAfterRun = false;
                    return;
                }
                if (state.pendingAfterRun) {
                    this.startRun(key, state);
                }
            });
    }
}
