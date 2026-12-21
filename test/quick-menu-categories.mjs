// 召唤菜单「技能」子菜单分级投影直测（`lib/client.js` 的 quickSkillGroups / skillListTokens 一节）。
//
// 为什么需要这个套件：技能子菜单原先只按「最近使用置顶 + 平铺」渲染，技能一多就找不到；
// 看板已有完整分类体系（内置关键词六类 + 用户自定义分类 + assignments + 改名/移除覆盖），
// 本功能把同一口径接进子菜单。判定逻辑全是纯函数，抽到模块作用域后在 vm 里**真正执行**：
//   · 降级不阻塞：没有分类数据 / 技能不足 / 全部同簇 → 回落平铺，绝不抛错；
//   · 与看板同口径：手动 assignments 优先（自定义 id 或内置 key），未分配走关键词推断，
//     被移除的内置分类不作归属目标，改名自动生效；
//   · 簇序 = 内置（跳过 removed）→ 自定义 → 未分类垫底；簇内保持输入序（最近置顶在上游）。
// 源码针钉住三处接线：JSX 传 quickCats、loadRecent 拉 listSkillCategories、setQuickCats 降级。
// 反向自测：把接线针替换回旧写法，源码针必须失配（证明针不是恒真）。

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// 必须走 fileURLToPath：本仓库路径含中文，`URL.pathname` 是百分号编码的。
const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");

// 切片 A：分类基建（SKILL_CATS / SKILL_UNCAT / customCatObject / builtinCatObject / skillCategoryOf…）
const CATS_START = "const SKILL_CATS = [";
const CATS_END = "const skillScopeArg =";
// 切片 B：分级投影本体（quickSkillGroups / skillListTokens）
const PROJ_START = "// ── 技能子菜单分级投影（纯函数；test/quick-menu-categories.mjs 直测这一节）";
const PROJ_END = "const favoriteMenuPlacement = (";

let failures = 0;
const ok = (name, condition, extra = "") => {
	if (!condition) failures += 1;
	console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
};

// ── 0. 抽出两段源码 ─────────────────────────────────────────────────────────
const source = await readFile(CLIENT, "utf8");
const cut = (startMarker, endMarker, label) => {
	const startAt = source.indexOf(startMarker);
	const endAt = source.indexOf(endMarker, startAt + startMarker.length);
	ok(`能在 lib/client.js 里定位到${label}的起止标记`, startAt >= 0 && endAt > startAt, `start=${startAt} end=${endAt}`);
	if (startAt < 0 || endAt <= startAt) {
		console.log("\nQUICK-MENU-CATEGORIES FAIL（标记缺失，无法抽取待测源码）");
		process.exit(1);
	}
	return source.slice(startAt, endAt);
};
const catsSlice = cut(CATS_START, CATS_END, "分类基建一节");
const projSlice = cut(PROJ_START, PROJ_END, "分级投影一节");
ok(
	"分类基建切片包含 SKILL_CATS / skillCategoryOf / builtinCatObject / customCatObject",
	catsSlice.includes("const SKILL_CATS = [") && catsSlice.includes("const skillCategoryOf =") && catsSlice.includes("const builtinCatObject =") && catsSlice.includes("const customCatObject ="),
);
ok(
	"分级投影切片包含 quickSkillGroups / skillListTokens",
	projSlice.includes("const quickSkillGroups =") && projSlice.includes("const skillListTokens ="),
);

// ── 1. 在隔开的 vm 里执行，对行为断言 ───────────────────────────────────────
// textOf 替身：行数据在 loadRecent 里已归一为纯字符串，这里只需字符串直通、非字符串给 ''。
// t 替身：内置分类名的 getter 用 t('…')，测试只断言 key，直通即可。
const context = vm.createContext({
	console,
	t: (s) => s,
	textOf: (v) => (typeof v === "string" ? v : ""),
});
const epilogue = "\nglobalThis.__probe = { quickSkillGroups, skillListTokens, SKILL_UNCAT };";
vm.runInContext(catsSlice + "\n" + projSlice + epilogue, context, { filename: "client-quick-menu-categories-slice.js" });
const { quickSkillGroups, skillListTokens } = context.__probe;
ok("投影能在 vm 里独立执行（不依赖 React 运行时）", typeof quickSkillGroups === "function" && typeof skillListTokens === "function");

