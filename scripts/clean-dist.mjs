import { rmSync } from 'node:fs';

// 只清理项目内的固定路径，不接受调用者传入目标。
rmSync(new URL('../dist/', import.meta.url), { recursive: true, force: true });
