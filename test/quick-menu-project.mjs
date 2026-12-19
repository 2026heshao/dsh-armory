// 召唤菜单「本项目」数据投影直测（lib/client.js 的 projectQuick* 一节）。
//
// 为什么需要这个套件：第四行是否出现「项目里配了、菜单里点不到」的回归，取决于三个
// 收窄规则同时成立——技能只留项目来源、MCP 只去禁用与无名行（exclude 不管项目条目）、
// 计数只算技能+MCP。
// 这些判定原先会内联在 JSX 里，node 测不到；抽成模块作用域纯函数后在这里真跑，
// 并用反向注入证明断言不是恒真。

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// 必须走 fileURLToPath：本仓库路径含中文，`URL.pathname` 是百分号编码的。
const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");

const START_MARKER = "const PROJECT_SKILL_SOURCES = new Set(";
const END_MARKER = "// 看板顶层分类：MCP";
// 项目投影会把清单文本先过 textOf 归一（issue #11）。textOf 定义在文件前部的
// 显示文本归一区块，这里单独抽出同一份真代码一起跑，避免在 vm 里塞替身。
const TEXT_START_MARKER = "const TEXT_KEYS_ZH";
const TEXT_END_MARKER = "const applyI18nLocale";

let failures = 0;
const ok = (name, condition, extra = "") => {
	if (!condition) failures += 1;
	console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
};

const source = await readFile(CLIENT, "utf8");
const startAt = source.indexOf(START_MARKER);
const endAt = source.indexOf(END_MARKER, startAt + START_MARKER.length);
ok("能定位项目子菜单投影一节的起止标记", startAt >= 0 && endAt > startAt, `start=${startAt} end=${endAt}`);
const textStartAt = source.indexOf(TEXT_START_MARKER);
const textEndAt = source.indexOf(TEXT_END_MARKER, textStartAt + TEXT_START_MARKER.length);
ok("能定位显示文本归一一节（textOf）", textStartAt >= 0 && textEndAt > textStartAt, `start=${textStartAt} end=${textEndAt}`);
if (startAt < 0 || endAt <= startAt || textStartAt < 0 || textEndAt <= textStartAt) {
	console.log("\nQUICK-MENU-PROJECT FAIL（标记缺失，无法抽取待测源码）");
	process.exit(1);
}
const slice = source.slice(startAt, endAt);
const textSlice = source.slice(textStartAt, textEndAt);

const run = (text) => {
	const context = vm.createContext({ console, usesEnglish: () => false });
	vm.runInContext(
		`${textSlice}\n${text}\nglobalThis.__probe = { projectQuickSkills, projectQuickMcp, projectQuickCount, isProjectSkillRow };`,
		context,
		{ filename: "client-project-quick-slice.js" },
	);
	return context.__probe;
};
const probe = run(slice);
ok("投影函数能在 vm 里独立执行", typeof probe.projectQuickSkills === "function"
	&& typeof probe.projectQuickMcp === "function"
	&& typeof probe.projectQuickCount === "function");

// ── 1. 技能：只留宿主的两个项目来源 ─────────────────────────────────────────
const skillRows = [
	{ name: "project-a", description: "项目技能 A", source: "project-dsh" },
	{ name: "project-b", description: "", source: "project-agents", whenToUse: "项目技能 B" },
	{ name: "user-a", description: "用户级", source: "user-dsh" },
	{ name: "bundled-a", description: "随包", source: "bundled" },
	{ name: "", description: "无名条目", source: "project-dsh" },
];
const skills = probe.projectQuickSkills(skillRows);
ok("项目技能只留 project-dsh / project-agents", skills.length === 2 && skills.every((row) => row.name.startsWith("project-")), JSON.stringify(skills.map((row) => row.name)));
ok("项目技能保留描述与 whenToUse 回落", skills[0].description === "项目技能 A" && skills[1].description === "项目技能 B");
ok("空名字条目不进菜单", skills.every((row) => row.name.length > 0));

// ── 2. MCP：只去禁用与无名行（exclude 不参与，见下）────────────────────────
const view = {
	exclude: ["blocked"],
	servers: [
		{ serverName: "ok-stdio", transport: "stdio", enabled: true, status: "connected" },
		{ serverName: "ok-http", transport: "http", enabled: true, status: "loading" },
		// 与「被屏蔽的全局条目」同名的**项目自有**条目：宿主只 deny 全局那份，这条照常
		// 挂载可用，所以菜单里必须有它。旧实现拿 exclude 筛项目条目，把它藏了。
		{ serverName: "blocked", transport: "stdio", enabled: true, status: "connected" },
		{ serverName: "off", transport: "stdio", enabled: false, status: "disabled" },
		{ serverName: "", transport: "stdio", enabled: true, status: "connected" },
	],
};
const mcp = probe.projectQuickMcp(view);
ok("项目 MCP 只去禁用与无名行", mcp.length === 3 && mcp.map((row) => row.name).join(",") === "ok-stdio,ok-http,blocked", JSON.stringify(mcp));
ok("项目 MCP 保留传输类型", mcp[0].transport === "stdio" && mcp[1].transport === "http");
ok("残缺 view 不抛异常", probe.projectQuickMcp(null).length === 0 && probe.projectQuickMcp({}).length === 0);

