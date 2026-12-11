// 用户自定义技能分类（Skill 看板）—— ~/.dsh/armory/skill-categories.json 的读写层。
//
// 职责：给「一组相关 skill 的互斥归类」提供持久化，供两处消费——
//   1. Skill 看板的分类轨道：自定义分类优先于插件内置的关键词猜测分类；
//   2. 分类管理弹窗：新建 / 重命名 / 删除 / 排序，以及把 skill 分配到分类。
//
// 为什么独立注册表而不是写 SKILL.md frontmatter（方案 B）：
//   - 不碰用户已安装的技能文件——市场升级 / 重装会把 frontmatter 覆盖掉；
//   - 分类改名只改一条分类记录：assignments 用 id 引用，改名自动全局生效；
//   - 能标注本机没有源文件的 skill（市场展示、运行时注册等场景）。
//
// 契约（与 UI 的分工，勿两头各写一套）：
//   - id 由**本层**分配：UI 新建分类传 id: ''，保存后必须以返回值里的 id 为准；
//   - assignments 是 name -> categoryId 的**互斥**映射：一个 skill 只属于一个分类；
//     categoryId 为 '' 表示「未分类」（回落到看板内置分类）。
//   - 保存语义是**整集合覆盖**：UI「保存」一次提交 { categories, assignments }；
//     原子写靠 staging + rename，不存在「写一半」的中间态。
//   - 删除分类时，指向它的 assignments 自动清空（成员回落未分类），不产生悬空引用。
//   - 失败模式分档（与 suites-registry 同一口径）：
//       · 拒绝（抛错）：入参不是对象 / categories 不是数组 / 条目不是对象 / 名称为空 /
//         非空 id 重复 / categories 超上限 / assignments 不是对象 / 指向未知分类 id。
//       · 放行 + 截断：name / desc / color 超长、assignments 里的非字符串值——
//         截断与丢弃都发生在 normalize 里，返回值就是落盘值，UI 以返回值为准。
//       · 读取永不抛错：文件缺失 / JSON 损坏 / 结构不对 → 空集合，坏文件不炸面板。
//
// 纯数据层：零网络、零宿主依赖。存储根目录可注入（options.rootDir / 环境变量
// DSH_ARMORY_HOME），测试用 mkdtemp 隔离，绝不碰真实 ~/.dsh。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const SKILL_CATEGORIES_VERSION = 1;

/**
 * 可被改名 / 移除的内置分类 key（与前端 SKILL_CATS 的 key 一致）。
 * 'all'（全部）与 'uncat'（未分类）是结构与兜底锚点，不可改名、不可移除。
 */
export const BUILTIN_KEYS = ["dev", "design", "office", "auto", "ops"];
export const LOCKED_BUILTIN_KEYS = ["all", "uncat"];
const EDITABLE_BUILTIN_KEYS = new Set([...BUILTIN_KEYS, ...LOCKED_BUILTIN_KEYS]);

/** 分类名上限：看板分类轨道一行 28px，名字过长会挤掉计数徽章。 */
export const CATEGORY_NAME_MAX = 24;
/** 说明上限：只用于管理弹窗与 title 悬停，不做正文展示。 */
export const CATEGORY_DESC_MAX = 120;
/** 颜色上限：CSS 颜色字符串，如 #8b5cf6 / var(--mcp-cat-dev)。 */
export const CATEGORY_COLOR_MAX = 60;
/** 分类总数上限：轨道长度与文件体积的双重保险丝。 */
export const CATEGORIES_MAX = 40;
/** 分配条目上限：assignments 按 name 唯一，截到上限防手改坏文件撑爆内存。 */
export const ASSIGNMENTS_MAX = 2000;

/** 存储根目录：显式 rootDir > 环境变量 > 真实 ~/.dsh/armory（与 suites-registry 同一解析序）。 */
function armoryRoot(options = {}) {
  return options.rootDir || process.env.DSH_ARMORY_HOME || join(homedir(), ".dsh", "armory");
}

/** 分类文件绝对路径（入参只能选根目录，文件名不可外部指定——避免路径穿越面）。 */
export function skillCategoriesPath(options = {}) {
  return join(armoryRoot(options), "skill-categories.json");
}