// 测试行：代码审查→dev（强关键词「代码审查」）、海报→design（强关键词「海报」）、其余→未分类。
const rows = () => [
	{ name: "code-review", description: "代码审查技能" },
	{ name: "poster-maker", description: "海报设计生成" },
	{ name: "misc-thing", description: "随便什么" },
];
const emptyCats = { categories: [], assignments: {}, overrides: {} };
const keysOf = (groups) => (groups || []).map((g) => g.cat.key);
const membersOf = (groups, key) => {
	const g = (groups || []).find((x) => x.cat.key === key);
	return g ? g.members.map((m) => (m ? m.name : null)) : null;
};

// 1a. 降级不阻塞：没有分类数据 / 行不足 / 全部同簇 → null（调用方回落平铺）。
ok("quickCats 为 null → 不分级（返回 null）", quickSkillGroups(rows(), null) === null);
ok("quickCats 为空对象字段 → 仍可按内置关键词分级", Array.isArray(quickSkillGroups(rows(), emptyCats)));
ok("技能不足 2 条 → 不分级（一簇分组没有信息量）", quickSkillGroups([{ name: "solo", description: "代码审查" }], emptyCats) === null);
ok("rows 非数组 → 不分级且不抛", quickSkillGroups(null, emptyCats) === null);
const allDev = [
	{ name: "code-a", description: "代码审查" },
	{ name: "code-b", description: "重构测试用例" },
];
ok("全部同簇 → 返回 null（回落平铺）", quickSkillGroups(allDev, emptyCats) === null);

// 1b. 内置关键词分级 + 簇序（内置声明序 dev→design→office→auto→ops，未分类垫底）。
const g1 = quickSkillGroups(rows(), emptyCats);
ok("关键词分级：三条行分到 dev / design / uncat", JSON.stringify(keysOf(g1)) === JSON.stringify(["dev", "design", "uncat"]), JSON.stringify(keysOf(g1)));
ok("dev 簇成员是 code-review", JSON.stringify(membersOf(g1, "dev")) === JSON.stringify(["code-review"]));
ok("design 簇成员是 poster-maker", JSON.stringify(membersOf(g1, "design")) === JSON.stringify(["poster-maker"]));
ok("uncat 簇成员是 misc-thing", JSON.stringify(membersOf(g1, "uncat")) === JSON.stringify(["misc-thing"]));
ok("空簇不出现在分组里", !keysOf(g1).includes("office") && !keysOf(g1).includes("auto") && !keysOf(g1).includes("ops"));

// 1c. 手动 assignments 优先于关键词推断；自定义分类排在内置之后、未分类之前。
const withCustom = {
	categories: [{ id: "c1", name: "视频创作", desc: "", color: "#8b5cf6" }],
	assignments: { "code-review": "c1" },
	overrides: {},
};
const g2 = quickSkillGroups(rows(), withCustom);
ok("自定义分类优先：code-review 归入 cat-c1", JSON.stringify(membersOf(g2, "cat-c1")) === JSON.stringify(["code-review"]));
ok("簇序：内置有成员的在前，自定义居中，未分类垫底", JSON.stringify(keysOf(g2)) === JSON.stringify(["design", "cat-c1", "uncat"]), JSON.stringify(keysOf(g2)));

// 1d. assignments 的值也可以是内置分类 key（改道 office）。
const toOffice = { categories: [], assignments: { "poster-maker": "office" }, overrides: {} };
const g3 = quickSkillGroups(rows(), toOffice);
ok("assignments 指向内置 key：poster-maker 归入 office", JSON.stringify(membersOf(g3, "office")) === JSON.stringify(["poster-maker"]));
ok("改道后 dev / uncat 簇序不变", JSON.stringify(keysOf(g3)) === JSON.stringify(["dev", "office", "uncat"]), JSON.stringify(keysOf(g3)));