// ── 3. 计数 = 技能 + MCP，专家不参与 ───────────────────────────────────────
ok("计数为技能 + MCP", probe.projectQuickCount({ skills, mcp }) === 5);
ok("空项目计数为 0", probe.projectQuickCount({ skills: [], mcp: [] }) === 0);
ok("缺字段计数为 0", probe.projectQuickCount({}) === 0);
ok("专家字段不影响计数", probe.projectQuickCount({ skills, mcp, expert: [{ name: "x" }] }) === 5);

// ── 4. 反向自测：把收窄规则改坏，同一断言必须变红 ─────────────────────────
const looseSkills = run(slice.replace(".filter(isProjectSkillRow)", ".filter(() => true)"));
ok(
	"反向自测：技能收窄被移除 → 用户级技能会混进来（证明断言非恒真）",
	looseSkills.projectQuickSkills(skillRows).length === 4,
);
const looseMcp = run(slice.replace("server.enabled !== false && server.status !== 'disabled'", "true"));
ok(
	"反向自测：禁用判定被移除 → off 会混进来（证明断言非恒真）",
	looseMcp.projectQuickMcp(view).length === 4,
);
// 反向自测：把「用 exclude 筛项目条目」的旧语义注回去，同名可用条目必须被藏掉——
// 这正是本次修掉的那条（现实现判 3 条，旧语义判 2 条）。
const excludeAgain = run(slice
	.replace(
		"const servers = Array.isArray(view?.servers) ? view.servers : [];",
		"const excluded = new Set(Array.isArray(view?.exclude) ? view.exclude : []);\n\tconst servers = Array.isArray(view?.servers) ? view.servers : [];",
	)
	.replace(
		"server.enabled !== false && server.status !== 'disabled')",
		"server.enabled !== false && server.status !== 'disabled' && !excluded.has(server.serverName))",
	));
ok(
	"反向自测：exclude 注回项目条目筛选后同名可用条目被藏掉（旧缺陷复现）",
	excludeAgain.projectQuickMcp(view).length === 2 && mcp.length === 3,
	JSON.stringify(excludeAgain.projectQuickMcp(view)),
);

