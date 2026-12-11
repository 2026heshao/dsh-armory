// 用户自定义技能分类数据层（lib/skill-categories.js）的回归套件。
//
// 覆盖：读侧回落（无文件 / 坏 JSON / 结构不对）、悬空 assignment 清理、
// 整集合覆盖保存、id 分配与写侧幂等、互斥映射、重命名不改 assignment、
// 删除分类回落未分类、拒绝档脏数据、放行档截断、原子写无残留。
//
// 隔离纪律：mkdtemp 临时目录 + options.rootDir 注入，绝不碰真实 ~/.dsh，零网络。
// 用法：node ./test/skill-categories.mjs
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  ASSIGNMENTS_MAX,
  CATEGORIES_MAX,
  CATEGORY_NAME_MAX,
  SKILL_CATEGORIES_VERSION,
  normalizeBuiltinOverrides,
  normalizeCategory,
  readSkillCategories,
  saveSkillCategories,
  skillCategoriesPath,
} = await import(new URL("../lib/skill-categories.js", import.meta.url).href);

let failures = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failures += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};
const freshRoot = () => mkdtemp(join(tmpdir(), "dsh-armory-cats-"));
const stableIds = () => {
  let n = 0;
  return () => `cat-fixed-${++n}`;
};
async function expectThrow(name, run) {
  try {
    await run();
    ok(name, false, "预期抛错但没有");
    return "";
  } catch (error) {
    ok(name, true);
    return String(error?.message || error);
  }
}
const noLeftovers = async (root) => (await readdir(root)).filter((f) => f.includes(".tmp")).length === 0;

// ── 1. 读侧回落 ────────────────────────────────────────────────────────────
{
  const root = await freshRoot();
  const empty = await readSkillCategories({ rootDir: root });
  ok("无文件：version 回落", empty.version === SKILL_CATEGORIES_VERSION);
  ok("无文件：categories 空且不抛错", Array.isArray(empty.categories) && empty.categories.length === 0);
  ok("无文件：assignments 空对象", empty.assignments && typeof empty.assignments === "object" && !Object.keys(empty.assignments).length);

  await writeFile(skillCategoriesPath({ rootDir: root }), "not json {{{");
  const broken = await readSkillCategories({ rootDir: root });
  ok("损坏 JSON：回落空集合", broken.categories.length === 0 && Object.keys(broken.assignments).length === 0);

  await writeFile(skillCategoriesPath({ rootDir: root }), JSON.stringify({ version: 3, categories: "不是数组", assignments: [] }));
  const wrong = await readSkillCategories({ rootDir: root });
  ok("结构不对：回落空集合但保留数字 version", wrong.categories.length === 0 && wrong.version === 3);
  await rm(root, { recursive: true, force: true });
}

// ── 2. 悬空 assignment 读侧清理 ─────────────────────────────────────────────
{
  const root = await freshRoot();
  await writeFile(skillCategoriesPath({ rootDir: root }), JSON.stringify({
    version: 1,
    categories: [{ id: "cat-a", name: "甲" }, { id: "", name: "残缺" }],
    assignments: { keep: "cat-a", dangling: "cat-missing", empty: "" },
  }));
  const doc = await readSkillCategories({ rootDir: root });
  ok("残缺分类（无 id）读侧过滤", doc.categories.length === 1 && doc.categories[0].id === "cat-a");
  ok("指向未知分类的 assignment 丢弃", doc.assignments.keep === "cat-a" && doc.assignments.dangling === undefined);
  ok("空 assignment 不落盘", doc.assignments.empty === undefined);
  await rm(root, { recursive: true, force: true });
}

// ── 3. 保存 → 读回：id 分配、互斥、时间戳 ───────────────────────────────────
{
  const root = await freshRoot();
  const saved = await saveSkillCategories({
    categories: [
      { id: "", name: "视频制作", desc: "剪辑相关", color: "#8b5cf6" },
      { id: "", name: "育儿知识" },
    ],
    assignments: { "one-minute-remotion": "cat-fixed-1", "parenting-0-3": "cat-fixed-2" },
  }, { rootDir: root, createId: stableIds() });
  ok("保存两条分类", saved.categories.length === 2);
  ok("空 id 被分配", saved.categories[0].id === "cat-fixed-1" && saved.categories[1].id === "cat-fixed-2");
  ok("order 按数组下标补全", saved.categories[0].order === 0 && saved.categories[1].order === 1);
  ok("首写补 createdAt/updatedAt", saved.categories[0].createdAt > 0 && saved.categories[0].updatedAt > 0);
  ok("assignments 原样落盘", saved.assignments["one-minute-remotion"] === "cat-fixed-1");
  const back = await readSkillCategories({ rootDir: root });
  ok("返回 id 与落盘一致", back.categories.map((c) => c.id).join(",") === saved.categories.map((c) => c.id).join(","));
  ok("名称/说明/颜色原样落盘", back.categories[0].name === "视频制作" && back.categories[0].desc === "剪辑相关" && back.categories[0].color === "#8b5cf6");
  await rm(root, { recursive: true, force: true });
}

