#!/usr/bin/env node
/**
 * 根据本 skill 内置的通用模板生成一个可运行的 Host-only 额度适配器 bundle。
 * 只替换元数据占位符，模板本身不包含任何具体供应商的 API 语义。
 * 生成后的适配器需按供应商真实接口规格补齐请求与响应处理。
 *
 *   node scripts/init-adapter.mjs --target <new-dir> --package <name> \
 *     --adapter <id> --display "<name>" --route <route-id> \
 *     [--route <route-id> ...] [--env <ENV_NAME>] [--rowGroup <group>]
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = resolve(SCRIPT_DIR, '..')
const TEMPLATE_ROOT = join(SKILL_DIR, 'assets', 'templates')

function isPluginRoot(dir) {
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath) || !existsSync(join(dir, 'dist', 'index.js'))) return false
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return typeof manifest.name === 'string' && manifest.name !== ''
  } catch {
    return false
  }
}

// 兼容源码检出、npm/市场平铺安装与 pnpm 虚拟目录：从 skill 脚本所在位置向上查找
// 包含 package.json 与已构建 dist/index.js 的宿主插件包根；也可用环境变量显式覆盖。
function resolvePluginRoot() {
  const override = process.env.DSH_QUOTA_BOARD_ROOT?.trim()
  if (override) {
    const dir = resolve(override)
    if (!isPluginRoot(dir)) {
      fail(`DSH_QUOTA_BOARD_ROOT 指向的目录不是已构建的插件包根目录（需含 package.json 和 dist/index.js）：${dir}`)
    }
    return realpathSync(dir)
  }
  let dir = SCRIPT_DIR
  for (let depth = 0; depth < 12; depth += 1) {
    if (isPluginRoot(dir)) return realpathSync(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  fail('找不到已构建的 dsh-quota-board 插件包目录（需含 package.json 和 dist/index.js）；请确认宿主已构建，或用 DSH_QUOTA_BOARD_ROOT 指定插件包路径')
}

function readPluginManifest(pluginRoot) {
  return JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
}

function findCordisPackage(pluginManifest) {
  const names = [
    ...Object.keys(pluginManifest.peerDependencies ?? {}),
    ...Object.keys(pluginManifest.devDependencies ?? {}),
  ]
  const name = names.find((candidate) => candidate.split('/').at(-1) === 'cordis')
  if (name === undefined) fail('宿主插件 package.json 未声明 cordis peer/dev 依赖，无法生成测试依赖声明')
  return name
}

function hostVersionRange(version) {
  const raw = typeof version === 'string' && version.trim() !== '' ? version.trim() : '0.0.0'
  const major = Number.parseInt(raw.split('.')[0] ?? '0', 10)
  if (Number.isFinite(major) && major > 0) return `^${raw}`
  return `>=${raw} <1.0.0`
}

const ALLOWED = new Set([
  '--target',
  '--package',
  '--adapter',
  '--display',
  '--route',
  '--env',
  '--rowGroup',
])

const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const ADAPTER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function fail(message) {
  console.error(`init-adapter: ${message}`)
  process.exit(1)
}

function usage() {
  console.log(`用法：
  node scripts/init-adapter.mjs --target <新目录> --package <包名> \\
    --adapter <适配器 id> --display "<显示名>" --route <路由 id> \\
    [--route <路由 id> ...] [--env <环境变量名>] [--rowGroup <行组名>]

参数（只接受以上参数）：
  --target <dir>      新生成的目标目录（不存在或为空目录；不要放在插件安装目录内）
  --package <name>    生成的 Host-only bundle 包名
  --adapter <id>      QuotaAdapter id（外部适配器之间唯一；与内置同名时覆盖内置）
  --display <name>    供应商显示名
  --route <id>        路由 id；多个路由可重复传入或用英文逗号分隔
  --env <NAME>        环境变量回落名（默认：QUOTA_API_KEY）
  --rowGroup <group>  共享账户行组名；声明多个 --route 时必填

若目标目录已存在且非空会直接拒绝且不写入任何内容；不会覆盖已有文件。`)
}

function hasControl(value) {
  return /[\u0000-\u001f\u007f]/.test(value)
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function collectTemplates(dir, prefix = '') {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...collectTemplates(join(dir, entry.name), rel))
    else if (entry.name.endsWith('.tpl')) files.push(rel)
  }
  return files.sort()
}

function parseArgs(argv) {
  if (argv.length === 0) usage()
  if (argv.includes('--help') || argv.includes('-h')) {
    usage()
    process.exit(0)
  }
  const parsed = { routes: [] }
  for (let index = 0; index < argv.length; index += 1) {
    let flag = argv[index]
    let value
    if (flag.startsWith('--') && flag.includes('=')) {
      const equals = flag.indexOf('=')
      value = flag.slice(equals + 1)
      flag = flag.slice(0, equals)
    }
    if (!ALLOWED.has(flag)) fail(`未知参数 ${JSON.stringify(flag)}`)
    if (value === undefined) {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) fail(`参数 ${flag} 缺少取值`)
      value = next
      index += 1
    }
    if (value === '') fail(`参数 ${flag} 的取值不能为空`)
    if (flag === '--route') {
      for (const part of value.split(',')) {
        const route = part.trim()
        if (route === '') fail('--route 包含空的路由 id')
        if (/\s/.test(route) || hasControl(route)) fail(`非法的路由 id：${JSON.stringify(route)}`)
        parsed.routes.push(route)
      }
      continue
    }
    const key = flag.slice(2)
    if (Object.hasOwn(parsed, key)) fail(`参数重复：${flag}`)
    parsed[key] = value
  }
  return parsed
}

const parsed = parseArgs(process.argv.slice(2))
if (parsed.target === undefined) fail('缺少必填参数 --target')
if (parsed.package === undefined) fail('缺少必填参数 --package')
if (parsed.adapter === undefined) fail('缺少必填参数 --adapter')
if (parsed.display === undefined) fail('缺少必填参数 --display')
if (parsed.routes.length === 0) fail('至少需要提供一个 --route 路由 id')

if (!PACKAGE_RE.test(parsed.package)) fail('--package 必须是小写 npm 包名（可带 scope）')
if (!ADAPTER_RE.test(parsed.adapter)) fail('--adapter 必须匹配 [A-Za-z0-9][A-Za-z0-9._-]*')
const display = parsed.display.trim()
if (display === '' || hasControl(display)) fail('--display 必须是非空单行字符串')
if (display.length > 80) fail('--display 长度不能超过 80 个字符')
if (new Set(parsed.routes).size !== parsed.routes.length) fail('--route 包含重复的路由 id')

const envName = parsed.env ?? 'QUOTA_API_KEY'
if (!ENV_RE.test(envName)) fail('--env 必须是合法的环境变量名（例如 EXAMPLE_API_KEY）')

let rowGroup = null
if (parsed.rowGroup !== undefined) {
  if (parsed.rowGroup.trim() !== parsed.rowGroup) fail('--rowGroup 首尾不能包含空白字符')
  if (parsed.rowGroup === '' || hasControl(parsed.rowGroup)) fail('--rowGroup 必须是非空单行字符串')
  rowGroup = parsed.rowGroup
}
if (parsed.routes.length > 1 && rowGroup === null) {
  fail('指定了多个 --route 时必须提供 --rowGroup（将共享账户合并为一行读取）')
}

const target = resolve(process.cwd(), parsed.target)
const pluginRoot = resolvePluginRoot()
const targetCompare = existsSync(target) ? realpathSync(target) : target
if (isInside(pluginRoot, targetCompare)) {
  fail(`目标目录 ${JSON.stringify(target)} 位于插件包目录内部，不能写入已安装或正在开发的宿主插件目录，请放到工作区或用户目录下的新位置`)
}
if (existsSync(target)) {
  if (!statSync(target).isDirectory()) fail(`目标路径 ${JSON.stringify(target)} 已存在且不是目录`)
  if (readdirSync(target).length > 0) {
    fail(`目标目录 ${JSON.stringify(target)} 非空，拒绝覆盖已有内容`)
  }
}

const pluginManifest = readPluginManifest(pluginRoot)
const cordisPackage = findCordisPackage(pluginManifest)
const cordisRange = pluginManifest.peerDependencies?.[cordisPackage] ?? 'latest'
const description = `Host-only quota adapter bundle for ${display} generated by quota-adapter-authoring.`
const replacements = {
  '{{PACKAGE_JSON}}': JSON.stringify(parsed.package),
  '{{PACKAGE}}': parsed.package,
  '{{PATCH_ID_JSON}}': JSON.stringify(`${parsed.adapter}-bundle`),
  '{{ADAPTER_JSON}}': JSON.stringify(parsed.adapter),
  '{{ADAPTER}}': parsed.adapter,
  '{{DISPLAY_JSON}}': JSON.stringify(display),
  '{{DISPLAY}}': display,
  '{{DESCRIPTION_JSON}}': JSON.stringify(description),
  '{{CORDIS_PACKAGE_JSON}}': JSON.stringify(cordisPackage),
  '{{CORDIS_RANGE_JSON}}': JSON.stringify(cordisRange),
  '{{HOST_PACKAGE_NAME_JSON}}': JSON.stringify(pluginManifest.name),
  '{{HOST_PACKAGE_RANGE_JSON}}': JSON.stringify(hostVersionRange(pluginManifest.version)),
  '{{DSH_ENGINE_RANGE_JSON}}': JSON.stringify(pluginManifest.engines?.dsh ?? '>=0.3.0-rc.1 <0.5.0-0'),
  '{{ROUTE_IDS_JSON}}': JSON.stringify(parsed.routes),
  '{{ROUTE_IDS_TEXT}}': parsed.routes.join(', '),
  '{{ENV_FALLBACK_JSON}}': JSON.stringify([envName]),
  '{{ENV_NAME}}': envName,
  '{{ROW_GROUP_JSON}}': rowGroup === null ? 'null' : JSON.stringify(rowGroup),
  '{{ROW_GROUP_TEXT}}': rowGroup ?? '（未设置）',
  '{{HOST_ROOT_JSON}}': JSON.stringify(pluginRoot),
}

const templates = collectTemplates(TEMPLATE_ROOT)
if (templates.length === 0) fail('未找到 skill 内置模板文件（templates 目录为空或缺失）')
const rendered = []
for (const rel of templates) {
  let content = readFileSync(join(TEMPLATE_ROOT, rel), 'utf8')
  for (const [token, value] of Object.entries(replacements)) {
    content = content.split(token).join(value)
  }
  const leftover = /\{\{[A-Z0-9_]+\}\}/.exec(content)
  if (leftover !== null) fail(`模板 ${rel} 存在未替换的占位符 ${leftover[0]}`)
  rendered.push({ rel: rel.slice(0, -'.tpl'.length), content })
}

mkdirSync(target, { recursive: true })
const generated = []
for (const file of rendered) {
  const destination = join(target, file.rel)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, file.content, { encoding: 'utf8', flag: 'wx' })
  generated.push(file.rel)
}

const verifyScript = join(SCRIPT_DIR, 'verify-adapter.mjs')
console.log(`已生成 Host-only 额度适配器 bundle：${target}`)
for (const rel of generated) console.log(`  ${rel}`)
console.log('后续步骤：')
console.log(`  cd ${JSON.stringify(target)}`)
console.log('  node --test test/fixture.test.mjs')
console.log(`  node ${JSON.stringify(verifyScript)} --target ${JSON.stringify(target)}`)
console.log('主要修改 src/adapter.js 与 test/fixture.test.mjs；如接口需要特殊认证或传输，也可新增辅助模块或调整 src/http.js，最后运行上面的 verify 脚本做完整校验。')
