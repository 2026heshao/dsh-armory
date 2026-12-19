// T02（R1/R2/R3）连接器元数据投影的守护套件：
//   R1 —— auth_injection_rules 解析与按连接器命中（X9：只展示，绝不注入）
//   R2 —— visible_in 标签透传与本地筛选
//   R3 —— examples 优先、description 兜底的展示文案
// 全部纯函数：零网络、零真实 ~/.dsh、零文件写盘（wb-market.js 里的远端解析入口
// 在 wbConnectorCatalog 内部，本套件直接对投影函数构造 connectors.json 样例真跑）。
import { readFile } from "node:fs/promises";
import { injectionRuleNote, visibleInOf, matchesVisibleIn, displayCopyOf, normalizeConnectorServerName } from "../lib/wb-market.js";

let failed = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failed += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

// ── R1：auth_injection_rules 命中/未命中/畸形 ─────────────────────────────
const indexWithRules = {
  connectors: [],
  auth_injection_rules: [
    { id: "rule-a", applies_to_connectors: ["tencent-docs", "notion"] },
    { id: "rule-b", applies_to_connectors: ["notion"] },
    "not-an-object", // 畸形元素：必须被过滤，不影响计数
    null,
    { id: "rule-empty" }, // 缺 applies_to_connectors：不命中任何连接器
  ],
};
{
  const hit = injectionRuleNote(indexWithRules, "tencent-docs");
  ok("R1 命中：tencent-docs 计 1 条规则", hit.count === 1);
  ok("R1 命中文案：写明「不代注入」边界", hit.note.includes("不代注入") && hit.note.includes("1 条"));
  const miss = injectionRuleNote(indexWithRules, "unknown-connector");
  ok("R1 未命中：count=0 且 note 为空串", miss.count === 0 && miss.note === "");
  ok("R1 畸形规则元素被过滤：notion 只命中 2 条（畸形串/null 不计入）", injectionRuleNote(indexWithRules, "notion").count === 2);
  ok("R1 rules 缺 applies_to_connectors：不命中", injectionRuleNote(indexWithRules, "").count === 0);
  // 索引整体畸形：任何形状都不抛错。
  for (const [label, idx] of [["null 索引", null], ["数组索引", []], ["字符串索引", "bad"], ["无规则键", {}]]) {
    let threw = false;
    let result = null;
    try { result = injectionRuleNote(idx, "tencent-docs"); } catch { threw = true; }
    ok(`R1 索引畸形（${label}）不抛错且回落 0 条`, !threw && result.count === 0);
  }
  // 连接器 id 畸形同理。
  ok("R1 连接器 id 畸形（null/空串）回落 0 条", injectionRuleNote(indexWithRules, null).count === 0
    && injectionRuleNote(indexWithRules, "").count === 0);
}

// ── R2：visible_in 透传与筛选 ─────────────────────────────────────────────
{
  ok("R2 透传：字符串数组原样保留（trim 空白）", JSON.stringify(visibleInOf({ visible_in: [" workbuddy ", "cline", ""] })) === JSON.stringify(["workbuddy", "cline"]));
  ok("R2 缺失字段 → []", JSON.stringify(visibleInOf({})) === "[]");
  ok("R2 null/数组/字符串等畸形 → []", visibleInOf({ visible_in: null }).length === 0
    && visibleInOf({ visible_in: "workbuddy" }).length === 0
    && visibleInOf(null).length === 0);
  ok("R2 元素畸形（数字/null）被剔除", JSON.stringify(visibleInOf({ visible_in: ["workbuddy", 3, null] })) === JSON.stringify(["workbuddy"]));

  // 筛选语义：selected 为空 = 全过；行未标 = 不过滤该行；命中要求**全部** selected 都在。
  ok("R2 筛选：未选任何标签 → 全部通过", matchesVisibleIn(["workbuddy"], []) && matchesVisibleIn([], []));
  ok("R2 筛选：行未标 visible_in → 不受筛选（上游没标当全可见）", matchesVisibleIn([], ["cline"]));
  ok("R2 筛选：单标签命中/未命中", matchesVisibleIn(["workbuddy", "cline"], ["cline"]) && !matchesVisibleIn(["workbuddy"], ["cline"]));
  ok("R2 筛选：多标签要求全部命中（AND）", matchesVisibleIn(["workbuddy", "cline"], ["workbuddy", "cline"]) && !matchesVisibleIn(["workbuddy"], ["workbuddy", "cline"]));
  ok("R2 筛选：大小写不敏感", matchesVisibleIn(["WorkBuddy"], ["workbuddy"]));
  ok("R2 筛选：selected 畸形（非数组）安全放行", matchesVisibleIn(["workbuddy"], "workbuddy"));
}