// ── 4. 重命名不改 assignment（id 引用语义）──────────────────────────────────
{
  const root = await freshRoot();
  const first = await saveSkillCategories({
    categories: [{ id: "cat-a", name: "旧名字" }],
    assignments: { "skill-x": "cat-a" },
  }, { rootDir: root });
  const renamed = await saveSkillCategories({
    categories: [{ ...first.categories[0], name: "新名字" }],
    assignments: first.assignments,
  }, { rootDir: root });
  ok("改名后 assignment 仍指向同一 id", renamed.assignments["skill-x"] === "cat-a");
  ok("改名生效", renamed.categories[0].name === "新名字");
  await rm(root, { recursive: true, force: true });
}

// ── 5. 删除分类 → assignment 清空；互斥改分配 ────────────────────────────────
{
  const root = await freshRoot();
  await saveSkillCategories({
    categories: [{ id: "cat-a", name: "甲" }, { id: "cat-b", name: "乙" }],
    assignments: { "skill-x": "cat-a" },
  }, { rootDir: root });
  // 删除 cat-a，并把 skill-x 改投 cat-b（互斥：只留一条）
  const next = await saveSkillCategories({
    categories: [{ id: "cat-b", name: "乙" }],
    assignments: { "skill-x": "cat-b" },
  }, { rootDir: root });
  ok("删除分类后无悬空 assignment", next.assignments["skill-x"] === "cat-b" && !("cat-a" in next.categories.map((c) => c.id)));
  // 不传 assignment 的 skill 视为未分类
  const dropped = await saveSkillCategories({ categories: [{ id: "cat-b", name: "乙" }], assignments: {} }, { rootDir: root });
  ok("清空 assignments 后为空", Object.keys(dropped.assignments).length === 0);
  await rm(root, { recursive: true, force: true });
}

// ── 6. 写侧幂等 ────────────────────────────────────────────────────────────
{
  const root = await freshRoot();
  const payload = {
    categories: [{ id: "cat-a", name: "幂等", order: 0, createdAt: 1700000000000, updatedAt: 1700000009999 }],
    assignments: { x: "cat-a" },
  };
  await saveSkillCategories(payload, { rootDir: root });
  const once = await readSkillCategories({ rootDir: root });
  await saveSkillCategories(payload, { rootDir: root });
  const twice = await readSkillCategories({ rootDir: root });
  ok("同 payload 重放：updatedAt 不变", twice.categories[0].updatedAt === once.categories[0].updatedAt);
  ok("同 payload 重放：assignment 不变", twice.assignments.x === once.assignments.x);
  ok("原子写无临时文件残留", await noLeftovers(root));
  await rm(root, { recursive: true, force: true });
}

// ── 7. 拒绝档 ──────────────────────────────────────────────────────────────
{
  const root = await freshRoot();
  const msgNotObj = await expectThrow("拒绝：入参不是对象", () => saveSkillCategories([], { rootDir: root }));
  ok("拒绝文案点名对象", msgNotObj.includes("对象"), msgNotObj);
  await expectThrow("拒绝：categories 不是数组", () => saveSkillCategories({ categories: {} }, { rootDir: root }));
  await expectThrow("拒绝：条目不是对象", () => saveSkillCategories({ categories: ["字符串"] }, { rootDir: root }));
  const msgNoName = await expectThrow("拒绝：分类名空", () => saveSkillCategories({ categories: [{ id: "cat-a", name: "  " }] }, { rootDir: root }));
  ok("拒绝文案点名名称", msgNoName.includes("名称"), msgNoName);
  await expectThrow("拒绝：id 重复", () => saveSkillCategories({ categories: [{ id: "cat-a", name: "A" }, { id: "cat-a", name: "B" }] }, { rootDir: root }));
  const msgDangling = await expectThrow("拒绝：assignment 指向未知分类", () =>
    saveSkillCategories({ categories: [{ id: "cat-a", name: "A" }], assignments: { x: "cat-missing" } }, { rootDir: root }));
  ok("拒绝文案点名未知 id", msgDangling.includes("不存在"), msgDangling);
  await expectThrow("拒绝：assignments 不是对象", () => saveSkillCategories({ categories: [], assignments: [1, 2] }, { rootDir: root }));
  ok("拒绝后无临时文件残留", await noLeftovers(root));
  await rm(root, { recursive: true, force: true });
}

