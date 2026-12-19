// WorkBuddy 市场直连 —— 连接器（MCP）与技能（SkillHub）两个市场的数据源与安装器。
//
// 数据源（2026-10-11 全部一手实测，均免登录）：
//   1. 连接器：https://static.workbuddy.cn/connectors-config-v2/connectors-config.zip
//      这是 WorkBuddy 桌面端连接器市场自己的分发地址（本机 WorkBuddy 的
//      connectors-marketplace/.meta.json 记录的就是它），ZIP 里 .codebuddy-connector/connectors.json
//      是索引（316 条），connectors/<id>/mcp.json 是每条的 MCP 配置，connectors/<id>/skills/**/SKILL.md
//      是该连接器附带的技能。ETag 变了才重新下载，ZIP 缓存在 ~/.dsh/wb-market/。
//   2. 技能：https://api.skillhub.cn —— SkillHub 的公开 JSON API（列表 /api/skills、
//      详情 /api/v1/skills/:slug、文件清单 /files、整包 /download、单文件 /file）。
//      WorkBuddy 技能市场里 marketplaceSource 标 marketplace/skillhub 的技能都来自这里。
//      安装走 /download 整包；/file 是**预览**口、单文件上限 1MB，只作整包不可用时的回落。
//
// 设计约束：
//   - 网络只发生在 Host 侧（浏览器不直连腾讯/SkillHub 域名）：面板经由 mcpManager Remote
//     命名空间调用本文件提供的方法，与既有预览/导入同一信封。
//   - 「能装」的标准从严：MCP 只收 streamable-http 与无 preAuth 的 stdio；CLI 型（cli.json）
//     与 server-side 鉴权只展示不装——宁可少，不可错。
//   - 技能安装按清单 sha256 逐文件校验后落盘（整包 /download 一次取回，整包不可用时回落
//     逐文件 /file），目标目录按 SkillHub 的 canonicalName 命名
//     （`@tencent-adm/tencent-docs` → `tencent-adm__tencent-docs`），
//     与 dsh-skill-market 的命名并存不冲突（本插件不带 @ 前缀保留字）。
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { ZipReader } from "./wb-zip.js";
// T02/R1：auth_injection_rules 只解析、只展示（X9 边界）——DSH 不做任何代注入，
// 这里只借用 T01 纯函数库的解析与按连接器命中能力。
import { parseInjectionRules, rulesFor, scanTokenSlots } from "./wb-auth-rules.js";
// R7 增强：从连接器随包 SKILL.md 的鉴权章节自动提取 API Key 申请入口。
// 只读 ZIP 内的公开文档，零网络；详情与令牌弹窗共用同一份结构化结果。
import { buildAuthHelp } from "./connector-auth-help.js";
// T03/R4：连接器源不再硬编码单 URL——从多市场注册表取 sourceFor("connectors")，
// 读不到/损坏时回落内置默认（wb-registry.builtinMarketplaces 保证）。
import { sourceFor } from "./wb-registry.js";
// R8：鉴权失败的判定与 OAuth 客户端共用同一份实现（见 mcp-oauth.js 的 mcpAuthFailure）。
// 两家各写一套「什么算 401」迟早分叉，而分叉的代价是用户看不到授权入口。
import { mcpAuthFailure } from "./mcp-oauth.js";
// R8：安装状态账本读侧——wbSkillInstalled 用它给每条已装技能补 installedAt。
import { listInstalled } from "./wb-install-state.js";
// issue #22：宿主只接受 kebab-case 的 frontmatter name，非法的会被注册表整条丢弃
// （面板亮「已安装」、模型和 /菜单永远看不到）。安装落盘前在 staging 内统一归一。
import { normalizeStagedManifest } from "./skill-manifest.js";

const CONNECTOR_ZIP_URL = "https://static.workbuddy.cn/connectors-config-v2/connectors-config.zip";

/** R4：连接器市场源 URL。注册表第一条 connectors 源优先，缺失/读失败回落内置默认。 */
export async function connectorSourceUrl(options = {}) {
  const row = await sourceFor("connectors", options);
  const url = row && row.source && typeof row.source.url === "string" ? row.source.url : "";
  return url || CONNECTOR_ZIP_URL;
}
const SKILLHUB_ORIGIN = "https://api.skillhub.cn";
const USER_AGENT = "@2026heshao/dsh-armory (+https://github.com/2026heshao/dsh-armory)";
// 单文件/单响应上限：connectors.json ≈ 550KB、SKILL.md 最大几十 KB，8MB 已是十倍冗余。
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
// 连接器 ZIP 的上限。2026-11-05 实测上游包 54.17 MiB（未压缩内容更多），旧值 64 MiB
// 只剩约 10 MiB 余量：目录每周都在长，一旦越线 `wbConnectorCatalog` 直接抛错，
// 面板连接器页整片变空，而且用户看到的是「下载失败」而不是「包太大」——这不是
// 容量保护能接受的风险。放宽到 128 MiB（约 2.4 倍余量），异常响应仍拦得住。
const MAX_CONNECTOR_ZIP_BYTES = 128 * 1024 * 1024;
// SkillHub `/file` 是**预览**接口，单文件硬上限 1MB（超出 413 "file too large for preview"）。
// 安装时不能把它当分发口用：有 1MB 以上文件的技能会必然失败（issue #38）。
const SKILLHUB_FILE_PREVIEW_LIMIT = 1024 * 1024;
// 技能整包（/download）上限：与 installSkillLocked 的解压总量上限同口径，压缩后不可能更大；
// 只用来拦异常响应，正常包（本例 85KB）远在下方。
const MAX_SKILL_ZIP_BYTES = 32 * 1024 * 1024;
// 技能整包下载超时：一份几十 MB 的包走 CDN，按连接器 ZIP 的 120s 口径给。
const SKILL_ZIP_TIMEOUT_MS = 120_000;
// 排障开关：强制走旧的逐文件路径（验证降级口径 / 上游整包口挂掉时的人工兜底）。
function skillInstallForcePerFile() {
  return /^(file|files|per-file|1|true)$/i.test(String(process.env.DSH_ARMORY_SKILL_INSTALL || "").trim());
}
/**
 * 离线口（测试 / 无网环境）：`DSH_ARMORY_MARKET_OFFLINE=1` 时连接器 ZIP 只读磁盘缓存，
 * 绝不发网络请求。为什么需要（2026-11-07 审计）：`test/auth-gate-regression.mjs` 第 4 节与
 * `test/connector-auth-help.mjs` 第 6 节都要在**真实目录**上投影鉴权/凭据字段，而
 * `wbConnectorCatalog()` 没有「只用缓存」的形态——本机没缓存时它会真的去下那份 54 MiB 的
 * ZIP（`AbortSignal.timeout(120_000)`），有缓存时每次也至少发一次条件 GET。一条冒烟断言
 * 不该决定 CI 要不要跑赢网络；缓存缺失就按既有约定 SKIP，而不是假装它一定在。
 */
