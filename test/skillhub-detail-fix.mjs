// issue #4（2026-10-26）数据层回归：技能详情的 name / description / homepage 映射。
// issue #30（2026-11-26）修正：公开页形态从 `/<namespace>/<slug>` 改为 `/skills/<namespace>/<slug>`。
//
// 用户报的三条里，前两条都源自同一个上游形状变化：
//   · 列表接口的 homepage 实际是 `https://api.skillhub.cn/<namespace>/<slug>`——JSON 接口，
//     浏览器打开 405；人可读页面在 `https://skillhub.cn/skills/...`（实测 200 且带真内容）。
//   · 详情接口把技能本体挂在 `skill` 子对象下，字段名是 displayName / summary_zh / summary /
//     iconUrl；根层没有 name / description / homepage。旧实现只读根层，于是标题退化成 slug、
//     介绍空白。
//
// issue #30 是一处**回归**：第一版把公开页拼成 `https://skillhub.cn/<namespace>/<slug>`，
// 少了 /skills 这一段。站点是 SPA，这条地址服务端回 200 但只是空壳 HTML，前端渲染成
// "Page not found"——所以当时"改写成公开页"的修复看起来生效，用户看到的却是 404。
// 本文件原先的断言把错误形态钉死了（断言对、实现错），现在一并改到真实路由。
//
// 手法：真 import lib/wb-market.js，只把 globalThis.fetch 换成按 URL 返回固定 JSON 的替身。
// 零真实网络、零 ~/.dsh 读写（这两个函数不碰缓存目录）。断言的是**行为**：
// 同一份用户提供的真实响应形状进来，映射出来的字段必须完整、可浏览。
//
// 用法：node ./test/skillhub-detail-fix.mjs

import { skillhubHomepage, wbSkillCatalog, wbSkillDetail } from "../lib/wb-market.js";

let failures = 0;
const ok = (name, condition, extra = "") => {
  if (!condition) failures += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
};
const section = (title) => console.log(`\n── ${title} ─────────────────────────────────────────────`);

// ── 0. 纯函数：homepage 归一 ───────────────────────────────────────────────
section("0. skillhubHomepage：只把接口地址换成公开页");
{
  const api = "https://api.skillhub.cn/user_98035bfb/zlbx-bidding";
  ok("0.1 api.skillhub.cn 的 JSON 地址 → skillhub.cn 公开页（/skills 段不可省）",
    skillhubHomepage(api, "user_98035bfb", "zlbx-bidding") === "https://skillhub.cn/skills/user_98035bfb/zlbx-bidding",
    skillhubHomepage(api, "user_98035bfb", "zlbx-bidding"));
  ok("0.2 没有 namespace/slug 时按接口路径改写，同样补 /skills（不再交 200 空壳出去）",
    skillhubHomepage(api) === "https://skillhub.cn/skills/user_98035bfb/zlbx-bidding",
    skillhubHomepage(api));
  ok("0.3 homepage 缺失时用 namespace + slug 拼公开页",
    skillhubHomepage("", "user_98035bfb", "zlbx-bidding") === "https://skillhub.cn/skills/user_98035bfb/zlbx-bidding");
  // issue #30 的回归自测：旧形态（缺 /skills）就是用户看到 Page not found 的原因。
  ok("0.3b 自测：拼出来的地址一定带 /skills（旧形态不再产出）",
    !/^https:\/\/skillhub\.cn\/[^/]+\/[^/]+$/.test(skillhubHomepage(api, "user_98035bfb", "zlbx-bidding")),
    skillhubHomepage(api, "user_98035bfb", "zlbx-bidding"));
  ok("0.4 GitHub 等其它可浏览地址原样保留",
    skillhubHomepage("https://github.com/o/r", "user_x", "skill") === "https://github.com/o/r");
  ok("0.5 形似域名（api.skillhub.cn.evil）不被误判",
    skillhubHomepage("https://api.skillhub.cn.evil.example/x", "u", "s") === "https://api.skillhub.cn.evil.example/x");
  ok("0.6 非法 URL 原样返回（不抛错）", skillhubHomepage("not a url", "u", "s") === "not a url");
}

// ── 1. 替身 fetch：按 URL 返回用户报告里的真实响应形状 ──────────────────────
const CATALOG_BODY = {
  data: {
    total: 1,
    skills: [{
      slug: "zlbx-bidding",
      name: "全国招标中标查询及分析【知了标讯】",
      name_en: "ZLBX Bidding",
      namespace: { handle: "user_98035bfb", displayName: "user_98035bfb", canonicalName: "@user_98035bfb/zlbx-bidding" },
      iconUrl: "https://example.com/icon.png",
      // 上游真实值：JSON 接口地址。
      homepage: "https://api.skillhub.cn/user_98035bfb/zlbx-bidding",
      upstream_url: "https://clawhub.ai/user_98035bfb/zlbx-bidding",
      description_zh: "列表里的中文介绍",
      description_en: "English list description",
      downloads: 160075,
      updated_at: 1792817295000,
    }],
  },
};