// ── 8. 放行 + 截断 ─────────────────────────────────────────────────────────
{
  const root = await freshRoot();
  const longName = "名".repeat(CATEGORY_NAME_MAX + 10);
  const row = normalizeCategory({ id: "cat-a", name: longName });
  ok("超长名称截断到上限", row.name.length === CATEGORY_NAME_MAX);
  const tooMany = Array.from({ length: CATEGORIES_MAX + 5 }, (_, i) => ({ id: `cat-${i}`, name: `分类${i}` }));
  await expectThrow("拒绝：分类数超上限", () => saveSkillCategories({ categories: tooMany }, { rootDir: root }));
  const manyAssign = {};
  for (let i = 0; i < ASSIGNMENTS_MAX + 10; i++) manyAssign[`skill-${i}`] = "cat-a";
  const capped = await saveSkillCategories({ categories: [{ id: "cat-a", name: "A" }], assignments: manyAssign }, { rootDir: root });
  ok("assignments 截到上限", Object.keys(capped.assignments).length === ASSIGNMENTS_MAX);
  await rm(root, { recursive: true, force: true });
}

// ── 9. 内置分类改名 / 移除覆盖（all / uncat 锁定）──────────────────────────
{
  const overrides = normalizeBuiltinOverrides({
    dev: { name: "写代码" },
    design: { removed: true },
    all: { name: "不该生效", removed: true },
    uncat: { name: "也不该生效", removed: true },
    bogus: { name: "未知分类" },
  });
  ok("内置分类改名落盘", overrides.dev.name === "写代码");
  ok("内置分类移除标记落盘", overrides.design.removed === true);
  ok("all 锁定：改名/移除都被忽略", overrides.all === undefined);
  ok("uncat 锁定：改名/移除都被忽略", overrides.uncat === undefined);
  ok("未知 key 丢弃", overrides.bogus === undefined);
  ok("空覆盖不落盘", normalizeBuiltinOverrides({ dev: {} }).dev === undefined);
}
{
  const root = await freshRoot();
  const saved = await saveSkillCategories({
    categories: [{ id: "cat-a", name: "A" }],
    assignments: {},
    builtinOverrides: { dev: { name: "写代码" }, ops: { removed: true } },
  }, { rootDir: root });
  ok("保存带回 builtinOverrides", saved.builtinOverrides.dev.name === "写代码" && saved.builtinOverrides.ops.removed === true);
  const back = await readSkillCategories({ rootDir: root });
  ok("读回 builtinOverrides 不丢", back.builtinOverrides.dev.name === "写代码" && back.builtinOverrides.ops.removed === true);
  await expectThrow("拒绝：builtinOverrides 不是对象", () =>
    saveSkillCategories({ categories: [], builtinOverrides: [1, 2] }, { rootDir: root }));
  await rm(root, { recursive: true, force: true });
}

// ── 10. 内置分类可作为手动归属目标（除 all/uncat 与被移除的）────────────────
{
  const root = await freshRoot();
  const saved = await saveSkillCategories({
    categories: [{ id: "cat-a", name: "A" }],
    assignments: { "skill-x": "dev", "skill-y": "cat-a" },
    builtinOverrides: {},
  }, { rootDir: root });
  ok("内置 key 可作为 assignment 目标", saved.assignments["skill-x"] === "dev");
  ok("自定义 id 仍可作为 assignment 目标", saved.assignments["skill-y"] === "cat-a");
  const back = await readSkillCategories({ rootDir: root });
  ok("读回：内置 key assignment 不丢", back.assignments["skill-x"] === "dev");

  await expectThrow("拒绝：all/uncat 不是合法归属目标", () => saveSkillCategories({
    categories: [],
    assignments: { "skill-z": "uncat" },
  }, { rootDir: root }));
  // 读侧兜底：手改坏的文件里出现 all/uncat 归属时丢弃而不是带崩面板。
  await writeFile(skillCategoriesPath({ rootDir: root }), JSON.stringify({
    version: 1, categories: [], assignments: { "skill-z": "uncat" }, builtinOverrides: {},
  }));
  const dirty = await readSkillCategories({ rootDir: root });
  ok("读侧：all/uncat 悬空归属被丢弃", !("skill-z" in dirty.assignments));

  await expectThrow("拒绝：被移除的内置分类不能作为归属目标", () => saveSkillCategories({
    categories: [],
    assignments: { "skill-q": "ops" },
    builtinOverrides: { ops: { removed: true } },
  }, { rootDir: root }));
  await rm(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} 个用例失败` : "\n全部通过");
process.exit(failures ? 1 : 0);
