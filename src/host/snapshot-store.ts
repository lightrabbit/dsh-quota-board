/**
 * 持久化快照存储：`$DSH_HOME/dsh-quota-board/snapshot.json`，采用原子写入
 * （唯一临时文件 → fsync → rename），即使写入中途崩溃也不会留下
 * 半份文档。
 *
 * @module dsh-quota-board/host/snapshot-store
 */

import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseSnapshot } from '../core/types.js';
import type { QuotaSnapshot } from '../core/types.js';

let tempSequence = 0;

/**
 * 原子地写入一份 JSON 文档。
 *
 * 临时文件名由 pid、进程内计数器和随机后缀拼成，因此落在同一毫秒
 * 的两个写入方也会得到不同的文件（同名临时文件会让一次 rename 覆盖
 * 掉另一次的半截写入）。调用方仍须对同一路径的写入串行化：
 * 原子性保证的是文件完整，而不是「最后写入者获胜」的
 * 先后顺序。
 */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    tempSequence += 1;
    const suffix = Math.random().toString(36).slice(2, 10);
    const temporary = `${path}.${String(process.pid)}.${String(tempSequence)}.${suffix}.tmp`;
    try {
        const handle = await open(temporary, 'w');
        try {
            await handle.writeFile(JSON.stringify(value, null, 1), 'utf8');
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        await rename(temporary, path);
    }
    catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
    }
}

/** 以单个目录为根的快照文件存储。 */
export class SnapshotStore {
    private readonly dir: string;

    constructor(dir: string) {
        this.dir = dir;
    }

    /** 快照文件路径（测试与诊断也会用到）。 */
    get path(): string {
        return join(this.dir, 'snapshot.json');
    }

    /** 读取已持久化的快照；文件缺失或格式非法时读为 undefined。 */
    async load(): Promise<QuotaSnapshot | undefined> {
        try {
            const text = await readFile(this.path, 'utf8');
            return parseSnapshot(JSON.parse(text));
        }
        catch {
            return undefined;
        }
    }

    /** 原子地持久化一份快照。 */
    async save(snapshot: QuotaSnapshot): Promise<void> {
        await writeJsonAtomic(this.path, snapshot);
    }
}
