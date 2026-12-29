/**
 * 内部峰谷时间计算辅助（仅内置适配器使用，不是公共 UI/契约类型）。
 *
 * 中国标准时间固定为 UTC+8（无夏令时），这里用偏移后的 UTC 字段计算，
 * 不依赖宿主本地时区与 `Intl` 数据。
 *
 * @module dsh-quota-board/core/providers/schedule
 */

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function pad2(value: number): string {
    return value < 10 ? `0${String(value)}` : String(value);
}

/** 上海本地时钟的结构化事实与可解释的判定时刻文本。 */
export interface ShanghaiClock {
    /** 0 = 周日 … 6 = 周六。 */
    readonly weekday: number;
    /** 当天 00:00 起的分钟数（向下取整）。 */
    readonly minutes: number;
    /** `YYYY-MM-DD HH:mm:ss（Asia/Shanghai, UTC+8）`。 */
    readonly text: string;
}

/** 将任一时钟毫秒数转换为固定的 UTC+8 墙钟事实。 */
export function shanghaiClock(nowMs: number): ShanghaiClock {
    const shifted = new Date(nowMs + SHANGHAI_OFFSET_MS);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    const hours = shifted.getUTCHours();
    const minutes = shifted.getUTCMinutes();
    const seconds = shifted.getUTCSeconds();
    return {
        weekday: shifted.getUTCDay(),
        minutes: hours * 60 + minutes,
        text: `${String(year)}-${pad2(month)}-${pad2(day)} ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}（Asia/Shanghai, UTC+8）`,
    };
}

/** 是否为周一至周五（不含法定节假日核验）。 */
export function isWorkday(clock: ShanghaiClock): boolean {
    return clock.weekday >= 1 && clock.weekday <= 5;
}