const DETAIL_BODY = {
  contentZhAvailable: false,
  latestVersion: { version: "2.5.6", changelog: "版本说明" },
  namespace: { handle: "user_98035bfb", displayName: "user_98035bfb", canonicalName: "@user_98035bfb/zlbx-bidding" },
  owner: { displayName: "user_98035bfb" },
  securityReports: {
    keen: { status: "benign" },
    sanbu: { status: "benign" },
  },
  skill: {
    displayName: "全国招标中标查询及分析【知了标讯】",
    displayName_en: "ZLBX Bidding",
    summary: "英文/通用摘要",
    summary_zh: "完整中文介绍（418 字）",
    summary_en: "English detail summary",
    iconUrl: "https://example.com/icon-detail.png",
    createdAt: 1775204455588,
    category: "business-ops",
    source: "community",
    slug: "zlbx-bidding",
  },
  slug: "zlbx-bidding",
};

const requests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  requests.push(String(url));
  const target = String(url);
  const body = target.includes("/api/v1/skills/") ? DETAIL_BODY : CATALOG_BODY;
  return new globalThis.Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

try {
  // ── 2. 列表：homepage 归一，upstream 保真 ─────────────────────────────────
  section("2. wbSkillCatalog：卡片上的 homepage 不再指向接口");
  {
    const catalog = await wbSkillCatalog({ page: 1, pageSize: 20 });
    const row = catalog.skills[0];
    ok("2.1 列表 homepage → 公开页", row.homepage === "https://skillhub.cn/skills/user_98035bfb/zlbx-bidding", row.homepage);
    ok("2.2 upstreamUrl 保留真实外部来源", row.upstreamUrl === "https://clawhub.ai/user_98035bfb/zlbx-bidding", row.upstreamUrl);
    ok("2.3 列表其它字段不受影响", row.name === "全国招标中标查询及分析【知了标讯】" && row.description === "列表里的中文介绍");
    // issue #9：中英两套字段都要送出去，UI 才能在英文界面选到英文。
    ok("2.4 列表同时输出中文原文", row.descriptionZh === "列表里的中文介绍", row.descriptionZh);
    ok("2.5 列表同时输出英文投影", row.descriptionEn === "English list description", row.descriptionEn);
    ok("2.6 列表透出 name_en 供标题使用", row.nameEn === "ZLBX Bidding", row.nameEn);
  }

  // ── 3. 详情：从 skill 子对象取中文名与完整介绍 ────────────────────────────
  section("3. wbSkillDetail：标题不再退化成 slug、介绍不再空白");
  {
    const detail = await wbSkillDetail({ slug: "zlbx-bidding", namespace: "user_98035bfb" });
    ok("3.1 name 取 skill.displayName（不是 slug）", detail.name === "全国招标中标查询及分析【知了标讯】", detail.name);
    ok("3.2 description 取 skill.summary_zh（完整介绍）", detail.description === "完整中文介绍（418 字）", detail.description);
    ok("3.3 homepage 永远是可浏览的公开页", detail.homepage === "https://skillhub.cn/skills/user_98035bfb/zlbx-bidding", detail.homepage);
    ok("3.4 iconUrl 透出详情图标", detail.iconUrl === "https://example.com/icon-detail.png");
    ok("3.5 发布方/创建时间/分类等仍可用",
      detail.ownerName === "user_98035bfb" && detail.createdAt === 1775204455588 && detail.category === "business-ops");
    ok("3.6 版本与安全报告不变", detail.version === "2.5.6" && detail.security.join(",") === "benign,benign");
    ok("3.7 请求确实打到了详情端点（namespace 被带上）",
      requests.some((url) => url.includes("/api/v1/skills/zlbx-bidding") && url.includes("namespace=user_98035bfb")),
      requests.join(" | "));
    // issue #9：详情也必须输出两套字段；只合成一个 description 会让英文永远选不到。
    ok("3.8 详情同时输出中文原文", detail.descriptionZh === "完整中文介绍（418 字）", detail.descriptionZh);
    ok("3.9 详情输出 summary_en 英文投影", detail.descriptionEn === "English detail summary", detail.descriptionEn);
    ok("3.10 详情透出 displayName_en 供标题使用", detail.nameEn === "ZLBX Bidding", detail.nameEn);
  }

  // ── 4. 回退链：summary_zh → summary → 根层旧字段 → slug ──────────────────
  section("4. 回退链：上游字段缺失时逐级降落");
  {
    const before = DETAIL_BODY.skill;
    DETAIL_BODY.skill = { summary_zh: "", summary: "只有通用摘要" };
    const onlySummary = await wbSkillDetail({ slug: "zlbx-bidding", namespace: "user_98035bfb" });
    ok("4.1 空 summary_zh 不挡住 summary 回退", onlySummary.description === "只有通用摘要", onlySummary.description);
    ok("4.2 缺 displayName 时回落 slug", onlySummary.name === "zlbx-bidding", onlySummary.name);

    // 根层旧字段是 2.4.0 之前的兼容形状：skill 子对象缺席时仍要能读出介绍。
    DETAIL_BODY.skill = {};
    DETAIL_BODY.description_zh = "根层旧字段介绍";
    const legacy = await wbSkillDetail({ slug: "zlbx-bidding", namespace: "user_98035bfb" });
    ok("4.3 skill 子对象为空时回落根层 description_zh", legacy.description === "根层旧字段介绍", legacy.description);

    // 只有英文时不能把 description 留空（旧实现只读中文链）。
    delete DETAIL_BODY.description_zh; // 4.3 的根层中文不能串到这一条
    DETAIL_BODY.skill = { summary_zh: "", summary: "", summary_en: "English only detail" };
    const enOnlyDetail = await wbSkillDetail({ slug: "zlbx-bidding", namespace: "user_98035bfb" });
    ok("4.4 详情只有英文时 description 回落英文", enOnlyDetail.description === "English only detail" && enOnlyDetail.descriptionZh === "",
      `${enOnlyDetail.description} / zh=${JSON.stringify(enOnlyDetail.descriptionZh)}`);

    const beforeRow = CATALOG_BODY.data.skills[0];
    CATALOG_BODY.data.skills[0] = { ...beforeRow, description_zh: "", description: "", description_en: "English only list" };
    const enOnlyList = await wbSkillCatalog({ page: 1, pageSize: 20 });
    ok("4.5 列表只有英文时 description 回落英文", enOnlyList.skills[0].description === "English only list"
      && enOnlyList.skills[0].descriptionEn === "English only list", enOnlyList.skills[0].description);
    CATALOG_BODY.data.skills[0] = beforeRow;

    DETAIL_BODY.skill = before;
    delete DETAIL_BODY.description_zh;
    delete DETAIL_BODY.skill.summary_en;
  }
  // ── 5. issue #32：下载量排序回到上游全局序（含上游再挂起时的回退）──────────
  // 2026-10 那次「sortBy=downloads 挂到超时」是上游故障，被当成能力下线后，下载量排序降级成
  // 「当前页内降序」——用户看到的排行榜只是 20 条里的排序。2026-11-29 复测上游已恢复，本节钉住
  // 两件事：① 排序参数必须真的发给上游；② 万一再挂，回退到老口径而不是整页失败。
  section("5. wbSkillCatalog：下载量排序发上游全局序，失败才回退页内降序");
  {
    requests.length = 0;
    await wbSkillCatalog({ page: 1, pageSize: 20 });
    ok("5.1 默认档（下载量）必须带 sortBy=downloads 发上游",
      requests.some((url) => url.includes("sortBy=downloads")), requests.join(" | "));

    requests.length = 0;
    await wbSkillCatalog({ page: 1, pageSize: 20, sort: "installs" });
    ok("5.2 其它排序不受影响", requests.some((url) => url.includes("sortBy=installs")), requests.join(" | "));

    // 回退：带 sortBy 的那次用超时异常模拟（与真实故障同一条错误通道）。
    const fallbackCalls = [];
    const unsortedPage = {
      data: {
        total: 3,
        skills: [9, 300, 50].map((downloads, index) => ({
          slug: `s${index}`,
          name: `s${index}`,
          namespace: { handle: "user_x" },
          downloads,
        })),
      },
    };
    globalThis.fetch = async (url) => {
      const target = String(url);
      fallbackCalls.push(target);
      if (target.includes("sortBy=")) {
        const timeout = new Error("The operation was aborted due to timeout");
        timeout.name = "TimeoutError";
        throw timeout;
      }
      return new globalThis.Response(JSON.stringify(unsortedPage), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const fallback = await wbSkillCatalog({ page: 1, pageSize: 3, sort: "downloads" });
    ok("5.3 上游挂起时自动重发一次、且第二次不带 sortBy",
      fallbackCalls.length === 2 && !fallbackCalls[1].includes("sortBy="), fallbackCalls.join(" | "));
    ok("5.4 回退后本页仍按所选字段（下载量）降序",
      fallback.skills.map((skill) => skill.downloads).join(",") === "300,50,9",
      fallback.skills.map((skill) => skill.downloads).join(","));
    ok("5.5 回退不改写 page / sort 语义",
      fallback.page === 1 && fallback.sort === "downloads" && fallback.total === 3);
  }
} finally {
  globalThis.fetch = realFetch;
}

console.log(`\n${failures === 0 ? "SKILLHUB-DETAIL-FIX PASS" : `${failures} FAILED`}`);
process.exitCode = failures === 0 ? 0 : 1;
