import { mkdir, readFile, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { rootOf } from "./app-root.js";
import { allMcpEntries, allToolSchemas, entriesForName, managedServers, MCP_NAME, scopedToolSchemas } from "./mcp-registry.js";
import { readWorkspaceConfig, toMcpClientConfig, writeWorkspaceConfig, WORKSPACE_CONFIG_REL } from "./workspace-config.js";

// ---------- workspace 项目层运行时 ----------
// 项目配置的读写状态，以及 agent setup 时把项目 MCP 挂到 agent scope 的装饰器。
// 只依赖 mcp-registry 与 workspace-config，不认识 profile patch，因此可被 index.js 单向依赖。

// ---------- 模块级状态的键约定（全模块唯一一份，不要再引入第三种）----------
//   属于某个 dsh app 实例的状态 → 以 appRoot(ctx) 为键存进 WeakMap，app 消失即随之回收
//     （官方 mcp-client 的 serverName 注册表用的也是 `WeakMap keyed by ctx.root`）。
//   属于某个项目目录的状态       → 以 canonical wsPath 为键（文件路径本就全进程唯一）。
function appRoot(ctx) {
	const root = rootOf(ctx);
	if (!root || typeof root !== "object") throw new TypeError("mcp-manager: 需要一个 cordis context 才能定位 app root");
	return root;
}
function bucketOf(store, ctx) {
	const root = appRoot(ctx);
	let bucket = store.get(root);
	if (!bucket) { bucket = new Map(); store.set(root, bucket); }
	return bucket;
}

// 配置缓存按 app root 隔离（多 app 同进程时互不串读），每 app 内按插入序有上限。
const workspaceConfigCache = new WeakMap(); // appRoot -> Map<canonicalWsPath, { stamp, mtimeMs, size, config }>
const WORKSPACE_CACHE_LIMIT = 64;
// 某个项目目录的写序：既要串行化 read→modify→write（与全局 withPatchWrite 对称，防止并发写
// 丢更新），又要给配置缓存一个「写入代号」——写盘后自增，缓存条目记下读取时的代号，失效因此
// 不需要枚举所有 app 的缓存桶（WeakMap 不可枚举），也顺带盖住「同一 mtime 粒度内改回同样
// 字节数」这种骗过 stat 的情况。两者是同一个不变量的两面，放一张表，不各存一份。
const workspaceWriteState = new Map(); // canonicalWsPath -> { queue: Promise, stamp: number }
function workspaceWriteEntry(wsPath) {
	let state = workspaceWriteState.get(wsPath);
	if (!state) { state = { queue: Promise.resolve(), stamp: 0 }; workspaceWriteState.set(wsPath, state); }
	return state;
}
function workspaceWriteStamp(wsPath) { return workspaceWriteState.get(wsPath)?.stamp ?? 0; }
// 会话记录：本模块对该会话的项目层记账（属于哪个项目、restrict 当前展开成什么）。
// 它**不是**任何存活性凭据：会话是否还活着由 cordis 的 agentCtx.effect() 判定，
// 本代挂载器是否还在管事由 installAgentRuntime 的 generation 令牌判定。
const agentWorkspaceStates = new Map(); // agent -> { root, wsPath, restrictKey, restrictDisposer }；随 agent scope 清理
// 当前活着的挂载器代次（按 app root）：reconcile 与挂载用同一个令牌，于是「插件已卸载」在
// 两处是同一个事实，而不是各写一套判定。
const activeGenerationByRoot = new WeakMap(); // appRoot -> generation
// 项目 MCP 挂载失败（serverName 冲突/启动/连接失败）的可观测记录：Host 无法直接看到 agent 层
// 注册，因此把 setup 阶段的失败显式呈现给用户，避免“静默缺失”。
// 这两张表按 wsPath 而不按 app root 分桶：诊断对象是「某项目的某个 server」，而项目路径本身
// 就全进程唯一；即使两个 app 同时读同一项目，结论也应该是同一份。
const workspaceMountErrors = new Map(); // wsPath -> Map<serverName, errorMessage>
const workspaceRestrictErrors = new Map(); // wsPath -> { deny, error, ts }
// 作用域身份失效的可观测记录：宿主工具视图读失败，或工具落到了全局层而不是共享作用域层。
// 这一类失败在面板上原本只能表现为「0 工具」→「连接失败」，根因（作用域标签认不出来）完全不可见。
const workspaceScopeErrors = new Map(); // wsPath -> Map<serverName, message>
// 诊断日志按「内容变化」打一次：面板每 5s 轮询会重复走到同一条路径，按次打会把日志刷爆，
// 而一次次都不打就等于把故障留在暗处。
const warnedDiagnostics = new Map(); // key -> message
const WARN_DIAGNOSTIC_LIMIT = 64;
function warnDiagnosticOnce(logger, key, message) {
	if (warnedDiagnostics.get(key) === message) return;
	if (warnedDiagnostics.size >= WARN_DIAGNOSTIC_LIMIT && !warnedDiagnostics.has(key)) warnedDiagnostics.clear();
	warnedDiagnostics.set(key, message);
	logger?.warn?.(message);
}
// cordis FiberState.ACTIVE 的代号：建连完成前读空集是正常中间态，不是故障信号。
const FIBER_ACTIVE = 2;

// ---------- 项目 MCP 共享连接（每 (wsPath, serverName) 一份实例）----------
// 官方 mcp-client 的 serverName 在 ctx.root（=整个 app）内唯一，而且它同时是模型可见工具名
// `mcp__<serverName>__*` 的前缀。所以「每会话各挂一份」既会撞名，也无法用「每会话换个名字」
// 规避——换名等于换工具名，会话恢复时的历史工具调用与 prompt 缓存会一起失效。
// 改为：每 (wsPath, serverName) 只挂一份 mcp-client 到我们自建的隔离作用域上（serverName 只
// 登记一次），再把它注册出的工具定义原样投射进每个会话自己的 own 层——多个会话共享
// 同一份连接、各自可见、互不干扰。
//
// 同一 connKey 的生命周期必须串行化，否则两条异步窗口都会重新撞名：
//   1. 建连：check→await→set 之间并发 setup 会各建一份连接（serverName 在 apply 的 effect
//      里同步登记，第二个实例必抛 already in use）。解法：建连 promise 先入表，并发者共享结果。
//   2. 释放：teardown 是异步的（quiesceFiber → fiber unload），若立即删表并新建，新连接可能
//      撞上尚未归还的旧名。解法：释放后保留「disposing」占位，acquire 等它完成再新建。
//      （cordis 的 fiber unload 是 `Promise.all(_disposables)` 并行释放，serverName 实际上比 stdio
//       子进程更早归还；这里等整条 teardown 比必要更保守，换取不依赖官方内部的释放顺序。）
// 共享单连接对合规服务端无语义损失（依据见 README 的「共享连接模型」一节）；这里要解决的
// 是纯插件层的命名/生命周期串行化问题。
const sharedConnections = new WeakMap(); // appRoot -> Map<connKey, ConnCell>
// ConnCell 状态机（互斥）：
//   { entry }        —— 就绪：refs 计数在 entry 上，acquire 直接复用
//   { pending }      —— 建连中：所有并发 acquire 等待同一 promise，只建一条连接
//   { disposing }    —— 释放中：teardown 完成前保留占位，acquire 等待后新建
// ConnEntry: { key, scopeKey, scoped, fiber, refs, released, serverName, wsPath, configFingerprint }
//
// 引用所有权（本模块最关键的不变量）：一份引用由**一个 cordis effect** 唯一持有。
// acquire 返回后立刻用 `agentCtx.effect()` 把「归还」登记给会话作用域，此后所有权完全在
// cordis 手里：
//   * 会话作用域已销毁 → effect() 的 assertActive() 当场抛 INACTIVE_EFFECT，我们在 catch 里
//     归还。dsh-agent-loop 的 setupAndPublish 用 raceAbort 抛弃 setup 但不取消它，会话完全
//     可能在我们 await 建连时已经销毁——这个窗口由官方的 assertActive 关掉，不需要本模块
//     再自建一套「作用域是否还活着」的判定。
//   * 会话正常结束 → cordis 跑 disposer；重复/并发 dispose 由 effect wrapper 的 runner.epoch
//     幂等；异步 disposer 被 Fiber._unload 的 `await runDisposable(dispose)` 等待，于是会话
//     销毁不早于 MCP 连接关闭完成。
// 下面这张索引表因此**不是所有权凭据**，只是两个遍历需求的视图：tools/change 时要找到所有
// 存活 slot 补投射；HMR 卸载时要撤回所有投射。摘除与否都不影响引用是否归还。
const agentProjectSlotsByRoot = new WeakMap(); // appRoot -> Map<agent, Map<connKey, ProjectSlot>>
// ProjectSlot: { key, entry, ctx, agentCtx, agent, toolDisposers: Map<name, dispose>, release, disposed }
const scopeModulePromises = new WeakMap(); // appRoot -> Promise<dsh-scope 模块>（按 app 隔离，避免跨 app/HMR 串用）

function connKeyOf(wsPath, serverName) { return `${wsPath}\u0000${serverName}`; }
function sharedConnBucket(ctx) { return bucketOf(sharedConnections, ctx); }
function toolsServiceOf(ctx) {
	const get = typeof ctx.get === "function" ? ctx.get.bind(ctx) : null;
	return (get && get("tools")) || ctx.tools || null;
}
async function loadScopeModule(ctx) {
	// 通过宿主 loader 解析 dsh-scope：与宿主 dsh-tools 用同一份模块（Node ESM 按解析路径缓存），
	// createScope 造出的作用域才会被宿主的 ToolRuntime 认得。
	const root = appRoot(ctx);
	let pending = scopeModulePromises.get(root);
	if (!pending) {
		pending = ctx.loader.import("@deepseek-ai/dsh-scope");
		scopeModulePromises.set(root, pending);
		// 解析失败不缓存失败态，下次重试。
		pending.catch(() => scopeModulePromises.delete(root));
	}
	return pending;
}
// 配置指纹：直接对「实际下发给 mcp-client 的配置」取指纹，而不是对原始 spec 列字段：
//   —— 字段集不会漏（无需手工维护一份清单，日后 mcp-client 加字段自动跟上）；
//   —— 包含 `${VAR}` 求值后的结果，环境变量变了同样算“配置变了”。
// 同一 (wsPath, serverName) 的连接由首个 acquire 的配置建立。配置变更**不**沿用旧连接：
// 挂载路径与写盘对齐都会就地重载（见 retireStaleConnection / reconcileWorkspaceConnections），
// 依据是宿主对配置条目的既有语义（mcp-client README：编辑条目就地重载连接、名字不变）。
// `configStale` 因此只是瞬时状态（正常情况下恒为 false），留着是为了在重载失败/未及重载时
// 仍能看出差异，而不是一条长期存在的提示。
function stableStringify(value) {
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
	return JSON.stringify(value) ?? "null";
}
// 「一份下发配置的指纹怎么算」只有这一个地方知道；下面那个按 server 的版本只是把"当前配置"
// 求值出来再交给它（求值失败返回 undefined，由建连路径抛真正的错误，不在这里伪造指纹）。
function fingerprintOfConfig(clientConfig) {
	return stableStringify(clientConfig);
}
function configFingerprintOf(server, wsPath) {
	try { return fingerprintOfConfig(toMcpClientConfig(server, wsPath)); } catch { return undefined; }
}
// 创建一份共享连接（每个 (wsPath, serverName) 全 app 只执行一次，由 acquire 串行化）。
// serverName 在 mcp-client apply 的 effect 里同步登记，因此这条路径不能并发执行。
// clientConfig 由调用方传入：保证指纹与真正下发的配置是同一次求值的结果，不会发散。
async function createSharedConnection(ctx, wsPath, server, clientConfig, configFingerprint) {
	const [scopeMod, mcpClient] = await Promise.all([loadScopeModule(ctx), ctx.loader.import(MCP_NAME)]);
	const scopeKey = { dshMcpProjectConn: true, wsPath, serverName: server.name };
	const scoped = scopeMod.createScope(ctx, scopeKey);
	// 挂在隔离作用域上：serverName 全 app 只登记这一次；工具注册进该作用域层（不进全局，不进任何会话）。
	const fiber = scoped.ctx.plugin({ apply: mcpClient.apply, inject: mcpClient.inject, name: mcpClient.name, Config: mcpClient.Config }, clientConfig);
	// idleTimeoutMs 是插件自己的生命周期策略（不下发给 mcp-client —— 那是未知字段），
	// 随建连时的配置固定下来，与 configFingerprint 同源。
	return { key: connKeyOf(wsPath, server.name), scopeKey, scoped, fiber, refs: 0, serverName: server.name, wsPath, configFingerprint, idleTimeoutMs: server.idleTimeoutMs, idleTimer: undefined, createdAt: Date.now(), hadTools: false };
}
// mcp-client 的终态：一次故障共享一个 attempt 预算，耗尽后**注销全部工具并停止重连**，只能靠
// 重载插件或重启宿主恢复（README: "After ten consecutive failed reconnect attempts the server's
// tools are removed and reconnection stops until you reload the configuration or restart the
// harness"）。用户的项目 MCP 不是常驻服务（VS 重启、脚本结束都会让它消失），所以这个终态几乎
// 必然出现 —— 插件必须自己把它当"待重建"，而不是等用户重启宿主。
// 判定口径与面板一致：fiber 已 ACTIVE（apply 结束）却一个工具都没有。
// 另外要求 `hadTools`（这条连接**曾经**读到过工具）：mcp-client 耗尽重连时会注销工具，所以
// "有过、现在没了"才是终态的指纹；一个本来就只提供 resources 之类、零工具的服务器不该被
// 每次挂载都拆掉重建（那会每个会话创建都白起一次子进程）。再要求连接已存在一段时间，
// 避免把"刚建连、还在握手"误判成终态。
const DEAD_CONNECTION_AGE_MS = 5_000;
// OPT-15：teardown 上界没有硬手段（本插件不持有 MCP 子进程句柄，无法 kill 进程树），
// 但「卡住」必须可见。取 5s 与 DEAD_CONNECTION_AGE_MS 对齐：同一份连接在同一条时间尺度
// 上被判定「已死」与「回收卡住」，两个数字不同会让排障时对不上号。
const TEARDOWN_STUCK_MS = 5_000;
function isDeadConnection(ctx, entry) {
	if (entry.fiber?.state !== FIBER_ACTIVE) return false;
	if (entry.hadTools !== true) return false;
	if (Date.now() - (entry.createdAt ?? 0) < DEAD_CONNECTION_AGE_MS) return false;
	try { return readScopedToolSchemas(ctx, entry).schemas.length === 0; } catch { return false; }
}
// 终态连接按需重建：下次有人要用它时先拆掉，让随后的 acquire 建一条新的。
async function retireDeadConnection(ctx, wsPath, server) {
	const entry = sharedConnBucket(ctx).get(connKeyOf(wsPath, server.name))?.entry;
	if (!entry || !isDeadConnection(ctx, entry)) return undefined;
	ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 的连接已进入终态（重连耗尽），按需重建`);
	await retireSharedConnection(ctx, entry);
	return entry;
}
// 面板的「重连」：无论当前什么状态，都拆掉这条连接并按当前配置重建，然后对齐存活会话。
// 对应 DSH 的 "reload the configuration" 与主流客户端的 /mcp retry。
async function reconnectWorkspaceServer(ctx, wsPath, serverName) {
	const config = await readWorkspaceConfigCached(ctx, wsPath);
	if (config.error) throw new Error(config.error);
	const server = config.servers.find((candidate) => candidate.name === serverName);
	if (!server) throw new Error(`项目配置里没有这个 MCP：${serverName}`);
	const entry = sharedConnBucket(ctx).get(connKeyOf(wsPath, serverName))?.entry;
	if (entry) await retireSharedConnection(ctx, entry);
	const result = await reconcileWorkspaceConnections(ctx, wsPath);
	// 空闲态必须在这里自己把连接建回来。reconcile 只对**存活会话**重跑挂载，所以
	// 「最后一个会话已结束、连接正处在空闲保留」这个状态（本功能特意制造出来的常态）下，
	// 它会拆掉旧连接而没有任何人来建新的 —— 面板显示「已重连」而连接其实没了。
	// 建起来后立刻把这份引用还回去：连接按空闲策略保留，下次会话直接用（与挂载路径同语义）。
	// disabled 的条目本来就不该有连接（挂载路径同样跳过），所以不为它建。
	if (!result.remounted && !server.disabled) {
		releaseSharedConnection(ctx, await acquireSharedConnection(ctx, wsPath, server));
	}
	// 字段名分开：reconcile 的 retired 是「被回收的 serverName 列表」，这里的 hadLiveConnection
	// 是「点重连之前是否真有一条活动连接」。混用同一个键名会让两个事实互相覆盖。
	return { serverName, hadLiveConnection: entry !== undefined, retired: result.retired, remounted: result.remounted };
}
// 获取（或新建）某 (wsPath, serverName) 的共享连接；refs 计数。只在首次挂载官方 mcp-client。
// 并发 acquire 共享同一份建连结果；释放中的条目等待 teardown 完成后才允许重建。
// 调用方必须把返回的引用交给 commitSharedConnection，否则就漏了一份。
async function acquireSharedConnection(ctx, wsPath, server) {
	const bucket = sharedConnBucket(ctx);
	const key = connKeyOf(wsPath, server.name);
	const clientConfig = toMcpClientConfig(server, wsPath);
	const configFingerprint = fingerprintOfConfig(clientConfig);
	while (true) {
		const cell = bucket.get(key);
		if (!cell) {
			// 建连 promise 先入表：并发 setup 的后续 acquire 命中 pending，共享同一份结果。
			const pending = createSharedConnection(ctx, wsPath, server, clientConfig, configFingerprint);
			const created = { pending };
			bucket.set(key, created);
			try {
				const entry = await pending;
				created.entry = entry; // 就绪：后续 acquire 直接复用
				entry.refs += 1;
				return entry;
			} catch (error) {
				if (bucket.get(key) === created) bucket.delete(key);
				throw error;
			}
		}
		if (cell.entry) {
			clearIdleRetire(cell.entry);
			cell.entry.refs += 1;
			return cell.entry;
		}
		if (cell.disposing) {
			// 释放中：等 teardown 完成（占位被删）后重新走循环新建，避免撞名。
			// disposing 本身就是「删除占位」那一步之后的 promise，所以等待者恢复时 cell 必已不在表中；
			// 多个等待者会收敛成「第一个新建、其余命中 pending」（新建者在首个 await 前已同步入表）。
			await cell.disposing;
			continue;
		}
		// 建连中：等待同一份结果，不再各自创建。恢复后必须确认这份 entry 没有在此期间被归零：
		// 创建者可能在提交点上失败（会话已销毁 / 插件已卸载）并把它释放掉。不校验就会把一份正在
		// teardown 的连接发给这个会话——它永远拿不到工具，面板也看不到任何错误。
		// （当前的微任务序恰好让这个窗口不发生，但那是隐式的、一次重构就会失效的保证。）
		const entry = await cell.pending;
		if (entry.released) continue;
		clearIdleRetire(entry);
		entry.refs += 1;
		return entry;
	}
}
// 连接的空闲回收策略：会话全部结束 ≠「不再需要这份连接」。
//   * MCP 规范里 session 的关闭时机是「客户端不再需要它（例如用户要离开客户端应用）」；
//     一次对话结束显然不是。
//   * 拆掉再建要重新付出握手 + tools/list 的成本，而「用的时候必须已经就绪」是本任务的硬约束；
//     频繁拆建还会让 stdio 服务器反复起停（社区里"重连一次泄漏一个进程"的那类问题）。
// 所以 refs 归零只**起一个空闲计时器**；真正拆除留给：配置删除/改动、面板重建、插件卸载，
// 或空闲超时。默认 5 分钟（与主流客户端的 stdio 空闲超时同量级）；0 = 永不自动回收。
const DEFAULT_IDLE_TIMEOUT_MS = 300_000;
// 同一条策略的两个视角：配置里写的是什么（server）与这条连接当时快照下来的是什么（entry）。
function idleTimeoutOfServer(server) {
	return server.idleTimeoutMs === undefined ? DEFAULT_IDLE_TIMEOUT_MS : server.idleTimeoutMs;
}
function idleTimeoutOf(entry) {
	return entry.idleTimeoutMs === undefined ? DEFAULT_IDLE_TIMEOUT_MS : entry.idleTimeoutMs;
}
function clearIdleRetire(entry) {
	if (entry.idleTimer === undefined) return;
	clearTimeout(entry.idleTimer);
	entry.idleTimer = undefined;
}
function armIdleRetire(ctx, entry) {
	clearIdleRetire(entry);
	const timeoutMs = idleTimeoutOf(entry);
	if (timeoutMs <= 0) return;
	const timer = setTimeout(() => {
		entry.idleTimer = undefined;
		// 期间又被用上、或已被别的路径销毁：什么都不做。
		if (entry.refs > 0 || entry.released) return;
		Promise.resolve(retireSharedConnection(ctx, entry)).catch(() => {});
	}, timeoutMs);
	// 空闲计时器不替宿主把进程吊着（mcp-client 自己的重连计时器同理）。
	timer.unref?.();
	entry.idleTimer = timer;
}
// 归还一份引用（会话结束 / 投射撤回）：只减计数，归零则进入空闲等待，**不拆连接**。
// 返回值保持 undefined —— 没有 teardown 要交给 cordis 等，这也是「会话销毁不再等于连接销毁」。
function releaseSharedConnection(ctx, entry) {
	entry.refs -= 1;
	if (entry.refs > 0) return undefined;
	armIdleRetire(ctx, entry);
	return undefined;
}

// ---------- OPT-15：teardown 上界可观测化 ----------
// 为什么只能「观测」而不能「回收」：本模块从不 spawn 任何 MCP 子进程 —— 子进程归宿主的
// dsh-scope / dsh-mcp-client 所有，插件侧只拿到 `scoped` 句柄，没有 pid、没有 ChildProcess，
// 因此没有可发信号的句柄（lib/ 下 grep 信号名与 Windows 的进程树结束命令，只命中本段注释）。
// 上游 @modelcontextprotocol/client 的 stdio transport 里，`close()` 等的是子进程的 `'close'`
// 事件；孙进程（npx/uvx 包装器、server 内部的 helper）继承并持有 stdio 管道时，`'close'`
// 永不触发，回收就永久挂在等待上。既无法从这侧打断，就只能把「已经等了多久、有没有超阈、
// 上次花了多久」变成可见事实，让人自己决定重启宿主。上游提案的结论见 .github/release-notes/v1.10.0.md。
//
// OPT-15：每次 teardown 的耗时落档，按 app root 分桶，桶内按 connKey 只留最近一条。
// 只留一条的理由：面板要回答的是「这条连接现在还卡不卡」，不是审计历史；留全量会让
// 长时间运行的宿主把这本账涨成内存泄漏。上限 TEARDOWN_RECORD_MAX 兜底异常路径。
const TEARDOWN_RECORD_MAX = 64;
// OPT-15：「上次回收花了 x ms」只有在它还解释得了现在时才算信息。一条 10 分钟前的回收结果
// 对「现在卡不卡」没有解释力，留着反而误导（面板摆出一个 12.3s 的读数，读的人会以为那是
// 刚才发生的事）—— 超过这个年龄就不送了，宁可给 null。
const TEARDOWN_RECORD_STALE_MS = 600_000;
const teardownRecords = new WeakMap(); // appRoot -> Map<connKey, record>
// record 形状（面板契约的一部分，字段名不要改）：
//   { wsPath, serverName, startedAt, settledAt, elapsedMs, settled, stuck, error }
// 未落定时 elapsedMs / stuck 存的是「出生那一刻」的值（0 / false），真正的读数由读取方
// 现算 —— 存盘值一落地就开始过期，把过期值当事实送出去比不送更糟。
function beginTeardownRecord(ctx, entry, startedAt) {
	const bucket = bucketOf(teardownRecords, ctx);
	const record = {
		wsPath: entry.wsPath,
		serverName: entry.serverName,
		startedAt,
		settledAt: null,
		elapsedMs: 0,
		settled: false,
		stuck: false,
		error: "",
	};
	// 同一个 connKey 又来一轮（重建后又被拆）：覆盖上一轮，仍是「只留最近一条」。
	bucket.delete(entry.key);
	bucket.set(entry.key, record);
	pruneTeardownRecords(bucket);
	return record;
}
// OPT-15：落定时改这一条。**绝不**参与返回值与错误传播 —— retireSharedConnection 的
// `.catch(onError)` 依旧把错误吞成正常 resolve，记录表只是旁路观察者。
function settleTeardownRecord(ctx, entry, record, message) {
	const bucket = teardownRecords.get(appRoot(ctx));
	// 已被同一 connKey 的下一轮覆盖（上一轮的 teardown 迟到才落定）：不动新记录 —— 那一条
	// 描述的是**还在跑**的那一轮，被旧结果改写就会把「正在卡住」显示成「已释放」。
	if (!bucket || bucket.get(entry.key) !== record) return;
	// 先落定者为准。同步抛错时 `beginDispose` 的 catch 会先记下真实错误，随后那条
	// `Promise.resolve(undefined).then(settleOk, ...)` 还会再进来一次并带着空消息 —— 若不拦住，
	// 「同步失败」就会被改写成「干净释放」，错误信息凭空消失。
	if (record.settled) return;
	const settledAt = Date.now();
	record.settledAt = settledAt;
	record.elapsedMs = Math.max(0, settledAt - record.startedAt);
	record.settled = true;
	// 落定之后 stuck 记的是「这一趟有没有卡过」，而不是「此刻还卡不卡」。
	record.stuck = record.elapsedMs >= TEARDOWN_STUCK_MS;
	record.error = message ? String(message) : "";
}
// OPT-15：只读取记录，不建桶 —— 读一条不存在的记录不该产生副作用（调用方是只读诊断视图）。
function teardownRecordFor(ctx, key) {
	const bucket = teardownRecords.get(appRoot(ctx));
	return (bucket && bucket.get(key)) || null;
}
function pruneTeardownRecords(bucket) {
	while (bucket.size > TEARDOWN_RECORD_MAX) {
		// 淘汰 startedAt 最旧的一条。桶只在这个量级，线性扫描比维护第二份有序结构更便宜。
		let oldestKey;
		let oldestAt = Infinity;
		for (const [key, record] of bucket) {
			if (record.startedAt <= oldestAt) { oldestAt = record.startedAt; oldestKey = key; }
		}
		if (oldestKey === undefined) return;
		bucket.delete(oldestKey);
	}
}
// OPT-15：记录表是纯旁路观察者 —— 它自己出任何问题都不许改变 teardown 的返回值或错误传播。
// 一次 record 写入失败（弱表已被回收、ctx 畸形等）最坏只是面板少一行读数，绝不能升级成
// 「原本能正常释放的连接现在释放失败」。所以每次写都套这一层。
function observeTeardown(write) {
	try { return write(); } catch { return null; }
}
// OPT-15：一条记录 → 面板行上的 `teardown` 字段。两种读法分开给，因为它们的语义不同：
//   live —— 还在跑，必须用**现算**的 elapsedMs 重判 stuck（存盘值一落地就过期）；
//   final —— 已落定，用存盘终值；超龄则整条不送（见 TEARDOWN_RECORD_STALE_MS）。
// 共用这一个出处，面板才不会「释放中说 0ms、释放后说 12s」两套说法。
function teardownLiveView(record, now) {
	if (!record || record.settled) return null;
	const elapsedMs = Math.max(0, now - record.startedAt);
	return { startedAt: record.startedAt, elapsedMs, settled: false, stuck: elapsedMs >= TEARDOWN_STUCK_MS, error: record.error };
}
// OPT-15：已落定记录才回答「上次回收花了多久」。未落定的记录在这里**不送**：ready 行描述的是
// 眼下这条连接，把一个不知道会不会结束的旧 teardown 挂在它身上，读的人会以为刚刚的释放出了问题。
function teardownFinalView(record, now) {
	if (!record || !record.settled) return null;
	if (now - (record.settledAt ?? record.startedAt) > TEARDOWN_RECORD_STALE_MS) return null;
	return { startedAt: record.startedAt, elapsedMs: record.elapsedMs, settled: true, stuck: record.stuck, error: record.error };
}

// 立刻销毁一份连接：「不再有效」（配置删除/改动、面板重建、插件卸载），而不是「暂时没人用」。
// 返回 teardown promise，让调用方能把它交回 cordis：会话销毁/插件卸载不会早于 MCP 子进程关闭完成。
function retireSharedConnection(ctx, entry) {
	if (entry.released) return undefined;
	clearIdleRetire(entry);
	// 即刻标记：仍停在 `await cell.pending` 上的并发 acquire 据此放弃这份 entry 并重建，
	// 不会把 refs 从 0 再加回到一份正在 teardown 的连接上。
	entry.released = true;
	const bucket = sharedConnBucket(ctx);
	const cell = bucket.get(entry.key);
	// OPT-15：旁路观察。先落一条「未落定」的记录 —— 即使这趟 teardown 永远不返回，记录表里
	// 也留着它的出生时间，面板才有东西可现算。记录表只写不读回，不影响下面任何分支的返回值。
	const record = observeTeardown(() => beginTeardownRecord(ctx, entry, Date.now()));
	const settleOk = (value) => { observeTeardown(() => settleTeardownRecord(ctx, entry, record, "")); return value; };
	const onError = (error) => {
		// 同步抛错（beginDispose 的 catch）与异步失败走同一个出口，于是两条返回路径都被记到。
		observeTeardown(() => settleTeardownRecord(ctx, entry, record, error?.message ?? error));
		ctx.logger?.error?.(`mcp-manager: 项目 MCP ${entry.serverName} 连接释放失败: ${error?.message ?? error}`);
	};
	// scoped.dispose() 已由 dsh-scope 的 `disposing ??=` 与 cordis 的 runner.epoch 双重幂等守护。
	const beginDispose = () => { try { return entry.scoped.dispose(); } catch (error) { onError(error); return undefined; } };
	// 用 `.then(settleOk, onError)` 而不是 `.finally(settleOk)`：`.finally` 会把错误原样穿过去，
	// 而原代码的语义是 `.catch(onError)` —— 错误在 onError 处就被吞成正常 resolve了。保持原样。
	const disposal = () => Promise.resolve(beginDispose()).then(settleOk, onError);
	if (!cell || cell.entry !== entry) {
		// 该 entry 已不在桶内（HMR/异常路径）：直接释放，不留占位。
		return disposal();
	}
	// 转为「释放中」占位：teardown 完成前不删除，期间的 acquire 会等待后重建。
	cell.entry = undefined;
	cell.pending = undefined;
	cell.disposing = disposal().finally(() => {
		if (bucket.get(entry.key) === cell) bucket.delete(entry.key);
	});
	return cell.disposing;
}
// 「这条连接的配置是否已经过期」只有一个判定来源：`configFingerprintOf`（对实际下发给
// mcp-client 的配置取指纹）。挂载路径、配置对齐、面板行三处都问它，不各写一遍比较。
// 指纹求值失败（如 command 求值为空）时返回 false：那不是"配置变了"，交给建连路径抛真正的错误。
// **插件自己的策略也参与判定**：`idleTimeoutMs` 在建连时被快照进 entry，而它不在 mcp-client 的
// 配置里（特意不下发），所以只看指纹的话「只改空闲预算」会静默无效 —— 面板显示新值、实际用旧策略。
function isConfigStale(server, wsPath, entry) {
	const fingerprint = configFingerprintOf(server, wsPath);
	if (fingerprint !== undefined && fingerprint !== entry.configFingerprint) return true;
	return idleTimeoutOf(entry) !== idleTimeoutOfServer(server);
}
// 同一 (wsPath, serverName) 的配置变了：旧实现是「继续复用旧连接 + 告警 + 面板标 configStale，
// 等该项目所有会话结束才换新配置」。现在改为**就地重载** —— 依据是宿主自己的配置条目语义
// （mcp-client README："Editing the configuration entry reloads the server connection in place,
// and unchanged names stay unchanged"）：工具名是 (serverName, rawName) 的纯函数，重载后名字不变，
// 所以会话历史与权限规则不受影响；而"等所有会话结束"会让用户改了配置却看不到变化。
// 求值失败（如 command 求值为空）时不在这里动手：交给建连路径抛出真正的错误并记账。
async function retireStaleConnection(ctx, wsPath, server) {
	const entry = sharedConnBucket(ctx).get(connKeyOf(wsPath, server.name))?.entry;
	if (!entry || !isConfigStale(server, wsPath, entry)) return undefined;
	ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 的配置已变化，就地重载共享连接（工具名不变，会话无需重开）`);
	await retireSharedConnection(ctx, entry);
	return entry;
}
// 连接已从配置里移除：把指向它的会话投射整批撤掉（撤工具 + 摘索引 + 归还引用）。
// 与 repoint 的分工：repoint 处理「换了新连接」，这里处理「没有新连接可换」。
function dropConnectionSlots(ctx, entry) {
	const slotsByAgent = agentProjectSlotsByRoot.get(appRoot(ctx));
	if (!slotsByAgent) return 0;
	let dropped = 0;
	for (const slots of [...slotsByAgent.values()]) {
		const slot = slots.get(entry.key);
		if (!slot || slot.entry !== entry) continue;
		try { disposeProjectSlot(slot); } catch { /* noop */ }
		dropped += 1;
	}
	return dropped;
}
// 把一个会话槽位从旧连接搬到新连接：撤掉旧投射 → 改指 → **引用随所有权转移** → 重新投射。
// 这是唯一一处做这件事的地方：配置就地重载（repointConnectionSlots 批量搬）与提交时同键换连接
// （commitSharedConnection）都走它。以前这两处各写一遍记账、且写法不同，于是"按需重建"那条路径
// 谁都没走到，漏掉了同项目其他会话的槽位 —— 它们会一直指向已销毁的连接，永久读不到工具。
function moveSlotToConnection(ctx, slot, entry) {
	const previous = slot.entry;
	if (!previous || previous === entry || slot.disposed) return false;
	for (const dispose of slot.toolDisposers.values()) { try { dispose(); } catch { /* noop */ } }
	slot.toolDisposers.clear();
	slot.entry = entry;
	// 槽位原本持有旧连接的一份引用，那份额度随所有权转到新连接。
	entry.refs += 1;
	// 旧连接若还没被销毁（不是 retire 路径），这一份引用要还回去，否则它会永远不归零。
	if (!previous.released) releaseSharedConnection(ctx, previous);
	syncSessionProjectTools(ctx, slot);
	return true;
}
// 就地重载的关键一步：**所有**指向旧连接的会话槽位必须一起改指新连接并重新投射。
// 只改「正在提交的那个会话」是不够的：旧连接的 scope 一销毁，其余会话的投射就会读到空集，
// 随后 tools/change 的幂等重算会把它们的工具全部撤掉 —— 看起来就是「改个配置，别的会话反而没工具了」。
function repointConnectionSlots(ctx, previous, entry) {
	const slotsByAgent = agentProjectSlotsByRoot.get(appRoot(ctx));
	if (!slotsByAgent) return 0;
	let repointed = 0;
	// 遍历用快照：虽然当前 moveSlotToConnection 不动这张索引，但一边遍历一边被回调改索引
	// 是这类代码最容易踩的坑（dropConnectionSlots 同样用快照）。
	for (const slots of [...slotsByAgent.values()]) {
		const slot = slots.get(entry.key);
		if (!slot || slot.entry !== previous) continue;
		if (moveSlotToConnection(ctx, slot, entry)) repointed += 1;
	}
	return repointed;
}
// 宿主 agents 服务里的存活会话，作为 agent/created 之外的兜底来源。
// 为什么需要兜底：本代挂载只覆盖「本代上线之后创建的会话」。插件被宿主热加载
// （改 profile patch 触发重载）时，旧代登记过的会话仍在跑，却不在新代的
// agentWorkspaceStates 里；只靠事件的话，它们要等下一次创建才重新进入管理，
// 期间新增的项目 MCP 对它们无效。写盘对齐时扫一遍活会话把它们并进来，
// 代价只是一次 list()；拿不到服务（旧宿主/作用域外调用）时退化为空表。
function liveAgentsOf(ctx) {
	const get = typeof ctx.get === "function" ? ctx.get.bind(ctx) : null;
	const agents = get && get("agents");
	if (!agents || typeof agents.list !== "function") return [];
	try {
		return agents.list() || [];
	} catch (error) {
		// 不能静默吞：兜底来源失效时用户只会看到「写盘后历史会话没吃到新配置」。
		// 同一条故障只打一次（reconcile 每 5s 会走到这里）。
		warnDiagnosticOnce(ctx?.logger, "live-agents", `armory: 读取存活会话失败（项目 MCP 兜底同步暂停）：${error?.message || error}`);
		return [];
	}
}
// 会话 → 项目根。输入框召唤菜单的 slot 只给 sessionId，没有 cwd；面板的
// listWorkspaces 也不带会话归属，所以必须回到宿主会话 header 上取。
// sessions 只存活会话（dsh-session 的 SessionStore.get）；agents.list() 是插件热加载
// 换代后仍能看到的兜底来源，与 liveAgentsOf 同一口径。
// 返回 { ok: true, cwd } 或 { ok: false, error }：调用方据此显示「本项目」的空态，
// 不把「查不到会话」伪装成「项目里没有配置」。
function resolveSessionWorkspace(ctx, sessionId) {
	const id = typeof sessionId === "string" ? sessionId.trim() : "";
	if (!id) return { ok: false, error: "缺少 sessionId" };
	const get = typeof ctx.get === "function" ? ctx.get.bind(ctx) : null;
	let session;
	try { session = get && get("sessions")?.get?.(id); } catch { session = undefined; }
	let cwd = session?.header?.cwd;
	if (typeof cwd !== "string" || cwd.length === 0) {
		for (const agent of liveAgentsOf(ctx)) {
			if (agent?.session?.id !== id) continue;
			const candidate = agent.session?.header?.cwd;
			if (typeof candidate === "string" && candidate.length > 0) { cwd = candidate; break; }
		}
	}
	if (typeof cwd !== "string" || cwd.length === 0) {
		return { ok: false, error: "会话不在运行中，无法确定项目路径" };
	}
	return { ok: true, cwd: canonicalWorkspacePath(cwd) };
}
// 配置 → 连接集的唯一同步点：**写盘之后**调用，把该项目对齐到新配置。
//   1. 配置里已不存在、或配置已变化的连接立刻 retire（不做空闲等待：它已经"不再有效"）；
//   2. 对每个存活会话重跑一次挂载（幂等）：缺的连上、换掉的重新投射、已有的当场归还多余引用。
// 会话不需要重开，也不需要等它结束 —— 这正是它与旧实现（写盘只落文件、等下一次 setup）的区别。
async function reconcileWorkspaceConnections(ctx, wsPath) {
	const generation = activeGenerationByRoot.get(appRoot(ctx));
	if (!generation?.active) return { retired: [], remounted: 0 };
	const config = await readWorkspaceConfigCached(ctx, wsPath);
	if (config.error) {
		ctx.logger?.warn?.(`mcp-manager: 项目配置无效，跳过连接对齐 ${wsPath}: ${config.error}`);
		return { retired: [], remounted: 0 };
	}
	const desired = new Map(config.servers.filter((server) => !server.disabled).map((server) => [server.name, server]));
	const retired = [];
	for (const cell of [...sharedConnBucket(ctx).values()]) {
		const entry = cell.entry;
		if (!entry || entry.wsPath !== wsPath) continue;
		const server = desired.get(entry.serverName);
		if (server) {
			// 配置变了：重载。槽位不由这里处理 —— 随后的重跑挂载会 repoint 到新连接上
			//（那时才知道新连接是谁），所以这里只销毁旧连接。
			if (!isConfigStale(server, wsPath, entry)) continue;
			retired.push(entry.serverName);
			await retireSharedConnection(ctx, entry);
			continue;
		}
		// 配置里已经没有这个 server：连接立刻销毁，**并且**把指向它的会话投射一起撤掉。
		// 只销毁连接会留下「指向已销毁连接」的僵尸工具（调用必失败，但模型仍看得见）。
		retired.push(entry.serverName);
		await retireSharedConnection(ctx, entry);
		dropConnectionSlots(ctx, entry);
	}
	let remounted = 0;
	for (const [agent, state] of [...agentWorkspaceStates]) {
		if (state.root !== appRoot(ctx) || state.wsPath !== wsPath) continue;
		// 不在这里等就绪：这些会话已经活着，没有"首轮"要保护；等就绪只会让写盘阻塞，
		// 而工具会在连接就绪后由 tools/change 补投射。
		await mountProjectMcpForAgent(ctx, agent, generation, { awaitReady: false });
		remounted += 1;
	}
	// 兜底：并入本代尚未登记、但确实活在这个项目里的会话（见 liveAgentsOf）。
	// 正常情况下这一步是空转；热加载换代后它负责让「历史会话」也吃到本次写盘。
	for (const agent of liveAgentsOf(ctx)) {
		if (!agent || agentWorkspaceStates.has(agent)) continue;
		const cwd = agent.session?.header?.cwd;
		if (typeof cwd !== "string" || cwd.length === 0) continue;
		if (canonicalWorkspacePath(cwd) !== wsPath) continue;
		await mountProjectMcpForAgent(ctx, agent, generation, { awaitReady: false });
		remounted += 1;
	}
	return { retired, remounted };
}
function agentSlotIndex(ctx, agent) {
	const slotsByAgent = bucketOf(agentProjectSlotsByRoot, ctx);
	let slots = slotsByAgent.get(agent);
	if (!slots) { slots = new Map(); slotsByAgent.set(agent, slots); }
	return slots;
}
// 把刚拿到的引用交给 cordis：所有权唯一落在会话作用域的一个 effect 上（见文件上方「引用所有权」）。
// 两种不能接管的情形各用自己的凭据判定，不再共用一张表：
//   * 本代装饰器已被 HMR 卸载 → generation.active（这是插件代次的属性，不是会话的属性）；
//   * 会话作用域已销毁       → agentCtx.effect() 的 assertActive()（cordis 的职责，不自建）。
// effect() 本身是原子的：抛出时它没有登记任何 disposable，我们仍持有唯一的一份引用，直接归还；
// 成功时归还已经不可能丢。因此不再需要「从检查到记账之间不得有 await」这类只能靠注释约束的临界区。
function commitSharedConnection(ctx, agentCtx, agent, entry, generation) {
	if (!generation.active) {
		// 插件已卸载：这份连接不可能再被本代复用，直接销毁而不是进入空闲等待。
		void retireSharedConnection(ctx, entry);
		ctx.logger?.warn?.(`mcp-manager: 插件已卸载，放弃接管项目 MCP ${entry.serverName} 的共享连接引用`);
		return null;
	}
	const slots = agentSlotIndex(ctx, agent);
	const existing = slots.get(entry.key);
	if (existing) {
		if (existing.entry === entry) {
			// 同一会话对同一 connKey 重复 acquire：多出的引用当场归还，不积压。
			void releaseSharedConnection(ctx, entry);
			return existing;
		}
		// 同一 connKey 换了新连接（配置就地重载 / 按需重建）：走同一个搬运函数。
		moveSlotToConnection(ctx, existing, entry);
		// 槽位现在用的是"转移来的"那份额度，所以这次 acquire 多拿的一份要还掉。
		void releaseSharedConnection(ctx, entry);
		return existing;
	}
	const slot = { key: entry.key, entry, ctx, agentCtx, agent, toolDisposers: new Map(), release: undefined, disposed: false };
	try {
		slot.release = agentCtx.effect(() => () => disposeProjectSlot(slot), `mcp-manager.projectConn(${entry.serverName})`);
	} catch (error) {
		void releaseSharedConnection(ctx, entry);
		ctx.logger?.warn?.(`mcp-manager: 会话在项目 MCP ${entry.serverName} 建连期间已结束，已归还共享连接引用: ${error?.message ?? error}`);
		return null;
	}
	slots.set(entry.key, slot);
	return slot;
}
// 撤回一个 slot：撤投射 → 从遍历索引摘除 → 归还引用。返回 teardown promise 供 cordis 等待。
// 幂等由自身 disposed 标志与 cordis effect wrapper 的 runner.epoch 双重保证。
function disposeProjectSlot(slot) {
	if (slot.disposed) return undefined;
	slot.disposed = true;
	for (const dispose of slot.toolDisposers.values()) { try { dispose(); } catch { /* noop */ } }
	slot.toolDisposers.clear();
	const slotsByAgent = agentProjectSlotsByRoot.get(appRoot(slot.ctx));
	const slots = slotsByAgent?.get(slot.agent);
	if (slots?.get(slot.key) === slot) {
		slots.delete(slot.key);
		if (!slots.size) slotsByAgent.delete(slot.agent);
	}
	// 默认只归还引用（连接进入空闲等待）；插件卸载这类「没人会再复用」的场合由调用方标记 retire。
	return slot.retireOnDispose === true
		? retireSharedConnection(slot.ctx, slot.entry)
		: releaseSharedConnection(slot.ctx, slot.entry);
}
// 把某共享连接当前注册出的工具定义投射进该会话自己的 own 层；工具增减时幂等重算。
function syncSessionProjectTools(ctx, slot) {
	if (slot.disposed) return;
	const { entry, agentCtx } = slot;
	const tools = toolsServiceOf(ctx);
	const agentTools = agentCtx.tools;
	if (!tools || !agentTools || typeof agentTools.register !== "function") return;
	const prefix = `mcp__${entry.serverName}__`;
	const present = new Set();
	let failed = false;
	let schemas = [];
	// 与面板读同一份判定（含作用域故障记账），不另写一套「读空就当没有工具」的启发式。
	if (tools) schemas = readScopedToolSchemas(ctx, entry).schemas;
	for (const schema of schemas) {
		if (!schema.name.startsWith(prefix)) continue;
		present.add(schema.name);
		if (slot.toolDisposers.has(schema.name)) continue;
		let def;
		try {
			def = tools.get(schema.name, entry.scopeKey);
		} catch (error) {
			// 同一个「宿主工具视图不可用」类的问题，归到同一条诊断通道（否则会被上层的
			// reconcile catch 吞掉，变成「会话默默少工具」）。
			failed = true;
			recordWorkspaceMountError(entry.wsPath, entry.serverName, error);
			continue;
		}
		if (!def) continue;
		try {
			slot.toolDisposers.set(schema.name, agentTools.register(def));
		} catch (error) {
			failed = true;
			recordWorkspaceMountError(entry.wsPath, entry.serverName, error);
			ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${entry.serverName} 工具 ${schema.name} 注册失败: ${error?.message ?? error}`);
		}
	}
	// 只在本轮全部成功、且确实拿到了工具时才清除失败记录。放在循环里清会让前一个工具刚记下的
	// 失败被后一个工具的成功抹掉，于是面板看起来一切正常而会话实际缺工具。
	if (!failed && slot.toolDisposers.size) clearWorkspaceMountError(entry.wsPath, entry.serverName);
	// 撤掉已从共享连接消失的工具（服务器 tools/list_changed 或断连）。
	for (const [name, dispose] of slot.toolDisposers) {
		if (present.has(name)) continue;
		try { dispose(); } catch { /* noop */ }
		slot.toolDisposers.delete(name);
	}
}
// 撤回某 app root 下所有存活会话的项目工具投射并释放引用（插件 HMR/卸载时调用）。
// 不撤的话，运行中会话的工具定义仍指向已被销毁的共享连接（僵尸工具）。
// 走每个 slot 自己的 cordis disposer（官方幂等），于是会话之后正常销毁时不会重复释放。
function disposeAllProjectSlots(ctx) {
	const slotsByAgent = agentProjectSlotsByRoot.get(appRoot(ctx));
	const pending = [];
	if (slotsByAgent) {
		for (const slots of [...slotsByAgent.values()]) {
			for (const slot of [...slots.values()]) {
				try {
					// 插件卸载：本模块即将消失，没有谁会再来复用这些连接 —— 立刻销毁，而不是进入空闲等待。
					slot.retireOnDispose = true;
					const settled = typeof slot.release === "function" ? slot.release() : disposeProjectSlot(slot);
					if (settled) pending.push(Promise.resolve(settled));
				} catch (error) {
					ctx.logger?.error?.(`mcp-manager: 撤回项目 MCP ${slot.entry.serverName} 的会话投射失败: ${error?.message ?? error}`);
				}
			}
		}
	}
	// **没有会话持有**的连接（refs=0 的空闲保留态）在上面那条路里一个 slot 都没有，因此必须
	// 在这里单独收掉 —— 它是本功能特意制造出来的常态（最后一个会话结束 = 连接留着待用）。
	// 漏掉它的后果不是"多留一会儿"：模块级 bucket 会留在进程里，而这条 entry 的 fiber 已经随
	// 插件 fiber 一起被销毁（作用域 fiber 挂在插件 fiber 下），`released` 却仍是 false。
	// 于是 HMR 重装后的 acquire 会命中 `if (cell.entry)` 把这条**已死**的连接发给新会话
	//（fiber 已终态、零工具），而且它永远不会再被回收。所以卸载路径必须按 bucket 兜底。
	for (const cell of [...sharedConnBucket(ctx).values()]) {
		const entry = cell.entry;
		if (!entry || entry.refs > 0) continue;
		try {
			const settled = retireSharedConnection(ctx, entry);
			if (settled) pending.push(Promise.resolve(settled));
		} catch (error) {
			ctx.logger?.error?.(`mcp-manager: 卸载时销毁空闲连接 ${entry.serverName} 失败: ${error?.message ?? error}`);
		}
	}
	return pending.length ? Promise.all(pending) : undefined;
}
// 项目 MCP 是一份长驻共享连接，Host 侧可以枚举它的真实连接态（与全局 MCP 一致）：
// 该 (wsPath, serverName) 的共享作用域里注册了多少个工具、当前有几个会话在用。
// 未建连/建连中/释放中（refs 均为 0，即尚无会话持有）时 mounted=false。
// 传入 server 而不是 serverName：还要拿当前配置与建连时的指纹对比（同一个 isConfigStale），
// 好让诊断视图能如实说出「这条连接是旧配置建的」。注意它现在只是**瞬时**状态：写盘路径会立刻
// 就地重载，所以正常情况下它一直是 false；留着它是为了在重载失败/未及重载时仍能看出差异。
// phase 直接取 cordis fiber 的状态代号，交给 mcp-observability 的 deriveMcpPhase 判定——
// 项目行因此和全局行走同一套规则、同一个真相源，而不是再写一套日志启发式。
function workspaceConnectionStatus(ctx, wsPath, server) {
	const entry = sharedConnections.get(appRoot(ctx))?.get(connKeyOf(wsPath, server.name))?.entry;
	const duplicateOwners = duplicateServerNameOwners(ctx, wsPath, server.name);
	if (!entry) return { mounted: false, schemas: [], refs: 0, configStale: false, fiberState: undefined, duplicateOwners, scopeError: workspaceScopeErrorOf(wsPath, server.name) };
	const read = readScopedToolSchemas(ctx, entry);
	return {
		mounted: true,
		schemas: read.schemas,
		refs: entry.refs,
		configStale: isConfigStale(server, wsPath, entry),
		fiberState: entry.fiber?.state,
		duplicateOwners,
		scopeError: read.error,
	};
}
function workspaceScopeErrorOf(wsPath, serverName) {
	return workspaceScopeErrors.get(wsPath)?.get(serverName) ?? "";
}
// 跨连接的只读诊断视图。面板每行只看得见自己那一格（某项目某 server 的 refs 与失败原因），
// 看不到进程级的事实：一共有几条共享连接、有没有 refs 卡住不归零的僵尸。模块级表按 app root
// 分桶（WeakMap 本身不可枚举），但桶内是普通 Map，所以按 root 枚举可行，且这条路径全程只读，
// 不 acquire、不 release、不碰 fiber。
// 三种 cell 状态都如实出现：卡在建连中/释放中恰恰是最需要排障的形态，过滤掉就等于看不见。
// refs 与 sessions 分开给而不合成一个「健康」布尔：健康时两者相等；refs > sessions 就是漏了
// 引用（会话已销毁但引用没归还 → 连接永不释放，配置也永远刷不新），判定留给读的人。
async function projectConnectionsView(ctx) {
	const bucket = sharedConnections.get(appRoot(ctx));
	if (!bucket) return [];
	// OPT-15：一次视图用一个时间基准，同一屏里的「已释放 12.3s」不会各行差几十毫秒。
	const now = Date.now();
	const rows = [];
	for (const [key, cell] of [...bucket]) {
		const separator = key.indexOf("\u0000");
		const wsPath = key.slice(0, separator);
		const serverName = key.slice(separator + 1);
		const base = {
			wsPath,
			serverName,
			sessions: sessionSlotCount(ctx, key),
			duplicateOwners: duplicateServerNameOwners(ctx, wsPath, serverName),
		};
		// OPT-15：teardown 读数只从记录表取（只读，不 acquire/release/await teardown —— 本视图的
		// 只读性质不变）。记录表里没有就是 null，不为了「看起来完整」编一个零值。三条取值路径：
		//   释放中 → 「还在跑」的现算读数；未落定记录缺失（已被下一轮覆盖）则退到已落定终值。
		//   已就绪 → 只要已落定终值（「上次回收花了 x ms」），未落定的旧记录不该挂在它身上。
		//   其余   → null（没有可归属于这条连接 teardown 的事实）。
		const record = teardownRecordFor(ctx, key);
		const teardown = cell.disposing
			? (teardownLiveView(record, now) ?? teardownFinalView(record, now))
			: cell.entry ? teardownFinalView(record, now) : null;
		const entry = cell.entry;
		if (!entry) {
			// 还没有 entry：要么在建连，要么在释放。两者都没有连接态可读，configStale 无从判定。
			rows.push({ ...base, state: cell.disposing ? "disposing" : "connecting", refs: 0, toolCount: 0, fiberState: undefined, configStale: null, configError: "", scopeError: workspaceScopeErrorOf(wsPath, serverName), teardown });
			continue;
		}
		// configStale 与 toolCount 走面板那条同一个判定（workspaceConnectionStatus），不另写一套
		// 指纹比较——两套判定迟早会对同一条连接给出两种说法。
		const current = await currentServerSpec(ctx, wsPath, serverName);
		const status = current.server ? workspaceConnectionStatus(ctx, wsPath, current.server) : null;
		rows.push({
			...base,
			state: entry.released ? "disposing" : "ready",
			refs: entry.refs,
			// 空闲回收策略与当前是否处于空闲等待：面板据此区分「没人用但连接还在」与「连接没了」。
			idleTimeoutMs: idleTimeoutOf(entry),
			idle: entry.refs === 0 && entry.idleTimer !== undefined,
			toolCount: (status ? status.schemas : projectToolSchemasOf(ctx, entry)).length,
			fiberState: entry.fiber?.state,
			// 配置里已经没有这个 server（刚被移除），或读配置失败 → 无从判定，给 null 并带上原因，
			// 不伪造一个 false 说「配置没变」。
			configStale: status ? status.configStale : null,
			configError: current.error,
			scopeError: status ? status.scopeError : workspaceScopeErrorOf(wsPath, serverName),
			// OPT-15：已就绪的连接仍会带上一趟 teardown 的终值 —— 面板能说「上次回收花了 x ms」；
			// 超龄的终值由 teardownViewOf 折成 null（见 TEARDOWN_RECORD_STALE_MS）。
			teardown,
		});
	}
	return rows;
}
// 某 connKey 当前被多少个存活会话持有（遍历索引即事实来源：每个 slot 就是一个会话的投射）。
function sessionSlotCount(ctx, key) {
	const slotsByAgent = agentProjectSlotsByRoot.get(appRoot(ctx));
	if (!slotsByAgent) return 0;
	let count = 0;
	for (const slots of slotsByAgent.values()) if (slots.has(key)) count += 1;
	return count;
}
// 该项目当前磁盘配置里的这个 server（诊断视图专用）。读失败原样带回给调用方，不吞。
async function currentServerSpec(ctx, wsPath, serverName) {
	try {
		const config = await readWorkspaceConfigCached(ctx, wsPath);
		return { server: config.servers.find((server) => server.name === serverName), error: config.error || "" };
	} catch (error) {
		return { server: undefined, error: error?.message ?? String(error) };
	}
}
// 同一 app 内还有哪些项目在用这个 serverName。DSH 0.1.5 起这不是冲突（官方按注册作用域
// 判重，跨作用域同名合法），所以它是一条诊断事实而不是拦截条件；更早的宿主按全进程唯一
// 判定，同名才会真的启动失败——那时「和谁同名」就是根因，值得摆到面板上。
function duplicateServerNameOwners(ctx, wsPath, serverName) {
	const bucket = sharedConnections.get(appRoot(ctx));
	if (!bucket) return [];
	const owners = [];
	for (const cell of bucket.values()) {
		const entry = cell.entry;
		if (entry && entry.serverName === serverName && entry.wsPath !== wsPath) owners.push(entry.wsPath);
	}
	return owners;
}
// 某共享连接当前真实注册出的工具。它们在共享作用域层里，全局视图（allToolSchemas，不带
// 作用域）看不到，所以必须按作用域读——这也是面板能枚举项目 MCP 工具的唯一通路
// （mcp-registry.toolInventory 只认 loader 条目 + 全局视图）。
// 读取这里有两种失败，都不得静默：
//   1. 宿主视图抛错：契约变化或服务不可用——记下原因，不把空集当成「这个服务器没有工具」；
//   2. 工具落到了全局层：@deepseek-ai/dsh-scope 在宿主与插件之间解析成了两份模块实例，
//      作用域标签认不出来。这是真故障：工具会对所有会话、所有项目可见（隔离失效），
//      而作用域视图会**退回全局层**把它们读出来，于是面板显示「已连接 N 工具」——
//      比读空集隐蔽得多。所以判定必须直接对比全局视图：同名前缀的工具出现在全局视图里，
//      就说明它们不属于本作用域。
// 判定只在「没有同名全局条目、也没有其他项目同名」时成立，否则无法与「别人的同名实例
// 本来就在全局视图里」区分，此时宁可不断言。每个连接只判定一次（结论缓存在 entry 上），
// 面板每 5s 轮询因此不重复付这笔开销。
function readScopedToolSchemas(ctx, entry) {
	const tools = toolsServiceOf(ctx);
	const prefix = `mcp__${entry.serverName}__`;
	const view = scopedToolSchemas(tools, entry);
	const schemas = view.schemas.filter((schema) => schema.name.startsWith(prefix));
	if (view.error) {
		const message = `读取作用域工具视图失败：${view.error}`;
		recordWorkspaceScopeError(ctx, entry.wsPath, entry.serverName, message);
		return { schemas, error: message };
	}
	const verdict = scopeVerdict(ctx, entry);
	// 记下"这条连接曾经有工具"：终态判定（isDeadConnection）靠它区分「重连耗尽把工具注销了」
	// 与「这个服务器本来就没有工具」——后者不该被反复重建。
	if (schemas.length > 0) entry.hadTools = true;
	if (!verdict) {
		clearWorkspaceScopeError(entry.wsPath, entry.serverName);
		return { schemas, error: "" };
	}
	recordWorkspaceScopeError(ctx, entry.wsPath, entry.serverName, verdict);
	return { schemas, error: verdict };
}
// 某连接的「作用域是否真的隔离」结论，每个连接只算一次（undefined = 还没定论）。
function scopeVerdict(ctx, entry) {
	if (entry.scopeVerdict !== undefined) return entry.scopeVerdict;
	// 建连没结束之前定不了：工具还没注册完，此时全局视图里本来就不应该有它们。
	if (entry.fiber?.state !== FIBER_ACTIVE) return undefined;
	const leaked = leakedGlobalToolNames(ctx, entry);
	entry.scopeVerdict = leaked.length
		? `工具注册到了全局层而不是共享作用域层（${leaked.slice(0, 3).join("、")}${leaked.length > 3 ? " 等" : ""}）：@deepseek-ai/dsh-scope 在宿主与插件之间解析成了两份模块实例，作用域标签认不出来，请核对 DSH 依赖树`
		: "";
	return entry.scopeVerdict;
}
// 全局视图里出现了本 serverName 的工具——只在不存在同名实例时可判定。
function leakedGlobalToolNames(ctx, entry) {
	const name = entry.serverName;
	if (entriesForName(ctx, name).length) return [];
	// 官方 mcp-manager 托管的同名 server 也是全局实例：这时工具出现在全局视图是正常的。
	if (managedServers(ctx).some((server) => server.serverName === name)) return [];
	if (duplicateServerNameOwners(ctx, entry.wsPath, name).length) return [];
	const tools = toolsServiceOf(ctx);
	const prefix = `mcp__${name}__`;
	// 读不出来就不下结论（返回空 = 不断言），而不是把它当成「没有泄漏」。
	const view = allToolSchemas(tools);
	return view.schemas.filter((schema) => schema.name.startsWith(prefix)).map((schema) => schema.name);
}
function projectToolSchemasOf(ctx, entry) {
	return readScopedToolSchemas(ctx, entry).schemas;
}
// 枚举某项目 MCP 当前的工具（面板详情用）。优先按 (wsPath, serverName) 精确定位：serverName
// 的全 app 唯一性只在保存路径被校验，手工编辑 `.dsh/mcp.json` 能造出两个项目同名，按名字扫描
// 就会把另一个项目的工具显示到这里。wsPath 缺省时退回按名字取首个匹配（全局条目的调用方没有 wsPath）。
function workspaceToolSchemas(ctx, serverName, wsPath) {
	const bucket = sharedConnections.get(appRoot(ctx));
	if (!bucket) return [];
	if (wsPath) {
		const entry = bucket.get(connKeyOf(wsPath, serverName))?.entry;
		return entry ? projectToolSchemasOf(ctx, entry) : [];
	}
	for (const cell of bucket.values()) {
		if (cell.entry?.serverName === serverName) return projectToolSchemasOf(ctx, cell.entry);
	}
	return [];
}

function workspaceCacheGet(ctx, wsPath) { return workspaceConfigCache.get(appRoot(ctx))?.get(wsPath); }
function workspaceCacheSet(ctx, wsPath, entry) {
	const bucket = bucketOf(workspaceConfigCache, ctx);
	if (bucket.size >= WORKSPACE_CACHE_LIMIT && !bucket.has(wsPath)) bucket.delete(bucket.keys().next().value);
	bucket.set(wsPath, entry);
}
function workspaceCacheDelete(ctx, wsPath) {
	workspaceConfigCache.get(appRoot(ctx))?.delete(wsPath);
}
function withWorkspaceWrite(wsPath, operation) {
	const state = workspaceWriteEntry(wsPath);
	const run = async () => operation();
	const current = state.queue.then(run, run);
	state.queue = current.catch(() => {});
	return current;
}
function recordWorkspaceMountError(wsPath, serverName, error) {
	let byServer = workspaceMountErrors.get(wsPath);
	if (!byServer) { byServer = new Map(); workspaceMountErrors.set(wsPath, byServer); }
	byServer.set(serverName, error?.message ?? String(error));
}
function clearWorkspaceMountError(wsPath, serverName) {
	const byServer = workspaceMountErrors.get(wsPath);
	if (!byServer) return;
	byServer.delete(serverName);
	if (!byServer.size) workspaceMountErrors.delete(wsPath);
}
function workspaceMountErrorsView(wsPath) {
	const byServer = workspaceMountErrors.get(wsPath);
	if (!byServer) return [];
	return [...byServer.entries()].map(([serverName, error]) => ({ serverName, error }));
}
// 作用域故障与挂载失败并列但分开：挂载失败是本插件在 setup 阶段就挂不上，作用域故障是
// 「挂上了但工具不在共享作用域层」——两者的处置完全不同（看 DSH 依赖树 vs 看 MCP 配置）。
function recordWorkspaceScopeError(ctx, wsPath, serverName, message) {
	let byServer = workspaceScopeErrors.get(wsPath);
	if (!byServer) { byServer = new Map(); workspaceScopeErrors.set(wsPath, byServer); }
	byServer.set(serverName, message);
	warnDiagnosticOnce(ctx?.logger, `scope:${wsPath}\u0000${serverName}`, `mcp-manager: 项目 MCP ${serverName} 的作用域工具视图不可用：${message}`);
}
function clearWorkspaceScopeError(wsPath, serverName) {
	const byServer = workspaceScopeErrors.get(wsPath);
	if (!byServer) return;
	byServer.delete(serverName);
	if (!byServer.size) workspaceScopeErrors.delete(wsPath);
}
function workspaceScopeErrorsView(wsPath) {
	const byServer = workspaceScopeErrors.get(wsPath);
	if (!byServer) return [];
	return [...byServer.entries()].map(([serverName, error]) => ({ serverName, error }));
}
// restrict 失败此前只写进一个读不到的 logger，等于静默失败：用户点了屏蔽却毫无反馈，
// 也无从判断是没生效还是宿主拒绝。与挂载失败同样记为可观测状态。
function recordWorkspaceRestrictError(wsPath, deny, error) {
	workspaceRestrictErrors.set(wsPath, { deny, error: error?.message ?? String(error), ts: Date.now() });
}
function clearWorkspaceRestrictError(wsPath) {
	workspaceRestrictErrors.delete(wsPath);
}
function workspaceRestrictErrorView(wsPath) {
	return workspaceRestrictErrors.get(wsPath) ?? null;
}
// 该项目当前有多少个会话持有项目作用域。共享连接下它不再是“撞名”的诊断线索（已不可能
// 撞名），而是告知面板「这份连接当前被几个会话共用、何时会释放」——也就是配置何时才能生效。
// 按 wsPath 统计而不区分 app root：与 mountErrors 一致，诊断对象是项目目录本身。
function liveWorkspaceAgentCount(wsPath) {
	let count = 0;
	for (const state of agentWorkspaceStates.values()) if (state.wsPath === wsPath) count += 1;
	return count;
}

function canonicalWorkspacePath(path) {
	try { return realpathSync(path); } catch { return path; }
}
function workspaceRegistryOf(ctx) {
	const get = typeof ctx.get === "function" ? ctx.get.bind(ctx) : null;
	const registry = get && get("workspaceRegistry");
	return registry && typeof registry.list === "function" ? registry : null;
}
async function listWorkspaceRecords(ctx) {
	const registry = workspaceRegistryOf(ctx);
	if (!registry) return [];
	try { return registry.list() || []; }
	catch (error) {
		warnDiagnosticOnce(ctx?.logger, "workspaceRegistry.list()", `mcp-manager: 读取工作区注册表失败，项目标签页会显示为空：${error?.message ?? error}`);
		return [];
	}
}
async function readWorkspaceConfigCached(ctx, wsPath) {
	const filePath = join(wsPath, ...WORKSPACE_CONFIG_REL);
	let info;
	try {
		info = await stat(filePath);
	} catch (error) {
		if (error?.code === "ENOENT") {
			workspaceCacheDelete(ctx, wsPath);
			return { servers: [], exclude: [], error: "", missing: true };
		}
		throw error;
	}
	const stamp = workspaceWriteStamp(wsPath);
	const cached = workspaceCacheGet(ctx, wsPath);
	if (cached && cached.stamp === stamp && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.config;
	const config = await readWorkspaceConfig(wsPath, (path) => readFile(path, "utf8"));
	// 读盘期间又发生了写入：本次结果可能已陈旧，当次返回但不入缓存，下次重读。
	if (workspaceWriteStamp(wsPath) === stamp) workspaceCacheSet(ctx, wsPath, { stamp, mtimeMs: info.mtimeMs, size: info.size, config });
	return config;
}
async function writeWorkspaceConfigFile(wsPath, servers, exclude) {
	await writeWorkspaceConfig(
		wsPath,
		{ servers, exclude },
		(path, text) => writeFileAtomic(path, text, { mode: 0o600 }),
		(path, options) => mkdir(path, options),
	);
	// 写后自增写入代号：所有 app 的缓存条目下次读取时会因代号不符而失效，无需枚举缓存桶。
	workspaceWriteEntry(wsPath).stamp += 1;
}

// ---- agent setup 时挂载到 agent scope ----
function applyWorkspaceRestrict(ctx, agentCtx, agent, exclude) {
	const state = agentWorkspaceStates.get(agent);
	if (!state) return;
	// 归属判定与 toolInventory 一致：仅当某工具的唯一 owner 是被排除的 serverName 才拒绝，
	// 避免 serverName 含 `__` 时裸前缀匹配误伤其他服务器的同名工具。
	const globalNames = [...new Set([...allMcpEntries(ctx).map((entry) => entry.options.config.serverName), ...managedServers(ctx).map((server) => server.serverName)])];
	const excluded = new Set(exclude);
	const deny = [];
	const view = allToolSchemas(ctx.tools);
	// 读不到工具清单时不能当成「没有要屏蔽的」：那会把 restrictKey 记成空 deny 并从此不再重试。
	// 抛出由调用方记日志 + 下次变化重试，与修复前 schemas() 抛错的行为一致。
	if (view.error) throw new Error(`读取全局工具清单失败：${view.error}`);
	for (const schema of view.schemas) {
		const owners = globalNames.filter((name) => schema.name.startsWith(`mcp__${name}__`));
		if (owners.length === 1 && excluded.has(owners[0])) deny.push(schema.name);
	}
	deny.sort();
	// key 基于展开后的 deny 工具名：全局工具集变化或 exclude 变化都会触发重算。
	const key = JSON.stringify(deny);
	if (state.restrictKey === key) return;
	if (state.restrictDisposer) { try { state.restrictDisposer(); } catch { /* noop */ } state.restrictDisposer = undefined; }
	if (!deny.length) { state.restrictKey = key; clearWorkspaceRestrictError(state.wsPath); return; }
	try {
		state.restrictDisposer = agentCtx.tools.restrict({ deny });
		// 仅在 restrict 真正生效后记账：先记账会让抛错的这次被误认为已应用，
		// 之后同一 deny 因 key 命中被跳过，限制永远补不上。
		state.restrictKey = key;
		clearWorkspaceRestrictError(state.wsPath);
	} catch (error) {
		state.restrictKey = undefined;
		recordWorkspaceRestrictError(state.wsPath, deny, error);
		ctx.logger?.warn?.(`mcp-manager: restrict(${deny.join(", ")}) 失败: ${error?.message ?? error}`);
	}
}
// 重算 exclude 并写入会话作用域。工具清单是**每一步**重新组装的（assemblies 读的是作用域视图），
// 所以新的 deny 对运行中的会话在下一轮请求就生效 —— 不需要"等新会话"。
// 这里之所以还要在写盘后主动重算一次：`restrict()` 是**作用域层**上的登记，得有人把它写下去；
// 挂载时算的那一次只覆盖当时已知的工具名（MCP 仍在异步注册时可能还看不到），所以 tools/change
// 到达后也要重算。
// wsPath 省略时重算全部（tools/change 场景：全局工具集变了，所有会话的 deny 都要重新展开）。
async function reconcileWorkspaceRestricts(ctx, wsPath) {
	const root = appRoot(ctx);
	for (const [agent, state] of agentWorkspaceStates) {
		// 多 app 同进程：别拿其他 app 的全局工具集去展开本 app 会话的 deny。
		if (state.root !== root) continue;
		if (!agent?.ctx) continue;
		if (wsPath && state.wsPath !== wsPath) continue;
		try {
			const config = await readWorkspaceConfigCached(ctx, state.wsPath);
			applyWorkspaceRestrict(ctx, agent.ctx, agent, config.exclude);
		} catch { /* 下一次变化再重试 */ }
	}
}
// 工具集变化时重算所有存活会话的项目工具投射（共享连接异步就绪/重连/工具增减）。这是生产
// 上的主路径：真实 mcp-client 的 apply 在 cordis 的微任务里才跑、工具要等 connect + tools/list
// 才注册，所以 setup 当场投射到的往往是空集，全靠这里补。
// register() 自身会同步再发 tools/change（dsh-scope 的 ScopedLayers.effect 里 onChange 是同步
// emit），用重入守卫避免无限递归；标志按 app root 隔离。
const syncingProjectToolsByRoot = new WeakMap(); // appRoot -> boolean
function reconcileSessionProjectTools(ctx) {
	const root = appRoot(ctx);
	if (syncingProjectToolsByRoot.get(root)) return;
	syncingProjectToolsByRoot.set(root, true);
	try {
		const slotsByAgent = agentProjectSlotsByRoot.get(root);
		if (!slotsByAgent) return;
		for (const slots of [...slotsByAgent.values()]) {
			for (const slot of [...slots.values()]) {
				try { syncSessionProjectTools(ctx, slot); } catch { /* 下一次变化再试 */ }
			}
		}
	} finally {
		syncingProjectToolsByRoot.delete(root);
	}
}
// 挂载时把「等就绪」做成**有预算**的等待：预算内就绪 → 工具赶在首轮组装之前进声明
//（这是宿主自己的契约：mcp-client README 第一句就是 "The server's tools appear before the
// harness starts its first turn"）。超时不算失败、也不阻断会话：连接状态由 fiber 状态 + 工具数
// 如实呈现（面板显示「连接中…」或「连接失败」）。
// 预算是**一次挂载共享的总预算**（取各 server 的上限，而不是逐个相加）：否则 5 个连不上的服务器
// 会给每次会话创建加上 5 倍等待，正好和「不阻断」自相矛盾。按挂载顺序消耗，先到先得。
const DEFAULT_READY_TIMEOUT_MS = 5_000;
function readyTimeoutOf(server) {
	return server.readyTimeoutMs === undefined ? DEFAULT_READY_TIMEOUT_MS : server.readyTimeoutMs;
}
async function waitForConnectionReady(entry, deadline, signal) {
	if (entry.fiber === undefined) return 'ready';
	// 创建已被取消（宿主在 agent/created 载荷里给了 signal）：别再把这次创建按在预算上。
	if (signal?.aborted) return 'skipped';
	const remaining = deadline - Date.now();
	if (remaining <= 0) return 'timeout';
	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve('timeout'), remaining);
		timer.unref?.();
	});
	let resolveAbort;
	const onAbort = () => resolveAbort?.('skipped');
	const aborted = signal
		? new Promise((resolve) => { resolveAbort = resolve; signal.addEventListener("abort", onAbort, { once: true }); })
		: undefined;
	try {
		return await Promise.race([
			Promise.resolve(entry.fiber).then(() => 'ready', () => 'failed'),
			timeout,
			aborted,
		].filter(Boolean));
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}
// 会话记录 + 生命周期归属：同一会话只登记一次。配置变更后的 reconcile 会重跑挂载路径，
// 重复登记会把旧 state 连同它的 restrictDisposer 一起覆盖成孤儿（再也无人撤销那条 restrict）。
function ensureAgentWorkspaceState(ctx, agentCtx, agent, wsPath) {
	const existing = agentWorkspaceStates.get(agent);
	if (existing) return existing;
	// 不允许缺少 effect()：没有生命周期归属就宁可不挂项目 MCP。
	if (typeof agentCtx.effect !== "function") throw new Error("会话作用域没有 effect()，无法为项目 MCP 建立生命周期归属");
	agentCtx.effect(() => () => { agentWorkspaceStates.delete(agent); }, "mcp-manager.workspaceScope");
	const state = { root: appRoot(ctx), wsPath, restrictKey: undefined, restrictDisposer: undefined };
	agentWorkspaceStates.set(agent, state);
	return state;
}
// generation 是「本代挂载器还在管事吗」这一事实的唯一载体：installAgentRuntime 建立，
// cleanup（HMR/卸载）置为 false。它与「会话是否还活着」彻底分开——后者归 cordis。
// 挂载点是官方的 agent/created **串行监听器**（`@mode serial`）：宿主在创建事务里 await 它，
// 所有监听器跑完才释放排队输入，所以项目工具一定在首轮组装之前就位。
// 载荷里的 agent 公开 ctx 与 session（dsh-agent 的 Agent 接口），所以这里既能拿 cwd 判项目，
// 也能用 agent.ctx 建立作用域注册与生命周期归属——不再需要碰 agents.create/resume。
// 监听器**绝不抛错**：宿主的语义是「a listener failure rejects」，抛出去等于否决整个会话创建，
// 所以这里任何失败都只记账 + 告警，让会话照常开起来。
async function mountProjectMcpForAgent(ctx, agent, generation, options = {}) {
	// awaitReady=false 用在"会话已经活着、只是配置变了"的场合（reconcile）：那时没有"首轮"要保护，
	// 而逐个会话各等一次就绪预算会让一次面板保存阻塞 N×预算（3 个会话 + 不可达服务器 = 十几秒）。
	// 工具照样会到：连接就绪后 tools/change 会补投射。
	const awaitReady = options.awaitReady !== false;
	const signal = options.signal;
	const agentCtx = agent?.ctx;
	if (!agentCtx) {
		// 官方契约保证载荷里的 agent 带 ctx（Agent 接口公开 ctx 与 session）。拿不到只能是契约变了：
		// 明确告警后放行，不假装挂上了，也不拿自己的猜测去填一个 agent。
		ctx.logger?.warn?.("mcp-manager: agent/created 未提供 agent.ctx（dsh-agent 契约已变？），本次不挂载项目 MCP");
		return;
	}
	const cwd = agent.session?.header?.cwd;
	if (typeof cwd === "string" && cwd.length > 0) {
		const wsPath = canonicalWorkspacePath(cwd);
		try {
			// **先登记、再读配置**：项目 MCP 最常见的添加时机，正是这个项目已经开着会话、
			// 但还没有 `.dsh/mcp.json` 的时候（第一次加）。若这里因为 config.missing 跳过登记，
			// 之后面板写盘时的 reconcileWorkspaceConnections 就遍历不到这个会话（它只认
			// agentWorkspaceStates），新增的 server 只能等用户新开会话——正是 issue #6 的现象。
			// 登记只是记账，不建连、不注册工具；没有配置时它没有任何可观察副作用。
			// 会话记录只承载「本会话属于哪个项目 + restrict 展开到哪一步」。它不再是任何
			// 存活性凭据：共享连接的引用由 commitSharedConnection 交给 cordis 的 effect 持有。
			ensureAgentWorkspaceState(ctx, agentCtx, agent, wsPath);
			const config = await readWorkspaceConfigCached(ctx, wsPath);
			if (!config.error && !config.missing) {
				// 本次挂载的共享就绪预算（见 waitForConnectionReady）：取各 server 上限里的最大值，
				// 而不是逐个相加 —— 预算是给「这次会话创建」的，不是给每个 server 各发一份。
				let readyDeadline = Date.now();
				for (const server of config.servers) {
					if (server.disabled) continue;
					readyDeadline = Math.max(readyDeadline, Date.now() + readyTimeoutOf(server));
				}
				for (const server of config.servers) {
					if (server.disabled) continue;
					try {
						// 配置变了就**就地重载**（而不是继续复用旧连接）：这就是宿主对配置条目的既有
						// 语义（mcp-client README："Editing the configuration entry reloads the server
						// connection in place, and unchanged names stay unchanged"）。工具名是
						// (serverName, rawName) 的纯函数，所以重载不会让会话历史/权限规则失效。
						// 挂载路径上做这件事，是为了让「手改 .dsh/mcp.json」也在下一次挂载时被采纳
						//（面板写盘那条路径另有 reconcile 立刻对齐）。
						// 两条"要换掉旧连接"的理由，都必须把它交出来：配置变了（就地重载），
						// 或上一轮重连已经耗尽（按需重建）。**丢掉这个返回值就是 bug** ——
						// 后面的 repointConnectionSlots 拿不到旧 entry，同项目其他存活会话的槽位
						// 就会一直指向已销毁的连接，永久读不到工具（只有正在挂载的这个被顺带修好）。
						const dead = await retireDeadConnection(ctx, wsPath, server);
						const previous = dead ?? (await retireStaleConnection(ctx, wsPath, server));
						// 共享连接：每 (wsPath, serverName) 全 app 只挂一份官方 mcp-client，所以 serverName
						// 只登记一次——同项目再开多少个会话都不会再撞名。
						const entry = await acquireSharedConnection(ctx, wsPath, server);
						// 就地重载：把其余会话的槽位一起改指新连接，否则旧 scope 一销毁，它们的投射
						// 就会读到空集，随后 tools/change 的幂等重算会把工具全撤掉。
						if (previous) repointConnectionSlots(ctx, previous, entry);
						// 提交：把引用交给 cordis。会话在建连期间被销毁、或本插件已 HMR 卸载时返回 null，
						// 引用已在里面归还。
						const slot = commitSharedConnection(ctx, agentCtx, agent, entry, generation);
						if (!slot) break;
						if (server.failOnStartupError) {
							// 与 mcp-client 全局语义一致：显式要求“启动失败阻止”的服务器等待就绪。
							// 这条等待是用户显式选择的，不受共享预算约束。
							try {
								await entry.fiber;
								clearWorkspaceMountError(wsPath, server.name);
							} catch (error) {
								recordWorkspaceMountError(wsPath, server.name, error);
								ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 启动失败: ${error?.message ?? error}`);
							}
						} else {
							// 默认路径：在共享预算内等就绪，好让工具赶在首轮组装之前进声明
							//（宿主契约：tools appear before the harness starts its first turn）。
							const outcome = awaitReady ? await waitForConnectionReady(entry, readyDeadline, signal) : 'skipped';
							if (outcome === 'ready') {
								clearWorkspaceMountError(wsPath, server.name);
							} else if (outcome === 'timeout' || outcome === 'skipped') {
								// 没等到（或不打算等）就先放行；就绪后由 tools/change 补投射。
								void Promise.resolve(entry.fiber).then(
									() => clearWorkspaceMountError(wsPath, server.name),
									(error) => {
										recordWorkspaceMountError(wsPath, server.name, error);
										ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 加载失败: ${error?.message ?? error}`);
									},
								);
							} else {
								recordWorkspaceMountError(wsPath, server.name, new Error(`共享连接启动失败（fiber ${entry.fiber?.state}）`));
								ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 启动失败`);
							}
						}
						// 把当前已注册的工具投射进本会话 own 层（通常为空，等 tools/change 补）。
						syncSessionProjectTools(ctx, slot);
					} catch (error) {
						recordWorkspaceMountError(wsPath, server.name, error);
						ctx.logger?.warn?.(`mcp-manager: 项目 MCP ${server.name} 挂载失败: ${error?.message ?? error}`);
					}
				}
				applyWorkspaceRestrict(ctx, agentCtx, agent, config.exclude);
			}
		} catch (error) {
			ctx.logger?.warn?.(`mcp-manager: 项目 MCP 作用域初始化失败 ${cwd}: ${error?.message ?? error}`);
		}
	}
}
// 安装：一个 agent/created 串行监听器（挂载）+ 一个 tools/change 监听器（重算投射与 restrict），
// 两者的生命周期都挂在本代 effect 上。
//
// 为什么不包装宿主的 agents.create/resume（那条路已删除）：agent/created 本来就是**被 await 的
// 串行事件** —— 宿主在创建事务里 await 它，所有监听器跑完才释放排队输入，所以「首轮之前就绪」由
// 官方契约保证，不需要改写宿主服务，也不再依赖 cordis 的 proxy 赋值语义（旧实现自己把那条依赖
// 标注为“值得付的代价”）。
// 旧注释曾断言该事件是 fire-and-forget，那是对的结论错的对象：fire-and-forget 的是**同步的**
// `sessions.announce()`；`agents.announce()` 是 `await ctx.serial(carrier, 'agent/created', …)`，
// 并且监听器抛错会否决创建（见下面挂载处的边界处理）。
function installAgentRuntime(ctx) {
	if (typeof ctx.on !== "function") throw new Error("mcp-manager: 宿主 context 没有 on()，无法订阅 agent/created");
	if (typeof ctx.effect !== "function") throw new Error("mcp-manager: 宿主 context 没有 effect()，无法为项目 MCP 挂载器建立生命周期归属");
	// 本代挂载器的令牌：飞行中的挂载靠它判断「我还该不该接管资源」（HMR/卸载后即失效）。
	const generation = { active: true };
	let disposeAgentCreated;
	let disposeToolsChange;
	const cleanup = () => {
		if (!generation.active) return undefined;
		generation.active = false;
		try { disposeAgentCreated?.(); } catch { /* noop */ }
		try { disposeToolsChange?.(); } catch { /* noop */ }
		// HMR/卸载：本 app 的会话不再由本模块管理，必须全部撕干净，否则运行中会话会留下指向已
		// 销毁连接的僵尸工具、以及再也无人重算的 restrict（旧模块的 agent 级清理只在会话销毁时
		// 才跑，而那时旧模块已经不在了）。teardown promise 交回 cordis 等待。
		const root = appRoot(ctx);
		// 本 app root 的共享状态（连接、会话记录、投射）**归当前代次所有**，这三件销毁动作
		// 必须共用同一条归属判定，否则就是自相矛盾：`activeGenerationByRoot` 若真会新旧重叠
		// （令牌只删自己那一份就是为了防它），那么被取代的旧代在这里无条件抹掉会话记录与投射，
		// 就把**存活代**的工具连带撕掉了 —— 会话还在跑，却再也读不到项目工具，而且新的那一代
		// 找不到会话记录、reconcile 从此不再对齐（remounted=0）。
		// 所以：令牌已易主且新代仍活着 ⇒ 旧代只收回自己的订阅，不碰共享状态；
		// 新代自己卸载时会走同一段代码把它们收干净（同 app root 的连接也被它继承，不会漏）。
		const current = activeGenerationByRoot.get(root);
		if (current !== undefined && current !== generation && current.active) {
			return undefined;
		}
		// 只删自己那一份：每个 app root 只有一个令牌槽位，若新旧两代短暂重叠（HMR 先装后卸），
		// 旧代无条件删除会把新代的令牌清掉 —— 症状是配置对齐静默失效（reconcile 找不到代次就早退）。
		if (activeGenerationByRoot.get(root) === generation) activeGenerationByRoot.delete(root);
		for (const [agent, state] of agentWorkspaceStates) {
			if (state.root !== root) continue;
			if (state.restrictDisposer) { try { state.restrictDisposer(); } catch { /* noop */ } }
			agentWorkspaceStates.delete(agent);
		}
		return disposeAllProjectSlots(ctx);
	};
	// 生命周期归属先建立、再订阅事件：反过来的话，effect() 抛出（fiber 已 inactive）就会留下一个
	// 被死插件永久持有的监听器，而且再也没有重新安装的机会。
	// 不接 ctx.effect 的返回值：cleanup 由 fiber 持有，本函数另外把同一个 cleanup 交回给
	// 调用方（末尾 return cleanup），两个入口都幂等，没必要再存一份 disposer。
	ctx.effect(() => () => cleanup(), "mcp-manager.agentRuntime");
	activeGenerationByRoot.set(appRoot(ctx), generation);
	try {
		disposeAgentCreated = ctx.on("agent/created", async (payload) => {
			// 边界（显式且必须）：宿主把本监听器的抛错当作「否决这次会话创建」。一个连不上的 MCP
			// 服务器绝不能把用户挡在会话门外，所以这里把一切错误吞成日志——挂载失败本身由
			// mountProjectMcpForAgent 逐 server 记账（面板可见），不靠抛错表达。
			// 载荷**不在参数位置上解构**：解构发生在 try 之前，一个 null/undefined 载荷就会让本
			// 监听器 reject，正好破坏这条边界。签名只声明"有个载荷"，取值放在 try 里面。
			const payloadAgent = payload?.agent;
			try {
				await mountProjectMcpForAgent(ctx, payloadAgent, generation, { signal: payload?.signal });
			} catch (error) {
				ctx.logger?.error?.(`mcp-manager: agent/created 挂载流程异常（已吞掉，不阻断会话创建）: ${error?.message ?? error}`);
			}
		});
		disposeToolsChange = ctx.on("tools/change", () => {
			reconcileSessionProjectTools(ctx);
			return reconcileWorkspaceRestricts(ctx);
		});
	} catch (error) {
		// 订阅中途失败：先把已经建立的订阅收回去（cleanup 自身置 generation.active = false，
		// 也是幂等的），再让错误浮出去，不静默半装配状态。
		cleanup();
		throw error;
	}
	return cleanup;
}

export {
	canonicalWorkspacePath,
	installAgentRuntime,
	listWorkspaceRecords,
	liveWorkspaceAgentCount,
	projectConnectionsView,
	readWorkspaceConfigCached,
	reconcileWorkspaceConnections,
	reconcileWorkspaceRestricts,
	reconnectWorkspaceServer,
	resolveSessionWorkspace,
	withWorkspaceWrite,
	workspaceConnectionStatus,
	workspaceMountErrorsView,
	workspaceRestrictErrorView,
	workspaceScopeErrorsView,
	workspaceToolSchemas,
	writeWorkspaceConfigFile,
};
