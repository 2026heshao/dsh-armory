// issue #33 回归：DSH 0.2.3-alpha.3 移除了 `ctx.tools.schemas()`，只留 `getAll(scope?)`。
// issue #40 回归：新宿主 `getAll(scope)` 的 scope 仍是 ScopeKey，传 `scoped.ctx` 会回落
// 到 unscoped 根、把项目 MCP 读成 0 工具（v2.5.16 引入，v2.5.21 修）。
//
// 用户报的是「MCP 面板整体空白」：`toolInventory()` 里的 `ctx.tools.schemas()` 抛
// TypeError，`listMcpServers()` 在组装 servers 之前就 reject，于是 list / status / tools
// 三个 RPC 一起挂、前端渲染成「还没有 MCP 服务器」。
//
// 本套件钉四件事：
//  A. 双宿主读取：只有 schemas（旧）/ 只有 getAll（新）/ 都没有（未来再改）；
//  B. 作用域语义：两代宿主都按 ScopeKey 读；新宿主传 Context 会静默回落 unscoped 根，
//     所以断言实参是 scopeKey，且替身按真实宿主行为「未知 scope 回落全局」建模；
//  C. 失败不连坐：工具视图读不到时 toolInventory 返回空清单 + error，不抛；
//  D. 迁移完整性：lib/ 里不允许再有 `tools.schemas(` 实调用（注释不算），
//     五个调用点全部走兼容层。
//
// 隔离纪律：只读 lib/ 源码 + 纯函数执行，零网络、零写盘、不碰真实 ~/.dsh。
import { readFile } from "node:fs/promises";
import { allToolSchemas, readToolSchemas, scopedToolSchemas, toolInventory } from "../lib/mcp-registry.js";

let failures = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failures += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

const schema = (name) => ({ name, description: `${name} 描述`, parameters: { type: "object" } });
const legacyHost = (schemas) => ({ schemas: () => schemas });
const newHost = (schemas, spy) => ({
  getAll: (scope) => {
    if (spy) spy.push(scope);
    return schemas;
  },
});

// ══ A. 双宿主全局视图 ═════════════════════════════════════════════════════
{
  const old = allToolSchemas(legacyHost([schema("mcp__ima__search"), schema("bash")]));
  ok("旧宿主（schemas）：读到全部工具", old.schemas.length === 2 && old.error === "");

  const fresh = allToolSchemas(newHost([schema("mcp__ima__search"), schema("bash")]));
  ok("新宿主（getAll）：读到全部工具", fresh.schemas.length === 2 && fresh.error === "");

  const none = allToolSchemas({});
  ok("两代接口都没有：不抛、error 明确", none.schemas.length === 0 && none.error.includes("接口已变更"), none.error);

  const boom = allToolSchemas({ getAll: () => { throw new Error("TOOL_REGISTRY_UNAVAILABLE"); } });
  ok("getAll 抛错：折成 error 而不是冒泡", boom.schemas.length === 0 && boom.error.includes("TOOL_REGISTRY_UNAVAILABLE"));

  ok("没有工具服务：不抛", allToolSchemas(undefined).error.includes("工具服务"));
  ok("getAll 返回 undefined：当空清单", readToolSchemas({ getAll: () => undefined }, undefined).schemas.length === 0);
}

// ══ B. 作用域视图：两代宿主都按 ScopeKey 读（issue #40） ════════════════
{
  const scopeKey = { dshMcpProjectConn: true, wsPath: "/w", serverName: "proj" };
  const scopeCtx = { scopedContext: true };
  const entry = { scopeKey, scoped: { ctx: scopeCtx }, serverName: "proj" };

  // 真实 DSH 语义：getAll(scope) → selectRoot(scope) → scopeChainOf(scope) 查 WeakMap；
  // 传进来的不是已登记的 ScopeKey（例如 Context）就回落 unscoped 根，只看到全局工具。
  const scopedHost = (key, scopedTools, globalTools, spy) => ({
    getAll: (scope) => {
      if (spy) spy.push(scope);
      return scope === key ? scopedTools : globalTools;
    },
  });

  const calls = [];
  const fresh = scopedToolSchemas(scopedHost(scopeKey, [schema("mcp__proj__run")], [schema("mcp__global__ping")], calls), entry);
  ok("新宿主：作用域视图非空", fresh.schemas.length === 1 && fresh.error === "");
  ok("新宿主：按 scopeKey 读", calls.length === 1 && calls[0] === scopeKey, `calls=${JSON.stringify(calls)}`);
  ok("新宿主：读到的是作用域工具，不是回落的全局工具", fresh.schemas[0].name === "mcp__proj__run");
  ok("新宿主：从未把 Context 传给 getAll", !calls.includes(scopeCtx));

  // 反向自测：如果（像 v2.5.16 那样）把 Context 传给 getAll，替身会回落到全局工具——
  // 证明上面的断言真能抓住 #40，而不是替身随便返回非空就过。
  const bugCalls = [];
  const buggy = scopedHost(scopeKey, [schema("mcp__proj__run")], [schema("mcp__global__ping")], bugCalls);
  const buggyView = buggy.getAll(scopeCtx);
  ok("替身保真：传 Context 会回落全局（旧写法必踩）", buggyView.length === 1 && buggyView[0].name === "mcp__global__ping");

  const oldCalls = [];
  const legacy = { schemas: (scope) => { oldCalls.push(scope); return [schema("mcp__proj__run")]; } };
  ok("旧宿主：按 scopeKey 读（行为不变）", scopedToolSchemas(legacy, entry).schemas.length === 1 && oldCalls[0] === scopeKey);

  const noKey = scopedToolSchemas(scopedHost(scopeKey, [], [schema("mcp__global__ping")]), { serverName: "proj" });
  ok("新宿主缺 scopeKey：如实报错，不静默读全局", noKey.schemas.length === 0 && noKey.error.includes("作用域标识缺失"), noKey.error);
  const ctxOnly = scopedToolSchemas(scopedHost(scopeKey, [], [schema("mcp__global__ping")]), { scoped: { ctx: scopeCtx }, serverName: "proj" });
  ok("新宿主只有 Context 没有 scopeKey：报错而不是拿全局", ctxOnly.schemas.length === 0 && ctxOnly.error.includes("作用域标识缺失"), ctxOnly.error);

  const emptyScope = scopedToolSchemas(scopedHost(scopeKey, [], [schema("mcp__global__ping")]), entry);
  ok("新宿主作用域里本来就没有工具：空清单但不是错误", emptyScope.schemas.length === 0 && emptyScope.error === "");
}

