/**
 * 内置的 `quota-adapter-authoring` 运行时 skill 提供器。
 *
 * 资源随 npm 包一起发布在 `skills/quota-adapter-authoring/`；`resourceBase`
 * 指向该打包目录，`SKILL.md` 是中文低自由度操作手册，`scripts/init-adapter.mjs`
 * 与 `scripts/verify-adapter.mjs` 负责生成/机械验证外部 Host-only bundle。
 *
 * 通过 `ctx.inject(['skills'], ...)` 软依赖注册：没有 skills 服务时插件其余功能
 * 照常运行；skill 服务就绪后（包括 `enabled: false` 的插件实例）注册 provider
 * runtime 条目，并在插件卸载时自动注销（`effect` 绑定当前 fiber）。
 *
 * @module dsh-quota-board/host/authoring-skill
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { SkillRegistration } from '@deepseek-ai/dsh-skill';

/** 运行时 skill 名称（短横线命名）。 */
export const AUTHORING_SKILL_NAME = 'quota-adapter-authoring';

/** 供模型在 skill 目录里匹配选用本 skill 的描述。 */
export const AUTHORING_SKILL_DESCRIPTION
    = '为 dsh-quota-board 编写、生成或验证外部 Host-only 供应商额度适配器插件：结合供应商接口事实、公开契约与已有参考实现生成独立 bundle，并用测试与 verify-adapter 脚本做机械验证。';

/** 随包发布的 skill 目录（相对引用的 `resourceBase`）。 */
export const AUTHORING_SKILL_DIR = fileURLToPath(
    new URL('../../skills/quota-adapter-authoring', import.meta.url),
);

/** 随包发布的 `SKILL.md` 的绝对路径。 */
export const AUTHORING_SKILL_PATH = fileURLToPath(
    new URL('../../skills/quota-adapter-authoring/SKILL.md', import.meta.url),
);

/** 从随包发布的 `SKILL.md` 构建运行时 skill 定义。 */
export function createAuthoringSkill(): SkillRegistration {
    return {
        name: AUTHORING_SKILL_NAME,
        description: AUTHORING_SKILL_DESCRIPTION,
        whenToUse: '当用户要求接入一个新供应商的额度/余额读取、生成外部额度适配器插件、或验证生成的 Host-only bundle 时使用。',
        path: AUTHORING_SKILL_PATH,
        source: 'bundled',
        invocation: { modelInvocable: true, userInvocable: true },
        resourceBase: { kind: 'directory', path: AUTHORING_SKILL_DIR },
        content: readFileSync(AUTHORING_SKILL_PATH, 'utf8'),
    };
}

/**
 * 当宿主暴露 `ctx.skills` 时注册适配器编写 skill。
 *
 * Cordis 的 `inject` 作用域让插件的其它服务独立于 skills 服务；
 * 注册随插件 fiber 销毁而注销。
 */
export function registerAuthoringSkill(ctx: Context): void {
    ctx.inject(['skills'], (inner) => {
        const skills = (inner as unknown as {
            skills?: { register?: (skill: SkillRegistration) => () => void };
        }).skills;
        if (skills === undefined || typeof skills.register !== 'function') return;
        const register = () => skills.register!(createAuthoringSkill());
        if (typeof inner.effect === 'function') {
            inner.effect(register, 'quota-board: quota-adapter-authoring skill');
        }
        else {
            register();
        }
    });
}
