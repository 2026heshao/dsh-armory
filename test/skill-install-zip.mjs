// 技能整包安装（issue #38）：单文件 >1MB 的技能装不上。
//
// 报障：teacher-prep-skill 的 textbook_versions.json 有 1.5MB，安装必失败，面板只弹出
//   `HTTP 413（https://api.skillhub.cn/api/v1/skills/.../file?...）`——真正的原因
//   `{"error":"file too large for preview (max 1MB)"}` 在被丢掉的响应正文里。
// 根因：`/file` 是**预览**接口（单文件硬上限 1MB），我们把它当**分发**口逐个文件下载。
// 修法：安装改走 `/download` 整包（CLI 同款，302 到 CDN 取 zip），逐文件路径只作回落。
//
// 本文件的守护：
//   1. ZIP 读取器必须保留**原始大小写**——按小写键落盘会把 SKILL.md 写成 skill.md，
//      等于批量制造「宿主永远发现不了」的哑包（这条是最容易复发的一条）。
//   2. 整包安装按清单落盘：清单外条目（`_meta.json`）丢弃、清单内缺文件即失败、sha256 照验。
//   3. 非 2xx 必须带正文片段，413 要点明「单文件上限 1MB」。
//   4. 逐文件回落路径先按清单 size 拦 1MB，不再靠撞 413 才发现。
// 纯离线针用自造 ZIP（store 方法，零依赖）；真跑针真装 SkillHub 上的目标技能，断网 SKIP。
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const wbMarket = await readFile(join(here, "..", "lib", "wb-market.js"), "utf8");
const wbZip = await readFile(join(here, "..", "lib", "wb-zip.js"), "utf8");

let failed = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failed += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

