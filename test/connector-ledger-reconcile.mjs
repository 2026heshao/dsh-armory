// issue #34 回归：移除 MCP 后市场卡片仍显示「已安装」。
//
// 用户报的链路：装连接器 → 账本登记「已安装」→ 到 MCP 面板删掉 server → 市场卡片还亮绿灯。
// 根因是账本只增不减，而徽标只看账本。修复分两处，本套件各钉一条：
//  A. 写入侧：removeServer / removeWorkspaceServer 成功后回清账本（按作用域严格匹配，
//     不误删另一个工作区同名连接器的登记）；
//  B. 读取侧：账本有、目录给了 serverNames、本机一条都没有 → 黄标「已安装 · 本机配置已移除」；
//     serverNames 缺失（旧快照 / 别的 profile 装的）→ 维持「已安装」，不误报；
//  C. 筛选：配置已被移除的条目不再算「只看已安装」，避免幽灵条目占着筛选结果。
//
// 隔离纪律：只读 lib/ 源码 + 纯函数执行，零网络、零写盘、不碰真实 ~/.dsh。
import { readFile } from "node:fs/promises";

const libDir = new URL("../lib/", import.meta.url);
const clientSource = await readFile(new URL("client.js", libDir), "utf8");
const indexSource = await readFile(new URL("index.js", libDir), "utf8");

let failures = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failures += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

/** 按起止标记取源码切片；标记缺失直接失败，防止悄悄测了个空。 */
function sliceBetween(source, startNeedle, endNeedle, label) {
  const start = source.indexOf(startNeedle);
  ok(`切片锚点：${label}（起）`, start >= 0);
  if (start < 0) return "";
  const end = source.indexOf(endNeedle, start + startNeedle.length);
  ok(`切片锚点：${label}（止）`, end > start);
  if (end <= start) return "";
  return source.slice(start, end);
}

// ══ A. 写入侧：移除成功后回清账本 ═══════════════════════════════════════
{
  const slice = sliceBetween(
    indexSource,
    'async function forgetConnectorLedger(ctx, serverName, wsPath = "") {',
    "\n// 全局 MCP 列表核心",
    "forgetConnectorLedger",
  );
  let forget = null;
  try {
    forget = new Function(
      "readInstallState", "forgetInstallState",
      `${slice}\n return forgetConnectorLedger;`,
    )(
      async () => ({
        items: [
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "" },
          { kind: "connector", key: "ima", name: "ima", installPath: "" },
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "/w/a" },
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "/w/b" },
          { kind: "skill", key: "qqmail", name: "qqmail", installPath: "" },
        ],
      }),
      async () => {},
    );
  } catch (error) {
    ok("forgetConnectorLedger 可编译", false, String(error?.message || error));
  }

  if (forget) {
    const seen = [];
    const record = async (key) => { seen.push(key); };
    const run = async (name, wsPath) => {
      seen.length = 0;
      const read = async () => ({
        items: [
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "" },
          { kind: "connector", key: "ima", name: "ima", installPath: "" },
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "/w/a" },
          { kind: "connector", key: "qqmail", name: "qqmail", installPath: "/w/b" },
          { kind: "skill", key: "qqmail", name: "qqmail", installPath: "" },
        ],
      });
      const fn = new Function(
        "readInstallState", "forgetInstallState",
        `${slice}\n return forgetConnectorLedger;`,
      )(read, record);
      const removed = await fn({ logger: { warn() {} } }, name, wsPath);
      return { removed, seen: [...seen] };
    };

    const profile = await run("qqmail", "");
    ok("profile 移除：清掉本 profile 的连接器记录", profile.seen.length === 1);
    ok("profile 移除：不动另一个工作区里的同名连接器", !profile.seen.includes("/w/a"));
    ok("profile 移除：不删技能记录（kind 不匹配）", profile.removed === 1);

    const workspace = await run("qqmail", "/w/a");
    ok("项目移除：只清同一工作区的记录", workspace.removed === 1 && workspace.seen.length === 1);

    const missing = await run("not-there", "");
    ok("没有对应记录：不写盘（return 0）", missing.removed === 0 && missing.seen.length === 0);

    const broken = new Function(
      "readInstallState", "forgetInstallState",
      `${slice}\n return forgetConnectorLedger;`,
    )(async () => { throw new Error("EACCES"); }, async () => {});
    const warned = [];
    const result = await broken({ logger: { warn: (line) => warned.push(line) } }, "qqmail", "");
    ok("账本读失败：不冒泡、不影响移除结果", result === 0);
    ok("账本读失败：留下 warn 日志（不静默）", warned.length === 1 && warned[0].includes("清理安装账本失败"));
  }

  const iRemove = indexSource.indexOf("async removeServer(name) {");
  const iWritePatch = indexSource.indexOf("await writePatch(state, updateManagedMcpPatch(state.content, [], { removeNames: [value] }));", iRemove);
  const iForget = indexSource.indexOf("await forgetConnectorLedger(this.ctx, value);", iRemove);
  ok("接线：removeServer 写盘后才清账本", iRemove >= 0 && iWritePatch > iRemove && iForget > iWritePatch);

  const iWs = indexSource.indexOf("async removeWorkspaceServer(payload) {");
  const iWsWrite = indexSource.indexOf("await writeWorkspaceConfigFile(wsPath, servers, config.exclude);", iWs);
  const iWsForget = indexSource.indexOf("await forgetConnectorLedger(this.ctx, name, wsPath);", iWs);
  ok("接线：removeWorkspaceServer 写盘后才清账本（带 wsPath）", iWs >= 0 && iWsWrite > iWs && iWsForget > iWsWrite);
}

