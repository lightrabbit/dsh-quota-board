#!/usr/bin/env node
/**
 * 对生成的 Host-only 额度适配器 bundle 做机械校验：检查目标目录不在宿主插件包内、
 * 必需文件齐全、JS 语法通过、凭据形态扫描（绝不回显命中的值）、直接运行生成项目的
 * Node 测试，并确认测试运行前后宿主插件包的 dist/ 与 skills/ 目录未改动。
 *
 *   node scripts/verify-adapter.mjs --target <generated-dir>
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))

const REQUIRED_FILES = [
  'package.json',
  'cordis.patch.yml',
  'src/index.js',
  'src/http.js',
  'src/adapter.js',
  'test/fixture.test.mjs',
  'README.md',
]

const CREDENTIAL_PATTERNS = [
  ['vendor-prefixed key', /\b(?:sk|pk|ak|rk)-[A-Za-z0-9_-]{8,}\b/i],
  ['JWT', /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/],
  ['platform hk_ key', /\bhk_(?:live|test)_[A-Za-z0-9]{8,}\b/i],
  ['cloud access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['literal bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{16,}\b/],
]

const CODE_EXTENSIONS = ['.js', '.mjs', '.cjs']
const TEXT_EXTENSIONS = [...CODE_EXTENSIONS, '.json', '.md', '.yml', '.yaml', '.txt']
const SKIP_DIRS = new Set(['node_modules', '.git', '.omo', 'tmp'])
const PROTECTED_SUBDIRS = ['dist', 'skills']

function fail(message) {
  throw new Error(message)
}

function usage() {
  console.log(`用法：node scripts/verify-adapter.mjs --target <生成目录>

检查项：
  - 目标目录存在、不在宿主插件包目录内部，且包含全部必需文件
  - Host-only 包清单合法（声明 dsh.bundle.patch，不含 dsh.client）
  - 对生成目录所有 JS 文件执行 node --check 语法检查
  - 扫描硬编码的凭据形态字面量（只报告文件、行号与规则名，绝不打印值）
  - 用当前 Node 直接运行生成项目的测试（node --test，不依赖 npm）
  - 测试运行前后宿主插件包的 dist/ 与 skills/ 文件哈希保持不变

环境变量 DSH_QUOTA_BOARD_ROOT 可显式指定已构建的 dsh-quota-board 插件包根目录
（默认自动从本脚本位置向上查找插件包根）。不会安装插件，也不会重启宿主。`)
}

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    usage()
    process.exit(0)
  }
  let target
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag !== '--target') fail(`未知参数 ${JSON.stringify(flag)}`)
    if (target !== undefined) fail('参数重复：--target')
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) fail('参数 --target 缺少取值')
    target = value
    index += 1
  }
  if (target === undefined) fail('缺少必填参数 --target')
  return target
}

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

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function walk(dir, predicate, prefix = '', skipDirs = SKIP_DIRS) {
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue
    const rel = prefix === '' ? entry.name : join(prefix, entry.name)
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await walk(full, predicate, rel, skipDirs))
    else if (predicate(entry.name, rel)) files.push({ full, rel })
  }
  return files
}

function redact(text) {
  let output = text
  for (const [, pattern] of CREDENTIAL_PATTERNS) {
    output = output.replace(pattern, '[redacted]')
  }
  return output
}

function printRedacted(label, text) {
  const trimmed = redact(text).trim()
  if (trimmed === '') return
  const clipped = trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}\n…` : trimmed
  console.error(`${label}:\n${clipped}`)
}

function checkTarget(target, pluginRoot) {
  if (!existsSync(target)) fail(`目标目录不存在：${target}`)
  if (!statSync(target).isDirectory()) fail(`目标路径不是目录：${target}`)
  const hostReal = realpathSync(pluginRoot)
  const targetReal = realpathSync(target)
  if (isInside(hostReal, targetReal)) {
    fail(`目标目录 ${JSON.stringify(targetReal)} 位于宿主插件包目录内部，生成项目必须放在插件安装目录之外`)
  }
  for (const rel of REQUIRED_FILES) {
    if (!existsSync(join(target, rel))) fail(`生成目录缺少必需文件：${rel}`)
  }
}

async function checkManifest(target) {
  let pkg
  try {
    pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  } catch (error) {
    fail(`package.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof pkg.name !== 'string' || pkg.name === '') fail('package.json 缺少合法的 name 字段')
  if (pkg.dsh === undefined || typeof pkg.dsh !== 'object' || pkg.dsh === null) fail('package.json 缺少 dsh 清单块')
  if (pkg.dsh.client !== undefined) fail('生成的 bundle 必须是 Host-only 插件（不要包含 dsh.client）')
  if (pkg.dsh.bundle?.patch !== './cordis.patch.yml') fail('package.json 的 dsh.bundle.patch 必须为 ./cordis.patch.yml')
  const patch = await readFile(join(target, 'cordis.patch.yml'), 'utf8')
  if (!patch.includes(pkg.name)) fail('cordis.patch.yml 未引用 package.json 的包名')
  if (!patch.includes('insert:')) fail('cordis.patch.yml 不是 insert 形式的插件补丁')
}

async function checkCredentials(target) {
  const files = await walk(target, (name) => TEXT_EXTENSIONS.some((extension) => name.endsWith(extension)))
  const findings = []
  for (const file of files) {
    const text = await readFile(file.full, 'utf8')
    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      for (const [name, pattern] of CREDENTIAL_PATTERNS) {
        if (pattern.test(lines[index])) findings.push(`  ${file.rel}:${String(index + 1)} 疑似凭据规则 ${name}`)
      }
    }
  }
  if (findings.length > 0) {
    fail(`生成目录中存在疑似凭据的硬编码字面量（为保护安全不回显具体值）：\n${findings.join('\n')}`)
  }
}

async function checkSyntax(target) {
  const files = await walk(target, (name) => CODE_EXTENSIONS.some((extension) => name.endsWith(extension)))
  for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file.full], { encoding: 'utf8' })
    if (result.status !== 0) {
      printRedacted(`语法错误文件 ${file.rel}`, `${result.stdout ?? ''}\n${result.stderr ?? ''}`)
      fail(`JS 语法检查未通过：${file.rel}`)
    }
  }
  return files.length
}

// 只保护宿主插件包真正运行与 skill 必需的 dist/ 和 skills/ 目录：
// 安装后的包目录可能位于 profile/node_modules 中，绝不能递归哈希整个目录去误扫日志或会话状态文件。
async function fingerprintProtected(pluginRoot) {
  const entries = new Map()
  for (const sub of PROTECTED_SUBDIRS) {
    const dir = join(pluginRoot, sub)
    if (!existsSync(dir)) continue
    const files = await walk(dir, () => true, sub, new Set(['node_modules']))
    for (const file of files) {
      const bytes = await readFile(file.full)
      entries.set(file.rel.split('\\').join('/'), createHash('sha256').update(bytes).digest('hex'))
    }
  }
  if (entries.size === 0) fail(`宿主插件包缺少可校验的 dist/ 目录：${pluginRoot}`)
  return entries
}

function changedPaths(before, after) {
  const changed = []
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(key) !== after.get(key)) changed.push(key)
  }
  return changed.sort()
}

function resolveCordisUrl(pluginRoot) {
  const manifest = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
  const names = [
    ...Object.keys(manifest.peerDependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]
  const cordisName = names.find((candidate) => candidate.split('/').at(-1) === 'cordis')
  if (cordisName === undefined) fail('宿主插件 package.json 未声明 cordis 依赖')
  const candidates = []
  const hostRequire = createRequire(pathToFileURL(join(pluginRoot, 'package.json')))
  try {
    candidates.push(hostRequire.resolve(cordisName))
  } catch {}
  // PATH 上的 dsh 可执行文件所在的宿主安装根同样提供 cordis。
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (dir === '') continue
    const binPath = join(dir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
    try {
      if (existsSync(binPath)) {
        const req = createRequire(pathToFileURL(join(dirname(realpathSync(binPath)), 'package.json')))
        candidates.push(req.resolve(cordisName))
      }
    } catch {}
  }
  try {
    const selfRequire = createRequire(import.meta.url)
    candidates.push(selfRequire.resolve(cordisName))
  } catch {}
  // 优先选在宿主安装目录内、且同级目录下存在其他 @ 作用域包的 cordis 位置。
  const usable = candidates.filter(p => typeof p === 'string' && p !== '')
  return pathToFileURL(usable[0]).href
}

async function runGeneratedTests(target, pluginRoot) {
  const result = spawnSync(process.execPath, ['--test', 'test/fixture.test.mjs'], {
    cwd: target,
    env: {
      ...process.env,
      DSH_QUOTA_BOARD_ROOT: pluginRoot,
      QUOTA_ADAPTER_CORDIS_URL: resolveCordisUrl(pluginRoot),
    },
    encoding: 'utf8',
    timeout: 180_000,
  })
  if (result.error !== undefined) fail(`无法运行生成项目的测试：${result.error.message}`)
  if (result.status !== 0) {
    printRedacted('生成项目的测试失败输出', `${result.stdout ?? ''}\n${result.stderr ?? ''}`)
    fail(`生成项目的测试未通过（退出码 ${String(result.status)}）`)
  }
}

async function main() {
  const pluginRoot = resolvePluginRoot()
  const target = resolve(process.cwd(), parseArgs(process.argv.slice(2)))
  checkTarget(target, pluginRoot)
  await checkManifest(target)
  await checkCredentials(target)
  const checkedJs = await checkSyntax(target)
  const before = await fingerprintProtected(pluginRoot)
  await runGeneratedTests(target, pluginRoot)
  const after = await fingerprintProtected(pluginRoot)
  const changed = changedPaths(before, after)
  if (changed.length > 0) {
    fail(`测试运行修改了宿主插件包受保护文件（dist/ 或 skills/）：\n${changed.map((rel) => `  ${rel}`).join('\n')}`)
  }
  console.log(`verify-adapter: 校验通过（共 ${String(checkedJs)} 个 JS 文件：语法 + 生成测试 + 凭据形态扫描 + 宿主插件包未改动）`)
}

main().catch((error) => {
  console.error(`verify-adapter: ${redact(error instanceof Error ? error.message : String(error))}`)
  process.exit(1)
})