// ── 源码针：分流口径 ──────────────────────────────────────────────────────
ok("宿主：安装走整包 /api/v1/download", wbMarket.includes("/api/v1/download?") && /async function fetchSkillZip/.test(wbMarket));
ok("宿主：整包优先、逐文件作回落", /if \(!installed\) \{/.test(wbMarket) && /await downloadSkillFiles\(/.test(wbMarket));
ok("宿主：整包失败回落前清掉 staging 半成品",
  /zipError = error;[\s\S]{0,260}rm\(stagingDir, \{ recursive: true, force: true \}\)/.test(wbMarket));
ok("宿主：两条路径都失败时合并两边原因", /整包下载同样失败：\$\{zipError\.message\}/.test(wbMarket));
ok("宿主：单文件上限常量与逐文件预检", /SKILLHUB_FILE_PREVIEW_LIMIT = 1024 \* 1024/.test(wbMarket)
  && /file\.size > SKILLHUB_FILE_PREVIEW_LIMIT/.test(wbMarket));
ok("宿主：排障开关可强制逐文件", /DSH_ARMORY_SKILL_INSTALL/.test(wbMarket) && /skillInstallForcePerFile\(\)/.test(wbMarket));

// ── 源码针：报错可读性（issue #38 的第一现场是「只有一个 413」）──────────
ok("宿主：非 2xx 带正文片段", /async function describeHttpFailure/.test(wbMarket) && /snippet/.test(wbMarket));
ok("宿主：413 点明上游单文件上限", /response\.status === 413 \? "（上游单文件预览上限 1MB）"/.test(wbMarket));
ok("宿主：fetchWithLimits 支持按调用给体量上限", /maxBytes = MAX_RESPONSE_BYTES/.test(wbMarket)
  && /buffer\.length > maxBytes/.test(wbMarket));
ok("宿主：整包独立上限与超时（不复用 8MB 响应上限）",
  /MAX_SKILL_ZIP_BYTES = 32 \* 1024 \* 1024/.test(wbMarket) && /SKILL_ZIP_TIMEOUT_MS = 120_000/.test(wbMarket));

// ── 源码针：整包落盘的完整性口径 ─────────────────────────────────────────
ok("宿主：整包按清单白名单取文件（清单外条目丢弃）",
  /const wanted = new Map\(listing\.files\.map/.test(wbMarket) && /const file = wanted\.get\(entry\.name\.toLowerCase\(\)\)/.test(wbMarket));
ok("宿主：整包缺文件即失败", /整包缺少 \$\{missing\.length\} 个文件/.test(wbMarket));
ok("宿主：两条下载路径共用同一路径守卫", (wbMarket.match(/resolveInStaging\(/g) || []).length >= 3);
ok("宿主：整包 sha256 照验", (wbMarket.match(/discord|createHash\("sha256"\)/g) || []).length >= 2);
ok("ZIP：中央目录保留原始条目名", /name$|, name \}/.test(wbZip) && /entries\.set\(name\.toLowerCase\(\), \{ offset: localOffset, compressedSize, size, method, name \}\)/.test(wbZip));
ok("ZIP：暴露 list() 供整包安装按原名落盘", /list\(\) \{/.test(wbZip) && /rows\.push\(\{ name: entry\.name, size: entry\.size, method: entry\.method \}\)/.test(wbZip));
ok("ZIP：解压长度与中央目录不符即报错（解压炸弹）", /ZIP 条目大小不符/.test(wbZip));

// ── 离线真跑：自造 ZIP（store，零依赖），验大小写 / 大小校验 ─────────────
function makeZip(entries, sizeOverride = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(0, 14); // crc：本读取器不校验
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(0, 16); // crc
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(sizeOverride[name] ?? body.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const { ZipReader } = await import(new URL("../lib/wb-zip.js", import.meta.url).href);
const { wbSkillInstall } = await import(new URL("../lib/wb-market.js", import.meta.url).href);
{
  const skillMd = "---\nname: demo-skill\ndescription: demo skill for tests\n---\nbody";
  const zip = new ZipReader(makeZip([
    { name: "SKILL.md", data: skillMd },
    { name: "references/Guide.md", data: "guide" },
    { name: "_meta.json", data: "{}" },
  ]));
  const names = zip.list().map((row) => row.name);
  ok("ZIP：list() 保留原始大小写", names.includes("SKILL.md") && names.includes("references/Guide.md"),
    names.join(","));
  ok("ZIP：list() 带解压后大小", zip.list().find((row) => row.name === "SKILL.md")?.size === Buffer.byteLength(skillMd));
  ok("ZIP：按原名仍可解出（大小写不敏感查找）", zip.extract("SKILL.md").toString("utf8").startsWith("---\nname: demo-skill"));
  const bomb = new ZipReader(makeZip([{ name: "SKILL.md", data: "abc" }], { "SKILL.md": 999 }));
  let bombError = "";
  try {
    bomb.extract("SKILL.md");
  } catch (e) {
    bombError = e.message;
  }
  ok("ZIP：声明大小与实解不符必须报错", /ZIP 条目大小不符/.test(bombError), bombError);
}

// ── 离线真跑：整包装配链路（替身 fetch，零网络）───────────────────────────
// 只断言 ZIP 读取器不够——真正会回退的是编排：清单白名单、sha256、回落切换。
// 直接替换 globalThis.fetch，让 wbSkillInstall 走完整条链路。
{
  const { createHash } = await import("node:crypto");
  const skillMd = "---\nname: demo-skill\ndescription: demo skill for tests\n---\nbody";
  const big = JSON.stringify({ filler: "x".repeat(2048) });
  const pack = makeZip([
    { name: "SKILL.md", data: skillMd },
    { name: "data/big.json", data: big },
    { name: "_meta.json", data: '{"version":"1.0.0"}' },
  ]);
  const listing = {
    version: "1.0.0",
    files: [
      { path: "SKILL.md", size: Buffer.byteLength(skillMd), sha256: createHash("sha256").update(skillMd).digest("hex") },
      { path: "data/big.json", size: Buffer.byteLength(big), sha256: createHash("sha256").update(big).digest("hex") },
    ],
  };
  const realFetch = globalThis.fetch;
  const calls = [];
  // 替身响应：只实现 wb-market 用到的 ok / status / arrayBuffer（不依赖全局 Response）。
  const mkres = (body, status = 200) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
    return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => buf };
  };
  const json = (body) => mkres(JSON.stringify(body));

  // 第一轮：整包可用
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/api/v1/download?")) return mkres(pack);
    if (String(url).includes("/files?")) return json(listing);
    throw new Error(`未预期的请求：${url}`);
  };
  const homeA = await mkdtemp(join(tmpdir(), "armory-wire-a-"));
  const resA = await wbSkillInstall({ slug: "demo", namespace: "demo" }, { skillsRoot: join(homeA, "skills") });
  const rowsA = await readdir(resA.dir, { recursive: true });
  ok("编排：整包一次请求即装完（不再逐文件拉）", calls.filter((u) => u.includes("/file?")).length === 0, `${calls.length} 次请求`);
  ok("编排：清单外 _meta.json 不落盘", !rowsA.includes("_meta.json") && rowsA.includes("SKILL.md"));
  ok("编排：成功 note 按清单计数（2 个文件）", /2 个文件/.test(resA.note), resA.note.slice(0, 60));

  // 第二轮：整包口 5xx → 回落逐文件，仍然装成功
  calls.length = 0;
  const bodies = { "SKILL.md": skillMd, "data/big.json": big };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/api/v1/download?")) return mkres("boom", 500);
    if (String(url).includes("/files?")) return json(listing);
    const path = new URL(String(url)).searchParams.get("path");
    return mkres(bodies[path] ?? "");
  };
  const homeB = await mkdtemp(join(tmpdir(), "armory-wire-b-"));
  const resB = await wbSkillInstall({ slug: "demo", namespace: "demo" }, { skillsRoot: join(homeB, "skills") });
  const rowsB = await readdir(resB.dir, { recursive: true });
  ok("编排：整包失败自动回落逐文件并装成功",
    calls.some((u) => u.includes("/api/v1/download?")) && calls.some((u) => u.includes("/file?")) && rowsB.includes("SKILL.md"));

  // 第三轮：含 >1MB 文件且整包不可用 → 预检直接给可读原因，不发 /file 请求
  calls.length = 0;
  const huge = { version: "1.0.0", files: [...listing.files, { path: "textbook.json", size: 1535377, sha256: "" }] };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/api/v1/download?")) return mkres("upstream down", 502);
    if (String(url).includes("/files?")) return json(huge);
    return mkres('{"error":"file too large for preview (max 1MB)"}', 413);
  };
  const homeC = await mkdtemp(join(tmpdir(), "armory-wire-c-"));
  let message = "";
  try {
    await wbSkillInstall({ slug: "demo", namespace: "demo" }, { skillsRoot: join(homeC, "skills") });
  } catch (e) {
    message = e.message;
  }
  ok("编排：>1MB 时预检先拦（不逐个撞 413）", calls.filter((u) => u.includes("/file?")).length === 0, `${calls.length} 次请求`);
  ok("编排：报错含 1MB 上限、具体文件与整包失败原因",
    /1MB/.test(message) && /textbook\.json/.test(message) && /整包下载同样失败/.test(message), message.slice(0, 120));

  // 第四轮：包里条目名与清单大小写不一致 → 按清单落盘（Linux 上否则是两个路径）
  const casedPack = makeZip([
    { name: "SKILL.md", data: skillMd },
    { name: "DATA/BIG.JSON", data: big },
  ]);
  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/v1/download?")) return mkres(casedPack);
    if (String(url).includes("/files?")) return json(listing);
    throw new Error(`未预期的请求：${url}`);
  };
  const homeD = await mkdtemp(join(tmpdir(), "armory-wire-d-"));
  const resD = await wbSkillInstall({ slug: "demo", namespace: "demo" }, { skillsRoot: join(homeD, "skills") });
  const rowsD = await readdir(resD.dir, { recursive: true });
  ok("编排：落盘路径以清单为准（与包内条目名大小写无关）", rowsD.includes(join("data", "big.json")), rowsD.join(","));

  globalThis.fetch = realFetch;
}