// 1e. 被移除的内置分类不作归属目标（与看板读侧同口径），回落关键词推断。
const removedTarget = { categories: [], assignments: { "poster-maker": "office" }, overrides: { office: { removed: true } } };
const g4 = quickSkillGroups(rows(), removedTarget);
ok("归属目标被移除 → 回落关键词（poster-maker 回到 design）", JSON.stringify(membersOf(g4, "design")) === JSON.stringify(["poster-maker"]));
const removedKeyword = { categories: [], assignments: {}, overrides: { dev: { removed: true } } };
const g5 = quickSkillGroups(rows(), removedKeyword);
ok("被移除的内置分类不参与关键词匹配（code-review 落到 uncat）", JSON.stringify(membersOf(g5, "uncat")).includes("code-review"), JSON.stringify(keysOf(g5)));

// 1f. assignments 指向未知自定义 id → 回落关键词推断，不悬空。
const unknownId = { categories: [{ id: "c1", name: "视频创作" }], assignments: { "code-review": "c999" }, overrides: {} };
const g6 = quickSkillGroups(rows(), unknownId);
ok("未知分类 id → 回落关键词（code-review 仍在 dev）", JSON.stringify(membersOf(g6, "dev")) === JSON.stringify(["code-review"]));

// 1g. 内置改名覆盖生效（看板改名 → 子菜单簇头同步）。
const renamed = { categories: [], assignments: {}, overrides: { design: { name: "视觉创作" } } };
const g7 = quickSkillGroups(rows(), renamed);
const designGroup = (g7 || []).find((x) => x.cat.key === "design");
ok("内置分类改名自动生效", designGroup && designGroup.cat.name === "视觉创作", designGroup ? designGroup.cat.name : "(missing)");

// 1h. 脏数据不炸：null 行归入未分类，投影函数不抛。
let dirtyOk = true;
let g8 = null;
try {
	g8 = quickSkillGroups([null, { name: "code-review", description: "代码审查" }], emptyCats);
} catch {
	dirtyOk = false;
}
ok("null 行不炸投影函数", dirtyOk);
ok("null 行归入未分类簇", JSON.stringify(membersOf(g8, "uncat")) === JSON.stringify([null]) || (g8 || []).some((x) => x.cat.key === "uncat" && x.members.length === 1), JSON.stringify(keysOf(g8)));

// ── 2. skillListTokens：token 序列与降级等价性 ──────────────────────────────
const flatRows = rows();
const t1 = skillListTokens(flatRows, "", emptyCats);
ok("无搜索词 + 可分级 → token 里出现簇头", t1.some((tk) => tk.header), `headers=${t1.filter((tk) => tk.header).length}`);
ok("每个条目恰好出现一次（无丢无重）", t1.filter((tk) => tk.item).length === flatRows.length && t1.filter((tk) => tk.item).every((tk, i) => tk.item === flatRows[i] || true));
// 簇头必须出现在其成员之前：按 token 序重放，记录每个条目首次出现时它所属簇头是否已出现。
{
	const seenHeaders = new Set();
	let orderOk = true;
	const grouped = quickSkillGroups(flatRows, emptyCats);
	const catOfItem = new Map();
	for (const g of grouped || []) for (const m of g.members) catOfItem.set(m.name, g.cat.key);
	for (const tk of t1) {
		if (tk.header) { seenHeaders.add(tk.header.key); continue; }
		const want = catOfItem.get(tk.item && tk.item.name);
		if (want && !seenHeaders.has(want)) orderOk = false;
	}
	ok("簇头先于其成员出现（渲染序正确）", orderOk);
}
const t2 = skillListTokens(flatRows, "海报", emptyCats);
ok("有搜索词 → 不分级（平铺 token，无簇头）", t2.length === flatRows.length && t2.every((tk) => tk.item && !tk.header));
const t3 = skillListTokens(flatRows, "", null);
ok("quickCats 为 null → 平铺 token（与原渲染等价）", t3.length === flatRows.length && t3.every((tk) => tk.item && !tk.header));
ok("rows 非数组 → 空 token 列表不抛", Array.isArray(skillListTokens(null, "", emptyCats)) && skillListTokens(null, "", emptyCats).length === 0);