function asString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function asTimestamp(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** 截断到上限（超长属「放行 + 截断」档，不抛错）。 */
function clampText(value, max) {
  return asString(value).trim().slice(0, max);
}

/**
 * 把任意原始对象规范成一条完整的 Category；缺失字段防御性补全。
 * id 为空表示「新建」，由 saveSkillCategories 分配；normalizeCategory 本身不造 id。
 */
export function normalizeCategory(raw) {
  return {
    id: asString(raw?.id).trim(),
    name: clampText(raw?.name, CATEGORY_NAME_MAX),
    desc: clampText(raw?.desc, CATEGORY_DESC_MAX),
    color: clampText(raw?.color, CATEGORY_COLOR_MAX),
    order: asTimestamp(raw?.order, 0),
    createdAt: asTimestamp(raw?.createdAt, 0),
    updatedAt: asTimestamp(raw?.updatedAt, 0),
  };
}

/** 默认 id 生成器：时间戳 36 进制 + 随机尾，够避免同毫秒连点撞车。 */
function defaultCreateId() {
  return `cat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 从磁盘读原始文档；不存在/损坏一律返回 null（由调用方决定回落语义）。 */
async function readRawDoc(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null; // ENOENT / ENOTDIR / JSON 解析失败同途处理
  }
}

/** 拆出目录部分（路径既有 / 也有 \ 的 Windows 形态，不为 dirname 多引依赖）。 */
function dirnameOf(path) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : path;
}

/** 唯一临时名 + rename 原子写（与 suites-registry.writeAtomic 同一模式）。 */
async function writeAtomic(path, doc) {
  await mkdir(dirnameOf(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(doc, null, 2));
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 内置分类覆盖（改名 / 移除）归一：
 *   - key 必须是已知内置分类；未知 key 丢弃；
 *   - 'all' / 'uncat' 的 name 与 removed 一律忽略（锁定，不能被改名或移除）；
 *   - name 超长截断，空串视为「没有改名」；removed 必须是布尔值。
 */
export function normalizeBuiltinOverrides(raw, options = {}) {
  const out = {};
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const locked = options.allowLocked === true ? new Set() : new Set(LOCKED_BUILTIN_KEYS);
  for (const [key, value] of Object.entries(source)) {
    if (!EDITABLE_BUILTIN_KEYS.has(key) || locked.has(key)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const name = clampText(value.name, CATEGORY_NAME_MAX);
    const removed = value.removed === true;
    if (!name && !removed) continue; // 空覆盖不落盘
    out[key] = { ...(name ? { name } : {}), ...(removed ? { removed: true } : {}) };
  }
  return out;
}

/**
 * assignment 的合法目标：现存自定义分类 id，或未被移除的可编辑内置分类 key
 * （dev/design/office/auto/ops；all/uncat 是锚点，不能被手动归属）。
 */
export function isAssignmentTarget(id, categoryIds, overrides) {
  const key = asString(id).trim();
  if (!key) return false;
  if (categoryIds.has(key)) return true;
  if (!BUILTIN_KEYS.includes(key)) return false;
  return !(overrides && overrides[key] && overrides[key].removed);
}

/**
 * 读侧归一：categories 过滤残缺条目，assignments 只保留指向现存分类 / 可用内置分类
 * 的非空映射，builtinOverrides 过滤未知/锁定 key，手改坏的文件最多让某条分类看起来
 * 「旧一点」，不会把面板带崩。
 */
function normalizeDoc(raw) {
  const version = raw && typeof raw.version === "number" ? raw.version : SKILL_CATEGORIES_VERSION;
  const categories = (Array.isArray(raw?.categories) ? raw.categories : [])
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map(normalizeCategory)
    .filter((cat) => cat.id && cat.name)
    .sort((a, b) => a.order - b.order)
    .slice(0, CATEGORIES_MAX);
  const known = new Set(categories.map((cat) => cat.id));
  const overrides = normalizeBuiltinOverrides(raw?.builtinOverrides);
  const assignments = {};
  const source = raw?.assignments && typeof raw.assignments === "object" && !Array.isArray(raw.assignments)
    ? raw.assignments
    : {};
  let count = 0;
  for (const [name, categoryId] of Object.entries(source)) {
    if (count >= ASSIGNMENTS_MAX) break;
    const skillName = clampText(name, 120);
    const id = asString(categoryId).trim();
    if (!skillName || !isAssignmentTarget(id, known, overrides)) continue; // 悬空引用丢弃（读侧兜底）
    assignments[skillName] = id;
    count += 1;
  }
  return { version, categories, assignments, builtinOverrides: overrides };
}

/**
 * 读全部分类与分配。文件缺失 / 损坏 / 结构不对 → 空集合，永不抛错。
 */
export async function readSkillCategories(options = {}) {
  return normalizeDoc(await readRawDoc(skillCategoriesPath(options)));
}

/**
 * 整集合覆盖保存。
 *
 * 校验（拒绝档）：payload 必须是对象；categories 必须是数组；每条必须是对象且名称非空；
 *   非空 id 不得重复；总数不超 CATEGORIES_MAX；assignments 必须是对象且每个值必须指向
 *   现存分类 id（空串表示未分类，放行）。任一不过 → 抛错且不写盘。
 * 补全：空 id 分配新 id（createId 可注入，测试用确定性实现）；缺 createdAt 补 now；
 *   order 缺失按数组下标补。
 * updatedAt 由调用方决定（传了就落，没传落 now）——同 payload 重放得到同结果，写侧幂等。
 *
 * 返回写入后的 { version, categories, assignments }：UI 必须用它刷新本地副本
 * （新 id 只在这里出现，删除分类后的悬空 assignment 清理也只在这里出现）。
 */
export async function saveSkillCategories(payload = {}, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("分类集合必须是对象");
  }
  if (!Array.isArray(payload.categories)) throw new Error("缺少 categories：必须是数组");
  if (payload.categories.length > CATEGORIES_MAX) {
    throw new Error(`分类数量超过上限 ${CATEGORIES_MAX} 个`);
  }
  if (payload.assignments !== undefined && (!payload.assignments || typeof payload.assignments !== "object" || Array.isArray(payload.assignments))) {
    throw new Error("assignments 必须是对象");
  }
  if (payload.builtinOverrides !== undefined && (!payload.builtinOverrides || typeof payload.builtinOverrides !== "object" || Array.isArray(payload.builtinOverrides))) {
    throw new Error("builtinOverrides 必须是对象");
  }
  const createId = typeof options.createId === "function" ? options.createId : defaultCreateId;
  const now = Date.now();
  const seenIds = new Set();
  const categories = payload.categories.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`第 ${index + 1} 条分类不是对象`);
    }
    const cat = normalizeCategory(raw);
    if (!cat.name) throw new Error(`第 ${index + 1} 条分类缺少名称`);
    const id = cat.id || String(createId(index) || "").trim();
    if (!id) throw new Error(`第 ${index + 1} 条分类无法分配 id`);
    if (seenIds.has(id)) throw new Error(`分类 id 重复：${id}`);
    seenIds.add(id);
    return {
      ...cat,
      id,
      order: cat.order || index,
      createdAt: cat.createdAt || now,
      updatedAt: cat.updatedAt || now,
    };
  });
  const known = new Set(categories.map((cat) => cat.id));
  const builtinOverrides = normalizeBuiltinOverrides(payload.builtinOverrides || {});
  const assignments = {};
  const source = payload.assignments || {};
  let count = 0;
  for (const [name, rawId] of Object.entries(source)) {
    if (count >= ASSIGNMENTS_MAX) break;
    const skillName = clampText(name, 120);
    const id = asString(rawId).trim();
    if (!skillName || !id) continue; // 空串 = 未分配，不落盘
    if (!isAssignmentTarget(id, known, builtinOverrides)) {
      throw new Error(`技能「${skillName}」指向不存在的分类 id：${id}`);
    }
    assignments[skillName] = id;
    count += 1;
  }
  const doc = { version: SKILL_CATEGORIES_VERSION, categories, assignments, builtinOverrides };
  await writeAtomic(skillCategoriesPath(options), doc);
  return doc;
}