function marketOffline() {
  return /^(1|true|yes|on)$/i.test(String(process.env.DSH_ARMORY_MARKET_OFFLINE || "").trim());
}
// ZIP 落盘缓存目录（~/.dsh 由 DSH 自己管理，这里只在它下面开一个子目录）。
function cacheDir() {
  // 测试隔离口（惯例同 wb-registry 的 DSH_ARMORY_HOME）：设置时缓存根指到临时目录。
  return process.env.DSH_ARMORY_MARKET_HOME || join(homedir(), ".dsh", "wb-market");
}
function zipPath() {
  return join(cacheDir(), "connectors-config.zip");
}
function metaPath() {
  return join(cacheDir(), "meta.json");
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 非 2xx 的报错要带正文片段：SkillHub 的 413 正文才是真正原因——只报 `HTTP 413` 时
 * 用户和我们都只能猜（issue #38 的第一现场就是这条）。
 */
async function describeHttpFailure(response, url) {
  let snippet = "";
  try {
    const text = Buffer.from(await response.arrayBuffer()).toString("utf8").trim();
    if (text) snippet = `：${text.slice(0, 160).replace(/\s+/g, " ")}`;
  } catch {
    // 正文读不出来就只报状态码，不因诊断信息丢了原始失败。
  }
  // /file 的 413 不是网络故障，是上游对该**预览**接口的 1MB 硬上限。
  const hint = response.status === 413 ? "（上游单文件预览上限 1MB）" : "";
  return `HTTP ${response.status}${hint}（${url}）${snippet}`;
}

/** Host 侧统一的 fetch + 上限 + UA。skillhub 对无 UA 的请求会 400。 */
async function fetchWithLimits(url, { timeoutMs = 30_000, maxBytes = MAX_RESPONSE_BYTES } = {}) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json, application/zip, */*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(await describeHttpFailure(response, url));
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw new Error(`响应超过上限 ${Math.round(maxBytes / 1024 / 1024)}MB（${url}）`);
  return buffer;
}

// ── 连接器 ZIP：下载 + 缓存 ─────────────────────────────────────────────
// meta.json 记录远端 ETag；命中就不重复下 24MB。ZIP 本体损坏时丢弃缓存重新拉一次。
let cachedZip = null; // { zip: ZipReader, loadedFrom: "memory"|"disk"|"network" }
// 连接器图标的进程内缓存（id → data URL，null = 探过且没有）。换新 ZIP 时整体作废，
// 清空点在 loadConnectorZip 安装新包的两处。
const connectorIconCache = new Map();
// 凭据获取指引缓存（connectorId → authHelp）。提取要解多份 SKILL.md，目录每次挂载
// 都会重建，缓存能避免重复解析；ZIP 换新时同样整体作废。
const connectorAuthHelpCache = new Map();
// 单个连接器最多扫 12 份技能文档：凭据说明通常在主 SKILL.md，少数在子技能后半段。
const AUTH_HELP_SKILL_FILES = 12;
const AUTH_HELP_SKILL_CHARS = 64 * 1024;
/** 缓存正文用临时文件 + rename 落盘：写一半被杀只会留下无人读的 .tmp，不会留下截断的 ZIP。 */
async function writeCacheFile(path, data) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}
async function loadConnectorZip() {
  if (cachedZip) return cachedZip;
  await mkdir(cacheDir(), { recursive: true });
  const meta = (await readJson(metaPath())) || {};
  // 磁盘 ZIP 先验证好备用：它是 304（内容未变）与断网两条路的共同回落——
  // 「网络挂了就继续用旧缓存」靠它兑现。验证失败只回落到全量下载，不抛出去。
  let diskZip = null;
  try {
    diskZip = new ZipReader(await readFile(zipPath()));
  } catch {
    diskZip = null;
  }
  // 离线口放在取源之前：连注册表查询都不做，保证这条路上零网络请求。
  // 没有缓存时抛的是「离线模式」而不是「下载失败」，调用方（测试第 4 / 第 6 节）据此 SKIP。
  if (marketOffline()) {
    if (diskZip) {
      cachedZip = { zip: diskZip, loadedFrom: "disk" };
      return cachedZip;
    }
    throw new Error("连接器市场不可用：离线模式（DSH_ARMORY_MARKET_OFFLINE），且本地没有缓存副本");
  }
  // R4：注册表取源（缺失回落内置默认），ZIP 路径/缓存键不变——
  // 注册表只是改了「从哪下」，没有改「下到哪」。
  const sourceUrl = await connectorSourceUrl();
  const download = async (etag) => {
    const response = await fetch(sourceUrl, {
      headers: { "user-agent": USER_AGENT, ...(etag ? { "if-none-match": etag } : {}) },
      signal: AbortSignal.timeout(120_000),
    });
    if (response.status === 304 && etag) return null;
    if (!response.ok) throw new Error(`连接器市场下载失败：HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_CONNECTOR_ZIP_BYTES) throw new Error(`连接器市场包超过 ${Math.floor(MAX_CONNECTOR_ZIP_BYTES / 1024 / 1024)}MB 上限，疑似异常响应`);
    return { buffer, etag: response.headers.get("etag") || "" };
  };
  const persistNetwork = async (fresh) => {
    // ZipReader 构造即校验 central directory：坏包在这里抛，不会污染缓存。
    const zip = new ZipReader(fresh.buffer);
    await writeCacheFile(zipPath(), fresh.buffer);
    await writeCacheFile(metaPath(), JSON.stringify({ etag: fresh.etag, fetchedAt: Date.now() }));
    connectorIconCache.clear();
    connectorAuthHelpCache.clear();
    cachedZip = { zip, loadedFrom: "network" };
    return cachedZip;
  };
  // 磁盘 ZIP 已在函数开头读过（离线口与 304 / 断网回落共用这一份 diskZip）。
  try {
    // 只在磁盘 ZIP 有效时才带 etag：本地包损坏/缺失而 etag 命中 304 的话，
    // 手上没有任何正文可用（旧实现此时会拿 null 去取 buffer，崩成 TypeError 且无自愈路径）。
    const fresh = await download(diskZip && meta.etag ? meta.etag : "");
    if (fresh) return await persistNetwork(fresh);
    // 304 = 服务器内容与 etag 一致 = 磁盘缓存就是权威副本。
    cachedZip = { zip: diskZip, loadedFrom: "disk" };
    return cachedZip;
  } catch {
    // 网络失败 / 上游包异常：有磁盘缓存就回落到它，绝不因为刷新失败把市场打空。
  }
  if (diskZip) {
    cachedZip = { zip: diskZip, loadedFrom: "disk" };
    return cachedZip;
  }
  throw new Error("连接器市场不可用：下载失败且本地没有有效的缓存副本");
}

// ── 连接器目录投影 ─────────────────────────────────────────────────────
// connectors.json 一条 → 面板卡片一条。installable 判定从严：
//   - 没有 mcp.json → 不可装（cli.json 型 / 纯技能包）
//   - mcp.json 带 preAuth（cli 鉴权、OAuth 注入）→ 不可装
//   - stdio 且 command 引用 WorkBuddy 专属连接器目录 → 不可装（那份 client.cjs 只有 WorkBuddy 有）
//   - env/header 引用 WorkBuddy 专有 token 注入 → 不可装
function isWorkbuddyOnlyCommand(command) {
  return typeof command === "string" && (command.includes("connectors-marketplace") || command.includes(".workbuddy"));
}

// ── T02 投影函数（R1/R2/R3）───────────────────────────────────────────
// 三个都是纯函数：输入 connectors.json 的原始形状，输出面板行需要的展示字段。
// 放在这里而不是 client.js，是因为它们处理的是「远端数据的形状防御」，与
// serverInstallability 同层；UI 只消费结果，不重复判形状。

/** R1：某条连接器的 token 注入规则标注。只数条数、不给注入物（X9：只展示不注入）。 */
export function injectionRuleNote(indexJson, connectorId) {
  const rules = rulesFor(parseInjectionRules(indexJson), connectorId);
  if (!rules.length) return { count: 0, note: "" };
  return {
    count: rules.length,
    note: `存在 ${rules.length} 条 token 注入规则（依赖 WB 账号体系，DSH 不代注入）`,
  };
}

/**
 * R2：visible_in 透传 + 标签筛选。实测为 key 数组（如 ["workbuddy","cline"]）；
 * 畸形（缺失/非数组/元素非字符串）一律归一成 []，调用方不需要再判形状。
 * 空数组 ≠ 「不可见」：上游没标就当作全部可见，筛选函数里不拦截。
 */
export function visibleInOf(entry) {
  const raw = entry?.visible_in;
  if (!Array.isArray(raw)) return [];
  return raw.map((tag) => (typeof tag === "string" ? tag.trim() : "")).filter(Boolean);
}

/** R2：本地筛选。visibleTags 为空（上游未标）= 不受该维度过滤；非空才要求包含。 */
export function matchesVisibleIn(rowVisibleTags, selectedTags) {
  if (!Array.isArray(selectedTags) || !selectedTags.length) return true;
  if (!Array.isArray(rowVisibleTags) || !rowVisibleTags.length) return true;
  const owned = new Set(rowVisibleTags.map((tag) => String(tag).toLowerCase()));
  return selectedTags.every((tag) => owned.has(String(tag).toLowerCase()));
}

/**
 * R3：examples 优先的展示文案。规则（设计文档 R3）：
 *   有 examples 且非空 → 正文用 examples（按语言 zh/en 选取）；
 *   否则回落 description；两者都无 → 空串（UI 自行回落到 name）。
 * 入参都是 connectors.json 条目的原样字段，畸形一律防御性回落。
 */
export function displayCopyOf(entry, preferEnglish = false) {
  const pick = (list) => (Array.isArray(list) ? list.filter((item) => typeof item === "string" && item.trim()).filter(Boolean) : []);
  const zhExamples = pick(entry?.examples_zh);
  const enExamples = pick(entry?.examples_en);
  const zh = typeof entry?.description_zh === "string" ? entry.description_zh : "";
  const fallbackZh = typeof entry?.description === "string" ? entry.description : "";
  const en = typeof entry?.description_en === "string" ? entry.description_en : "";
  if (preferEnglish) {
    // 英文投影的优先级：英文 examples → 英文 description → 不再回落到中文。
    // examples 是正文优先来源，但中文 examples 不能压过现成的英文 description，
    // 否则英文界面会拿到一段中文正文（issue #9）。完全没有英文时返回空串，
    // 由 UI 决定给中性占位，而不是在这里静默塞中文。
    if (enExamples.length) {
      return { body: enExamples.join("\n"), from: "examples", examples: enExamples };
    }
    const enBody = en || fallbackZh;
    return { body: enBody, from: enBody ? "description" : "", examples: [] };
  }
  const examples = zhExamples.length ? zhExamples : enExamples;
  if (examples.length) {
    return { body: examples.join("\n"), from: "examples", examples };
  }
  const body = zh || fallbackZh || en;
  return { body, from: body ? "description" : "", examples: [] };
}

export function serverInstallability(serverName, rawServer, authMode = "") {
  const reasons = [];
  // R8：oauth / oneid-token 类不再拒装，而是标记「需走浏览器授权」，
  // 由 lib/mcp-oauth.js 在安装时驱动 RFC 9728/8414/7591/7636 全链路。
  let needsOAuth = false;
  const nested = rawServer && typeof rawServer.transport === "object" ? rawServer.transport : rawServer;
  // mcp.json 里的 stdio 条目本来就只有 command、不写 type（官方示例与各家 README 皆如此）。
  // 早前这里只认 nested.type：command 型条目 transport 落成空串，被文件末尾的
  // 「未知传输类型」判为拒装——凡是标准 stdio 连接器都装不上。缺 type 但有 command
  // 时按 stdio 处理，与下面返回处的 `transport || "stdio"` 兜底保持同一判断。
  // 同一条兜底也适用于远程条目：实测索引里有 11 条只写 url 不写 type
  // （qq-mail、lexiang、tencent-docs、tencent-docs-oa、tapd、github、notion…），
  // 一律撞「未知传输类型（缺失）」被判定装不上。有 url 就按 streamable-http 处理，
  // 与 lib/index.js 的 isOAuthCandidate（`spec.transport || "streamable-http"`）同口径。
  const declaredType = String(nested?.type ?? "").toLowerCase();
  const hasUrl = typeof nested?.url === "string" && nested.url.trim();
  const transport =
    declaredType ||
    (typeof nested?.command === "string" && nested.command.trim() ? "stdio" : "") ||
    (hasUrl ? "streamable-http" : "");
  // R7：先扫占位符槽位（env/headers 里的 ${...}）。这一扫描必须发生在 transport 的
  // 提前 return 之前——否则 streamable-http 型连接器的 header 占位符会被整段跳过，
  // 而 80+ 条 auth_mode=token 的连接器正是这个传输形态，正是「装不了」的成因之一。
  const tokenSlots = scanTokenSlots({ [serverName]: rawServer });
  const hasReplaceableSlots = tokenSlots.length > 0;
  // 索引 auth_mode 是比 mcp.json 更权威的鉴权声明：mcp.json 可能漏标（如 tec-do 裸 URL），
  // 但索引里标了鉴权的连接器 DSH 无法自动注入凭据，装上必 401，必须在列表层就拦下。
  const mode = String(authMode || "").trim().toLowerCase();
  if (mode === "token") {
    // R7：token 型由「一律拒装」改为「可装但需引导填 token」。
    // 有可替换占位符 → 放行（UI 弹令牌框）；无占位符 → 用户无从填起，仍然拒装。
    if (!hasReplaceableSlots) {
      reasons.push("该连接器需要 token 凭据，但 mcp.json 未声明可替换的 ${...} 槽位，DSH 无法代填");
    }
  } else if (mode === "oauth" || mode === "oneid-token") {
    // R8：凭据改由插件侧 OAuth 授权流程获取（浏览器授权 → token 落盘 → 注入
    // authorization header），所以这里放行并打上需授权标记。
    needsOAuth = true;
  } else if (mode === "server-side" || mode === "mcp") {
    reasons.push(`该连接器需要 ${mode} 凭据，DSH 无法自动注入`);
  } else if (mode) {
    // 未知 auth_mode 值保守处理：宁可少装不错装（与本文件「能装的标准从严」同一纪律）。
    reasons.push(`该连接器需要未知类型的鉴权（auth_mode=${mode}），DSH 无法自动注入`);
  }
  const needsTokens = hasReplaceableSlots;
  if (transport === "streamablehttp" || transport === "streamable-http" || transport === "http") {
    return { ok: reasons.length === 0, transport: "streamable-http", reasons, tokenSlots, needsTokens, needsOAuth };
  }
  if (transport === "sse" || transport === "ws") reasons.push(`传输 ${transport} 不受 DSH 支持`);
  if (rawServer?.preAuth) reasons.push("需要 WorkBuddy 的 preAuth 鉴权链路");
  if (typeof nested?.command === "string" && isWorkbuddyOnlyCommand(nested.command)) reasons.push("command 依赖 WorkBuddy 本机连接器目录");
  const envKeys = Object.keys(nested?.env || {});
  const headerKeys = Object.keys(nested?.headers || {});
  // R7：已有可替换占位符的，交给 needsTokens 引导用户填，不再重复算作拒装理由；
  // 反之（键名像凭据但值里没有 ${...} 槽位）无从填起，仍然拒装。
  if (!hasReplaceableSlots
    && (envKeys.some((key) => /token|secret|key/i.test(key)) || headerKeys.some((key) => /authorization|token/i.test(key)))) {
    reasons.push("需要 WorkBuddy 的 token 注入，DSH 无法代填");
  }
  if (!reasons.length && transport !== "stdio") reasons.push(`未知传输类型 ${transport || "（缺失）"}`);
  return { ok: reasons.length === 0, transport: transport || "stdio", reasons, tokenSlots, needsTokens, needsOAuth };
}

// ── 本机固定依赖（本地 stdio 连接器）────────────────────────────────────
// 少数连接器不是「远程 URL + 凭据」，而是**驱动本机已安装的客户端**：mcp.json 把固定绝对
// 路径（或 `cmd /d /c <path>` 包装）写死，能不能连上取决于用户机器上有没有那个程序、有没有
// 开启它的 MCP/集成开关。不做检查时安装会「成功」，随后宿主按 mcp-client 的重连策略失败 10
// 次才注销工具（issue #3：NVIDIA App 本地助手）。这里只做**静态**检查：认显式绝对路径、在
// 对应平台 stat 一次；本插件不 spawn 任何 MCP 子进程，也不读取目标程序的配置或凭据。
const WINDOWS_ABS_PATH = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH = /^\\\\[^\\]/;
const SHELL_COMMANDS = new Set(["cmd", "cmd.exe", "sh", "bash", "zsh", "powershell", "powershell.exe", "pwsh", "pwsh.exe"]);

function unquotePath(value) {
  const text = String(value ?? "").trim();
  if (text.length >= 2 && ((text[0] === '"' && text.at(-1) === '"') || (text[0] === "'" && text.at(-1) === "'"))) {
    return text.slice(1, -1);
  }
  return text;
}

function isFixedAbsolutePath(value) {
  const text = unquotePath(value);
  // `${...}` / `!!js` 是运行时才求值的表达式，静态检查无法判断，交给宿主连接时的真实报错。
  if (!text || text.includes("${") || text.startsWith("!!js ")) return false;
  return WINDOWS_ABS_PATH.test(text) || WINDOWS_UNC_PATH.test(text) || (text.startsWith("/") && !text.startsWith("//"));
}

/** 一条 stdio server 固定依赖的本机可执行文件（只认显式绝对路径，不解析 PATH）。 */
export function localExecutablePathsOf(rawServer) {
  const nested = rawServer && typeof rawServer.transport === "object" ? rawServer.transport : rawServer;
  const transport =
    String(nested?.type ?? "").toLowerCase() ||
    (typeof nested?.command === "string" && nested.command.trim() ? "stdio" : "");
  if (transport !== "stdio") return [];
  const command = unquotePath(nested?.command);
  if (!command) return [];
  const base = command.split(/[\\/]/).pop().toLowerCase();
  if (SHELL_COMMANDS.has(base)) {
    // cmd /d /c <path>、sh -c <path>：只取执行开关后面的第一个绝对路径参数；
    // `-y`、包名、数据文件之类的一律不当成依赖。
    const args = Array.isArray(nested?.args) ? nested.args.map(unquotePath) : [];
    const flagIndex = args.findIndex((arg) => /^(\/c|-c)$/i.test(arg));
    const target = flagIndex >= 0 ? args[flagIndex + 1] : "";
    return isFixedAbsolutePath(target) ? [target] : [];
  }
  return isFixedAbsolutePath(command) ? [command] : [];
}

/** 固定依赖的静态可用性：found / missing / platform（Windows 路径在别的系统上无意义）。 */
async function localDependencyStatus(path) {
  const windowsPath = WINDOWS_ABS_PATH.test(path) || WINDOWS_UNC_PATH.test(path);
  const posixPath = path.startsWith("/") && !path.startsWith("//");
  if ((windowsPath && process.platform !== "win32") || (posixPath && process.platform === "win32")) return "platform";
  try {
    return (await stat(path)).isFile() ? "found" : "missing";
  } catch {
    return "missing";
  }
}

/** 整份 mcpServers 的本机固定依赖（按路径去重；没有固定依赖时返回空数组）。 */
export async function connectorLocalDeps(mcpServers) {
  const paths = new Set();
  const servers = mcpServers && typeof mcpServers === "object" ? Object.values(mcpServers) : [];
  for (const rawServer of servers) for (const path of localExecutablePathsOf(rawServer)) paths.add(path);
  const deps = [];
  for (const path of paths) deps.push({ path, status: await localDependencyStatus(path) });
  return deps;
}

// P1-6：10 分钟模块级缓存。顶栏 chip 与看板都会在每次挂载时问一次，解 24MB ZIP 只为
// 数一个数字；wbConnectorCatalog 成功后回写，保证刚开过市场时两边同源。
// 解不出（没有 ZIP）时不缓存 null，下次挂载还会再试——缓存文件可能刚被下载落盘。
const COUNT_CACHE_TTL = 10 * 60 * 1000;
let countCache = null;
/** connectors.json 索引 + 每条的可装性标注。UI 列表唯一数据源。 */
export async function wbConnectorCatalog() {
  const { zip, loadedFrom } = await loadConnectorZip();
  const index = JSON.parse(zip.extract(".codebuddy-connector/connectors.json").toString("utf8"));
  const rows = [];
  for (const entry of index.connectors || []) {
    const id = String(entry.id || entry.source || "").trim();
    if (!id) continue;
    let mcpJson = null;
    try {
      const raw = JSON.parse(zip.extract(`connectors/${id}/mcp.json`).toString("utf8"));
      mcpJson = raw;
    } catch {
      mcpJson = null;
    }
    // mcp.json 可能一条目录带多个 mcpServers；逐个判可装性，全部可装才算可装（安装时逐条写入）。
    const servers = mcpJson?.mcpServers && typeof mcpJson.mcpServers === "object" ? Object.entries(mcpJson.mcpServers) : [];
    const checks = servers.map(([serverName, rawServer]) => ({ serverName, rawServer, ...serverInstallability(serverName, rawServer, entry.auth_mode) }));
    const blocked = checks.filter((check) => !check.ok);
    const needsTokens = checks.some((check) => check.needsTokens);
    const tokenSlots = checks.flatMap((check) => check.tokenSlots || []);
    // 技能计数与凭据文档正文：只在需要令牌且缓存未命中时读正文（最多 12 份 / 每份
    // 64KB），不用为 379 条匿名连接器白解文件，也不在重复挂载时重复解。
    const helpCached = needsTokens && connectorAuthHelpCache.has(id);
    let skillCount = 0;
    const skillTexts = [];
    if (zip.has(`connectors/${id}/skills/`)) {
      for (const name of zip.entries.keys()) {
        if (!name.startsWith(`connectors/${id}/skills/`) || !/skill\.md$/i.test(name)) continue;
        skillCount += 1;
        if (!needsTokens || helpCached || skillTexts.length >= AUTH_HELP_SKILL_FILES) continue;
        try {
          skillTexts.push(zip.extract(name).toString("utf8").slice(0, AUTH_HELP_SKILL_CHARS));
        } catch {
          /* 单份技能文档解不出不影响目录 */
        }
      }
    }
    // R7 增强：把「API Key 去哪申请」投影成结构化提示（详情与令牌弹窗共用）。
    let authHelp = null;
    if (needsTokens) {
      if (connectorAuthHelpCache.has(id)) {
        authHelp = connectorAuthHelpCache.get(id);
      } else {
        // 文档来自第三方：解析失败只丢这一条的凭据指引，不能让整个目录 RPC 失败。
        try {
          authHelp = buildAuthHelp({
            connectorId: id,
            name: entry.name || id,
            tokenSlots,
            mcpServers: mcpJson?.mcpServers,
            skillTexts,
          });
          connectorAuthHelpCache.set(id, authHelp);
        } catch {
          authHelp = null;
        }
      }
    }
    // 本机固定依赖：绝大多数连接器是远程 URL / npx 型，这里为空；本地客户端型（如
    // nvapp-windows-local）会带上路径与 found/missing/platform，供详情页与安装闸使用。
    const localDeps = await connectorLocalDeps(mcpJson?.mcpServers);
    // R3：examples 优先（zh → en 回落），description 只作兜底正文。
    // issue #9：同时产出英文投影（examples_en → description_en），UI 按 locale 选择；
    // 只送中文会让英文界面在数据有英文时也显示中文。
    const copy = displayCopyOf(entry);
    const copyEn = displayCopyOf(entry, true);
    rows.push({
      id,
      name: entry.name || id,
      nameEn: entry.name_en || "",
      description: entry.description_zh || entry.description || entry.description_en || "",
      descriptionEn: entry.description_en || "",
      // R3 投影：UI 优先用 displayBody（examples 语义），from 让 UI 知道在展示什么。
      displayBody: copy.body,
      displayFrom: copy.from,
      examples: copy.examples,
      displayBodyEn: copyEn.body,
      displayFromEn: copyEn.from,
      examplesEn: copyEn.examples,
      // R2：visible_in 标签（上游未标 = 空数组 = 不受筛选）。
      visibleIn: visibleInOf(entry),
      // R1：token 注入规则条数标注（只展示；DSH 不代注入）。
      injectionRuleCount: injectionRuleNote(index, id).count,
      // R7：可装性拆分投影——needsTokens 为 true 时 UI 应弹令牌引导框。
      needsTokens,
      // R8：needsOAuth 为 true 时 UI 应走「浏览器授权」引导（而不是拒装/令牌框）。
      needsOAuth: checks.some((check) => check.needsOAuth),
      tokenSlots,
      // R7 增强：凭据申请入口（随包文档自动提取 / 端点官网 / 搜索兜底）。
      authHelp,
      // 本机固定依赖（没有固定依赖时为空数组）。缺失时安装会被拦住，详情页也会明示路径。
      localDeps,
      authMode: entry.auth_mode || "",
      version: entry.version || "",
      type: entry.type || "",
      skillCount,
      serverNames: checks.map((check) => check.serverName),
      transport: checks[0]?.transport || "",
      installable: mcpJson !== null && servers.length > 0 && blocked.length === 0,
      blockedReason: mcpJson === null
        ? "非 MCP 型连接器（CLI 型或纯技能包）"
        : servers.length === 0
          ? "mcp.json 里没有可导入的 server"
          : blocked[0]?.reasons.join("；") || "",
    });
  }
  // P1-6：列表刚解过的 ZIP 顺便把条目数记下来，顶栏 chip 的计数查询不必再解一次。
  countCache = { at: Date.now(), total: rows.length };
  return { loadedFrom, total: rows.length, connectors: rows };
}

/**
 * 连接器目录里的 serverName 归一（issue #42）：上游个别条目把 key 写成
 * `connector:camscanner-mcp`，冒号不符合宿主 serverName 规则 `[A-Za-z0-9_-]{1,32}`，
 * 装到 DSH 时必被拒。这里只剥掉 `connector:` 前缀；剥完为空则原样返回，交给
 * 导入层给出原有报错，不静默改名成别的服务。
 */
export function normalizeConnectorServerName(raw) {
  const name = String(raw ?? "").trim();
  if (!/^connector:/i.test(name)) return name;
  const stripped = name.slice("connector:".length).trim();
  return stripped || name;
}

/** 预览某条连接器的 MCP 配置（安装前给用户看的真实 JSON）。 */
export async function wbConnectorPreview(connectorId) {
  const id = String(connectorId || "").trim();
  const { zip } = await loadConnectorZip();
  const raw = JSON.parse(zip.extract(`connectors/${id}/mcp.json`).toString("utf8"));
  const source = raw?.mcpServers && typeof raw.mcpServers === "object" ? raw.mcpServers : null;
  if (!source || !Object.keys(source).length) throw new Error(`连接器 ${id} 没有 mcpServers 可导入`);
  // 预览是安装、OAuth 目标解析的共同入口：在这里归一，三处拿到的 serverName 才一致。
  const servers = {};
  for (const [key, value] of Object.entries(source)) {
    servers[normalizeConnectorServerName(key)] = value;
  }
  return { connectorId: id, mcpServers: servers };
}

// ── 连接器图标 ─────────────────────────────────────────────────────────
// 索引 connectors.json 里没有 icon 字段，但 ZIP 顶层有 icons/ 目录，文件名就是
// 连接器 id（2026-10-24 实测 443/443 全覆盖），所以按 id 猜扩展名，svg 优先于位图
// （矢量在 30px 头像位最清晰）。图标只在卡片进视口时被调到这里，单条平均 27KB；
// 走 data URL 内联而不是宿主文件路径——面板是 webview，读不到本机文件。
const CONNECTOR_ICON_EXTS = [".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif"];
const CONNECTOR_ICON_MIME = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** 某条连接器的图标（data URL 形式）。没有/包没就绪都返回 ok:false，UI 回落首字母。 */
export async function wbConnectorIcon(connectorId) {
  const id = String(connectorId || "").trim();
  const missing = { ok: false, connectorId: id, dataUrl: "" };
  // id 来自我们自己的目录投影，仍防一层路径注入（query 由 RPC 进来，不信任输入）。
  if (!id || /[\\/\s]/.test(id) || id.includes("..")) return missing;
  if (connectorIconCache.has(id)) {
    const dataUrl = connectorIconCache.get(id);
    return dataUrl ? { ok: true, connectorId: id, dataUrl } : missing;
  }
  let zip;
  try {
    ({ zip } = await loadConnectorZip());
  } catch {
    // 包没就绪（如首次下载失败）：不缓存这条「没有」，卡片下次进视口还能再试。
    return missing;
  }
  const ext = CONNECTOR_ICON_EXTS.find((candidate) => zip.has(`icons/${id}${candidate}`));
  if (!ext) {
    connectorIconCache.set(id, null);
    return missing;
  }
  const dataUrl = `data:${CONNECTOR_ICON_MIME[ext]};base64,${zip.extract(`icons/${id}${ext}`).toString("base64")}`;
  connectorIconCache.set(id, dataUrl);
  return { ok: true, connectorId: id, dataUrl };
}

/**
 * 装前 401 探测：对 streamable-http 型 server 发一次 MCP initialize JSON-RPC，
 * 服务器明确要凭据就回报 needsAuth。索引 auth_mode 会漏标（tec-do 的 mcp.json 是裸 URL、
 * 索引 auth_mode 也为空，装完连接必 401 "Version negotiation failed"）——这是漏标鉴权的
 * 最后防线。判定刻意保守：只有「401/403」或「其它 4xx 且响应体点名是 token/鉴权问题」
 * 才拦，超时/5xx/网络错误/其它状态一律放行——探测挂了不能误伤正常连接器，宁可让个别
 * 服务器在连接时报错。响应体这一路不能省：腾讯 ima 在凭据是坏的时候回的是 HTTP 400 +
 * `msg:token parse failed`（且不带 WWW-Authenticate），只看状态码就会把它判成
 * 「匿名可用」直接写配置，用户既装不上也等不到授权页。
 * 返回 { authorized: true }（放行）或 { authorized:false, needsAuth:true, ... }。
 */
export async function probeServerAuthorization(serverName, rawServer) {
  const nested = rawServer && typeof rawServer.transport === "object" ? rawServer.transport : rawServer;
  const url = String(nested?.url || "").trim();
  // transport 缺省判定与 serverInstallability 必须同口径：只写 url 不写 type 的条目
  // （索引里实有 11 条）在那边按 streamable-http 放行，这里若按「非 HTTP 型」跳过，
  // 漏标鉴权的最后防线对它们就正好失效。
  const transport = String(nested?.type ?? "").toLowerCase() || (url ? "streamable-http" : "");
  // 只探测 HTTP 型：stdio 没有可探测的 URL，sse/ws 本来就被准入闸拦下。
  if (transport !== "streamablehttp" && transport !== "streamable-http" && transport !== "http") return { authorized: true, skipped: true };
  if (!url) return { authorized: true, skipped: true };
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "dsh-armory", version: "1.0.0" },
    },
  });
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        // 透传 mcp.json 里该 server 已声明的 headers（例如部分连接器带公共 UA/token 模板）。
        ...Object.fromEntries(Object.entries(nested?.headers || {}).map(([key, value]) => [String(key).toLowerCase(), String(value)])),
        "user-agent": USER_AGENT,
      },
      body,
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    // 超时 / DNS 失败 / 连接拒绝：探测不了就放行，安装后由用户实测。
    // issue #25：放行可以，但不能再「静默」——如果这条定义连任何凭据通道都没有
    // （无 headers、无占位符、安装时令牌库里也没有已存 token——有的话早就被
    // injectStoredOAuthTokens 注进来了），unreachable 大概率就是 WAF 拦了探测，
    // 装完必 401。回传 warning 供面板明示，而不是让用户看到「安装成功」后一头雾水。
    const noCredentials = !String(nested?.headers?.authorization || "").trim() && !hasTemplatePlaceholder(rawServer);
    return {
      authorized: true,
      error: "probe-unreachable",
      ...(noCredentials ? { warning: "probe-unreachable-no-credentials", serverName } : {}),
    };
  }
  // 正文既用于「非 401 的鉴权失败」判定，也是面板里最有信息量的一行提示。
  const bodyText = await response.text().catch(() => "");
  // issue #25：WAF 拦截页。200 + HTML 绝不是合法的 MCP initialize 应答（那是 JSON-RPC），
  // 说明握手根本没到 MCP 层——多半被网关挡了。这种放行只是「延迟失败」，回 warning
  // 让面板明示；4xx/5xx 的 HTML 仍先走 mcpAuthFailure（401/403 拦截页照样要授权）。
  if (!mcpAuthFailure(response.status, bodyText) && looksLikeHtmlBody(bodyText)) {
    return {
      authorized: true,
      status: response.status,
      serverName,
      warning: "gateway-html",
      bodyHint: summarizeErrorBody(bodyText),
    };
  }
  if (mcpAuthFailure(response.status, bodyText)) {
    // R8：不再把鉴权失败当致命错误。改回传结构化「需授权」，由上层触发浏览器授权流程：
    // 解析 WWW-Authenticate 里的 resource_metadata，交给 lib/mcp-oauth.js 继续走
    // RFC 9728（资源元数据）→ RFC 8414（AS 元数据）→ RFC 7591（动态注册）→ RFC 7636（PKCE）。
    const wwwAuthenticate = String(response.headers.get("www-authenticate") || "");
    return {
      authorized: false,
      needsAuth: true,
      status: response.status,
      url,
      serverName,
      wwwAuthenticate,
      resourceMetadata: extractResourceMetadata(wwwAuthenticate),
      bodyHint: summarizeErrorBody(bodyText),
    };
  }
  // 200/202/其它 4xx/5xx：都视为「没有明确拒绝匿名握手」，放行。
  return { authorized: true, status: response.status };
}

/** 从 WWW-Authenticate 里取 resource_metadata="..."（RFC 9728 的入口指针）。 */
function extractResourceMetadata(header) {
  const match = String(header || "").match(/resource_metadata\s*=\s*"([^"]+)"/i)
    || String(header || "").match(/resource_metadata\s*=\s*([^\s,]+)/i);
  return match ? match[1].trim() : "";
}

// ── issue #25：WAF/网关拦截页的识别与净化 ──────────────────────────────────
// 天眼查等站点前置华为云 WAF，部分路径对陌生 UA 回 DOCTYPE HTML 拦截页。这类正文
// 有两个害处：直出面板是一坨带 <style> 的原始 HTML；200 状态还会被探测判成
// 「匿名可用」放行，装出一条必 401 的裸 URL。
const HTML_SHAPE_RE = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i;

/** 响应体是否长得像 HTML 页面（而非 MCP 的 JSON-RPC 应答）。 */
export function looksLikeHtmlBody(text) {
  return HTML_SHAPE_RE.test(String(text || "").slice(0, 2048));
}

/**
 * 把任意错误正文压成「能看的一行」：HTML 先剥标签再截断并标注疑似网关拦截页，
 * 其余折叠空白、截断。面板与探测共用，杜绝原始 HTML 直出（issue #25 第 3 条）。
 */
export function summarizeErrorBody(text, { limit = 300 } = {}) {
  const raw = String(text || "");
  if (looksLikeHtmlBody(raw)) {
    const text_ = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, limit);
    return `[疑似网关/WAF 拦截页，非 MCP 应答] ${text_ || "(页面无正文文本)"}`;
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, limit);
}

/** server 定义里有没有任何 `${...}` 占位符（url/headers/env 任一处）。 */
function hasTemplatePlaceholder(rawServer) {
  try {
    return scanTokenSlots({ probe: rawServer }).length > 0;
  } catch {
    return false; // 扫描失败按「没有占位符」处理
  }
}

/** 安装前对整份 mcpServers 逐个探测；聚合「需授权」与「探测异常」两类清单回报，绝不中止安装。 */
export async function probeMcpServersAuthorization(mcpServers) {
  const servers = mcpServers && typeof mcpServers === "object" ? Object.entries(mcpServers) : [];
  const needsAuth = [];
  const warnings = [];
  for (const [serverName, rawServer] of servers) {
    const probe = await probeServerAuthorization(serverName, rawServer);
    if (probe?.needsAuth) needsAuth.push(probe);
    else if (probe?.warning) warnings.push({ serverName, warning: probe.warning, status: probe.status, bodyHint: probe.bodyHint, error: probe.error });
  }
  return { ok: true, checked: servers.length, needsAuth, warnings };
}

/**
 * 只读磁盘缓存的市场条目计数（供顶栏 chip 常驻显示，绝不联网）。
 * 磁盘上有 connectors-config.zip 就直接解索引计数；没有就返回 total:null，
 * 等「市场页真实打开过一次」（那会走完整下载并落缓存）之后再查就有数字了。
 * 单独存在的意义：wbConnectorCatalog 即使热缓存也会做一次 304 网络探测，
 * 冷缓存更是 24MB 下载——为顶栏一个数字触发这两者都不值得。
 */
// P1-6：10 分钟模块级缓存（见上方 countCache 声明）。
export async function wbConnectorCachedCount() {
  if (countCache && Date.now() - countCache.at < COUNT_CACHE_TTL) return { total: countCache.total };
  try {
    const local = await readFile(zipPath());
    const zip = new ZipReader(local);
    const index = JSON.parse(zip.extract(".codebuddy-connector/connectors.json").toString("utf8"));
    const connectors = Array.isArray(index.connectors) ? index.connectors : [];
    const total = connectors.filter((entry) => String(entry.id || entry.source || "").trim()).length;
    countCache = { at: Date.now(), total };
    return { total };
  } catch {
    return { total: null };
  }
}

// ── SkillHub 技能市场 ─────────────────────────────────────────────────
// 列表：/api/skills?sortBy=downloads|installs|stars|score&page=N&pageSize=60&keyword=..&category=..
// 详情：/api/v1/skills/:slug?namespace=<handle>（带 latestVersion、publisher、securityReports）
// 文件：/api/v1/skills/:slug/files?namespace=<handle>[&version=]；/file 同形 + &path=
// namespace 用 namespace.handle（列表项里是对象）， 不是 canonicalName。
const SKILLHUB_PUBLIC_ORIGIN = "https://skillhub.cn";
/**
 * 把 SkillHub 的 homepage 归一成「浏览器能打开」的地址（issue #4 / #30）。
 * 上游列表/详情的 homepage 实际是 `https://api.skillhub.cn/<namespace>/<slug>`——那是
 * JSON 接口，浏览器直接打开只得到 405。人可读页面在
 * **`https://skillhub.cn/skills/<namespace>/<slug>`**（2026-11 实测 200 + 真内容）。
 *
 * issue #30：`/skills` 这一段不能省。站点是 SPA，`/<namespace>/<slug>`（无 /skills）
 * 命中的是通配兜底路由，服务端照样回 200，只是回空壳 HTML，前端渲染成 "Page not found"
 * ——所以旧地址既不会被 curl 的 4xx 检出，也过得了本函数里的任何"看起来像 URL"的检查。
 * 真正能区分对错的只有路由表：从 SPA 包 skill-hub.*.js 里提取的路径只有
 * `/skills/:namespace/:slug` 与 `/skills/:slug`，**没有** `/:namespace/:slug`。
 * 优先用 namespace + slug 自己拼公开页，这样即使上游换成别的内部域名也不会把接口地址
 * 交给浏览器；GitHub 等其它可浏览地址原样保留。
 */
export function skillhubHomepage(rawHomepage, namespace, slug) {
  const handle = String(namespace || "").trim();
  const skillSlug = String(slug || "").trim();
  const publicPage = handle && skillSlug
    ? `${SKILLHUB_PUBLIC_ORIGIN}/skills/${encodeURIComponent(handle)}/${encodeURIComponent(skillSlug)}`
    : "";
  const raw = String(rawHomepage || "").trim();
  if (!raw) return publicPage;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  if (parsed.hostname.toLowerCase() === "api.skillhub.cn") {
    // 没有 namespace/slug 可拼时，只能照着接口路径改写；同样要补 /skills，
    // 否则交出去的就是上面那个 200 空壳（issue #30 的第二种触发路径）。
    const path = parsed.pathname.startsWith("/skills/") ? parsed.pathname : `/skills${parsed.pathname}`;
    return publicPage || `${SKILLHUB_PUBLIC_ORIGIN}${path}${parsed.search}${parsed.hash}`;
  }
  return raw;
}
const SKILLHUB_SORTS = new Set(["downloads", "installs", "stars", "score"]);
// `sortBy=downloads` 曾被误判为「能力下线」（issue #32）：2026-10 那次是上游**故障**——
// TCP 连得上但不回字节，一直挂到客户端超时；当时按「不可用」处理，于是下载量排序降级成
// 页内排序，用户看到的「最多下载」只是当前 20 条里的排序，跨页毫无可比性。
// 2026-11-29 复测：`sortBy=downloads` 200、0.12–0.20s，跨页单调递减，带 keyword 同样生效
// （installs / stars / score 也一直正常）。四个排序现在全部走远程全局序。
// 代价是「上游哪天再犯」时曾经整页空白 15 秒，所以 wbSkillCatalog 留了回退路径。
const SKILLHUB_REMOTE_SORTS = new Set(["downloads", "installs", "stars", "score"]);
async function skillhubJson(path, { timeoutMs = 15_000 } = {}) {
  let buffer;
  try {
    buffer = await fetchWithLimits(`${SKILLHUB_ORIGIN}${path}`, { timeoutMs });
  } catch (e) {
    // 超时是上游最常见的一种失败（挂起而非 4xx），把 Node 的英文原文换成能看懂的中文。
    const name = e && e.name;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`SkillHub 在 ${Math.round(timeoutMs / 1000)} 秒内没有响应，已放弃本次请求；稍后重试即可。`);
    }
    throw e;
  }
  const body = JSON.parse(buffer.toString("utf8"));
  // SkillHub 的业务错误也在 200 里（code !== 0）。
  if (body && typeof body.code === "number" && body.code !== 0) throw new Error(`SkillHub 返回错误：${body.message || body.code}`);
  return body;
}
export async function wbSkillCatalog(payload = {}) {
  const page = Math.max(1, Math.min(200, Number(payload.page) || 1));
  const pageSize = Math.max(1, Math.min(60, Number(payload.pageSize) || 20));
  const sort = SKILLHUB_SORTS.has(payload.sort) ? payload.sort : "downloads";
  const remoteSort = SKILLHUB_REMOTE_SORTS.has(sort) ? sort : "";
  // 排序全部发上游（见 SKILLHUB_REMOTE_SORTS）。不带 sortBy 时上游按自己的默认序返回，
  // 参数缺失不会 400（已实测）——那条路径只在下面的回退里用。
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (remoteSort) params.set("sortBy", remoteSort);
  const keyword = String(payload.keyword || "").trim();
  if (keyword) params.set("keyword", keyword.slice(0, 64));
  const category = String(payload.category || "").trim();
  if (category) params.set("category", category.slice(0, 64));
  let body;
  // 回退口径：上游再犯「收下 sortBy 不回包」时，不拿一次 15 秒超时把整页打成空白，
  // 而是退回旧行为（不发 sortBy + 本页按该字段降序）。两次请求都失败才向上抛。
  let localPageSort = false;
  try {
    body = await skillhubJson(`/api/skills?${params.toString()}`);
  } catch (e) {
    if (!remoteSort) throw e;
    params.delete("sortBy");
    body = await skillhubJson(`/api/skills?${params.toString()}`);
    localPageSort = true;
  }
  const skills = Array.isArray(body?.data?.skills) ? body.data.skills : [];
  const rows = skills.map((skill) => {
    const slug = String(skill.slug || "");
    const namespace = String(skill.namespace?.handle || "");
    const homepage = skillhubHomepage(skill.homepage, namespace, slug);
    return {
      slug,
      name: String(skill.name || skill.slug || ""),
      // issue #9 同源问题：标题也需要英文投影。上游一旦补 name_en / displayName_en，
      // UI 的 marketSkillName 会优先用它；当前没有时由客户端用拉丁 slug 兜底。
      nameEn: String(skill.name_en || skill.displayName_en || ""),
      namespace,
      canonical: String(skill.namespace?.canonicalName || ""),
      // 「人」的字段：发布方显示名、作品图标、公开详情页、上架时间与认领状态。
      // 这些字段列表接口本来就有，不额外发请求——卡片上的人味信号零成本。
      ownerName: String(skill.ownerName || skill.namespace?.displayName || skill.namespace?.handle || ""),
      iconUrl: String(skill.iconUrl || ""),
      // 上游把 homepage 填成了 api.skillhub.cn 的 JSON 地址（405），换成公开页。
      homepage,
      createdAt: Number(skill.created_at) || 0,
      claimState: String(skill.claim_state || ""),
      source: String(skill.source || ""),
      // issue #9：中英两套都送，UI 按 locale 选。description 保留原来的中文字段语义
      // （兼容旧调用方），但中文缺失时回落到英文，不再因为只有 en 而显示空串。
      description: String(skill.description_zh || skill.description || skill.description_en || ""),
      descriptionZh: String(skill.description_zh || skill.description || ""),
      descriptionEn: String(skill.description_en || ""),
      downloads: Number(skill.downloads) || 0,
      installs: Number(skill.installs) || 0,
      stars: Number(skill.stars) || 0,
      score: Number(skill.score) || 0,
      version: String(skill.version || ""),
      verified: !!skill.verified,
      updatedAt: Number(skill.updated_at) || 0,
      category: String(skill.category || ""),
      tags: Array.isArray(skill.tags) ? skill.tags.slice(0, 6).map(String) : [],
      // upstream_url 是真正的外部来源（GitHub / ClawHub）：能打开就保留，缺失回落公开页。
      upstreamUrl: skillhubHomepage(skill.upstream_url, namespace, slug) || homepage,
    };
  }).filter((skill) => skill.slug && skill.namespace);
  // 正常路径上游已经排好序；只有回退（本地降级）时这里才补排一次，且按用户选的那一档
  // 而不是固定按下载量——否则选「最多安装」失败后会被悄悄按下载量重排。
  if (localPageSort) rows.sort((a, b) => (Number(b[sort]) || 0) - (Number(a[sort]) || 0));
  return {
    page,
    pageSize,
    sort,
    keyword,
    category,
    total: Number(body?.data?.total) || 0,
    skills: rows,
  };
}
export async function wbSkillDetail(payload = {}) {
  const slug = String(payload?.slug || "").trim();
  const namespace = String(payload?.namespace || "").trim();
  if (!slug || !namespace) throw new Error("缺少 slug 或 namespace");
  const body = await skillhubJson(`/api/v1/skills/${encodeURIComponent(slug)}?namespace=${encodeURIComponent(namespace)}`);
  // 详情端点**没有** {code,data,message} 包装：latestVersion 等字段直接在根上
  // （列表端点才有 data 包装）。两种形状都兼容，避免上游改包装方式时把面板打空。
  const data = body?.latestVersion ? body : (body?.data || {});
  // 技能本体挂在 data.skill 下，字段名与列表不同（displayName / summary_zh / summary /
  // iconUrl），根层没有 name、description、homepage。只读根层会得到「标题退化成 slug、
  // 介绍空白」（issue #4 实测）。下面逐字段回退到列表的旧字段名，两种形状都兼容。
  const skill = data.skill && typeof data.skill === "object" ? data.skill : {};
  const handle = String(data.namespace?.handle || namespace);
  const reports = data.securityReports && typeof data.securityReports === "object" ? data.securityReports : {};
  const reportStatus = Object.values(reports).map((report) => String(report?.status || "")).filter(Boolean);
  // issue #9：详情端点目前只有 summary / summary_zh，没有英文；上游一旦补
  // summary_en / description_en，这里要把两套都送出去，UI 才能按 locale 选择。
  // 不能继续用 `summary_zh || summary` 合成一个字段——那样即使 summary 是英文，
  // 只要 summary_zh 有值就永远读不到英文。
  const descriptionZh = String(skill.summary_zh || skill.summary || data.description_zh || data.description || "");
  const descriptionEn = String(skill.summary_en || skill.description_en || data.summary_en || data.description_en || "");
  return {
    slug,
    namespace: handle,
    name: String(skill.displayName || data.name || slug),
    nameEn: String(skill.displayName_en || skill.name_en || data.name_en || ""),
    version: String(data.latestVersion?.version || ""),
    changelog: String(data.latestVersion?.changelog || ""),
    description: descriptionZh || descriptionEn,
    descriptionZh,
    descriptionEn,
    iconUrl: String(skill.iconUrl || data.iconUrl || ""),
    ownerName: String(data.owner?.displayName || data.namespace?.displayName || ""),
    publisher: String(data.publisher?.name || data.owner?.displayName || ""),
    verifiedPublisher: !!data.publisher?.verified,
    certifiedName: String(data.publisher?.certifiedName || ""),
    security: reportStatus.length ? reportStatus : ["unknown"],
    // 详情根层没有 homepage；公开页由 namespace + slug 拼，绝不把 api.skillhub.cn 交出去。
    homepage: skillhubHomepage(data.homepage || skill.homepage, handle, slug),
    // 详情缺 createdAt 时不回 0：列表项自带的上架时间会被 0 覆盖掉。
    ...(Number(skill.createdAt) ? { createdAt: Number(skill.createdAt) } : {}),
    category: String(skill.category || ""),
    source: String(skill.source || ""),
  };
}
export async function wbSkillFiles(payload = {}) {
  const slug = String(payload?.slug || "").trim();
  const namespace = String(payload?.namespace || "").trim();
  if (!slug || !namespace) throw new Error("缺少 slug 或 namespace");
  const params = new URLSearchParams({ namespace });
  if (payload?.version) params.set("version", String(payload.version));
  const body = await skillhubJson(`/api/v1/skills/${encodeURIComponent(slug)}/files?${params.toString()}`);
  const files = Array.isArray(body?.files) ? body.files : [];
  return {
    version: String(body?.version || payload?.version || ""),
    files: files.map((file) => ({ path: String(file.path || ""), size: Number(file.size) || 0, sha256: String(file.sha256 || "") })),
  };
}

// ── 技能安装：落盘到技能目录 ────────────────────────────────────────────
// 目标根目录与官方 skill 子系统的发现范围对齐。缺省落 ~/.agents/skills（SKILL_SOURCE_LABELS
// 里的 user-agents，优先级高于 ~/.dsh/skills）；payload 带 cwd（已注册工作区，由 RPC 层
// 校验白名单）时落 <cwd>/.agents/skills，实现项目隔离（issue #27）。装完即被对应作用域
// 的注册表发现，无需重启。
function skillTargetName(namespace, slug) {
  // 单段防路径穿越：handle / slug 都可能被恶意构造，只留安全字符。
  const safe = (value) => String(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "x";
  return `${safe(namespace)}__${safe(slug)}`;
}
// 并发安装互斥（按目标目录加锁）。双击、卡片+详情同时点、面板重挂载后再点，都会让
// 同一技能有两个安装任务在飞：两者交错执行同一路径上的 rm(staging)/rm(finalDir)/rename，
// 轻则留下残包（缺 SKILL.md → 注册表永远发现不了，即「显示安装成功但 Skill 看板里没有」），
// 重则一个任务删掉另一个刚装好的目录、自己的 rename 又失败 → 「报成功但磁盘上什么都没有」，
// 之后卸载还会撞「本机没有安装记录」。UI 的 busy 禁用挡不住所有入口（重挂载即重置），
// 宿主侧串行化才是根修：RPC 可从任意处调用，落盘顺序必须由这里保证。
const skillInstallLocks = new Map();
export async function wbSkillInstall(payload = {}, { onProgress, skillsRoot } = {}) {
  const slug = String(payload?.slug || "").trim();
  const namespace = String(payload?.namespace || "").trim();
  if (!slug || !namespace) throw new Error("缺少 slug 或 namespace");
  // skillsRoot 只供测试注入；生产按 payload.cwd 二选一：项目作用域落 <cwd>/.agents/skills，
  // 缺省恒为用户技能根目录。cwd 是否为已注册工作区由 RPC 层把关（防任意路径写入）。
  const cwd = String(payload?.cwd || "").trim();
  const root = skillsRoot || (cwd ? join(cwd, ".agents", "skills") : join(homedir(), ".agents", "skills"));
  const finalDir = join(root, skillTargetName(namespace, slug));
  const previous = skillInstallLocks.get(finalDir);
  let run;
  // 前序任务失败不该连坐后序：catch 吞掉前序拒绝后再排自己的。
  const queued = previous ? previous.catch(() => {}) : Promise.resolve();
  run = queued
    .then(() => installSkillLocked(payload, { onProgress, skillsRoot: root }, finalDir))
    .finally(() => {
      if (skillInstallLocks.get(finalDir) === run) skillInstallLocks.delete(finalDir);
    });
  skillInstallLocks.set(finalDir, run);
  return run;
}
/**
 * 技能整包下载 —— SkillHub 的**分发**口（CLI 装技能走的就是它）：`/download` 302 到 CDN
 * 取 zip，一次请求拿全部文件，对单文件没有 1MB 预览上限（issue #38）。
 */
async function fetchSkillZip(slug, namespace, version) {
  const params = new URLSearchParams({ slug, namespace });
  if (version) params.set("version", String(version));
  return fetchWithLimits(`${SKILLHUB_ORIGIN}/api/v1/download?${params.toString()}`, {
    timeoutMs: SKILL_ZIP_TIMEOUT_MS,
    maxBytes: MAX_SKILL_ZIP_BYTES,
  });
}

/** 落盘前的统一守卫：目标必须落在 staging 内（拒绝 ../、绝对路径、盘符）。 */
function resolveInStaging(stagingDir, relative) {
  const target = resolve(stagingDir, relative);
  if (target !== stagingDir && !target.startsWith(stagingDir + sep)) throw new Error(`清单里的非法路径：${relative}`);
  return target;
}

/**
 * 按清单从整包里取文件落盘。**清单是权威的**：包内清单之外的东西（SkillHub 塞的
 * `_meta.json`）一律丢弃，清单里缺任何一个都算失败——半个包比直接报错更坏。
 */
async function writeSkillFromZip(zipBuffer, listing, stagingDir, onProgress) {
  const zip = new ZipReader(zipBuffer);
  const wanted = new Map(listing.files.map((file) => [file.path.toLowerCase(), file]));
  const totalBytes = listing.files.reduce((sum, file) => sum + file.size, 0);
  const done = new Set();
  let doneBytes = 0;
  for (const entry of zip.list()) {
    if (entry.name.endsWith("/")) continue;
    const file = wanted.get(entry.name.toLowerCase());
    if (!file) continue;
    // 落盘路径以**清单**为准（注册表按它找文件），包里的条目名只用来定位内容：
    // 两者大小写不一致时（Linux 上就成了两个路径），按清单写才不会让安装后校验判失败。
    const target = resolveInStaging(stagingDir, file.path);
    const buffer = zip.extract(entry.name);
    if (file.sha256 && buffer.length) {
      const digest = createHash("sha256").update(buffer).digest("hex");
      if (digest !== file.sha256) throw new Error(`文件校验失败（${file.path}）：sha256 不匹配`);
    }
    await mkdir(resolve(stagingDir, file.path, ".."), { recursive: true });
    await writeFile(target, buffer);
    done.add(file.path.toLowerCase());
    doneBytes += buffer.length;
    onProgress?.({ phase: "downloading", index: done.size, total: listing.files.length, bytes: doneBytes, totalBytes });
  }
  const missing = listing.files.filter((file) => !done.has(file.path.toLowerCase()));
  if (missing.length) {
    const sample = missing.slice(0, 5).map((file) => file.path).join("、");
    throw new Error(`整包缺少 ${missing.length} 个文件：${sample}`);
  }
}

/**
 * 逐文件下载（旧路径，也是整包口不可用时的回落）。开跑前先按清单的 size 拦掉必然
 * 413 的文件：1MB 以上的单文件调 `/file` 一定失败，早报比下到一半再报好。
 */
async function downloadSkillFiles(listing, { namespace, slug, stagingDir, onProgress }) {
  const oversized = listing.files.filter((file) => file.size > SKILLHUB_FILE_PREVIEW_LIMIT);
  if (oversized.length) {
    const sample = oversized
      .slice(0, 3)
      .map((file) => `${file.path}（${(file.size / 1024 / 1024).toFixed(1)}MB）`)
      .join("、");
    throw new Error(`该技能含 ${oversized.length} 个超过上游单文件上限（1MB）的文件：${sample}`);
  }
  const totalBytes = listing.files.reduce((sum, file) => sum + file.size, 0);
  let doneBytes = 0;
  for (const [index, file] of listing.files.entries()) {
    const relative = file.path;
    const target = resolveInStaging(stagingDir, relative);
    const params = new URLSearchParams({ namespace, path: relative });
    if (listing.version) params.set("version", listing.version);
    const buffer = await fetchWithLimits(`${SKILLHUB_ORIGIN}/api/v1/skills/${encodeURIComponent(slug)}/file?${params.toString()}`);
    if (file.sha256 && buffer.length) {
      const digest = createHash("sha256").update(buffer).digest("hex");
      if (digest !== file.sha256) throw new Error(`文件校验失败（${relative}）：sha256 不匹配`);
    }
    await mkdir(resolve(stagingDir, relative, ".."), { recursive: true });
    await writeFile(target, buffer);
    doneBytes += buffer.length;
    onProgress?.({ phase: "downloading", index: index + 1, total: listing.files.length, bytes: doneBytes, totalBytes });
  }
}

async function installSkillLocked(payload = {}, { onProgress, skillsRoot } = {}, finalDir) {
  const slug = String(payload?.slug || "").trim();
  const namespace = String(payload?.namespace || "").trim();
  const requestedName = String(payload?.name || "").trim();
  const listing = await wbSkillFiles(payload);
  if (!listing.files.length) throw new Error("该技能没有可下载的文件");
  if (listing.files.length > 400) throw new Error(`文件数超出上限（${listing.files.length} > 400）`);
  const stagingDir = `${finalDir}.installing`;
  const totalBytes = listing.files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAX_SKILL_ZIP_BYTES) {
    throw new Error(`技能总体积超过 ${Math.round(MAX_SKILL_ZIP_BYTES / 1024 / 1024)}MB 上限（${Math.round(totalBytes / 1024 / 1024)}MB）`);
  }
  // 必须有 SKILL.md，否则装了也不会被注册表发现——直接拒绝而不是装个哑包。
  const hasSkillMd = listing.files.some((file) => file.path === "SKILL.md");
  if (!hasSkillMd) throw new Error("清单里没有 SKILL.md，不是标准技能包，拒绝安装");
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });
  let manifest;
  try {
    // 主路径走整包：一次请求、无单文件 1MB 限制；整包口不可用（上游 5xx / 网络 / 包不合规）
    // 才回落到逐文件——两条路径都失败时把两边的真实原因一起给出来。
    let zipError = null;
    let installed = false;
    if (!skillInstallForcePerFile()) {
      try {
        await writeSkillFromZip(await fetchSkillZip(slug, namespace, listing.version), listing, stagingDir, onProgress);
        installed = true;
      } catch (error) {
        zipError = error;
        // 整包可能已经写了一部分（第 N 个文件校验失败），回落前必须清干净，
        // 否则两条路径的残留会混成一个谁也说不清的包。
        await rm(stagingDir, { recursive: true, force: true });
        await mkdir(stagingDir, { recursive: true });
      }
    }
    if (!installed) {
      try {
        await downloadSkillFiles(listing, { namespace, slug, stagingDir, onProgress });
      } catch (error) {
        throw new Error(zipError ? `${error.message}（整包下载同样失败：${zipError.message}）` : error.message);
      }
    }
    // issue #22：宿主注册表只收 kebab-case 的 frontmatter name（中文/大写/下划线/空格
    // 一律整条丢弃）。归一在 rename 之前、staging 之内完成——失败走下面的 catch 清现场，
    // 绝不留一个「面板显示已安装、模型永远看不到」的哑包。
    manifest = await normalizeStagedManifest(stagingDir, {
      finalDir,
      skillsRoot: skillsRoot || join(homedir(), ".agents", "skills"),
      namespace,
      slug,
    });
    // 最终位置已被占用（同名/换版本重装）：先挪开旧的，再原子换入。
    await rm(finalDir, { recursive: true, force: true });
    await rename(stagingDir, finalDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  // 落盘后逐文件复核：清单里的每个路径都必须真实存在才许报成功。缺 SKILL.md 的残包
  // 不会被注册表发现（「显示成功但看板里没有」的假安装），宁可清掉现场报失败，
  // 也不留一个挂着「已安装」却永远不生效的哑目录。
  for (const file of listing.files) {
    try {
      await stat(resolve(finalDir, file.path));
    } catch {
      await rm(finalDir, { recursive: true, force: true }).catch(() => {});
      throw new Error(`安装后校验失败：${file.path} 未落盘（${finalDir}），已清理现场，请重试`);
    }
  }
  return {
    // 前缀「已安装到 ${finalDir}」被 test/skill-install-integrity.mjs 静态钉住，别改。
    note: `已安装到 ${finalDir}（${listing.files.length} 个文件${listing.version ? `，v${listing.version}` : ""}）${manifest.renamed ? `，清单名已归一为 ${manifest.name}` : ""}，即刻生效`,
    dir: finalDir,
    name: manifest.name,
    displayName: requestedName || manifest.originalName || slug,
    originalName: manifest.originalName,
    renamed: manifest.renamed,
    version: listing.version,
  };
}
export async function wbSkillUninstall(payload = {}) {
  const slug = String(payload?.slug || "").trim();
  const namespace = String(payload?.namespace || "").trim();
  if (!slug || !namespace) throw new Error("缺少 slug 或 namespace");
  // issue #27：与安装同一套作用域语义——cwd 指向工作区时只删项目目录里的安装，
  // 缺省删全局。两处都不会越过 .agents/skills 这一层。
  const cwd = String(payload?.cwd || "").trim();
  const root = cwd ? join(cwd, ".agents", "skills") : join(homedir(), ".agents", "skills");
  const targetName = skillTargetName(namespace, slug);
  const finalDir = join(root, targetName);
  try {
    await stat(finalDir);
  } catch {
    throw new Error("本机没有这个市场技能的安装记录（可能已卸载、装在另一个作用域，或由其它工具安装）");
  }
  await rm(finalDir, { recursive: true, force: true });
  return { note: `已卸载 ${targetName}` };
}
/** 已装的市场技能（安装记录即目录本身），用于卡片上的「已安装」标记与卸载。
 *  payload.cwds：要一并扫描的已注册工作区路径（issue #27）。每行多带 scope：
 *  'global' 或工作区路径，客户端按作用域拼「已安装」键。全局永远在第一组，
 *  重复/派生的 cwd 根目录会去重。取值优先级：
 *    ① 安装状态账本（kind=skill 按 installPath 对齐）登记的首次安装时间；
 *    ② 目录创建时间——重装是 rm 后 rename 换入新目录，创建时间即最近一次安装；
 *    ③ 目录修改时间兜底（个别文件系统不吐 birthtime）。
 *  账本读失败只降级到 ②③，不影响已装列表本身。 */
export async function wbSkillInstalled(payload = {}) {
  const roots = [{ scope: "global", root: join(homedir(), ".agents", "skills") }];
  const cwds = Array.isArray(payload?.cwds)
    ? payload.cwds.map((value) => String(value || "").trim()).filter(Boolean)
    : [];
  for (const cwd of cwds) {
    const root = join(cwd, ".agents", "skills");
    if (roots.some((entry) => entry.root === root)) continue;
    roots.push({ scope: cwd, root });
  }
  const rows = [];
  const ledger = await listInstalled("skill").catch(() => []);
  const ledgerAt = new Map(
    ledger.filter((row) => row && row.installPath).map((row) => [row.installPath, row.installedAt || 0]),
  );
  for (const { scope, root } of roots) {
    let names = [];
    try {
      names = await readdir(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.includes("__")) continue;
      const [namespace, ...slugParts] = name.split("__");
      const dir = join(root, name);
      try {
        const info = await stat(dir);
        if (!info.isDirectory()) continue;
        const bornAt = Math.round(Number(info.birthtimeMs) || 0);
        rows.push({
          dirName: name,
          namespace,
          slug: slugParts.join("__"),
          dir,
          scope,
          installedAt: ledgerAt.get(dir) || bornAt || Math.round(Number(info.mtimeMs) || 0),
        });
      } catch {
        // 竞态删除：跳过
      }
    }
  }
  return { installed: rows };
}