// ── 5. 接线源码断言：第四行、数据源、无管理入口、分组与分割线 ───────────────
const quickKinds = source.slice(source.indexOf("const QUICK_MENU_KINDS = ["), source.indexOf("// 子菜单列表每屏固定 6 行"));
ok("一级菜单有四项且含 project", (quickKinds.match(/\{ key: '/g) || []).length === 4 && quickKinds.includes("{ key: 'project'"));
ok("第四行文案是「本项目」", quickKinds.includes("t('本项目')"));
const menuSource = source.slice(source.indexOf("const SummonQuickMenu = ("), source.indexOf("// ── 会话头「当前生效专家」徽章"));
ok("菜单通过 wbSessionWorkspace 取项目根", menuSource.includes("call('wbSessionWorkspace', { sessionId })"));
ok("项目技能走 listSkills({ cwd })", menuSource.includes("call('listSkills', { cwd })"));
ok("项目 MCP 走 getWorkspaceView({ wsPath: cwd })", menuSource.includes("call('getWorkspaceView', { wsPath: cwd })"));
// 2026-12-13 用户裁决：本项目子菜单不再显示「技能」组头与图标——分类簇头已承担分区
// 标签。MCP 段没有分类体系，组头照旧保留。
ok("项目子菜单渲染 MCP 组头，技能组头已由分类簇头取代",
  !menuSource.includes("key: 'project-skills-group'")
  && menuSource.includes("key: 'project-mcp-group'")
  && menuSource.includes("key: 'project-cat-' + token.header.key"));
ok("两段都有内容才画分割线", menuSource.includes("skillRows.length && mcpRows.length ? h('div', { key: 'project-sep'"));
ok("项目分支不渲染管理入口", menuSource.includes("isProject ? null : h('button', {"));
ok("套件管理入口在套件三级面板内（列表下方、分隔线之后）", menuSource.includes("ref: suitePanelRef")
  && /dsh-mcp-quick-sep[\s\S]{0,800}?t\('管理套件…'\)/.test(menuSource));
ok("项目空态有独立文案入口", menuSource.includes("isProject ? projectEmptyNote() : t('暂无可选项')"));

// ── 6. 真实渲染冒烟：挂载阶段不得抛错（TDZ / 依赖数组）──────────────────────
// 2026-10-31 真机事故：sessionId 原本声明在专家段，本项目段的 useEffect 依赖数组
// 先引用了它 → 渲染时落进 TDZ，整个 slot 不渲染（输入框旁的引用按钮直接消失）。
// 静态断言先钉住声明顺序，再在 vm 里真跑一次组件挂载（关闭态），两层都能抓住回归。
const compStart = source.indexOf("const SummonQuickMenu = (");
const compEnd = source.indexOf("// ── 会话头「当前生效专家」徽章", compStart);
const componentSource = compStart >= 0 && compEnd > compStart ? source.slice(compStart, compEnd) : "";
const sessionDeclAt = componentSource.indexOf("const sessionId = typeof sessionIdProp");
const firstDepAt = componentSource.indexOf("[sessionId]");
ok(
	"sessionId 声明在依赖数组首次引用之前（TDZ 防护）",
	componentSource.length > 0 && sessionDeclAt >= 0 && firstDepAt > sessionDeclAt,
	`decl=${sessionDeclAt} firstUse=${firstDepAt}`,
);

const renderable = source.replace(
	"exports.apply = apply;",
	"exports.__SummonQuickMenu = SummonQuickMenu;\nexports.apply = apply;",
);
let factory = null;
class FakeComponent { constructor(props) { this.props = props; } setState() {} render() { return null; } }
let hookStates = [];
let hookIndex = 0;
const reactMock = {
	createElement(type, props, ...children) { return { type, props, children }; },
	Fragment: {}, Component: FakeComponent, PureComponent: FakeComponent,
	useState(init) {
		const index = hookIndex++;
		if (!(index in hookStates)) hookStates[index] = typeof init === "function" ? init() : init;
		return [hookStates[index], (next) => { hookStates[index] = typeof next === "function" ? next(hookStates[index]) : next; }];
	},
	useEffect() {}, useLayoutEffect() {},
	useCallback(fn) { return fn; }, useMemo(fn) { return fn(); },
	useRef(value) { const index = hookIndex++; if (!(index in hookStates)) hookStates[index] = { current: value }; return hookStates[index]; },
	useSyncExternalStore() { return null; },
	createContext() { return {}; }, useContext() { return null; },
	memo(fn) { return fn; }, forwardRef(fn) { return fn; },
};
const renderSandbox = {
	console,
	window: {
		__ModuleLoader__: { load(entry) { factory = entry.factory; } },
		addEventListener() {}, removeEventListener() {}, innerWidth: 1200, innerHeight: 800,
	},
	document: {
		querySelector() { return null; },
		createElement() { return { dataset: {}, style: {}, remove() {} }; },
		head: { appendChild() {} },
		addEventListener() {}, removeEventListener() {},
		documentElement: { clientWidth: 1200, clientHeight: 800 }, body: {},
	},
	localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
	navigator: { language: "zh-CN", clipboard: { writeText() { return Promise.resolve(); } } },
	performance: { now() { return 0; } },
	setTimeout, clearTimeout, setInterval, clearInterval,
	requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
	URL, URLSearchParams,
	fetch() { return Promise.reject(new Error("no network")); },
	location: { href: "dsh-app://x" },
};
renderSandbox.globalThis = renderSandbox;
renderSandbox.self = renderSandbox;
let renderTree = null;
let renderError = null;
try {
	const context = vm.createContext(renderSandbox);
	vm.runInContext(renderable, context, { filename: "client-render-smoke.js" });
	const exported = factory((name) => {
		if (name === "react") return reactMock;
		throw new Error(`unexpected require: ${name}`);
	});
	hookStates = [];
	hookIndex = 0;
	renderTree = exported.__SummonQuickMenu({ call: () => Promise.resolve({ ok: false }), inputActions: {}, sessionId: "s-test" });
} catch (error) {
	renderError = error;
}
ok(
	"关闭态真实渲染不抛错，且根节点是 .dsh-mcp-quick",
	renderError === null && renderTree && renderTree.props && renderTree.props.className === "dsh-mcp-quick",
	renderError ? String(renderError?.stack || renderError).split("\n")[0] : "",
);


// ── 9. getWorkspaceView 的 error 是告警通道，不能当失败文案 ────────────────
// 后端 `getWorkspaceView` 在 ok:true 时也可能带非空 `error`（工作区配置文件读取告警，
// 见 lib/index.js 的 `error: config.error || ""`）。旧接线在成功分支照样回填 mcpError，
// 而菜单头部只要 mcpError 非空就显示「项目 MCP 读取失败」——同一帧里 mcp 清单其实已经
// 投影成功。用户看到的是「读取失败」，实际数据在手上：把没发生过的失败说给用户。
{
	const at = source.indexOf("mcpError: viewOk ?");
	const line = at >= 0 ? source.slice(at, source.indexOf("\n", at)) : "";
	ok("成功分支不再回填 mcpError", at >= 0 && /^mcpError: viewOk \? '' : String\(viewRes\?\.error \|\| 'load failed'\)/.test(line), line);
	ok("失败分支仍然报 load failed（不是把错误吞掉）", /: String\(viewRes\?\.error \|\| 'load failed'\)/.test(line), line);
	// 反向自测：把旧的成功分支回填注回来，第一条断言必须变红。
	const legacy = line.replace("viewOk ? '' :", "viewOk ? String(viewRes?.error || '') :");
	ok("反向自测：旧接线注回会被本段抓住", legacy !== line && !/^mcpError: viewOk \? '' :/.test(legacy));
}

console.log(failures ? `\nQUICK-MENU-PROJECT FAIL（${failures} 条）` : "\nQUICK-MENU-PROJECT PASS");
process.exit(failures ? 1 : 0);