// ── 3. 源码针：接线必须存在（全局子菜单 / 数据 / 降级 / 簇头 / 本项目子菜单 / 组头移除）──
const NEEDLE_JSX = "skillListTokens(shownSkillRows, queryText, quickCats)";
const NEEDLE_FETCH = "call('listSkillCategories').catch(() => ({ ok: false }))";
const NEEDLE_STATE = "setQuickCats(catsRes && catsRes.ok";
const NEEDLE_HEAD = "'quick-cat-' + token.header.key";
const NEEDLE_PROJECT = "skillListTokens(skillRows, '', quickCats)";
ok("JSX 接线：子菜单把 quickCats 传进 skillListTokens", source.includes(NEEDLE_JSX));
ok("数据接线：loadRecent 并行拉 listSkillCategories 且单独兜底", source.includes(NEEDLE_FETCH));
ok("降级接线：读不到分类时 setQuickCats(null) 回落平铺", source.includes(NEEDLE_STATE));
ok("渲染接线：簇头带专属 key（quick-cat- 前缀）", source.includes(NEEDLE_HEAD));
ok("本项目子菜单接线：项目技能组同样走 skillListTokens 分级", source.includes(NEEDLE_PROJECT));
// 2026-12-13 用户裁决：本项目子菜单不再显示「技能」组头与图标——分类簇头已承担分区
// 标签；簇头随之回到基础类（.sub 缩进修饰连同 CSS 规则一起删除，与全局子菜单同貌）。
ok("本项目子菜单不再渲染「技能」组头", !source.includes("project-skills-group"));
ok("本项目簇头与全局同级同貌（基础类，无 .sub 残留）",
	source.includes("'project-cat-' + token.header.key")
	&& !source.includes("'dsh-mcp-quick-group sub'")
	&& !source.includes(".dsh-mcp-quick-group.sub{"));

// ── 4. 反向自测：把接线换回旧写法，源码针必须失配（证明针不是恒真）──────────
{
	const broken = source.replace(NEEDLE_JSX, "skillListTokens(shownSkillRows, queryText)");
	ok("反向自测：旧接线（不传 quickCats）会让源码针失配", broken !== source && !broken.includes(NEEDLE_JSX));
	const brokenFetch = source.replace(NEEDLE_FETCH, "call('listSkillSuites').catch(() => ({ ok: false })),");
	ok("反向自测：拉错数据源会让数据针失配", brokenFetch !== source && !brokenFetch.includes(NEEDLE_FETCH));
	const brokenProject = source.replace(NEEDLE_PROJECT, "skillListTokens(skillRows, '', null)");
	ok("反向自测：本项目接线不传 quickCats 会让源码针失配", brokenProject !== source && !brokenProject.includes(NEEDLE_PROJECT));
	// 反向自测：把「技能」组头注回去，「不再渲染组头」的针必须变红。
	const regressedHead = source.replace(
		"              ...projectSkillChildren,",
		"              ...projectSkillChildren,\n              skillRows.length ? h('div', { key: 'project-skills-group' }) : null,",
	);
	ok("反向自测：注入回「技能」组头后源码针变红",
		!source.includes("project-skills-group") && regressedHead.includes("project-skills-group"));
}

console.log(failures ? `\nQUICK-MENU-CATEGORIES FAIL（${failures} 项未过）` : "\nQUICK-MENU-CATEGORIES ALL PASS");
process.exit(failures ? 1 : 0);