// ══ B. 读取侧：配置已移除 → 黄标；serverNames 缺失 → 维持已安装 ═════════
{
  const slice = sliceBetween(
    clientSource,
    "  const connectorConfigGone = (item) => {",
    "  const installedConnectorKeys = installedKeySet('connector');",
    "connectorConfigGone",
  );
  let predicate = null;
  try {
    predicate = new Function("liveServerNames", "mcpRowsLoaded", `${slice}\n return connectorConfigGone;`);
  } catch (error) {
    ok("connectorConfigGone 可编译", false, String(error?.message || error));
  }
  if (predicate) {
    const live = new Set(["ima"]);
    const gone = predicate(live, true);
    ok("判定：serverNames 全部不在本机 → true", gone({ serverNames: ["qqmail"] }) === true);
    ok("判定：有一条在本机 → false", gone({ serverNames: ["qqmail", "ima"] }) === false);
    ok("判定：serverNames 缺失 → false（不误判）", gone({ id: "qqmail" }) === false);
    ok("判定：serverNames 空数组 → false", gone({ serverNames: [] }) === false);
    ok("判定：坏数据（非数组）→ false", gone({ serverNames: "ima" }) === false);
    // 首屏保护：list() 还没回包时不能判定（否则已装连接器会先闪一下「本机配置已移除」）。
    ok("判定：MCP 列表未加载完 → false（防首屏闪烁）", predicate(live, false)({ serverNames: ["qqmail"] }) === false);
  }

  ok("徽标：账本命中后先判配置是否已移除（不能继续亮绿灯）",
    clientSource.includes("if (connectorConfigGone(item)) return h(Badge, { cls: 's-warn'"));
  ok("文案：新增中文徽标已入字典", clientSource.includes('"已安装 · 本机配置已移除": "Installed · removed from local config"'));
}

// ══ C. 筛选：幽灵条目不进「只看已安装」 ═════════════════════════════════
{
  ok("筛选：只看已安装同时排除配置已移除的条目",
    clientSource.includes("connectorOnlyInstalled && (!installedConnectorKeys.has(String(item.id || '')) || connectorConfigGone(item))"));
  ok("单一来源：liveServerNames 由 mcpServerRows 派生一次",
    (clientSource.match(/const liveServerNames = useMemo\(/g) || []).length === 1);
}

console.log(failures ? `\nCONNECTOR-LEDGER FAIL（${failures} 项）` : "\nCONNECTOR-LEDGER PASS");
process.exit(failures ? 1 : 0);