// ══ C. toolInventory：读不到工具不得拖垮 list / status / tools ══════════
{
  const ctxOf = (tools) => ({
    loader: { entries: () => [{ options: { name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "ima" } } }] },
    get: () => undefined,
    tools,
  });

  const good = toolInventory(ctxOf(legacyHost([schema("mcp__ima__search"), schema("mcp__ima__list"), schema("bash")])));
  ok("库存：旧宿主统计到 2 个 ima 工具", good.counts.ima === 2 && good.error === "");
  ok("库存：内置工具不归给 MCP", good.schemas.get("ima").every((row) => row.name.startsWith("mcp__ima__")));

  const fresh = toolInventory(ctxOf(newHost([schema("mcp__ima__search")])));
  ok("库存：新宿主同样统计", fresh.counts.ima === 1 && fresh.error === "");

  let threw = false;
  let broken;
  try {
    broken = toolInventory(ctxOf({ getAll: () => { throw new Error("TOOL_REGISTRY_UNAVAILABLE"); } }));
  } catch {
    threw = true;
  }
  ok("库存：接口抛错时不冒泡（否则 list 整体 reject）", threw === false);
  ok("库存：抛错时退化成空清单 + 原因", broken && broken.counts.ima === 0 && broken.error.includes("TOOL_REGISTRY_UNAVAILABLE"));

  const missing = toolInventory(ctxOf({}));
  ok("库存：无接口时带 error 提示升级", missing.error.includes("接口已变更"));
}

// ══ D. 迁移完整性：源码里不允许再有旧接口实调用 ═════════════════════════
{
  const files = ["index.js", "mcp-registry.js", "workspace-runtime.js", "tool-ledger.js"];
  for (const file of files) {
    const source = await readFile(new URL(`../lib/${file}`, import.meta.url), "utf8");
    const live = source
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .filter((line) => /\.schemas\s*\(/.test(line));
    ok(`迁移完整性：${file} 无 tools.schemas() 实调用`, live.length === 0, live.join(" | "));
  }
  const registry = await readFile(new URL("../lib/mcp-registry.js", import.meta.url), "utf8");
  ok("兼容层存在：schemas → getAll 双分支", registry.includes('typeof tools.schemas === "function"') && registry.includes('typeof tools.getAll === "function"'));
  const index = await readFile(new URL("../lib/index.js", import.meta.url), "utf8");
  ok("调用点：工具裁缝走兼容层", index.includes("allToolSchemas(ctx.tools).schemas.map(projectToolSchema)"));
  const runtime = await readFile(new URL("../lib/workspace-runtime.js", import.meta.url), "utf8");
  ok("调用点：项目作用域走兼容层", runtime.includes("scopedToolSchemas(tools, entry)"));
  ok("调用点：限制/泄漏判定走兼容层", runtime.includes("const view = allToolSchemas(tools)") && runtime.includes("const view = allToolSchemas(ctx.tools)"));
  ok("屏蔽对齐：清单读不到时抛错（不能记成空 deny 后不再重试）", runtime.includes("if (view.error) throw new Error(`读取全局工具清单失败："));
}

console.log(failures ? `\nTOOL-VIEW FAIL（${failures} 项）` : "\nTOOL-VIEW PASS");
process.exit(failures ? 1 : 0);