// ── R3：examples 优先与语言回退 ───────────────────────────────────────────
{
  const zhFirst = displayCopyOf({
    examples_zh: ["示例一", "示例二"],
    examples_en: ["example one"],
    description_zh: "中文描述",
    description_en: "english description",
  });
  ok("R3 examples_zh 优先：正文取 examples、from=examples", zhFirst.from === "examples" && zhFirst.body === "示例一\n示例二" && zhFirst.examples.length === 2);
  const enOnly = displayCopyOf({ examples_en: ["example one", "example two"], description_zh: "中文描述" });
  ok("R3 缺 zh examples 回落 examples_en", enOnly.from === "examples" && enOnly.body === "example one\nexample two");
  const descOnly = displayCopyOf({ description_zh: "中文描述", description_en: "english" });
  ok("R3 无 examples 回落 description（zh 优先）", descOnly.from === "description" && descOnly.body === "中文描述" && descOnly.examples.length === 0);
  const enDescOnly = displayCopyOf({ description_en: "english only" });
  ok("R3 无 zh description 回落 description_en", enDescOnly.body === "english only");
  const bare = displayCopyOf({});
  ok("R3 全缺 → 空串、from 空", bare.body === "" && bare.from === "");
  ok("R3 畸形入参（null/数组/数字 examples）不抛错、回落 description",
    displayCopyOf(null).body === "" && displayCopyOf({ examples_zh: [1, null, "好的"], description: "兜底" }).body === "好的"
    && displayCopyOf({ examples_zh: "不是数组", description: "兜底" }).body === "兜底");
  ok("R3 description 字段兜底序 zh → 裸 description → en", displayCopyOf({ description: "裸描述", description_en: "en" }).body === "裸描述");
  // issue #9：英文投影不能只是换字段名——examples 才是正文优先来源，必须一起切。
  const enCopy = displayCopyOf({
    examples_zh: ["示例一"],
    examples_en: ["example one"],
    description_zh: "中文描述",
    description_en: "english description",
  }, true);
  ok("R3 英文投影：examples_en 优先，from=examples", enCopy.from === "examples" && enCopy.body === "example one", enCopy.body);
  const enDesc = displayCopyOf({ description_zh: "中文描述", description_en: "english description" }, true);
  ok("R3 英文投影：无英文 examples 时 description_en 优先", enDesc.from === "description" && enDesc.body === "english description", enDesc.body);
  ok("R3 英文投影：中文 examples 不压过现成的英文 description",
    displayCopyOf({ examples_zh: ["中文示例"], description_en: "english description" }, true).body === "english description");
  // 完全没有英文时不在数据层硬塞中文：返回空串，由 UI 决定占位还是回落。
  ok("R3 英文投影：缺英文时返回空串（UI 负责占位）",
    displayCopyOf({ description_zh: "中文描述", examples_zh: ["中文示例"] }, true).body === "");
}

// ── R4：连接器目录 serverName 归一（issue #42）────────────────────────────────
{
  ok("R4 合法名原样保留", normalizeConnectorServerName("camscanner-mcp") === "camscanner-mcp");
  ok("R4 剥离 connector: 前缀", normalizeConnectorServerName("connector:camscanner-mcp") === "camscanner-mcp");
  ok("R4 前后空白一并清掉", normalizeConnectorServerName(" connector:crm-data-gateway ") === "crm-data-gateway");
  ok("R4 只剥一层前缀，不做其他改名", normalizeConnectorServerName("connector:connector:x") === "connector:x");
  ok("R4 剥完为空时原样返回（让导入层照常报错）", normalizeConnectorServerName("connector:") === "connector:");
  ok("R4 其他非法名（中文/超长）不擅改", normalizeConnectorServerName("云图外贸工作台") === "云图外贸工作台");
  ok("R4 空值不抛错", normalizeConnectorServerName(null) === "" && normalizeConnectorServerName(undefined) === "");
  // 接线针：预览入口必须真的调用归一；反向自测证明旧直通写法会失配。
  const marketSource = await readFile(new URL("../lib/wb-market.js", import.meta.url), "utf8");
  ok("R4 wbConnectorPreview 走归一函数",
    /servers\[normalizeConnectorServerName\(key\)\] = value/.test(marketSource));
  const naiveSource = marketSource.replace("servers[normalizeConnectorServerName(key)] = value", "servers[key] = value");
  ok("R4 反向自测：旧直通写法会让接线针变红",
    !/servers\[normalizeConnectorServerName\(key\)\] = value/.test(naiveSource));
}

console.log(failed === 0 ? "WB-CONNECTOR-META PASS" : `${failed} CHECK(S) FAILED`);
process.exitCode = failed === 0 ? 0 : 1;
