/**
 * 按 DSH 插件家族其余部分的统一方式解析 `$DSH_HOME`：
 * 环境变量覆盖优先，其次回退到平台 home 目录。
 *
 * @module dsh-quota-board/host/dsh-home
 */

import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { isAbsolute as posixIsAbsolute, join as posixJoin } from 'node:path/posix';

/** 按平台风格展开开头的 `~`（或 `~user`）。 */
export function expandHome(path: string, home: string = homedir()): string {
    const isPosix = home.startsWith('/');
    const j = isPosix ? posixJoin : join;
    if (path === '~') return home;
    if (path.startsWith('~/') || path.startsWith('~\\')) return j(home, path.slice(2));
    return path;
}

/** 按 `DSH_HOME` 环境变量优先、`home` 兜底目录解析 DSH 根目录（如 ~/.dsh）。 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
    const isPosix = home.startsWith('/');
    const j = isPosix ? posixJoin : join;
    const isAbs = isPosix ? posixIsAbsolute : isAbsolute;
    const raw = env.DSH_HOME;
    if (raw !== undefined && raw.trim() !== '') {
        const expanded = expandHome(raw.trim(), home);
        return isAbs(expanded) ? expanded : j(process.cwd(), expanded);
    }
    return j(home, '.dsh');
}

/** 从当前环境解析 DSH 根目录。 */
export function dshHome(): string {
    return resolveDshHome();
}
