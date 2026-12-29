/**
 * 凭据脱敏：所有可能越过快照 / HTTP / 工具边界的已捕获错误与供应商
 * 消息的统一出口。
 *
 * 脱敏分层执行，刻意保持以下顺序：
 *
 * 1. 对本次探测所用凭据做精确字面量替换（字面量已知，因此无论供应商
 *    使用什么前缀都能命中）；
 * 2. 用凭据形状的模式兜住文本中回显的、我们手中并不持有的秘密；
 * 3. 截断放在最后一步，这样被长度上限拦腰截断的秘密仍能被捕获。
 *
 * 本模块是无任何 import 的叶子模块：供应商、探测层与兼容转发模块
 * 都直接依赖它，绝不通过兼容转发模块间接引用。
 *
 * @module dsh-quota-board/core/redaction
 */

/**
 * 移除某已知秘密字面量的所有出现位置。
 *
 * 精确替换是唯一对所有凭据形状都有效的脱敏手段：供应商可以随意自创
 * 密钥前缀（GLM 的裸 hex 对、`hk_live_…`、OAuth JWT），所以只靠猜模式
 * 永远无法穷尽。
 * 持有凭据的调用方应把凭据传给本函数处理。
 */
export function redactLiteral(text: string, secret: string | undefined): string {
    if (secret === undefined || secret === '') return text;
    return text.split(secret).join('[redacted]');
}

/** 读取非空且去除首尾空白后的字符串，否则返回 undefined。 */
function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * 脱敏后的供应商失败摘要：`HTTP <status>: <message>`（最长 120 字符）。
 *
 * @param secret 本次探测所用的凭据；先做字面量替换脱敏、再截断，
 *   这样被截断的凭据也仍是已脱敏的。
 */
export function providerErrorMessage(status: number, body: unknown, secret?: string): string {
    const message = (() => {
        if (typeof body !== 'object' || body === null) return undefined;
        const record = body as Record<string, unknown>;
        const direct = str(record.message) ?? str(record.msg);
        if (direct !== undefined) return direct;
        const error = record.error;
        if (typeof error === 'object' && error !== null) return str((error as Record<string, unknown>).message);
        return undefined;
    })();
    if (message === undefined) return `HTTP ${String(status)}`;
    return `HTTP ${String(status)}: ${redactLiteral(message, secret).slice(0, 120)}`;
}

/** 需要脱敏的内容：先是字面量秘密，然后是一切形似密钥的文本。 */
const CREDENTIAL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
    // 带供应商前缀的密钥（`sk-`、`pk-`、`ak-`、`rk-`）——DeepSeek/OpenAI 风格。
    [/\b(?:sk|pk|ak|rk)-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
    // JSON Web Token：头部段总是以 `{"` 的 base64url 编码开头。
    [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]'],
    // 平台 API 密钥。
    [/\bhk_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
    // GLM / Z.ai 裸密钥：32 个十六进制字符后跟一个点分段。
    [/\b[0-9a-f]{32}\.[0-9a-f]{8,}\b/g, '[redacted]'],
    // 任意 Bearer 令牌值，带引号或裸值均可。
    [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
    // 凭据样名称的 `name = <value>` / `name: "<value>"`，也包含裸 `key=`。
    // 过短的值（< 6 字符）不动，以免误伤正常行文。
    [/\b((?:api[_-]?key|apikey|key|token|secret|password|access[_-]?token|refresh[_-]?token)\b\s*[=:]\s*)["']?[^\s,;"']{6,}/gi, '$1[redacted]'],
];

/**
 * 已捕获错误的唯一脱敏出口。
 *
 * 所有网络/衔接点/RPC 的失败路径都汇到这里，任何调用方都不可能漏掉某一层：
 * 先做精确字面量替换，再做凭据形状的模式匹配，最后才执行长度上限截断
 * （被截断拦腰切断的秘密能躲过字面量匹配而漏网，所以截断必须放在
 * 整个流程的最末尾一步）。
 *
 * @param error 捕获到的值；真正被脱敏的是它的 message。
 * @param secret 本次探测所用的凭据。传入它能让脱敏对任意
 *   密钥形状都精确，这是仅靠模式列表无法保证的（供应商可能
 *   自创自己的前缀）。
 */
export function redactError(error: unknown, secret?: string): string {
    const message = error instanceof Error ? error.message : String(error);
    return sanitizeError(message, secret);
}

/**
 * 从文本中脱敏一切凭据形状的内容，然后执行长度上限截断。
 *
 * 供应商消息有时会把请求上下文回显出来，快照与工具输出绝不能带出密钥。
 * 脱敏发生在截断之前，这样被长度上限拦腰切断的秘密无法以字面量前缀
 * 的形式残留下来。
 *
 * @param message 要脱敏的文本。
 * @param limit 脱敏后保留的最大字符数。
 * @param secret 涉及的凭据（调用方知道的话）。
 */
export function redactCredentialText(message: string, limit: number, secret?: string): string {
    let text = redactLiteral(message, secret);
    for (const [pattern, replacement] of CREDENTIAL_PATTERNS) text = text.replace(pattern, replacement);
    return text.slice(0, limit);
}

/**
 * 在持久化或返回错误摘要之前，脱敏其中一切凭据形状的内容
 * （最长 200 字符）。
 *
 * @param message 要脱敏的文本。
 * @param secret 涉及的凭据（调用方知道的话）。
 */
export function sanitizeError(message: string, secret?: string): string {
    return redactCredentialText(message, 200, secret);
}
