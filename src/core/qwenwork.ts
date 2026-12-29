/**
 * QwenWork 纯解析兼容门面。
 *
 * 实现已迁移到 `core/providers/qwenwork.ts`（与适配器工厂同文件）；这里保留
 * 旧导入路径与纯解析导出。
 *
 * @module dsh-quota-board/core/qwenwork
 */

export {
    parseQwenworkOverview,
    qwenworkUsedPercent,
    QWENWORK_SITES,
} from './providers/qwenwork.js';
export type { QwenworkParse } from './providers/qwenwork.js';
