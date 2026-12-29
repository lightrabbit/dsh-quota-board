/**
 * 模型补全活动钩子：挂在 DSH 官方 `llm/stream` waterfall 上，不改写请求、
 * 不阻塞或延迟模型流，只在流开始与流结束（含异常/消费者提前关闭）时上报
 * 对应路由 id（`options.provider`）给节流防抖调度器。
 *
 * 为什么挂在 `llm/stream` 而不是 agent 循环内部：
 * `LlmRuntime` 的公开补全入口统一走 `stream()` → `ctx.waterfall('llm/stream', ...)`，
 * 主对话、子 agent、工作流、压缩/标题等扩展调用都会经过这里，且都携带
 * `options.provider`（选中适配器/路由的 id）。监听 `{ global: true }` 以接收
 * 子作用域上下文发出的调用（与 `dsh-session-title` / `dsh-timeline` 相同）。
 *
 * @module dsh-quota-board/host/activity-hook
 */

import type { Context } from '@deepseek-ai/cordis';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';

/** 安全执行一次回调，任何异常都不允许传播进模型请求流。 */
function safeNotify(notify: (providerId: string) => void, providerId: string): void {
    try {
        notify(providerId);
    }
    catch {
    // 额度刷新只是旁观副作用，绝不能影响模型补全。
    }
}

/**
 * 包装上游流，原样转发每个 chunk；在流正常结束、抛错或消费者提前关闭
 * （`for await` 的 AsyncIteratorClose 会调用上游 `return()`）时触发一次 `onSettle`。
 */
export async function* wrapActivityStream(
    upstream: AsyncIterable<StreamChunk>,
    onSettle: () => void,
): AsyncGenerator<StreamChunk, void, unknown> {
    try {
        for await (const chunk of upstream) {
            yield chunk;
        }
    }
    finally {
        try {
            onSettle();
        }
        catch {
            // 回调异常绝不传播进模型流。
        }
    }
}

/**
 * 注册全局 `llm/stream` 监听器，返回注销函数（调用方也可挂在 `ctx.effect` 里）。
 * 钩子被触发时：
 * - 流开始：调用一次 `onActivity(provider)`（可能触发节流立即读取）；
 * - 流结束：再调用一次 `onActivity(provider)`（重置防抖倒计时，捕获本次扣费结果）。
 */
export function installModelActivityHook(
    ctx: Context,
    onActivity: (providerId: string) => void,
): () => void {
    return ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => {
        const provider = typeof options?.provider === 'string' ? options.provider : '';
        if (provider === '') return next();
        safeNotify(onActivity, provider);
        let upstream: AsyncIterable<StreamChunk>;
        try {
            upstream = next();
        }
        catch (error) {
            safeNotify(onActivity, provider);
            throw error;
        }
        return wrapActivityStream(upstream, () => onActivity(provider));
    }, { global: true });
}