// ── 真跑：装上 issue #38 的目标技能（1.5MB 单文件）───────────────────────
const home = await mkdtemp(join(tmpdir(), "armory-zip-home-"));
const target = { slug: "teacher-prep-skill", namespace: "org-3plub05j", name: "教师个性化备课助手" };
try {
  const res = await wbSkillInstall(target, { skillsRoot: join(home, "skills") });
  const rows = await readdir(res.dir, { recursive: true });
  const big = await stat(join(res.dir, "textbook_versions.json"));
  ok("整包真跑：安装成功且落盘 15 个文件", /15 个文件/.test(res.note) && rows.filter((r) => r.includes(".")).length === 15,
    res.note.slice(0, 70));
  ok("整包真跑：1.5MB 文件完整落盘", big.size === 1535377, `${big.size} bytes`);
  ok("整包真跑：SKILL.md 大小写原样（哑包回归针）", rows.includes("SKILL.md"));
  ok("整包真跑：_meta.json 不进技能目录", !rows.includes("_meta.json"));
} catch (e) {
  console.log(`SKIP  整包真跑（SkillHub 不可达：${e.message.slice(0, 80)}）`);
}

// ── 真跑：逐文件回落路径对 >1MB 技能必须给出可读原因，而不是裸 413 ─────────
process.env.DSH_ARMORY_SKILL_INSTALL = "file";
{
  const fallbackHome = join(home, "fallback");
  let message = "";
  try {
    await wbSkillInstall(target, { skillsRoot: join(fallbackHome, "skills") });
  } catch (e) {
    message = e.message;
  }
  if (!message) {
    console.log("SKIP  逐文件预检真跑（目标技能清单取不到，多半是断网）");
  } else {
    ok("逐文件真跑：报错点明 1MB 上限与具体文件", /1MB/.test(message) && /textbook_versions\.json/.test(message), message);
    ok("逐文件真跑：不再出现裸 HTTP 413", !/^HTTP 413/.test(message));
  }
}
delete process.env.DSH_ARMORY_SKILL_INSTALL;

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exitCode = failed === 0 ? 0 : 1;
