#!/usr/bin/env node
// 本地预览：把 chatgpt.com 的页面和接口全部换成夹具数据，打开面板、打印关键文字并截图到 dev/out/。
//
//   node dev/preview.js                  桌面浅色
//   node dev/preview.js --mobile --dark  iPhone 深色
//   node dev/preview.js --no-history     官网历史读取失败，走近似值路径
//   node dev/preview.js --reset          本周期中途用了额度重置卡（可与其他参数组合）
//   node dev/preview.js --settled        同一个账号一天后，官网结算越过了重置时刻
//   node dev/preview.js --month          生成的一个月用量，5 个周期加一次重置，对照真值核对每个周期分到的 credits
//   node dev/preview.js --team           Team 账号（11/2 06:37Z 诊断），8 个提前结束的周期，历史里缺了一周
//   node dev/preview.js --limited        Plus 账号（11/8 诊断），周期自然结束后新周期刚开始，5 小时额度已用完
//   node dev/preview.js --shift          Plus 账号（12/2 诊断），官网调整计量后换算比例变小，上个周期末尾没有明细
//   node dev/preview.js --stale          同一个 Plus 账号（12/10 诊断），官网历史停更 8 天，中间漏掉重置周期
//   node dev/preview.js --catchup        同一个 Plus 账号（12/11 诊断），结算推进到 12/5，补回中间的重置周期
//   node dev/preview.js --astra          同一个 Plus 账号（12/13 诊断），新增 6.3 Astra，重置当天尚未结算
//   node dev/preview.js --gap            同一个 Plus 账号（12/17 诊断），历史缺少 12/12 与 12/16 两个每周窗口，由 5 小时窗口补全
//   node dev/preview.js --null-usage     12/21 诊断，12/18 的每周窗口和 12/20 的第一个 5 小时窗口用量为空
//   node dev/preview.js --new-year       1/1 诊断，新周期尚未结算，多次提前重置与缺失每周记录
//   node dev/preview.js --readme         重新生成 docs/screenshot*.png
//
// 默认夹具按 2026-10-31 的真实诊断信息和 v1.1 的 README 截图重建，时钟固定在那一刻（UTC+8 时区）。
// 每次都会用 ‹ 翻遍所有周期，逐个打印、核对、截图。

const fs = require("fs");
const path = require("path");

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("缺少 playwright，先运行：npm i --no-save playwright && npx playwright install chromium");
  process.exit(1);
}

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(__dirname, "out");
const SCRIPT_PATH = path.join(ROOT, "codex-quota-lens.user.js");

const NOW = Date.parse("2026-10-31T06:28:00Z");
const ACCOUNT_ID = "6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3";
const TOKEN = "preview-access-token-0123456789abcdef";
const EMAIL = "preview@example.com";
const sec = (iso) => Math.round(Date.parse(iso) / 1000);

const usage = () => ({
  user_id: "user-PreviewUser00000000000000",
  account_id: "",
  email: EMAIL,
  plan_type: "pro",
  rate_limit: {
    allowed: true,
    limit_reached: true,
    primary_window: {
      used_percent: 100,
      limit_window_seconds: 18000,
      reset_after_seconds: sec("2026-10-31T10:33:00Z") - NOW / 1000,
      reset_at: sec("2026-10-31T10:33:00Z"),
    },
    secondary_window: {
      used_percent: 57,
      limit_window_seconds: 604800,
      reset_after_seconds: sec("2026-11-05T06:13:00Z") - NOW / 1000,
      reset_at: sec("2026-11-05T06:13:00Z"),
    },
  },
  credits: { has_credits: false, unlimited: false, balance: "0" },
  additional_rate_limits: [
    {
      limit_name: "gpt-6.1-sol-spark",
      metered_feature: "codex_spark",
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: sec("2026-10-31T09:05:00Z") },
        secondary_window: { used_percent: 4, limit_window_seconds: 604800, reset_at: sec("2026-11-04T02:40:00Z") },
      },
    },
  ],
});

const rows = (pairs) => pairs.map(([key, basis_points]) => ({ key, basis_points }));

// 当前周 4115 bp = 41.1%，各维度合计都等于它；ends_at 和 wham 的 reset_at 实测差几百毫秒
// 10/29 各模型的 credits：前一部分属于上个周期，后一部分属于本周期（和下面 BREAKDOWN 里 10/29 的合计一致）
const PREV_1029 = { "gpt-6-astra": 620, "gpt-6-sol": 10, "gpt-5.6-luna": 290 };
const CUR_1029 = { "gpt-6-astra": 1317.55, "gpt-6-sol": 332.6, "gpt-5.6-terra": 322.0, "gpt-5.6-luna": 125.0, "gpt-6-luna": 2.97 };
// 同一天里 5 小时窗口的用量和 credits 成正比；取这个比例让 13:05 那个窗口正好是 104.5%
const BP_PER_CREDIT = 10450 / (0.7 * Object.values(CUR_1029).reduce((a, b) => a + b, 0));
const base5h = (start, credits, share, complete) => {
  const entries = Object.entries(credits).map(([m, c]) => [m, c * share * BP_PER_CREDIT]);
  return {
    window_minutes: 300,
    starts_at: start,
    ends_at: new Date(Date.parse(start) + 5 * 3600000).toISOString(),
    used_basis_points: entries.reduce((a, [, v]) => a + v, 0),
    accounting_complete: complete,
    breakdowns: [{ dimension: "model", rows: rows(entries) }],
  };
};

const history = () => ({
  data_as_of: "2026-10-31T00:00:00Z",
  periods: [
    {
      window_minutes: 10080,
      starts_at: "2026-10-29T06:12:59.612Z",
      ends_at: "2026-11-05T06:12:59.612Z",
      used_basis_points: 4115,
      accounting_complete: false,
      breakdowns: [
        {
          dimension: "model",
          rows: rows([
            ["gpt-6-astra", 2698],
            ["gpt-6-sol", 498],
            ["gpt-6.1-sol", 441],
            ["gpt-5.6-terra", 331],
            ["gpt-5.6-luna", 128],
            ["gpt-6.1-sol-wm", 16],
            ["gpt-6-luna", 3],
          ]),
        },
        {
          dimension: "thread_source",
          rows: rows([
            ["user", 3862],
            ["memory_consolidation", 205],
            ["thread_title", 31],
            ["ambient_suggestions", 17],
          ]),
        },
        { dimension: "turn_trigger", rows: rows([["user_message", 3893], ["background", 222]]) },
        {
          dimension: "surface",
          rows: rows([
            ["cli", 2384],
            ["vscode", 1546],
            ["web", 169],
            ["work_mobile", 16],
          ]),
        },
      ],
    },
    {
      window_minutes: 10080,
      starts_at: "2026-10-22T06:12:59.208Z",
      ends_at: "2026-10-29T06:12:59.208Z",
      used_basis_points: 9620,
      accounting_complete: true,
      breakdowns: [{ dimension: "model", rows: rows([["gpt-6-astra", 6120], ["gpt-6-sol", 2210], ["gpt-5.6-luna", 1290]]) }],
    },
    {
      window_minutes: 300,
      starts_at: "2026-10-30T09:41:12Z",
      ends_at: "2026-10-30T14:41:12Z",
      used_basis_points: 7180,
      accounting_complete: true,
      breakdowns: [],
    },
    // 10/29 跨两个周期，脚本按这几个窗口的分模型用量拆：上个周期一个窗口，本周期两个（3:7）
    base5h("2026-10-29T00:48:20Z", PREV_1029, 1, true),
    base5h("2026-10-29T06:15:02Z", CUR_1029, 0.3, true),
    // 用超 100% 的 5 小时窗口，结束一天多了仍是 accounting_complete: false
    base5h("2026-10-29T13:05:40Z", CUR_1029, 0.7, false),
  ],
});

const tokens = (input, cached, output) => ({
  uncached_text_input_tokens: input,
  cached_text_input_tokens: cached,
  text_output_tokens: output,
  text_total_tokens: input + cached + output,
});
// totals.credits 是绝对值；models[] 里没有 Token，credits 也全是 0
const counts = (date, credits, input, cached, output) => ({
  date,
  totals: { users: 1, credits, ...tokens(input, cached, output) },
  models: [{ model: "gpt-6-astra", credits: 0, users: 1 }],
});
// 每日 breakdown 这里先写成绝对 credits，返回前再按区间归一化成相对值
const day = (date, models, surfaces) => {
  const total = Object.values(models).reduce((a, b) => a + b, 0);
  return {
    attribution: [],
    date,
    models: Object.entries(models).map(([key, credits]) => {
      const [model, speed = "standard"] = key.split(":");
      return { model, speed, credits };
    }),
    product_surface_usage_values: surfaces || { desktop_app: total },
  };
};

// 上个周期 10/22–10/29 合计 9620 credits，对应官网 96.2%，所以 Pro 每 1% 合 100 credits。
// 10/29 跨两个周期：前 920 credits（astra 620、6-sol 10、luna 290）属于上个周期，其余属于本周期
const BREAKDOWN = [
  day("2026-10-22", { "gpt-6-astra": 800, "gpt-6-sol": 300, "gpt-5.6-luna": 100 }, { cli: 900, vscode: 300 }),
  day("2026-10-23", { "gpt-6-astra": 1000, "gpt-6-sol": 350, "gpt-5.6-luna": 150 }, { cli: 1100, vscode: 400 }),
  day("2026-10-24", { "gpt-6-astra": 500, "gpt-6-sol": 250, "gpt-5.6-luna": 150 }, { cli: 600, vscode: 300 }),
  day("2026-10-26", { "gpt-6-astra": 1100, "gpt-6-sol": 400, "gpt-5.6-luna": 300 }, { cli: 1200, vscode: 600 }),
  day("2026-10-27", { "gpt-6-astra": 1300, "gpt-6-sol": 500, "gpt-5.6-luna": 300 }, { cli: 1400, vscode: 700 }),
  day("2026-10-28", { "gpt-6-astra": 800, "gpt-6-sol": 400 }, { cli: 800, vscode: 400 }),
  day(
    "2026-10-29",
    {
      "gpt-6-astra": 1907.9,
      "gpt-6-astra:fast": 29.65,
      "gpt-6-sol": 342.6,
      "gpt-5.6-terra-2026-06-18": 322.0,
      "gpt-5.6-luna": 415.0,
      "gpt-6-luna": 2.97,
    },
    { cli: 1780, vscode: 1126, web: 114 },
  ),
  day(
    "2026-10-30",
    { "gpt-6-astra": 1386.0, "gpt-6.1-sol": 446.4, "gpt-6.1-sol:fast": 6.22, "gpt-6.1-sol-wm": 16.44, "gpt-6-sol": 159.9 },
    { cli: 1150, vscode: 810, web: 39, work_mobile: 16 },
  ),
];

// 10/25 没有用量，counts 接口那天干脆没返回
const TOTALS = [
  counts("2026-10-22", 1200, 842310, 10917455, 241027),
  counts("2026-10-23", 1500, 1051877, 13648210, 300561),
  counts("2026-10-24", 900, 628102, 8191334, 179880),
  counts("2026-10-26", 1800, 1262415, 16377092, 360911),
  counts("2026-10-27", 2100, 1468230, 19113871, 419204),
  counts("2026-10-28", 1200, 838416, 10925008, 238770),
  counts("2026-10-29", 3020, 2194773, 27761902, 548861),
  counts("2026-10-30", 2015, 1207330, 18295770, 297940),
];

const resetCredits = () => ({
  credits: [
    {
      id: "rrc_PreviewResetCard00000000000000000000000000000000",
      reset_type: "codex_rate_limits",
      is_supported_by_plan: true,
      status: "available",
      granted_at: "2026-11-01T21:58:47.488605Z",
      expires_at: "2026-12-01T21:58:47.488605Z",
      redeem_started_at: null,
      redeemed_at: null,
      profile_image_url: "https://assets.example.com/codex/preview-avatar.png?user=preview-user",
      profile_user_id: "preview001",
      title: "完全重置（每周 + 5 小时）",
      description: "感谢使用 Codex！你已获赠一次免费的速率限制重置机会。",
    },
  ],
  available_count: 1,
  total_earned_count: 0,
  immediate_reset_purchase_eligible: false,
  history_enabled: true,
});

const BASE = { now: NOW, usage, history, breakdown: BREAKDOWN, totals: TOTALS };

// 用了额度重置卡的场景，按 2026-11-02 05:40Z 的真实诊断信息：11/1 05:12Z 用卡，wham 已经换成新周期（实时 15%），
// 官网历史只结算到 11/1 00:00，里面还留着旧周期，ends_at 仍是原来的 11/5，用量 88.5%。
// 11/1 合计约 341 credits（脚本当时拆成旧周期 106、新周期 235），各模型怎么分是编的；11/2 counts 接口还没有这一天。
const RESET_NOW = Date.parse("2026-11-02T05:40:51.592Z");
const resetUsage = () => ({
  user_id: "user-PreviewUser0000000000000",
  account_id: "",
  email: EMAIL,
  plan_type: "plus",
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1793616048 },
    secondary_window: { used_percent: 15, limit_window_seconds: 604800, reset_after_seconds: 516716, reset_at: 1794114763 },
  },
  code_review_rate_limit: null,
  additional_rate_limits: null,
  credits: { has_credits: false, unlimited: false, overage_limit_reached: false, balance: "0" },
  rate_limit_reached_type: null,
  rate_limit_reset_credits: { available_count: 1, applicable_available_count: 0 },
});
const p5 = (start, end, used, complete, models) => ({
  window_minutes: 300,
  plan_type: "plus",
  starts_at: start,
  ends_at: end,
  accounting_complete: complete,
  used_basis_points: used,
  breakdowns: [{ dimension: "model", rows: rows(models) }],
});
const resetHistory = () => ({
  data_as_of: "2026-11-01T00:00:00Z",
  coverage_start: "2026-10-02T00:00:00Z",
  coverage_complete: false,
  approximate: true,
  boundary_tolerance_seconds: 60,
  periods: [
    p5("2026-10-31T16:29:35.335000Z", "2026-10-31T21:29:35.335000Z", 9991.158028, true, [["gpt-5.6-terra", 249.104868], ["gpt-6.1-sol", 9742.05316]]),
    p5("2026-10-31T10:33:55.965000Z", "2026-10-31T15:33:55.965000Z", 10107.06634, false, [["gpt-6.1-sol", 10107.06634]]),
    p5("2026-10-31T05:33:08.006000Z", "2026-10-31T10:33:08.006000Z", 10227.820941, false, [
      ["gpt-5.6-luna", 230.9316372], ["gpt-5.6-terra", 688.247064], ["gpt-6-luna", 21.658688], ["gpt-6.1-sol", 9286.983552],
    ]),
    p5("2026-10-30T09:13:28.553000Z", "2026-10-30T14:13:28.553000Z", 4336.825848, true, [
      ["gpt-5.6-luna", 42.7500516], ["gpt-5.6-terra", 425.623284], ["gpt-6-astra", 443.064], ["gpt-6-sol", 2830.97108], ["gpt-6.1-sol", 594.417432],
    ]),
    p5("2026-10-30T01:31:18.947000Z", "2026-10-30T06:31:18.947000Z", 2064.764508, true, [
      ["gpt-5.6-luna", 45.3688524], ["gpt-5.6-terra", 793.244184], ["gpt-6.1-sol", 1122.571604], ["gpt-6.1-sol-wm", 103.579868],
    ]),
    p5("2026-10-29T16:57:23.602000Z", "2026-10-29T21:57:23.602000Z", 10012.343312, false, [
      ["gpt-5.6-luna", 575.5824636], ["gpt-5.6-terra", 582.3615], ["gpt-6-astra", 8249.57], ["gpt-6-luna", 14.306016], ["gpt-6-sol", 381.545752], ["gpt-6.1-sol", 208.97758],
    ]),
    p5("2026-10-29T06:13:11.484000Z", "2026-10-29T11:13:11.484000Z", 9919.308847, true, [
      ["gpt-5.6-luna", 149.7803808], ["gpt-5.6-terra", 281.699796], ["gpt-6-astra", 8587.346], ["gpt-6-luna", 32.413216], ["gpt-6.1-sol", 868.069454],
    ]),
    {
      window_minutes: 10080,
      plan_type: "plus",
      starts_at: "2026-10-29T06:13:03.828000Z",
      ends_at: "2026-11-05T06:13:03.828000Z",
      accounting_complete: false,
      used_basis_points: 8853.013722,
      breakdowns: [
        {
          dimension: "model",
          rows: rows([
            ["gpt-5.6-luna", 163.1895915], ["gpt-5.6-terra", 471.91885875], ["gpt-6-astra", 2699.996875], ["gpt-6-luna", 10.68405],
            ["gpt-6-sol", 501.955755], ["gpt-6.1-sol", 4989.0842378125], ["gpt-6.1-sol-wm", 16.184354375],
          ]),
        },
        {
          dimension: "thread_source",
          rows: rows([
            ["ambient_suggestions", 7.95831], ["memory_consolidation", 635.10845025], ["subagent", 2720.856560625],
            ["thread_title", 1.745], ["unknown", 859.5127578125], ["user", 4626.85190375],
          ]),
        },
        { dimension: "surface", rows: rows([["desktop_app", 8756.2601236875], ["work_mobile", 96.75359875]]) },
      ],
    },
  ],
});
// 绝对 credits；10/29–10/31 按真实 totals.credits 和当天 5 小时窗口的模型占比拆；11/1 官网结算后看到只有 6.1-sol 和一点 6-luna
const RESET_BREAKDOWN = [
  day("2026-10-29", { "gpt-6-astra": 428.2, "gpt-6.1-sol": 20.82, "gpt-6.1-sol:fast": 6.7, "gpt-6-sol": 10.94, "gpt-5.6-terra": 22.0, "gpt-5.6-luna": 18.5, "gpt-6-luna": 1.155 }),
  day("2026-10-30", { "gpt-6-sol": 70.9, "gpt-6.1-sol": 43.0, "gpt-5.6-terra": 30.53, "gpt-6-astra": 11.1, "gpt-6.1-sol-wm": 2.59, "gpt-5.6-luna": 2.204 }),
  day("2026-10-31", { "gpt-6.1-sol": 689.14, "gpt-5.6-terra": 22.17, "gpt-5.6-luna": 5.46, "gpt-6-luna": 0.51 }),
  day("2026-11-01", { "gpt-6.1-sol": 340.7, "gpt-6-luna": 0.4 }),
];
const RESET_TOTALS = [
  counts("2026-10-29", 508.315009, 3261897, 16150144, 279658),
  counts("2026-10-30", 160.32435, 984171, 20175872, 130318),
  counts("2026-10-31", 717.28254, 4913094, 172611072, 350110),
  counts("2026-11-01", 341.1, 2163390, 54932608, 142107),
];
const RESET = { now: RESET_NOW, usage: resetUsage, history: resetHistory, breakdown: RESET_BREAKDOWN, totals: RESET_TOTALS };

// 同一个 Plus 账号在 2026-11-02 06:06Z 的诊断：官网结算到了 11/2 00:00。
// 旧周期的 ends_at 改成了重置时刻 05:12:03.281（带毫秒），最终 100.09%；新周期 40 秒后第一次使用才开始，已结算 14.66%。
// 5 小时窗口也在重置时刻截断。11/1 合计 341.3 credits，按窗口拆应是旧周期约 150、新周期约 191
const settledUsage = () => {
  const u = resetUsage();
  u.rate_limit.primary_window = { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1793617567 };
  u.rate_limit.secondary_window = { used_percent: 15, limit_window_seconds: 604800, reset_after_seconds: 515197, reset_at: 1794114763 };
  return u;
};
const settledHistory = () => {
  const h = resetHistory();
  const old = h.periods.find((p) => p.window_minutes === 10080);
  Object.assign(old, { ends_at: "2026-11-01T05:12:03.281000Z", used_basis_points: 10008.525453 });
  old.breakdowns[0].rows.find((r) => r.key === "gpt-6.1-sol").basis_points = 6144.5959684375;
  return {
    ...h,
    data_as_of: "2026-11-02T00:00:00Z",
    coverage_start: "2026-10-03T00:00:00Z",
    periods: [
      p5("2026-11-01T12:36:09.620000Z", "2026-11-01T17:36:09.620000Z", 234.808308, true, [["gpt-6.1-sol", 234.808308]]),
      p5("2026-11-01T05:12:43.830000Z", "2026-11-01T10:12:43.830000Z", 9150.373544, true, [["gpt-6-luna", 13.923648], ["gpt-6.1-sol", 9136.449896]]),
      {
        window_minutes: 10080,
        plan_type: "plus",
        starts_at: "2026-11-01T05:12:43.829000Z",
        ends_at: "2026-11-08T05:12:43.829000Z",
        accounting_complete: true,
        used_basis_points: 1466.434664,
        breakdowns: [
          { dimension: "model", rows: rows([["gpt-6-luna", 2.17557], ["gpt-6.1-sol", 1464.259094375]]) },
          { dimension: "thread_source", rows: rows([["ambient_suggestions", 2.00369], ["subagent", 869.749260625], ["user", 594.50983375]]) },
        ],
      },
      p5("2026-11-01T02:32:50.715000Z", "2026-11-01T05:12:03.281000Z", 7395.275076, false, [["gpt-6.1-sol", 7395.275076]]),
      ...h.periods,
    ],
  };
};
const SETTLED = {
  now: Date.parse("2026-11-02T06:06:14.918Z"),
  usage: settledUsage,
  history: settledHistory,
  breakdown: [...RESET_BREAKDOWN.slice(0, 3), day("2026-11-01", { "gpt-6.1-sol": 340.9, "gpt-6-luna": 0.4 })],
  totals: [...RESET_TOTALS.slice(0, 3), counts("2026-11-01", 341.3, 3405212, 86512640, 198016)],
};

// 同一个 Plus 账号 2026-11-08 10:08Z 的诊断：上个周期 11/8 05:12:43 自然结束，新周期 08:08:36 第一次使用才开始，
// 5 小时窗口同一刻开始，两小时就用满了（allowed: false），周额度才 16%。官网结算到 11/8 00:00，11/8 的每日明细还没出来。
// 时钟拨到 11:45Z：5 小时额度用完期间不会有新用量，wham 的数值不变，时间进度过了 2% 才会显示用完时间，
// 这时按平均速度外推是 11/9 06:44Z，比每个 5 小时窗口都用满还快，应显示最早 11/9 14:09Z。
// 11/2 之后的 5 小时窗口和各维度用量是真的（两个被打码的来源换成了占位名），每周窗口按「5 小时窗口合计 × 0.15625」
// 推出来，和官网的 6731.4 bp 一致；每日明细各模型的相对值、每天的 credits 和 Token 合计是真的，
// 10/16、11/5–11/7 三类 Token 怎么分是照 11/4 的比例编的
const LIMITED_NOW = Date.parse("2026-11-08T11:45:00Z");
const limitedUsage = () => ({
  ...resetUsage(),
  rate_limit: {
    allowed: false,
    limit_reached: true,
    primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_after_seconds: 1794143316 - LIMITED_NOW / 1000, reset_at: 1794143316 },
    secondary_window: { used_percent: 16, limit_window_seconds: 604800, reset_after_seconds: 1794730116 - LIMITED_NOW / 1000, reset_at: 1794730116 },
  },
  model_usage: { "gpt-6-astra": { available: false, available_at: "2026-11-08T13:08:36.990724Z", credits_would_enable: true } },
  credits: { has_credits: false, unlimited: false, overage_limit_reached: false, balance: "0", approx_local_messages: [0, 0], approx_cloud_messages: [0, 0] },
  spend_control: { reached: false, individual_limit: null },
  rate_limit_reached_type: { type: "rate_limit_reached", details: "default" },
  rate_limit_upsell: {
    banner_type: "plus_rate_limit_reached",
    title: "你的 Codex 消息额度已用完",
    description: "你的速率限制将于 {time} 重置。立即升级，或使用一次速率限制重置机会。",
    ctas: [{ action: "open_pricing_dialog", label: "升级" }, { action: "reset_usage", label: "重置使用量" }],
    reset_at: 1794143316,
    referral: null,
    request_url: null,
  },
  promo: null,
  rate_limit_reset_credits: { available_count: 1, applicable_available_count: 1 },
});
const SHORT_TO_WEEKLY = 0.15625;
// 维度顺序和官网一样：thread_source、turn_trigger、model、surface；used_basis_points 等于 model 合计
const pw = (start, end, complete, [ts, tt, models, surface]) => ({
  window_minutes: 300,
  plan_type: "plus",
  starts_at: start,
  ends_at: end,
  accounting_complete: complete,
  used_basis_points: Object.values(models).reduce((a, b) => a + b, 0),
  breakdowns: [
    { dimension: "thread_source", rows: rows(Object.entries(ts)) },
    { dimension: "turn_trigger", rows: rows(Object.entries(tt)) },
    { dimension: "model", rows: rows(Object.entries(models)) },
    { dimension: "surface", rows: rows(Object.entries(surface)) },
  ],
});
const LIMITED_SHORT = [
  pw("2026-11-07T14:51:57.461000Z", "2026-11-07T19:51:57.461000Z", true, [
    { thread_title: 0.2124096, user: 1686.584 }, { user: 1686.584 },
    { "gpt-5.6-luna": 0.2124096, "gpt-6-astra": 1686.584 }, { cli: 1686.7964096 },
  ]),
  pw("2026-11-07T09:50:38.383000Z", "2026-11-07T14:50:38.383000Z", true, [
    { thread_title: 0.5298252, user: 7269.255292 }, { composer: 2237.182, user: 5032.073292 },
    { "gpt-5.6-luna": 0.5298252, "gpt-6-astra": 6835.978, "gpt-6.1-sol": 433.277292 }, { cli: 5032.6031172, work_web: 2237.182 },
  ]),
  // 用超 100% 的窗口，又是 accounting_complete: false
  pw("2026-11-07T02:44:17.428000Z", "2026-11-07T07:44:17.428000Z", false, [
    { ambient_suggestions: 5.331904, thread_title: 0.4068372, user: 10072.082552 }, { user: 10072.082552 },
    { "gpt-5.6-luna": 0.4068372, "gpt-6-astra": 9832.158, "gpt-6-luna": 5.331904, "gpt-6.1-sol": 239.924552 },
    { cli: 9881.6429012, desktop_app: 5.331904, work_mobile: 190.846488 },
  ]),
  pw("2026-11-06T04:10:04.383000Z", "2026-11-06T09:10:04.383000Z", true, [
    { ambient_suggestions: 4.58144, memory_consolidation: 305.360334, thread_title: 1.11392, user: 1189.744332 }, { composer: 849.45, user: 340.294332 },
    { "gpt-5.6-luna": 23.827926, "gpt-5.6-terra": 281.532408, "gpt-6-astra": 849.45, "gpt-6-luna": 5.69536, "gpt-6.1-sol": 340.294332 },
    { desktop_app: 1160.505694, work_mobile: 340.294332 },
  ]),
  pw("2026-11-05T05:41:21.959000Z", "2026-11-05T10:41:21.959000Z", true, [
    { ambient_suggestions: 5.784288 }, {}, { "gpt-6-luna": 5.784288 }, { desktop_app: 5.784288 },
  ]),
  pw("2026-11-04T17:32:53.944000Z", "2026-11-04T22:32:53.944000Z", true, [
    { user: 411.12162 }, { user: 411.12162 }, { "gpt-6.1-sol": 411.12162 }, { work_mobile: 411.12162 },
  ]),
  pw("2026-11-04T06:42:49.325000Z", "2026-11-04T11:42:49.325000Z", true, [
    { user: 3851.98468 }, { composer: 3851.98468 }, { "gpt-6-astra": 3632.274, "gpt-6.1-sol": 219.71068 }, { work_web: 3851.98468 },
  ]),
  pw("2026-11-03T17:25:51.825000Z", "2026-11-03T22:25:51.825000Z", true, [
    { ambient_suggestions: 5.48208, memory_consolidation: 237.377274, thread_title: 1.1104, user: 1252.617028 },
    { composer: 1219.67346, remote_ios: 7.368732, user: 25.574836 },
    { "gpt-5.6-luna": 57.959982, "gpt-5.6-terra": 179.417292, "gpt-6-luna": 6.59248, "gpt-6.1-sol": 32.943568, "gpt-6.1-terra": 1219.67346 },
    { desktop_app: 1463.643214, unknown: 7.368732, work_mobile: 25.574836 },
  ]),
  pw("2026-11-03T12:18:53.145000Z", "2026-11-03T17:18:53.145000Z", true, [
    { user: 145.771192 }, { composer: 86.88092, user: 58.890272 }, { "gpt-6.1-sol": 145.771192 }, { desktop_app: 86.88092, work_mobile: 58.890272 },
  ]),
  pw("2026-11-03T05:32:46.118000Z", "2026-11-03T10:32:46.118000Z", true, [
    { ambient_suggestions: 4.94624, memory_consolidation: 542.0855496, thread_title: 1.096, user: 3003.159684 },
    { composer: 2971.673264, preview_placeholder_turn_trigger: 31.48642 },
    { "gpt-5.6-luna": 76.2642816, "gpt-5.6-terra": 465.821268, "gpt-6-luna": 6.04224, "gpt-6.1-sol": 3003.159684 },
    { desktop_app: 3551.2874736 },
  ]),
  pw("2026-11-02T13:59:46.765000Z", "2026-11-02T18:59:46.765000Z", true, [
    { user: 571.444076 }, { composer: 400.134224, user: 171.309852 }, { "gpt-6.1-sol": 571.444076 }, { desktop_app: 400.134224, work_mobile: 171.309852 },
  ]),
  pw("2026-11-02T08:04:46.620000Z", "2026-11-02T13:04:46.620000Z", true, [
    { preview_placeholder_source: 0.616192, ambient_suggestions: 17.428672, memory_consolidation: 737.6955216, thread_title: 2.16128, user: 2368.392712 },
    { composer: 2127.793052, resume_interrupted_task: 240.59966 },
    { "gpt-5.6-luna": 156.3281376, "gpt-5.6-terra": 581.367384, "gpt-6-luna": 20.206144, "gpt-6.1-sol": 2368.392712 },
    { desktop_app: 3126.2943776 },
  ]),
];
const limitedHistory = () => {
  const h = settledHistory();
  const week = h.periods.find((p) => p.window_minutes === 10080 && p.starts_at.startsWith("2026-11-01"));
  // 11/1 那两个窗口只有模型维度；来源沿用 11/2 诊断里这个周期当时的数（就是那两个窗口的）
  const add = (dimension, into) => {
    LIMITED_SHORT.forEach((p) =>
      p.breakdowns.find((b) => b.dimension === dimension).rows.forEach((r) => {
        into[r.key] = (into[r.key] || 0) + r.basis_points * SHORT_TO_WEEKLY;
      }),
    );
    return rows(Object.entries(into));
  };
  const own = (dimension) => Object.fromEntries(week.breakdowns.find((b) => b.dimension === dimension).rows.map((r) => [r.key, r.basis_points]));
  const models = add("model", own("model"));
  // 11/2 的诊断里这个周期从 05:12:43.829 开始，11/8 的变成了 .682
  Object.assign(week, {
    starts_at: "2026-11-01T05:12:43.682000Z",
    ends_at: "2026-11-08T05:12:43.682000Z",
    accounting_complete: false,
    used_basis_points: models.reduce((a, r) => a + r.basis_points, 0),
    breakdowns: [{ dimension: "model", rows: models }, { dimension: "thread_source", rows: add("thread_source", own("thread_source")) }],
  });
  return { ...h, data_as_of: "2026-11-08T00:00:00Z", coverage_start: "2026-10-09T00:00:00Z", periods: [...LIMITED_SHORT, ...h.periods] };
};
// 诊断信息里各模型的相对值（30 天里 10/31 最多，记为 100）
const LIMITED_BREAKDOWN = [
  day("2026-10-16", { "gpt-6-luna": 0.01 }),
  day("2026-10-29", {
    "gpt-6.1-sol": 2.9, "gpt-6.1-sol:fast": 0.93, "gpt-6-astra": 56.76, "gpt-6-astra:fast": 3.47, "gpt-6-sol": 1.53,
    "gpt-5.6-terra": 2.9, "gpt-5.6-luna": 2.28, "gpt-6-luna": 0.1,
  }),
  day("2026-10-30", { "gpt-6.1-sol": 6.07, "gpt-6-astra": 1.54, "gpt-6-sol": 10.33, "gpt-5.6-terra": 4.12, "gpt-5.6-luna": 0.28 }),
  day("2026-10-31", { "gpt-6.1-sol": 96.16, "gpt-5.6-terra": 3.06, "gpt-5.6-luna": 0.73, "gpt-6-luna": 0.05 }),
  day("2026-11-01", { "gpt-6.1-sol": 47.55, "gpt-6-luna": 0.03 }),
  day("2026-11-02", { "gpt-6.1-sol": 8.66, "gpt-5.6-terra": 1.94, "gpt-5.6-luna": 0.49, "gpt-6-luna": 0.05 }),
  day("2026-11-03", { "gpt-6.1-sol": 11.65, "gpt-6.1-terra": 2.26, "gpt-5.6-terra": 2.15, "gpt-5.6-luna": 0.42, "gpt-6-luna": 0.03 }),
  day("2026-11-04", { "gpt-6.1-sol": 1.94, "gpt-6-astra": 13.49 }),
  day("2026-11-05", { "gpt-6-luna": 0.01 }),
  day("2026-11-06", { "gpt-6.1-sol": 0.89, "gpt-6-astra": 3.19, "gpt-5.6-terra": 0.97, "gpt-5.6-luna": 0.07, "gpt-6-luna": 0.01 }),
  day("2026-11-07", { "gpt-6.1-sol": 1.93, "gpt-6-astra": 70.86, "gpt-6-luna": 0.01 }),
];
const LIMITED_TOTALS = [
  counts("2026-10-16", 0.1, 6569, 126176, 1070),
  ...SETTLED.totals,
  counts("2026-11-02", 79.92631, 1351706, 12268288, 67103),
  counts("2026-11-03", 118.3895065, 1396847, 27098496, 96031),
  counts("2026-11-04", 110.66535, 239571, 4601728, 39032),
  counts("2026-11-05", 0.1, 5309, 101985, 865),
  counts("2026-11-06", 36.8, 97662, 1875907, 15912),
  counts("2026-11-07", 522.3, 696447, 13377494, 113468),
];
const LIMITED = { now: LIMITED_NOW, usage: limitedUsage, history: limitedHistory, breakdown: LIMITED_BREAKDOWN, totals: LIMITED_TOTALS };

// 生成一个月的用量，周期、5 小时窗口和官网历史都按真实规则推出来，用来核对脚本算出的每个周期 credits。
// 每 100% 周额度合 2000 credits；10/27 15:30 用了重置卡；最早那个周期从 9 月底开始，只有一部分在 30 天明细里。
// 按 2026-11-02 的诊断：重置后要等下一次使用才开始新窗口；结算越过重置时刻后，旧窗口的 ends_at 改成重置时刻；
// credits 和额度的比例每天不一样（实测相差近 20%），这里每天随机浮动 ±15%
const MONTH = (() => {
  const now = Date.parse("2026-11-02T04:40:00Z");
  const asOf = Date.parse("2026-11-01T00:00:00Z");
  const resetAt = Date.parse("2026-10-27T15:30:00Z");
  const Q = 2000;
  const Q5 = 300;
  const H = 3600000;
  const WEEK = 7 * 86400000;
  const FIVE = 5 * H;
  // 脚本查的 30 天明细从这天开始
  const firstDay = Date.parse("2026-10-04T00:00:00Z");
  let seed = 20261102;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const MODELS = [["gpt-6.1-sol", 0.5], ["gpt-6-astra", 0.3], ["gpt-5.6-terra", 0.15], ["gpt-5.6-luna", 0.05]];

  // 每天两段：UTC 上午一段、下午一段，有的天休息
  const events = [];
  const factor = new Map();
  for (let day = Date.parse("2026-09-27T00:00:00Z"); day < now; day += 86400000) {
    factor.set(day, 0.85 + rand() * 0.3);
    if (rand() < 0.15) continue;
    const sessions = [[Math.floor(rand() * 8), 3 + Math.floor(rand() * 3)], [10 + Math.floor(rand() * 7), 2 + Math.floor(rand() * 4)]];
    sessions.forEach(([from, len]) => {
      for (let h = from; h < from + len; h += 1) {
        const t = day + h * H + Math.floor(rand() * 50) * 60000;
        if (t >= now) continue;
        const total = 8 + rand() * 30;
        const w = MODELS.map(([m, p]) => [m, p * (0.5 + rand())]);
        const wt = w.reduce((a, [, x]) => a + x, 0);
        events.push({ t, f: factor.get(day), models: Object.fromEntries(w.map(([m, x]) => [m, (total * x) / wt])) });
      }
    });
  }
  events.sort((a, b) => a.t - b.t);

  // 窗口从第一次使用开始计时；重置卡让两种窗口都立刻结束，等下次使用再开始
  const weeks = [];
  const fives = [];
  let week = null;
  let five = null;
  let resetDone = false;
  // models 是 credits（真值），quota 是折成额度的用量，settled 是其中结算到 data_as_of 的部分
  const open = (list, start) => {
    const w = { start, cutAt: NaN, models: {}, quota: {}, settled: {}, recent: {} };
    list.push(w);
    return w;
  };
  const add = (w, e) =>
    Object.entries(e.models).forEach(([m, c]) => {
      w.models[m] = (w.models[m] || 0) + c;
      w.quota[m] = (w.quota[m] || 0) + c * e.f;
      if (e.t < asOf) w.settled[m] = (w.settled[m] || 0) + c * e.f;
      if (e.t >= firstDay) w.recent[m] = (w.recent[m] || 0) + c;
    });
  events.forEach((e) => {
    if (!resetDone && e.t >= resetAt) {
      resetDone = true;
      if (week && week.start + WEEK > resetAt) week.cutAt = resetAt;
      if (five && five.start + FIVE > resetAt) five.cutAt = resetAt;
      week = null;
      five = null;
    }
    if (!week || e.t >= week.start + WEEK) week = open(weeks, e.t);
    if (!five || e.t >= five.start + FIVE) five = open(fives, e.t);
    add(week, e);
    add(five, e);
  });

  const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const iso = (ms) => new Date(ms).toISOString();
  const period = (w, minutes, q) => ({
    window_minutes: minutes,
    plan_type: "plus",
    starts_at: iso(w.start),
    ends_at: w.cutAt <= asOf ? iso(w.cutAt).replace(".000Z", "Z") : iso(w.start + minutes * 60000),
    accounting_complete: w.start + minutes * 60000 <= asOf,
    used_basis_points: (total(w.settled) / q) * 10000,
    breakdowns: [
      { dimension: "model", rows: rows(Object.entries(w.settled).map(([m, c]) => [m, (c / q) * 10000])) },
      { dimension: "thread_source", rows: rows([["user", (total(w.settled) / q) * 10000]]) },
    ],
  });
  const seen = (w, len) => w.start < asOf && w.start + len > now - 30 * 86400000;

  const byDay = new Map();
  events.forEach((e) => {
    const date = iso(e.t).slice(0, 10);
    const d = byDay.get(date) || {};
    Object.entries(e.models).forEach(([m, c]) => (d[m] = (d[m] || 0) + c));
    byDay.set(date, d);
  });
  const breakdown = [...byDay].map(([date, models]) => day(date, models));
  const totals = [...byDay].map(([date, models]) => {
    const c = total(models);
    return counts(date, c, Math.round(c * 720), Math.round(c * 8100), Math.round(c * 180));
  });

  const live = (w, len, q) => {
    const active = w && now < w.start + len;
    return {
      used_percent: active ? Math.round((total(w.quota) / q) * 100) : 0,
      limit_window_seconds: len / 1000,
      reset_after_seconds: active ? Math.round((w.start + len - now) / 1000) : len / 1000,
      reset_at: Math.round((active ? w.start + len : now + len) / 1000),
    };
  };

  return {
    now,
    usage: () => ({
      ...resetUsage(),
      rate_limit: { allowed: true, limit_reached: false, primary_window: live(five, FIVE, Q5), secondary_window: live(week, WEEK, Q) },
    }),
    history: () => ({
      data_as_of: iso(asOf),
      coverage_start: "2026-10-02T00:00:00Z",
      approximate: true,
      boundary_tolerance_seconds: 60,
      periods: [
        ...weeks.filter((w) => seen(w, WEEK)).map((w) => period(w, 10080, Q)),
        ...fives.filter((w) => seen(w, FIVE)).map((w) => period(w, 300, Q5)),
      ].sort((a, b) => b.starts_at.localeCompare(a.starts_at)),
    }),
    breakdown,
    totals,
    // 每个周期实际用了多少 credits（含还没结算的），对照脚本的拆分结果；明细不全的周期只比 30 天内那部分
    truth: weeks.map((w) => ({ start: w.start, credits: total(w.models), recent: total(w.recent), cut: Number.isFinite(w.cutAt) })),
  };
})();

// Team 账号，2026-11-02 06:37Z 的诊断信息。每个窗口的起止和各模型用量、每天的 Token 合计是真的；
// 每日明细里各模型的相对值是编的：把 5 小时窗口的用量摊到每天（窗口里越靠前用得越多），每天的换算比例在 0.85–1.15 倍之间浮动。
// Team 接口有每个模型的 Token 但 credits 全是 0。官网历史里缺了 10/15 06:44 – 10/20 06:33 那个每周窗口，这里照原样缺着
const TEAM = (() => {
  const now = Date.parse("2026-11-02T06:37:04.332Z");
  const asOf = Date.parse("2026-11-02T00:00:00Z");
  const DAY = 86400000;
  const WEEKLY = [
    ["2026-11-01T06:51:50.433Z", "2026-11-08T06:51:50.433Z", false, {"gpt-6-astra": 1370, "gpt-6.1-sol": 303.7, "gpt-6.1-terra": 6.8}],
    ["2026-10-28T06:36:19.159Z", "2026-11-01T06:51:23.393Z", false, {"gpt-6-luna": 4.5, "gpt-6.1-sol": 8550.3, "gpt-6.1-terra": 1445.8}],
    ["2026-10-26T06:11:29.562Z", "2026-10-28T06:24:14Z", false, {"gpt-6-astra": 597.9, "gpt-6-luna": 0.6, "gpt-6.1-sol": 5629.6, "gpt-6.1-terra": 262.8}],
    ["2026-10-25T06:13:43.819Z", "2026-10-26T05:58:48Z", true, {"gpt-5.6-terra": 1.7, "gpt-6-astra": 87.4, "gpt-6-luna": 0, "gpt-6-sol": 43.4, "gpt-6.1-sol": 506.1}],
    ["2026-10-23T17:50:10.599Z", "2026-10-25T05:59:33Z", true, {"codex-auto-review": 0.8, "gpt-6-luna": 15, "gpt-6-sol": 75.1, "gpt-6.1-sol": 3267, "gpt-6.1-sol-wm": 70.1}],
    ["2026-10-22T22:30:07.116Z", "2026-10-23T17:31:40Z", false, {"codex-auto-review": 0.3, "gpt-6-luna": 12.4, "gpt-6-sol": 0.7, "gpt-6.1-sol": 3658.2, "gpt-6.1-sol-wm": 59.1}],
    ["2026-10-20T06:36:41.007Z", "2026-10-22T16:58:02Z", false, {"gpt-5.6-luna": 0.4, "gpt-6.1-sol": 6097}],
    ["2026-10-13T05:36:01.337Z", "2026-10-15T06:12:36Z", false, {"gpt-5.6-luna": 0.2, "gpt-6-astra": 904.1, "gpt-6.1-sol": 1284.4}],
    ["2026-10-12T11:43:23.506Z", "2026-10-13T04:56:31Z", false, {"gpt-5.6-luna": 0.5, "gpt-6-luna": 1.1, "gpt-6-sol": 41, "gpt-6.1-sol": 2665.1}],
  ];
  const SHORT = [
    ["2026-11-01T12:56:12.698Z", "2026-11-01T17:56:12.698Z", {"gpt-6.1-sol": 625.5, "gpt-6.1-terra": 43.8}],
    ["2026-11-01T06:51:23.393Z", "2026-11-01T11:51:22.756Z", {"gpt-6-astra": 8767.8, "gpt-6.1-sol": 1318.3}],
    ["2026-10-31T06:51:23.667Z", "2026-10-31T11:51:23.667Z", {"gpt-6.1-sol": 1587}],
    ["2026-10-31T01:00:22.192Z", "2026-10-31T06:00:22.192Z", {"gpt-6-luna": 14.8, "gpt-6.1-sol": 712.7, "gpt-6.1-terra": 148.7}],
    ["2026-10-30T15:36:10.238Z", "2026-10-30T20:36:10.238Z", {"gpt-6.1-sol": 785.5, "gpt-6.1-terra": 649.5}],
    ["2026-10-30T07:30:38.060Z", "2026-10-30T12:30:38.060Z", {"gpt-6.1-sol": 1048.9}],
    ["2026-10-30T01:22:50.117Z", "2026-10-30T06:22:50.117Z", {"gpt-6.1-sol": 7369.7}],
    ["2026-10-29T18:31:54.783Z", "2026-10-29T23:31:54.783Z", {"gpt-6.1-sol": 863.9}],
    ["2026-10-29T13:31:21.534Z", "2026-10-29T18:31:21.534Z", {"gpt-6-luna": 13.4, "gpt-6.1-sol": 3406.1, "gpt-6.1-terra": 5335.8}],
    ["2026-10-29T08:31:07.728Z", "2026-10-29T13:31:07.728Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 1334.3, "gpt-6.1-terra": 113.4}],
    ["2026-10-29T03:30:58.342Z", "2026-10-29T08:30:58.342Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 4329, "gpt-6.1-terra": 73.9}],
    ["2026-10-28T22:30:39.426Z", "2026-10-29T03:30:39.426Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 5981.3, "gpt-6.1-terra": 2931.8}],
    ["2026-10-28T16:40:11.417Z", "2026-10-28T21:40:11.417Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 10031.1}],
    ["2026-10-28T11:39:07.314Z", "2026-10-28T16:39:07.314Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 10124.4}],
    ["2026-10-28T06:36:19.207Z", "2026-10-28T11:36:19.207Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 7127.6}],
    ["2026-10-28T03:31:02.744Z", "2026-10-28T06:24:14Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 697.7}],
    ["2026-10-27T22:30:58.268Z", "2026-10-28T03:30:58.268Z", {"gpt-6-luna": 0.1, "gpt-6.1-sol": 1441.2}],
    ["2026-10-27T13:44:06.234Z", "2026-10-27T18:44:06.234Z", {"gpt-6-astra": 3826.6, "gpt-6-luna": 0.1, "gpt-6.1-sol": 5992.4}],
    ["2026-10-27T08:43:37.360Z", "2026-10-27T13:43:37.360Z", {"gpt-6.1-sol": 3334.5}],
    ["2026-10-27T03:35:22.879Z", "2026-10-27T08:35:22.879Z", {"gpt-6-luna": 0.3, "gpt-6.1-sol": 8330.2, "gpt-6.1-terra": 1682.2}],
    ["2026-10-26T22:30:06.612Z", "2026-10-27T03:30:06.612Z", {"gpt-6-luna": 3.2, "gpt-6.1-sol": 64}],
    ["2026-10-26T16:27:23.057Z", "2026-10-26T21:27:23.057Z", {"gpt-6.1-sol": 4581.8}],
    ["2026-10-26T11:27:00.245Z", "2026-10-26T16:27:00.245Z", {"gpt-6.1-sol": 10142.3}],
    ["2026-10-26T06:11:29.665Z", "2026-10-26T11:11:29.665Z", {"gpt-6.1-sol": 1445.5}],
    ["2026-10-26T04:00:08.699Z", "2026-10-26T05:58:48Z", {"gpt-5.6-terra": 11, "gpt-6-luna": 0, "gpt-6.1-sol": 61.5}],
    ["2026-10-25T22:30:07.361Z", "2026-10-26T03:30:07.361Z", {"gpt-6-astra": 559.6, "gpt-6-luna": 0, "gpt-6-sol": 2.3, "gpt-6.1-sol": 2814.6}],
    ["2026-10-25T11:32:46.186Z", "2026-10-25T16:32:46.186Z", {"gpt-6-sol": 191, "gpt-6.1-sol": 362.9}],
    ["2026-10-25T06:13:43.818Z", "2026-10-25T11:13:43.818Z", {"gpt-6-sol": 84.4}],
    ["2026-10-25T03:50:28.643Z", "2026-10-25T05:59:33Z", {"gpt-6-sol": 218.7, "gpt-6.1-sol-wm": 194.7}],
    ["2026-10-24T22:30:06.586Z", "2026-10-25T03:30:06.586Z", {"gpt-6-luna": 0, "gpt-6-sol": 78, "gpt-6.1-sol": 247.8}],
    ["2026-10-24T16:39:10.517Z", "2026-10-24T21:39:10.517Z", {"gpt-6-sol": 40.4, "gpt-6.1-sol": 7412.6}],
    ["2026-10-24T11:38:59.481Z", "2026-10-24T16:38:59.481Z", {"codex-auto-review": 5.2, "gpt-6-luna": 0.1, "gpt-6-sol": 143.6, "gpt-6.1-sol": 5925.5, "gpt-6.1-sol-wm": 253.8}],
    ["2026-10-24T05:35:28.520Z", "2026-10-24T10:35:28.520Z", {"gpt-6.1-sol": 4696.2}],
    ["2026-10-24T00:35:02.794Z", "2026-10-24T05:35:02.794Z", {"gpt-6-luna": 95.9, "gpt-6.1-sol": 2491.7}],
    ["2026-10-23T17:50:10.620Z", "2026-10-23T22:50:10.620Z", {"gpt-6.1-sol": 134.8}],
    ["2026-10-23T13:55:35.652Z", "2026-10-23T17:31:40Z", {"codex-auto-review": 1.7, "gpt-6-luna": 7.2, "gpt-6.1-sol": 9673, "gpt-6.1-sol-wm": 378.2}],
    ["2026-10-23T08:55:17.262Z", "2026-10-23T13:55:17.262Z", {"gpt-6-luna": 71.8, "gpt-6-sol": 4.7, "gpt-6.1-sol": 6138.3}],
    ["2026-10-23T03:45:51.050Z", "2026-10-23T08:45:51.050Z", {"gpt-6.1-sol": 7539.8}],
    ["2026-10-22T22:30:07.235Z", "2026-10-23T03:30:07.235Z", {"gpt-6-luna": 0, "gpt-6.1-sol": 61.7}],
    ["2026-10-22T16:58:02Z", "2026-10-22T17:02:59.556Z", {}],
    ["2026-10-22T12:02:59.517Z", "2026-10-22T16:58:02Z", {"gpt-6.1-sol": 7823.2}],
    ["2026-10-22T06:28:23.305Z", "2026-10-22T11:28:23.305Z", {"gpt-6.1-sol": 2240}],
    ["2026-10-22T01:27:24.473Z", "2026-10-22T06:27:24.473Z", {"gpt-5.6-luna": 0.4, "gpt-6.1-sol": 9060.5}],
    ["2026-10-21T17:45:21.770Z", "2026-10-21T22:45:21.770Z", {"gpt-5.6-luna": 0.4, "gpt-6.1-sol": 2095.5}],
    ["2026-10-21T09:46:47.973Z", "2026-10-21T14:46:47.973Z", {"gpt-5.6-luna": 0.2, "gpt-6.1-sol": 951.9}],
    ["2026-10-21T04:20:42.958Z", "2026-10-21T09:20:42.958Z", {"gpt-5.6-luna": 0.4, "gpt-6.1-sol": 4422.3}],
    ["2026-10-20T23:19:50.145Z", "2026-10-21T04:19:50.145Z", {"gpt-6.1-sol": 1938}],
    ["2026-10-20T16:58:05.926Z", "2026-10-20T21:58:05.926Z", {"gpt-6.1-sol": 1259.8}],
    ["2026-10-20T11:57:33.688Z", "2026-10-20T16:57:33.688Z", {"gpt-5.6-luna": 0.9, "gpt-6.1-sol": 4962.4}],
    ["2026-10-20T06:36:41.218Z", "2026-10-20T11:36:41.218Z", {"gpt-6.1-sol": 4266.9}],
    ["2026-10-20T05:37:53.563Z", "2026-10-20T06:33:06Z", {"gpt-6.1-sol": 3287.4}],
    ["2026-10-20T00:32:31.694Z", "2026-10-20T05:32:31.694Z", {"codex-auto-review": 17.8, "gpt-5.6-luna": 0.3, "gpt-6.1-sol": 5161.4, "gpt-6.1-sol-wm": 1021.3}],
    ["2026-10-19T13:40:20.424Z", "2026-10-19T18:40:20.424Z", {"gpt-5.6-luna": 0.4, "gpt-6-astra": 700, "gpt-6.1-sol": 4844.4}],
    ["2026-10-19T06:08:39.210Z", "2026-10-19T11:08:39.210Z", {"gpt-6.1-sol": 10039}],
    ["2026-10-19T01:08:38.236Z", "2026-10-19T06:08:38.236Z", {"gpt-6.1-sol": 6866}],
    ["2026-10-18T16:07:22.140Z", "2026-10-18T21:07:22.140Z", {"gpt-6.1-sol": 546.2}],
    ["2026-10-18T11:07:06.964Z", "2026-10-18T16:07:06.964Z", {"gpt-5.6-luna": 0.3, "gpt-6.1-sol": 4734.8}],
    ["2026-10-18T05:29:51.197Z", "2026-10-18T10:29:51.197Z", {"gpt-5.6-luna": 1.2, "gpt-6.1-sol": 317.6}],
    ["2026-10-18T00:28:56.893Z", "2026-10-18T05:28:56.893Z", {"gpt-5.6-luna": 0.6, "gpt-6.1-sol": 1007.1}],
    ["2026-10-17T01:43:25.322Z", "2026-10-17T06:43:25.322Z", {"gpt-5.6-luna": 1, "gpt-6.1-sol": 3161.5}],
    ["2026-10-16T14:54:59.555Z", "2026-10-16T19:54:59.555Z", {"gpt-6.1-sol": 1635}],
    ["2026-10-16T05:55:18.563Z", "2026-10-16T10:55:18.563Z", {"gpt-5.6-luna": 2.8, "gpt-6.1-sol": 9724}],
    ["2026-10-15T17:06:54.598Z", "2026-10-15T22:06:54.598Z", {"gpt-6.1-sol": 32.6}],
    ["2026-10-15T11:55:42.659Z", "2026-10-15T16:55:42.659Z", {"gpt-6-luna": 27.1, "gpt-6.1-sol": 3591.9}],
    ["2026-10-15T06:44:02.740Z", "2026-10-15T11:44:02.740Z", {"gpt-5.6-luna": 1, "gpt-6.1-sol": 3851.1}],
    ["2026-10-15T06:07:02.461Z", "2026-10-15T06:12:36Z", {"gpt-5.6-luna": 0.6, "gpt-6.1-sol": 267.4}],
    ["2026-10-14T09:25:33.541Z", "2026-10-14T14:25:33.541Z", {"gpt-6.1-sol": 181.2}],
    ["2026-10-14T01:46:52.372Z", "2026-10-14T06:46:52.372Z", {"gpt-5.6-luna": 0.4, "gpt-6.1-sol": 204.3}],
    ["2026-10-13T11:24:26.438Z", "2026-10-13T16:24:26.438Z", {"gpt-6.1-sol": 3333.3}],
    ["2026-10-13T05:36:01.337Z", "2026-10-13T10:36:01.337Z", {"gpt-5.6-luna": 0.3, "gpt-6-astra": 5786, "gpt-6.1-sol": 4233.8}],
    ["2026-10-13T00:20:08.687Z", "2026-10-13T04:56:31Z", {"gpt-5.6-luna": 0.5, "gpt-6.1-sol": 5688.2}],
    ["2026-10-12T17:30:29.806Z", "2026-10-12T22:30:29.806Z", {"gpt-6.1-sol": 2312.7}],
    ["2026-10-12T11:43:23.506Z", "2026-10-12T16:43:23.506Z", {"gpt-5.6-luna": 3, "gpt-6-luna": 7, "gpt-6-sol": 262.5, "gpt-6.1-sol": 9055.6}],
  ];
  const TOKENS = {"2026-10-12": 33371874, "2026-10-13": 35575995, "2026-10-14": 191020, "2026-10-15": 36197763, "2026-10-16": 51040050, "2026-10-17": 8653487, "2026-10-18": 28707518, "2026-10-19": 85464209, "2026-10-20": 84427511, "2026-10-21": 30742836, "2026-10-22": 79090158, "2026-10-23": 83987418, "2026-10-24": 78655278, "2026-10-25": 1860857, "2026-10-26": 44375294, "2026-10-27": 59327509, "2026-10-28": 71395535, "2026-10-29": 85022011, "2026-10-30": 53669248, "2026-10-31": 12241449, "2026-11-01": 12004862};
  // 11/2 还没进历史：实时 19% − 已结算 16.81%，按 5 小时 : 每周 ≈ 6 折成一个窗口
  const TODAY = ["2026-11-02T04:17:13Z", "2026-11-02T06:37:04Z", { "gpt-6.1-sol": 1314 }];
  const TOKENS_TODAY = 9000000;
  // 每 1 bp 的 5 小时额度大约合多少 credits，以及编 Token 用的相对费率
  const PER_BP = 0.05;
  const RATE = { "gpt-6-astra": 5, "gpt-6-sol": 1, "gpt-6.1-sol": 1, "gpt-6.1-sol-wm": 1, "gpt-6.1-terra": 0.5, "gpt-5.6-terra": 1, "gpt-5.6-luna": 0.1, "gpt-6-luna": 0.05, "codex-auto-review": 1 };
  // 10/27 的 gpt-6.1-sol 有 42% 是 Fast（诊断里的每日明细）
  const FAST = { "2026-10-27": { "gpt-6.1-sol": 0.42 } };
  let seed = 1102;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const iso = (ms) => new Date(ms).toISOString();
  const factor = new Map();
  for (let t = Date.parse("2026-10-04T00:00:00Z"); t <= asOf; t += DAY) factor.set(t, 0.85 + rand() * 0.3);
  const weeks = WEEKLY.map(([s, e]) => ({ start: Date.parse(s), end: Date.parse(e), credits: 0 }));
  // 窗口属于哪个周期：开始时刻落在里面的那个（边界容差 60 秒，靠后的优先）；都不落就是历史里缺的那个周期
  const owner = (t) => weeks.filter((w) => w.start - 60000 <= t && t < w.end).sort((a, b) => b.start - a.start)[0];
  const share = (x) => 2 * x - x * x;
  const perDay = new Map();
  [...SHORT, TODAY].forEach(([s, e, models]) => {
    const start = Date.parse(s);
    const end = Date.parse(e);
    const len = end - start;
    if (len <= 0) return;
    const o = owner(start);
    for (let d = Math.floor(start / DAY) * DAY; d < end; d += DAY) {
      const f = share((Math.min(end, d + DAY) - start) / len) - share((Math.max(start, d) - start) / len);
      if (f <= 0) continue;
      const date = iso(d).slice(0, 10);
      const bucket = perDay.get(date) || {};
      Object.entries(models).forEach(([m, bp]) => {
        const c = bp * f * factor.get(d) * PER_BP;
        bucket[m] = (bucket[m] || 0) + c;
        if (o) o.credits += c;
      });
      perDay.set(date, bucket);
    }
  });
  const dates = [...perDay.keys()].sort();
  const breakdown = dates.map((date) => {
    const models = {};
    Object.entries(perDay.get(date)).forEach(([m, c]) => {
      const fast = FAST[date]?.[m] || 0;
      if (c * (1 - fast) > 0) models[m] = c * (1 - fast);
      if (fast) models[`${m}:fast`] = c * fast;
    });
    return day(date, models, { cli: Object.values(models).reduce((a, b) => a + b, 0) });
  });
  const team = breakdown.map((row) => {
    const total = row.date === "2026-11-02" ? TOKENS_TODAY : TOKENS[row.date] || 0;
    const weight = row.models.map((m) => m.credits / (RATE[m.model] || 1) / (m.speed === "fast" ? 2.5 : 1));
    const all = weight.reduce((a, b) => a + b, 0) || 1;
    return {
      date: row.date,
      product_surface_usage_values: {},
      models: row.models.map((m, i) => {
        const t = Math.round((total * weight[i]) / all);
        const input = Math.round(t * 0.063);
        const output = Math.round(t * 0.006);
        return { model: m.model, speed: m.speed, credits: 0, on_demand_credits: 0, ...tokens(input, t - input - output, output) };
      }),
    };
  });
  const max = Math.max(...breakdown.map((r) => r.models.reduce((a, m) => a + m.credits, 0)));
  const period = ([s, e, complete, models], minutes) => {
    const bp = Object.values(models).reduce((a, b) => a + b, 0);
    return {
      window_minutes: minutes,
      plan_type: "team",
      starts_at: s,
      ends_at: e,
      accounting_complete: complete,
      used_basis_points: bp,
      breakdowns: [
        { dimension: "model", rows: rows(Object.entries(models)) },
        { dimension: "thread_source", rows: rows([["user", bp]]) },
        { dimension: "surface", rows: rows([["cli", bp]]) },
      ],
    };
  };
  return {
    now,
    team,
    usage: () => ({
      ...resetUsage(),
      plan_type: "team",
      account_id: ACCOUNT_ID,
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 17, limit_window_seconds: 18000, reset_after_seconds: 9612, reset_at: 1793611033 },
        secondary_window: { used_percent: 19, limit_window_seconds: 604800, reset_after_seconds: 519288, reset_at: 1794120710 },
      },
      rate_limit_reset_credits: { available_count: 1, applicable_available_count: 0 },
    }),
    history: () => ({
      data_as_of: iso(asOf).replace(".000Z", "Z"),
      coverage_start: "2026-10-03T00:00:00Z",
      coverage_complete: false,
      approximate: true,
      boundary_tolerance_seconds: 60,
      periods: [
        ...WEEKLY.map((w) => period(w, 10080)),
        ...SHORT.map(([s, e, models]) => period([s, e, Date.parse(e) <= asOf, models], 300)),
      ].sort((a, b) => b.starts_at.localeCompare(a.starts_at)),
    }),
    breakdown,
    totals: [],
    // 每日明细是按区间里用量最多的那天 = 100 归一化的，真值也换成同样的单位
    relativeTruth: true,
    truth: weeks.map((w) => ({ start: w.start, credits: (w.credits / max) * 100, recent: (w.credits / max) * 100 })),
  };
})();

// 同一个 Plus 账号的诊断：12/2（--shift）、12/10（--stale）、12/11（--catchup）
const plusScenario = (extra) => {
  const now = extra.now;
  const asOf = extra.asOf;
  const weekly = [
    ...extra.weekly,
    ["2026-11-15T10:51:59.496000Z", "2026-11-22T10:51:59.496000Z", false, { "codex-auto-review": 0.2, "gpt-5.6-luna": 0.8, "gpt-6-astra": 3130.9, "gpt-6.1-sol": 880.9, "gpt-6.2-astra": 2420.1, "gpt-6.2-sol": 2278.3 }],
    ["2026-11-08T08:08:36.036000Z", "2026-11-15T08:08:36.036000Z", false, { "gpt-5.6-luna": 0.8, "gpt-6-astra": 9829.8, "gpt-6.1-sol": 103.5, "gpt-6.1-terra": 93.1 }],
  ];
  const short = [
    ...extra.short,
    ["2026-11-27T12:46:49.153000Z", "2026-11-27T17:46:49.153000Z", true, { "gpt-5.6-luna": 0.4923516, "gpt-6.2-astra": 4937.78464 }],
    ["2026-11-27T06:57:35.153000Z", "2026-11-27T11:57:35.153000Z", true, { "gpt-5.6-luna": 1.39194, "gpt-6.2-astra": 5329.94608 }],
    ["2026-11-26T11:58:00.831000Z", "2026-11-26T16:58:00.831000Z", false, { "gpt-5.6-luna": 0.2522808, "gpt-6.2-astra": 10085.46896 }],
    ["2026-11-26T05:22:48.204000Z", "2026-11-26T10:22:48.204000Z", true, { "gpt-5.6-luna": 3.4568952, "gpt-6.2-astra": 4666.94064 }],
    ["2026-11-25T05:04:40.904000Z", "2026-11-25T10:04:40.904000Z", true, { "gpt-5.6-luna": 0.5542896, "gpt-6.2-astra": 2984.20224 }],
    ["2026-11-24T13:33:04.951000Z", "2026-11-24T18:33:04.951000Z", true, { "gpt-5.6-luna": 0.3674988, "gpt-6.2-astra": 267.65184 }],
    ["2026-11-24T04:33:31.736000Z", "2026-11-24T09:33:31.736000Z", true, { "gpt-5.6-luna": 0.2462868, "gpt-6.2-astra": 357.55008 }],
    ["2026-11-23T13:29:50.682000Z", "2026-11-23T18:29:50.682000Z", true, { "gpt-5.6-luna": 0.3444108, "gpt-6.2-astra": 2527.8512 }],
    ["2026-11-23T06:19:21.832000Z", "2026-11-23T11:19:21.832000Z", true, { "gpt-5.6-luna": 0.4952376, "gpt-6.2-astra": 8909.08, "gpt-6.2-sol": 938.7744 }],
    ["2026-11-22T09:44:33.159000Z", "2026-11-22T14:44:33.159000Z", true, { "gpt-5.6-luna": 0.8070144, "gpt-6.2-astra": 1803.6592, "gpt-6.2-sol": 108.46682 }],
    ["2026-11-22T03:31:34.579000Z", "2026-11-22T08:31:34.579000Z", true, { "gpt-5.6-luna": 0.4894656, "gpt-6.2-astra": 5525.37296, "gpt-6.2-sol": 4191.596612 }],
    ["2026-11-21T18:18:58.922000Z", "2026-11-21T23:18:58.922000Z", true, { "gpt-5.6-luna": 0.3, "gpt-6.2-sol": 1603.1 }],
    ["2026-11-21T06:17:11.780000Z", "2026-11-21T11:17:11.780000Z", false, { "gpt-5.6-luna": 0.6, "gpt-6.2-astra": 5080.3, "gpt-6.2-sol": 4953.8 }],
    ["2026-11-20T05:23:36.085000Z", "2026-11-20T10:23:36.085000Z", true, { "gpt-5.6-luna": 0.8, "gpt-6.2-astra": 3205 }],
    ["2026-11-19T15:33:51.990000Z", "2026-11-19T20:33:51.990000Z", true, { "gpt-6.2-sol": 674.4 }],
    ["2026-11-19T10:33:33.532000Z", "2026-11-19T15:33:33.532000Z", true, { "gpt-5.6-luna": 0.8, "gpt-6.2-astra": 686.3, "gpt-6.2-sol": 1910.9 }],
    ["2026-11-18T05:29:41.905000Z", "2026-11-18T10:29:41.905000Z", true, { "gpt-5.6-luna": 0.5, "gpt-6.2-sol": 1139.1 }],
    ["2026-11-16T12:35:56.151000Z", "2026-11-16T17:35:56.151000Z", true, { "gpt-6-astra": 6278.9, "gpt-6.1-sol": 763.3 }],
    ["2026-11-16T07:06:43.176000Z", "2026-11-16T12:06:43.176000Z", true, { "gpt-5.6-luna": 0.8, "gpt-6-astra": 3711.5, "gpt-6.1-sol": 4874.4 }],
    ["2026-11-15T10:51:59.496000Z", "2026-11-15T15:51:59.496000Z", false, { "codex-auto-review": 1.2, "gpt-5.6-luna": 0.4, "gpt-6-astra": 10047.3 }],
    ["2026-11-13T13:11:20.728000Z", "2026-11-13T18:11:20.728000Z", false, { "gpt-6-astra": 4633.5 }],
    ["2026-11-13T07:22:52.948000Z", "2026-11-13T12:22:52.948000Z", true, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 5077.4 }],
    ["2026-11-13T01:58:22.344000Z", "2026-11-13T06:58:22.344000Z", true, { "gpt-6-astra": 802.7 }],
    ["2026-11-12T13:59:11.048000Z", "2026-11-12T18:59:11.048000Z", false, { "gpt-5.6-luna": 2.2, "gpt-6-astra": 10121.9 }],
    ["2026-11-11T11:05:56.663000Z", "2026-11-11T16:05:56.663000Z", true, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 3662.5 }],
    ["2026-11-11T04:50:11.948000Z", "2026-11-11T09:50:11.948000Z", true, { "gpt-6-astra": 9632.1 }],
    ["2026-11-10T01:37:42.810000Z", "2026-11-10T06:37:42.810000Z", false, { "gpt-5.6-luna": 1, "gpt-6-astra": 10072.4 }],
    ["2026-11-09T14:24:26.313000Z", "2026-11-09T19:24:26.313000Z", true, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 6478.3 }],
    ["2026-11-09T08:48:57.916000Z", "2026-11-09T13:48:57.916000Z", true, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 3012, "gpt-6.1-terra": 7.9 }],
    ["2026-11-09T01:58:15.227000Z", "2026-11-09T06:58:15.227000Z", true, { "gpt-6.1-sol": 581.7 }],
    ["2026-11-08T14:33:37.370000Z", "2026-11-08T19:33:37.370000Z", true, { "gpt-6.1-sol": 81 }],
    ["2026-11-08T08:08:36.074000Z", "2026-11-08T13:08:36.074000Z", false, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 9418, "gpt-6.1-terra": 587.7 }],
  ];
  const period = ([s, e, complete, models], minutes) => {
    const bp = Object.values(models).reduce((a, b) => a + b, 0);
    return {
      window_minutes: minutes,
      plan_type: "plus",
      starts_at: s,
      ends_at: e,
      accounting_complete: complete,
      used_basis_points: bp,
      breakdowns: [
        { dimension: "model", rows: rows(Object.entries(models)) },
        { dimension: "thread_source", rows: rows([["user", bp]]) },
      ],
    };
  };
  const DAYS = [
    ["2026-11-08", 270.2, 12824183, { "gpt-6.1-sol": 0.21, "gpt-6-astra": 35.82, "gpt-6.1-terra": 1.63 }],
    ["2026-11-09", 265.4, 8328344, { "gpt-6.1-sol": 2.02, "gpt-6-astra": 34.96, "gpt-6.1-terra": 0.01 }],
    ["2026-11-10", 255.7, 6564739, { "gpt-6-astra": 35.64 }],
    ["2026-11-11", 358.4, 8844380, { "gpt-6-astra": 49.96 }],
    ["2026-11-12", 274.8, 6628289, { "gpt-6-astra": 38.31, "gpt-5.6-luna": 0.01 }],
    ["2026-11-13", 316.9, 5512671, { "gpt-6-astra": 28.45, "gpt-6-astra:fast": 15.73 }],
    ["2026-11-15", 254.2, 7453843, { "gpt-6-astra": 35.44 }],
    ["2026-11-16", 450.6, 33918056, { "gpt-6.1-sol": 15.79, "gpt-6-astra": 47.03 }],
    ["2026-11-18", 40.5, 7895832, { "gpt-6.2-sol": 5.65 }],
    ["2026-11-19", 126.2, 28422166, { "gpt-6.2-astra": 2.55, "gpt-6.2-sol": 15.04 }],
    ["2026-11-20", 84.1, 3544070, { "gpt-6.2-astra": 11.72 }],
    ["2026-11-21", 305.5, 51695862, { "gpt-6.2-astra": 18.5, "gpt-6.2-sol": 24.1 }],
    ["2026-11-22", 266.51788, 32442631, { "gpt-6.2-astra": 23.3, "gpt-6.2-sol": 13.86 }],
    ["2026-11-23", 406.129001, 23529384, { "gpt-6.2-astra": 52.69, "gpt-6.2-sol": 3.93 }],
    ["2026-11-24", 13.247064, 472407, { "gpt-6.2-astra": 1.84 }],
    ["2026-11-25", 63, 3101852, { "gpt-6.2-astra": 8.78 }],
    ["2026-11-26", 255.2, 10071001, { "gpt-6.2-astra": 24.54, "gpt-6.2-astra:fast": 11.02, "gpt-5.6-luna": 0.01 }],
    ["2026-11-27", 172.9, 8033400, { "gpt-6.2-astra": 24.1, "gpt-5.6-luna": 0.01 }],
    ...extra.days,
  ];
  // 按 10/31 最大日 717.3 credits 还原成绝对 credits，normalize 后和真实诊断一致
  const K = 7.173;
  const breakdown = DAYS.map(([d, , , m]) => day(d, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v * K]))));
  const totals = DAYS.map(([d, abs, tok]) => {
    const input = Math.round(tok * 0.04);
    const output = Math.round(tok * 0.003);
    return counts(d, abs, input, tok - input - output, output);
  });
  return {
    now,
    usage: () => ({
      ...resetUsage(),
      rate_limit: extra.rateLimit,
      model_usage: { "gpt-6-astra": { available: true, available_at: null, credits_would_enable: false } },
      rate_limit_reset_credits: { available_count: extra.resetCards ?? 2, applicable_available_count: 0 },
    }),
    history: () => ({
      data_as_of: asOf,
      coverage_start: "2026-10-29T00:00:00Z",
      coverage_complete: false,
      approximate: true,
      boundary_tolerance_seconds: 60,
      periods: [
        ...weekly.map((w) => period(w, 10080)),
        ...short.map((s) => period(s, 300)),
      ].sort((a, b) => b.starts_at.localeCompare(a.starts_at)),
    }),
    breakdown,
    totals,
  };
};
// 12/2 06:56Z：官网 11/25 前后更正了 GPT-6.2 的计量，最近两个周期每 100% 周额度只合约 1070 credits。
// 12/2 又提前重置了一次，官网只结算到 12/2 00:00，12/2 的每日明细还没出来。days 的相对值按 11/28 诊断的尺度换算
const SHIFT_BASE = {
  asOf: "2026-12-02T00:00:00Z",
  weekly: [
    ["2026-12-01T12:40:15.413000Z", "2026-12-08T12:40:15.413000Z", false, { "gpt-5.6-luna": 0.044413875, "gpt-6.2-astra": 3085.8247 }],
    ["2026-11-29T14:14:54.780000Z", "2026-12-01T12:39:49.597000Z", false, { "gpt-5.6-luna": 0.51728775, "gpt-6.2-astra": 5192.05925, "gpt-6.2-sol": 13.077474375 }],
    ["2026-11-22T12:58:38.994000Z", "2026-11-29T12:58:38.994000Z", false, { "gpt-5.6-luna": 1.4, "gpt-6.2-astra": 9642.2, "gpt-6.2-sol": 146.7 }],
  ],
  short: [
    ["2026-12-01T17:58:41.150000Z", "2026-12-01T22:58:41.150000Z", true, { "gpt-6.2-astra": 9674.35728 }],
    ["2026-12-01T12:40:15.413000Z", "2026-12-01T17:40:15.413000Z", false, { "gpt-5.6-luna": 0.2842488, "gpt-6.2-astra": 10074.9208 }],
    ["2026-12-01T10:35:55.476000Z", "2026-12-01T12:39:49.597000Z", false, { "gpt-5.6-luna": 0.5880336, "gpt-6.2-astra": 10052.3584 }],
    ["2026-12-01T05:24:27.686000Z", "2026-12-01T10:24:27.686000Z", true, { "gpt-5.6-luna": 0.5938056, "gpt-6.2-astra": 4961.1168 }],
    ["2026-11-30T11:30:52.228000Z", "2026-11-30T16:30:52.228000Z", true, { "gpt-5.6-luna": 0.5174376, "gpt-6.2-astra": 4610.13616 }],
    ["2026-11-30T06:25:42.539000Z", "2026-11-30T11:25:42.539000Z", true, { "gpt-5.6-luna": 1.34754, "gpt-6.2-astra": 9866.71296, "gpt-6.2-sol": 83.695836 }],
    ["2026-11-29T14:14:54.855000Z", "2026-11-29T19:14:54.855000Z", true, { "gpt-5.6-luna": 0.2638248, "gpt-6.2-astra": 3738.85488 }],
    ["2026-11-29T04:03:12.373000Z", "2026-11-29T09:03:12.373000Z", true, { "gpt-5.6-luna": 0.3310908, "gpt-6.2-astra": 1051.61184 }],
    ["2026-11-28T08:39:00.577000Z", "2026-11-28T13:39:00.577000Z", false, { "gpt-5.6-luna": 0.3226548, "gpt-6.2-astra": 10070.62864 }],
    ["2026-11-28T03:12:56.575000Z", "2026-11-28T08:12:56.575000Z", true, { "gpt-5.6-luna": 0.5673876, "gpt-6.2-astra": 9709.30384 }],
  ],
  days: [
    ["2026-11-28", 346.4, 21356118, { "gpt-6.2-astra": 48.29 }],
    ["2026-11-29", 87.7, 3690340, { "gpt-6.2-astra": 12.23 }],
    ["2026-11-30", 241.7, 10777393, { "gpt-6.2-astra": 33.47, "gpt-6.2-sol": 0.22, "gpt-5.6-luna": 0.01 }],
    ["2026-12-01", 579.3, 30765510, { "gpt-6.2-astra": 80.75, "gpt-5.6-luna": 0.01 }],
  ],
};
const SHIFT = plusScenario({
  ...SHIFT_BASE,
  now: Date.parse("2026-12-02T06:56:53.758Z"),
  rateLimit: {
    allowed: true,
    limit_reached: false,
    primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_after_seconds: 15610, reset_at: 1796210220 },
    secondary_window: { used_percent: 2, limit_window_seconds: 604800, reset_after_seconds: 602410, reset_at: 1796797020 },
  },
});

// 12/10 06:18Z：官网每日明细已经直接返回 gpt-6.2-astra，但 plan_limit_history 仍停在 12/2 00:00（滞后 8 天），
// 中间 12/2–12/6 的重置周期缺失，导致 12/1 周期吃进两周共 ~2050 credits；应放弃估算并按「至少 30.9%」显示
const STALE = plusScenario({
  ...SHIFT_BASE,
  now: Date.parse("2026-12-10T06:17:59.609Z"),
  resetCards: 1,
  rateLimit: {
    allowed: true,
    limit_reached: false,
    primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1796901476 },
    secondary_window: { used_percent: 59, limit_window_seconds: 604800, reset_after_seconds: 283849, reset_at: 1797167325 },
  },
  days: [
    ...SHIFT_BASE.days,
    ["2026-12-02", 408.5, 19345548, { "gpt-6.2-astra": 56.95 }],
    ["2026-12-03", 317.5, 16133452, { "gpt-6.2-astra": 44.06, "gpt-6.2-sol": 0.19 }],
    ["2026-12-04", 272.8, 16288138, { "gpt-6.2-astra": 35.32, "gpt-6.2-sol": 2.71 }],
    ["2026-12-05", 427.3, 29235216, { "gpt-6.2-astra": 59.57 }],
    ["2026-12-06", 391.4, 24108805, { "gpt-6.2-astra": 53.85, "gpt-6.2-sol": 0.7, "gpt-5.6-luna": 0.01 }],
    ["2026-12-07", 40.6, 2342227, { "gpt-6.2-astra": 5.57, "gpt-6.2-sol": 0.03, "gpt-6-luna": 0.05 }],
    ["2026-12-08", 246.0, 28166553, { "gpt-6.2-astra": 24.58, "gpt-6.2-sol": 9.71, "gpt-5.6-luna": 0.01 }],
    ["2026-12-09", 249.8, 9811640, { "gpt-6.2-astra": 34.82 }],
  ],
});

// 12/11 12:58Z：历史推进到 12/5，补出了 12/1–12/3 的重置周期。当前周从 12/6 开始，仍然没有结算。
// 窗口及每日模型相对值来自诊断；抽样之外的窗口只有一位小数，核对 credits 时允许 2 的舍入误差。
const CATCHUP = (() => {
  const scenario = plusScenario({
    now: Date.parse("2026-12-11T12:58:33.355Z"),
    asOf: "2026-12-05T00:00:00Z",
    resetCards: 1,
    rateLimit: {
      allowed: true,
      limit_reached: false,
      primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1797011910 },
      secondary_window: { used_percent: 62, limit_window_seconds: 604800, reset_after_seconds: 173416, reset_at: 1797167325 },
    },
    weekly: [
      ["2026-12-03T07:51:37.273000Z", "2026-12-10T07:51:37.273000Z", true, { "gpt-5.6-luna": 0.326853375, "gpt-6.2-astra": 3311.188175, "gpt-6.2-sol": 128.071685, unknown: 0.104166671875 }],
      ["2026-12-02T06:17:00.424000Z", "2026-12-03T07:27:36Z", false, { "gpt-5.6-luna": 0.1430581875, "gpt-6.2-astra": 3400.298775 }],
      ["2026-12-01T12:40:15.305000Z", "2026-12-02T04:35:24Z", false, { "gpt-5.6-luna": 0.1, "gpt-6.2-astra": 3860.2 }],
      ...SHIFT_BASE.weekly.slice(1),
      ["2026-11-01T05:12:43.682000Z", "2026-11-08T05:12:43.682000Z", false, { "gpt-5.6-luna": 49.3, "gpt-5.6-terra": 235.6, "gpt-6-astra": 3568.2, "gpt-6-luna": 9.9, "gpt-6.1-sol": 2677.7, "gpt-6.1-terra": 190.6 }],
    ],
    short: [
      ["2026-12-04T12:18:38.773000Z", "2026-12-04T17:18:38.773000Z", true, { "gpt-5.6-luna": 0.3368628, "gpt-6.2-astra": 5164.82304 }],
      ["2026-12-04T05:28:55.543000Z", "2026-12-04T10:28:55.543000Z", true, { "gpt-5.6-luna": 0.8656224, "gpt-6.2-astra": 8662.2616, "gpt-6.2-sol": 764.84842 }],
      ["2026-12-03T15:59:36.882000Z", "2026-12-03T20:59:36.882000Z", true, { "gpt-5.6-luna": 0.3426348, "gpt-6.2-astra": 204.45696 }],
      ["2026-12-03T07:51:37.274000Z", "2026-12-03T12:51:37.274000Z", true, { "gpt-5.6-luna": 0.5467416, "gpt-6.2-astra": 7160.06272, "gpt-6.2-sol": 54.810364, unknown: 0.6666667 }],
      ["2026-12-03T05:12:03.607000Z", "2026-12-03T07:27:36Z", true, { "gpt-5.6-luna": 0.2502828, "gpt-6.2-astra": 9412.16288 }],
      ["2026-12-02T11:17:48.718000Z", "2026-12-02T16:17:48.718000Z", true, { "gpt-6.2-astra": 2252.75024 }],
      ["2026-12-02T06:17:00.423000Z", "2026-12-02T11:17:00.423000Z", false, { "gpt-5.6-luna": 0.6652896, "gpt-6.2-astra": 10096.99904 }],
      ["2026-12-02T03:41:29.191000Z", "2026-12-02T04:35:24Z", false, { "gpt-5.6-luna": 0.2580528, "gpt-6.2-astra": 4956.32144 }],
      ...SHIFT_BASE.short,
      ["2026-11-07T14:51:57.461000Z", "2026-11-07T19:51:57.461000Z", true, { "gpt-5.6-luna": 0.2, "gpt-6-astra": 1686.6 }],
      ["2026-11-07T09:50:38.383000Z", "2026-11-07T14:50:38.383000Z", true, { "gpt-5.6-luna": 0.5, "gpt-6-astra": 6836, "gpt-6.1-sol": 433.3 }],
      ["2026-11-07T02:44:17.428000Z", "2026-11-07T07:44:17.428000Z", false, { "gpt-5.6-luna": 0.4, "gpt-6-astra": 9832.2, "gpt-6-luna": 5.3, "gpt-6.1-sol": 239.9 }],
      ["2026-11-06T04:10:04.383000Z", "2026-11-06T09:10:04.383000Z", true, { "gpt-5.6-luna": 23.8, "gpt-5.6-terra": 281.5, "gpt-6-astra": 849.5, "gpt-6-luna": 5.7, "gpt-6.1-sol": 340.3 }],
      ["2026-11-05T05:41:21.959000Z", "2026-11-05T10:41:21.959000Z", true, { "gpt-6-luna": 5.8 }],
    ],
    days: [],
  });
  const daily = [
    ["2026-11-12", 274.8, 6628289, { "gpt-6-astra": 47.43, "gpt-5.6-luna": 0.01 }],
    ["2026-11-13", 316.9, 5512671, { "gpt-6-astra": 35.23, "gpt-6-astra:fast": 19.48 }],
    ["2026-11-15", 254.2, 7453843, { "gpt-6-astra": 43.88 }],
    ["2026-11-16", 450.6, 33918056, { "gpt-6-astra": 58.23, "gpt-6.1-sol": 19.55 }],
    ["2026-11-18", 40.5, 7895832, { "gpt-6.2-sol": 6.99 }],
    ["2026-11-19", 126.2, 28422166, { "gpt-6.2-astra": 3.16, "gpt-6.2-sol": 18.63 }],
    ["2026-11-20", 84.1, 3544070, { "gpt-6.2-astra": 14.51 }],
    ["2026-11-21", 305.5, 51695862, { "gpt-6.2-astra": 22.9, "gpt-6.2-sol": 29.84 }],
    ["2026-11-22", 266.5, 32442631, { "gpt-6.2-astra": 28.84, "gpt-6.2-sol": 17.16, "gpt-5.6-luna": 0.01 }],
    ["2026-11-23", 406.1, 23529384, { "gpt-6.2-astra": 65.24, "gpt-6.2-sol": 4.86 }],
    ["2026-11-24", 13.2, 472407, { "gpt-6.2-astra": 2.28 }],
    ["2026-11-25", 63, 3101852, { "gpt-6.2-astra": 10.88 }],
    ["2026-11-26", 255.2, 10071001, { "gpt-6.2-astra": 30.38, "gpt-6.2-astra:fast": 13.65, "gpt-5.6-luna": 0.01 }],
    ["2026-11-27", 172.9, 8033400, { "gpt-6.2-astra": 29.83, "gpt-5.6-luna": 0.01 }],
    ["2026-11-28", 346.4, 21356118, { "gpt-6.2-astra": 59.8 }],
    ["2026-11-29", 87.7, 3690340, { "gpt-6.2-astra": 15.14 }],
    ["2026-11-30", 241.7, 10777393, { "gpt-6.2-astra": 41.44, "gpt-6.2-sol": 0.27, "gpt-5.6-luna": 0.01 }],
    ["2026-12-01", 579.3, 30765510, { "gpt-6.2-astra": 99.99, "gpt-5.6-luna": 0.01 }],
    ["2026-12-02", 408.5, 19345548, { "gpt-6.2-astra": 70.51 }],
    ["2026-12-03", 317.5, 16133452, { "gpt-6.2-astra": 54.56, "gpt-6.2-sol": 0.24 }],
    ["2026-12-04", 272.8, 16288138, { "gpt-6.2-astra": 43.73, "gpt-6.2-sol": 3.35 }],
    ["2026-12-05", 427.29615999999993, 29235216, { "gpt-6.2-astra": 73.76 }, [452743, 28733056, 49417]],
    ["2026-12-06", 391.383125, 24108805, { "gpt-6.2-astra": 66.68, "gpt-6.2-sol": 0.87, "gpt-5.6-luna": 0.01 }, [513940, 23525504, 69361]],
    ["2026-12-07", 40.565195, 2342227, { "gpt-6.2-astra": 6.9, "gpt-6.2-sol": 0.04, "gpt-6-luna": 0.06 }, [149862, 2178432, 13933]],
    ["2026-12-08", 246, 28166553, { "gpt-6.2-astra": 30.43, "gpt-6.2-sol": 12.02, "gpt-5.6-luna": 0.01 }],
    ["2026-12-09", 249.8, 9811640, { "gpt-6.2-astra": 43.12 }],
    ["2026-12-10", 28.2, 7016567, { "gpt-6.2-sol": 4.86 }],
    ["2026-12-11", 8.6, 266602, { "gpt-6.2-astra": 1.26, "gpt-6.2-sol": 0.23 }],
  ];
  // 未抽样的日期只知道 Token 合计，沿用旧夹具的三类比例；金额没有真实值可供核对。
  scenario.breakdown = daily.map(([d, , , models]) => day(d, models));
  scenario.totals = daily.map(([d, abs, tok, , parts]) => {
    const input = Math.round(tok * 0.04);
    const output = Math.round(tok * 0.003);
    return counts(d, abs, ...(parts || [input, tok - input - output, output]));
  });
  const history = scenario.history;
  scenario.history = () => ({ ...history(), coverage_start: "2026-11-05T00:00:00Z" });
  scenario.expectedComputed = {
    per100: 1289,
    shortRatio: 0.15625,
    settled: [0, 34.4, 34, 38.6, 52.06, 97.9, 87.11, 100.27, 67.31],
    amounts: [799, 1006, 469, 446, 560, 1292, 1512, 592, 0],
    resetDay: ["2026-12-06 credits 226", "2026-12-06 credits 165"],
  };
  return scenario;
})();

const makePeriod = ([start, end, complete, models, sources], minutes) => {
  const used = models ? Object.values(models).reduce((total, value) => total + value, 0) : null;
  return {
    window_minutes: minutes, plan_type: "plus", starts_at: start, ends_at: end,
    accounting_complete: complete, used_basis_points: used,
    breakdowns: models ? [
      { dimension: "model", rows: rows(Object.entries(models)) },
      { dimension: "thread_source", rows: rows(Object.entries(sources || { user: used })) },
    ] : null,
  };
};

const syntheticCounts = (date, abs, tok) => {
  const input = Math.round(tok * 0.04);
  const output = Math.round(tok * 0.003);
  return counts(date, abs, input, tok - input - output, output);
};

const ASTRA = (() => {
  const now = Date.parse("2026-12-13T06:25:22.420Z");
  const short = [
    ["2026-12-11T04:12:01.601000Z", "2026-12-11T09:12:01.601000Z", true, { "gpt-5.6-luna": 0.6363408, "gpt-6.2-astra": 471.96352, "gpt-6.2-sol": 67.59326 }],
    ["2026-12-10T08:49:02.556000Z", "2026-12-10T13:49:02.556000Z", true, { "gpt-5.6-luna": 0.2549448, "gpt-6.2-sol": 1484.033152 }],
    ["2026-12-09T14:03:45.600000Z", "2026-12-09T19:03:45.600000Z", true, { "gpt-5.6-luna": 0.2647128, "gpt-6.2-astra": 5210.6904 }],
    ["2026-12-09T07:07:12.686000Z", "2026-12-09T12:07:12.686000Z", true, { "gpt-5.6-luna": 0.5331996, "gpt-6.2-astra": 8060.42352 }],
    ["2026-12-08T09:59:56.619000Z", "2026-12-08T14:59:56.619000Z", false, { "gpt-6.2-astra": 10042.24816, "gpt-6.2-sol": 75.262572 }],
    ["2026-12-08T04:53:57.206000Z", "2026-12-08T09:53:57.206000Z", false, { "gpt-5.6-luna": 1.9856124, "gpt-6.2-sol": 1626.745876 }],
    ["2026-12-07T11:42:21.812000Z", "2026-12-07T16:42:21.812000Z", true, { "gpt-5.6-luna": 0.3535128, "gpt-6.2-astra": 2497.54208 }],
    ["2026-12-07T03:24:13.125000Z", "2026-12-07T08:24:13.125000Z", true, { "gpt-6-luna": 23.201472, "gpt-6.2-sol": 13.11646 }],
    ["2026-12-06T13:08:45.271000Z", "2026-12-06T18:08:45.271000Z", false, { "gpt-6.2-astra": 10093.29712 }],
    ["2026-12-06T11:55:14.082000Z", "2026-12-06T13:08:24.676000Z", false, { "gpt-5.6-luna": 0.5118876, "gpt-6.2-astra": 10017.61856 }],
    ["2026-12-06T06:33:40.051000Z", "2026-12-06T11:33:40.051000Z", true, { "gpt-5.6-luna": 0.7821504, "gpt-6.2-astra": 5019.00112, "gpt-6.2-sol": 212.804788 }],
    ["2026-12-05T11:59:50.313000Z", "2026-12-05T16:59:50.313000Z", false, { "gpt-6.2-astra": 10035.3 }],
    ["2026-12-05T05:06:35.373000Z", "2026-12-05T10:06:35.373000Z", true, { "gpt-6.2-astra": 9979.8 }],
  ];
  const weekly = [
    ["2026-12-06T13:08:45.271000Z", "2026-12-13T13:08:45.271000Z", false, { "gpt-5.6-luna": 0.6294255, "gpt-6-luna": 3.62523, "gpt-6.2-astra": 5683.77575, "gpt-6.2-sol": 510.42989375 }],
    ["2026-12-03T07:51:37.273000Z", "2026-12-06T13:08:24.676000Z", false, { "gpt-5.6-luna": 0.5, "gpt-6.2-astra": 8788, "gpt-6.2-sol": 161.3, unknown: 0.1 }],
  ];
  const history = CATCHUP.history();
  history.data_as_of = "2026-12-12T00:00:00Z";
  history.coverage_start = "2026-11-12T00:00:00Z";
  history.periods = [
    ...weekly.map((period) => makePeriod(period, 10080)),
    ...short.map((period) => makePeriod(period, 300)),
    ...history.periods.filter((period) => period.window_minutes === 10080
      ? period.starts_at >= "2026-11-08" && period.starts_at < "2026-12-03"
      : period.starts_at >= "2026-11-12"),
  ].sort((left, right) => right.starts_at.localeCompare(left.starts_at));
  const daily = [
    ["2026-11-15", { "gpt-6-astra": 32.22 }],
    ["2026-11-16", { "gpt-6.1-sol": 14.36, "gpt-6-astra": 42.77 }],
    ["2026-11-18", { "gpt-6.2-sol": 5.13 }],
    ["2026-11-19", { "gpt-6.2-astra": 2.32, "gpt-6.2-sol": 13.68 }],
    ["2026-11-20", { "gpt-6.2-astra": 10.66 }],
    ["2026-11-21", { "gpt-6.2-astra": 16.82, "gpt-6.2-sol": 21.91 }],
    ["2026-11-22", { "gpt-6.2-astra": 21.18, "gpt-6.2-sol": 12.6 }],
    ["2026-11-23", { "gpt-6.2-astra": 47.91, "gpt-6.2-sol": 3.57 }],
    ["2026-11-24", { "gpt-6.2-astra": 1.68 }],
    ["2026-11-25", { "gpt-6.2-astra": 7.99 }],
    ["2026-11-26", { "gpt-6.2-astra": 22.31, "gpt-6.2-astra:fast": 10.02, "gpt-5.6-luna": 0.01 }],
    ["2026-11-27", { "gpt-6.2-astra": 21.91, "gpt-5.6-luna": 0.01 }],
    ["2026-11-28", { "gpt-6.2-astra": 43.92 }],
    ["2026-11-29", { "gpt-6.2-astra": 11.12 }],
    ["2026-11-30", { "gpt-6.2-astra": 30.44, "gpt-6.2-sol": 0.2, "gpt-5.6-luna": 0.01 }],
    ["2026-12-01", { "gpt-6.2-astra": 73.44 }],
    ["2026-12-02", { "gpt-6.2-astra": 51.78 }],
    ["2026-12-03", { "gpt-6.2-astra": 40.07, "gpt-6.2-sol": 0.17 }],
    ["2026-12-04", { "gpt-6.2-astra": 32.12, "gpt-6.2-sol": 2.46 }],
    ["2026-12-05", { "gpt-6.2-astra": 54.17 }],
    ["2026-12-06", { "gpt-6.2-astra": 48.97, "gpt-6.2-sol": 0.64 }],
    ["2026-12-07", { "gpt-6.2-astra": 5.064349832161238, "gpt-6.2-sol": 0.03125589391649961, "gpt-6-luna": 0.04595814410988112 }],
    ["2026-12-08", { "gpt-6.2-astra": 22.349397953421114, "gpt-6.2-sol": 8.827582278855651, "gpt-5.6-luna": 0.005669417285905 }],
    ["2026-12-09", { "gpt-6.2-astra": 31.666608152455485 }],
    ["2026-12-10", { "gpt-6.2-sol": 3.57 }],
    ["2026-12-11", { "gpt-6.2-astra": 0.93, "gpt-6.2-sol": 0.17 }],
    ["2026-12-12", { "gpt-6.3-astra": 100 }],
  ];
  return {
    now,
    usage: () => ({
      ...CATCHUP.usage(),
      rate_limit: {
        allowed: true, limit_reached: false,
        primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1797161119 },
        secondary_window: { used_percent: 27, limit_window_seconds: 604800, reset_after_seconds: 511728, reset_at: 1797654846 },
      },
    }),
    history: () => history,
    breakdown: daily.map(([date, models]) => day(date, { "gpt-6.3-astra": 0, "gpt-5.6-luna": 0, ...models })),
    totals: [...CATCHUP.totals, syntheticCounts("2026-12-12", 788.8, 45873113)],
    expectedComputed: {
      per100: 1176, shortRatio: 0.15625, live: 0.27, previousEstimated: true, cutThrough: 5, partialFrom: 8,
      settled: [0, 61.98, 89.5, 34, 38.6, 52.06, 97.9, 87.11, 100.27],
      amounts: [318, 1200, 1076, 469, 446, 560, 1292, 1512, 0],
      resetDay: ["2026-12-12 credits 318", "2026-12-12 credits 471"],
      model: "gpt-6.3-astra",
    },
  };
})();

// 12/17 09:00Z：历史推进到 12/17 00:00，返回 63 个窗口（7 个每周、56 个 5 小时），
// 12/06 的结束时间已缩到 12/12 03:58:59Z，但 12/12 与 12/16 两个每周窗口缺失，5 小时窗口全部存在。
const GAP = (() => {
  const now = Date.parse("2026-12-17T09:00:37.340Z");
  const recentShort = [
    ["2026-12-16T15:34:52.292000Z", "2026-12-16T20:34:52.292000Z", true, { "gpt-5.6-luna": 0.2544564, "gpt-6.3-astra": 1483.106028 }, { thread_title: 0.2544564, user: 1483.106028 }],
    ["2026-12-16T10:32:51.660000Z", "2026-12-16T15:32:51.660000Z", false, { "gpt-5.6-luna": 0.5151288, "gpt-6.3-astra": 5489.306796 }, { system: 25.589808, thread_title: 7.4545368, user: 5456.77758 }],
    ["2026-12-16T04:18:10.770000Z", "2026-12-16T09:18:10.770000Z", true, { "gpt-6-2-thinking": 127.0033, "gpt-6.3-astra": 891.129336 }, { unknown: 127.0033, user: 891.129336 }],
    ["2026-12-15T07:53:46.960000Z", "2026-12-15T12:53:46.960000Z", true, { "gpt-5.6-luna": 0.4278828, "gpt-6.3-astra": 1976.3838 }, { thread_title: 0.4278828, user: 1976.3838 }],
    ["2026-12-14T07:54:10.243000Z", "2026-12-14T12:54:10.243000Z", true, { "gpt-5.6-luna": 1.4084568, "gpt-6.3-astra": 1333.38048 }, { thread_title: 1.4084568, user: 1333.38048 }],
    ["2026-12-13T18:01:27.178000Z", "2026-12-13T23:01:27.178000Z", true, { "gpt-6.3-astra": 3040.4256 }, { user: 3040.4256 }],
    ["2026-12-12T09:34:10.395000Z", "2026-12-12T14:34:10.395000Z", true, { "gpt-6.3-astra": 9023.88432 }, { user: 9023.88432 }],
    ["2026-12-12T04:34:06.592000Z", "2026-12-12T09:34:06.592000Z", true, { "gpt-5.6-luna": 1.5693624, "gpt-6.3-astra": 8401.628544 }, { thread_title: 1.5693624, unknown: 77.623056, user: 8324.005488 }],
  ];
  const baseHistory = ASTRA.history();
  const history = {
    ...baseHistory,
    data_as_of: "2026-12-17T00:00:00Z",
    coverage_start: "2026-11-17T00:00:00Z",
    periods: [
      ...recentShort.map((p) => makePeriod(p, 300)),
      ...baseHistory.periods
        .filter((p) => p.window_minutes === 10080 ? p.starts_at >= "2026-11-15" : p.starts_at >= "2026-11-18")
        .map((p) => (p.window_minutes === 10080 && p.starts_at.startsWith("2026-12-06")
          ? { ...p, ends_at: "2026-12-12T03:58:59Z" }
          : p)),
    ].sort((left, right) => right.starts_at.localeCompare(left.starts_at)),
  };
  const extraBreakdown = [
    ["2026-12-12", { "gpt-6.3-astra": 99.99551907999849 }],
    ["2026-12-13", { "gpt-6.3-astra:fast": 18.300733463445916 }],
    ["2026-12-14", { "gpt-6.3-astra": 8.56 }],
    ["2026-12-15", { "gpt-6.3-astra": 11.34 }],
    ["2026-12-16", { "gpt-6.3-astra": 49.09 }],
  ];
  return {
    now,
    usage: () => ({
      ...ASTRA.usage(),
      rate_limit: {
        allowed: true, limit_reached: false,
        primary_window: { used_percent: 68, limit_window_seconds: 18000, reset_after_seconds: 5684, reset_at: 1797503717 },
        secondary_window: { used_percent: 23, limit_window_seconds: 604800, reset_after_seconds: 501480, reset_at: 1797999513 },
      },
    }),
    history: () => history,
    breakdown: [
      ...ASTRA.breakdown.filter((r) => r.date >= "2026-11-18" && r.date <= "2026-12-11"),
      ...extraBreakdown.map(([date, models]) => day(date, { "gpt-6.3-astra": 0, "gpt-6.3-astra:fast": 0, "gpt-5.6-luna": 0, ...models })),
    ],
    totals: [
      ...CATCHUP.totals.filter((r) => r.date >= "2026-11-18" && r.date <= "2026-12-10"),
      counts("2026-12-11", 8.642042, 47078, 217984, 1540),
      counts("2026-12-12", 788.811226, 719068, 44957440, 196605),
      counts("2026-12-13", 144.35824, 85483, 2945152, 25631),
      syntheticCounts("2026-12-14", 67.6, 4170596),
      syntheticCounts("2026-12-15", 89.4, 5307572),
      syntheticCounts("2026-12-16", 387.2, 18359682),
    ],
    expectedComputed: {
      weeklyCount: 7, shortCount: 56, quotaApprox: false,
      per100: 1976, shortRatio: 0.15625, live: 0.23, previousEstimated: false,
      cutThrough: 6, partialFrom: 8, derivedIndices: [0, 1],
      settled: [12.49, 37.15, 61.98, 89.5, 34, 38.6, 52.06, 97.9, 87.11],
      amounts: [387, 1090, 728, 1076, 469, 446, 560, 1292, 808],
      resetDay: ["2026-12-16", "2026-12-12"],
      prevModel: "gpt-6.3-astra",
    },
  };
})();

// 12/21 诊断里，12/18 周期的起止时间明确，首个 5 小时窗口却晚了 5 个多小时。
// 12/20 周总量有值，首个 5 小时窗口用量为空，不能用剩下两个窗口反推换算比例。
const NULL_USAGE = (() => {
  const weekly = [
    ["2026-12-20T04:49:08.573000Z", "2026-12-27T04:49:08.573000Z", false,
      { "gpt-6-2-chat-thinking": 43.128325625, "gpt-6-2-thinking": 11.65096875, "gpt-6.3-astra": 2132.161486875 },
      { system: 6.4930125, unknown: 11.65096875, user: 2168.7968 }],
    ["2026-12-18T00:55:06Z", "2026-12-19T21:47:54Z", false, null],
  ];
  const short = [
    ["2026-12-20T17:03:27.494000Z", "2026-12-20T22:03:27.494000Z", true, { "gpt-6-2-chat-thinking": 276.021284 }],
    ["2026-12-20T09:49:28.868000Z", "2026-12-20T14:49:28.868000Z", false, { "gpt-6-2-thinking": 74.5662, "gpt-6.3-astra": 3621.64548 }, { unknown: 74.5662, user: 3621.64548 }],
    ["2026-12-20T04:49:31.597000Z", "2026-12-20T09:49:31.597000Z", false, null],
    ["2026-12-19T18:46:18.826000Z", "2026-12-19T21:47:54Z", true, { "gpt-6.3-astra": 1969.702944 }, { system: 57.587328, user: 1912.115616 }],
    ["2026-12-19T13:42:08.883000Z", "2026-12-19T18:42:08.883000Z", false, { "gpt-6.3-astra": 10027.655232 }],
    ["2026-12-19T08:39:08.839000Z", "2026-12-19T13:39:08.839000Z", false, { "gpt-6.3-astra": 10036.051788 }],
    ["2026-12-18T13:14:06.818000Z", "2026-12-18T18:14:06.818000Z", true, { "gpt-6-2-chat-thinking": 125.183191 }],
    ["2026-12-18T06:29:03.020000Z", "2026-12-18T11:29:03.020000Z", true, { "gpt-5.6-luna": 0.2595624, "gpt-6.3-astra": 8327.267484 }, { system: 56.388048, thread_title: 0.2595624, user: 8270.879436 }],
    ["2026-12-17T11:00:51.262000Z", "2026-12-17T16:00:51.262000Z", false, { "gpt-6.3-astra": 10017.400248 }, { system: 44.304048, user: 9973.0962 }],
    ["2026-12-17T05:35:17.141000Z", "2026-12-17T10:35:17.141000Z", true, { "gpt-5.6-luna": 0.2549004, "gpt-6.3-astra": 9157.404084 }, { thread_title: 0.2549004, user: 9157.404084 }],
  ];
  const base = GAP.history();
  const periods = [
    ...weekly.map((p) => makePeriod(p, 10080)),
    ...short.map((p) => makePeriod(p, 300)),
    ...base.periods.filter((p) => p.window_minutes === 10080 || p.starts_at >= "2026-11-21"),
  ].sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  // 复用上份诊断的每日明细，按两次查询中用量最多那天的 credits 换到同一尺度。
  const scale = 788.811226 / 966.4;
  return {
    now: Date.parse("2026-12-21T11:16:53.697Z"),
    usage: () => ({
      ...GAP.usage(),
      rate_limit: {
        allowed: true, limit_reached: false,
        primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 18000, reset_at: 1797869810 },
        secondary_window: { used_percent: 23, limit_window_seconds: 604800, reset_after_seconds: 495161, reset_at: 1798346971 },
      },
    }),
    history: () => ({ ...base, periods, data_as_of: "2026-12-21T00:00:00Z", coverage_start: "2026-11-21T00:00:00Z" }),
    breakdown: [
      ...GAP.breakdown.filter((r) => r.date < "2026-12-15").map((r) => day(r.date, Object.fromEntries(
        r.models.map((m) => [m.speed === "standard" ? m.model : `${m.model}:${m.speed}`, m.credits * scale]),
      ))),
      day("2026-12-15", { "gpt-6.3-astra": 9.254461943619287, "gpt-5.6-luna": 0.0009972292094551072 }),
      day("2026-12-16", { "gpt-6.3-astra": 40.068380928892154, "gpt-5.6-luna": 0.00179360525967473 }),
      day("2026-12-17", { "gpt-6.3-astra": 87.93440924331, "gpt-5.6-luna": 0.0005940741819530736 }),
      day("2026-12-18", { "gpt-6.3-astra": 38.06, "gpt-6.2-sol": 0.25 }),
      day("2026-12-19", { "gpt-6.3-astra": 100 }),
      day("2026-12-20", { "gpt-6.3-astra": 61.93, "gpt-6.2-sol": 0.58 }),
    ],
    totals: [
      ...GAP.totals.filter((r) => r.date < "2026-12-15"),
      counts("2026-12-15", 89.442687, 69041, 5214749, 23782),
      counts("2026-12-16", 387.229203, 579313, 17685363, 95006),
      counts("2026-12-17", 849.784201, 949286, 44879978, 211290),
      syntheticCounts("2026-12-18", 370.3, 19919976),
      syntheticCounts("2026-12-19", 966.4, 62921279),
      syntheticCounts("2026-12-20", 604.2, 34225457),
    ],
    expectedComputed: {
      weeklyCount: 9, shortCount: 62, quotaApprox: false,
      per100: 2793, shortRatio: 0.15625, live: 0.23, previousEstimated: false,
      cutThrough: 7, partialFrom: 9, derivedIndices: [1, 2],
      settled: [21.87, 47.63, 79.6, 61.98, 89.5, 34, 38.6, 52.06, 97.9, 87.11],
      amounts: [604, 1337, 2327, 728, 1076, 469, 446, 560, 1292, 251],
      resetDay: ["2026-12-20", "2026-12-18", "2026-12-17"],
    },
  };
})();

const NEW_YEAR = (() => {
  const weekly = [
    ["2026-12-30T06:53:31.240000Z", "2027-01-06T06:53:31.240000Z", true, { "gpt-6.3-astra": 814.645318125 }],
    ["2026-12-29T09:39:15.553000Z", "2026-12-30T01:38:51Z", true, { "gpt-6.3-astra": 66.173687 }],
    ["2026-12-27T03:06:51.837000Z", "2026-12-28T00:02:22Z", true, { "gpt-5.6-luna": 0.0391344375, "gpt-6.3-astra": 1119.8329725 }],
    ["2026-12-26T12:05:47.267000Z", "2026-12-27T01:19:55Z", true, { "gpt-6.3-astra": 1499.256429375 }],
    ["2026-12-25T07:29:23.106000Z", "2026-12-25T22:47:58Z", false, { "gpt-6.3-astra": 1732.7 }],
    ["2026-12-20T04:49:08.573000Z", "2026-12-25T07:28:35.372000Z", false,
      { "gpt-5.6-luna": 0.4, "gpt-6-2-chat-thinking": 43.1, "gpt-6-2-thinking": 11.7, "gpt-6.3-astra": 6197.7 }],
  ];
  const short = [
    ["2026-12-30T22:40:18.701000Z", "2026-12-31T03:40:18.701000Z", true, { "gpt-6.3-astra": 143.60352 }],
    ["2026-12-30T17:40:18.635000Z", "2026-12-30T22:40:18.635000Z", true, { "gpt-6.3-astra": 380.087856 }],
    ["2026-12-30T12:40:16.942000Z", "2026-12-30T17:40:16.942000Z", true, { "gpt-6.3-astra": 3963.970152 }],
    ["2026-12-30T06:53:31.273000Z", "2026-12-30T11:53:31.273000Z", true, { "gpt-6.3-astra": 726.068508 }],
    ["2026-12-29T09:39:15.554000Z", "2026-12-29T14:39:15.554000Z", true, { "gpt-6.3-astra": 423.5 }],
    ["2026-12-27T15:45:56.168000Z", "2026-12-27T20:45:56.168000Z", true, { "gpt-6.3-astra": 896.7 }],
    ["2026-12-27T03:06:51.836000Z", "2026-12-27T08:06:51.836000Z", true, { "gpt-5.6-luna": 0.2504604, "gpt-6.3-astra": 6270.267672 }],
    ["2026-12-26T12:05:47.267000Z", "2026-12-26T17:05:47.267000Z", true, { "gpt-6.3-astra": 9595.241148 }],
    ["2026-12-25T14:28:45.317000Z", "2026-12-25T19:28:45.317000Z", true, { "gpt-6.3-astra": 877 }],
    ["2026-12-25T07:29:23.106000Z", "2026-12-25T12:29:23.106000Z", false, { "gpt-6.3-astra": 10212.6 }],
    ["2026-12-25T06:05:26.007000Z", "2026-12-25T07:28:35.372000Z", true, { "gpt-6.3-astra": 9512.1 }],
    ["2026-12-24T16:37:24.384000Z", "2026-12-24T21:37:24.384000Z", true, { "gpt-6.3-astra": 967.9 }],
    ["2026-12-24T09:02:20.313000Z", "2026-12-24T14:02:20.313000Z", true, { "gpt-5.6-luna": 0.2, "gpt-6.3-astra": 25.2 }],
    ["2026-12-23T13:05:57.937000Z", "2026-12-23T18:05:57.937000Z", true, { "gpt-6.3-astra": 411.6 }],
    ["2026-12-22T17:07:22.364000Z", "2026-12-22T22:07:22.364000Z", true, { "gpt-6.3-astra": 103.7 }],
  ];
  const base = NULL_USAGE.history();
  const omitted = ["2026-12-09T07:07:12.686000Z", "2026-12-01T05:24:27.686000Z"];
  const periods = [
    ...weekly.map((period) => makePeriod(period, 10080)),
    ...short.map((period) => makePeriod(period, 300)),
    ...base.periods.filter((period) => period.window_minutes === 10080
      ? period.starts_at >= "2026-11-29" && period.starts_at < "2026-12-20"
      : period.starts_at >= "2026-12-01" && !omitted.includes(period.starts_at))
      .map((period) => period.window_minutes === 300 && period.starts_at.startsWith("2026-12-14")
        ? { ...period, starts_at: "2026-12-14T07:54:10.313000Z", ends_at: "2026-12-14T12:54:10.313000Z" }
        : period),
  ].sort((left, right) => right.starts_at.localeCompare(left.starts_at));
  periods.find((period) => period.window_minutes === 10080 && period.starts_at.startsWith("2026-12-30")).used_basis_points = 814.645318;
  const daily = [
    ["2026-12-03", 317.5, 16133452, { "gpt-6.2-astra": 30.93, "gpt-6.2-sol": 0.13, "gpt-5.6-luna": 0.0025, other: 0.0016 }],
    ["2026-12-04", 272.8, 16288138, { "gpt-6.2-astra": 24.79, "gpt-6.2-sol": 1.9, "gpt-5.6-luna": 0.0026 }],
    ["2026-12-05", 427.29616, 29235216, { "gpt-6.2-astra": 41.81 }],
    ["2026-12-06", 391.383125, 24108805, { "gpt-6.2-astra": 37.8, "gpt-6.2-sol": 0.5, "gpt-5.6-luna": 0.0029 }],
    ["2026-12-07", 40.565195, 2342227, { "gpt-6.2-astra": 3.91, "gpt-6.2-sol": 0.02, "gpt-6-luna": 0.04, "gpt-5.6-luna": 0.00078 }],
    ["2026-12-08", 246, 28166553, { "gpt-6.2-astra": 17.25, "gpt-6.2-sol": 6.81, "gpt-5.6-luna": 0.0044 }],
    ["2026-12-09", 249.8, 9811640, { "gpt-6.2-astra": 24.44, "gpt-5.6-luna": 0.0018 }],
    ["2026-12-10", 28.2, 7016567, { "gpt-6.2-sol": 2.76, "gpt-5.6-luna": 0.00056 }],
    ["2026-12-11", 8.642042, 266602, { "gpt-6.2-astra": 0.71, "gpt-6.2-sol": 0.13, "gpt-5.6-luna": 0.0014 }],
    ["2026-12-12", 788.811226, 45873113, { "gpt-6.3-astra": 77.18, "gpt-5.6-luna": 0.0035 }],
    ["2026-12-13", 144.35824, 3056266, { "gpt-6.3-astra:fast": 14.13 }],
    ["2026-12-14", 67.6, 4170596, { "gpt-6.3-astra": 6.61, "gpt-5.6-luna": 0.0031 }],
    ["2026-12-15", 89.442687, 5307572, { "gpt-6.3-astra": 8.75, "gpt-5.6-luna": 0.00094 }],
    ["2026-12-16", 387.229203, 18359682, { "gpt-6.3-astra": 37.89, "gpt-5.6-luna": 0.0017 }],
    ["2026-12-17", 849.784201, 46040554, { "gpt-6.3-astra": 83.15, "gpt-5.6-luna": 0.00056 }],
    ["2026-12-18", 370.3, 19919976, { "gpt-6.3-astra": 35.99, "gpt-6.2-sol": 0.24, "gpt-5.6-luna": 0.00057 }],
    ["2026-12-19", 966.4, 62921279, { "gpt-6.3-astra": 94.56 }],
    ["2026-12-20", 604.2, 34225457, { "gpt-6.3-astra": 58.56, "gpt-6.2-sol": 0.55 }],
    ["2026-12-21", 232.6, 13412552, { "gpt-6.3-astra": 22.76, "gpt-5.6-luna": 0.0026 }],
    ["2026-12-22", 431.1, 25267161, { "gpt-6.3-astra": 42.18, "gpt-5.6-luna": 0.0031 }],
    ["2026-12-23", 19.2, 338675, { "gpt-6.3-astra": 1.88 }],
    ["2026-12-24", 57.3, 2764052, { "gpt-6.3-astra": 5.61, "gpt-5.6-luna": 0.00048 }],
    ["2026-12-25", 906.7, 57322084, { "gpt-6.3-astra": 88.72 }],
    ["2026-12-26", 420.8, 28210320, { "gpt-6.3-astra": 41.18 }],
    ["2026-12-27", 324.4, 14438361, { "gpt-6.3-astra": 31.74, "gpt-5.6-luna": 0.00055 }],
    ["2026-12-29", 21.1, 489847, { "gpt-6.3-astra": 2.07 }],
    ["2026-12-30", 275.95122, 14197190, { "gpt-6.3-astra": 27.001010662098647 }, [446905, 13700722, 49563]],
    ["2026-12-31", 1022.0033, 57241565, { "gpt-6.3-astra": 100 }, [1379325, 55672830, 189410]],
    ["2027-01-01", 4.5151, 251353, { "gpt-6.3-astra": 0.44178918013278434 }, [9357, 241770, 226]],
  ];
  const priorCounts = new Map(NULL_USAGE.totals.map((row) => [row.date, row]));
  return {
    now: Date.parse("2027-01-01T12:02:06.514Z"),
    usage: () => ({
      ...NULL_USAGE.usage(),
      rate_limit: {
        allowed: true, limit_reached: false,
        primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_after_seconds: 2309, reset_at: 1798807230 },
        secondary_window: { used_percent: 2, limit_window_seconds: 604800, reset_after_seconds: 567503, reset_at: 1799372425 },
      },
      rate_limit_reset_credits: { available_count: 0, applicable_available_count: 0 },
    }),
    history: () => ({ ...base, periods, data_as_of: "2026-12-31T00:00:00Z", coverage_start: "2026-12-01T00:00:00Z" }),
    breakdown: daily.map(([date, , , models]) => day(date, { "gpt-6.3-astra": 0, "gpt-6.3-astra:fast": 0, ...models })),
    totals: daily.map(([date, absolute, total, , parts]) => {
      if (parts) return counts(date, absolute, ...parts);
      const prior = priorCounts.get(date);
      return prior && prior.totals.text_total_tokens === total
        ? { ...prior, totals: { ...prior.totals, credits: absolute } }
        : syntheticCounts(date, absolute, total);
    }),
    resetEvents: [
      { id: "preview-reset-event-20261225-0123456789abcdef", kind: "used", occurred_at: "2026-12-25T07:28:35.159552Z" },
      { id: "preview-reset-event-20261206-0123456789abcdef", kind: "used", occurred_at: "2026-12-06T13:08:24.457323Z" },
    ],
    resetCredits: () => ({ credits: [], available_count: 0, total_earned_count: 0, immediate_reset_purchase_eligible: false, history_enabled: true }),
  };
})();

const inRange = (list, url) => {
  const from = url.searchParams.get("start_date") || "0000-00-00";
  const to = url.searchParams.get("end_date") || "9999-99-99";
  return list.filter((r) => r.date >= from && r.date <= to);
};

// breakdown 接口没有用量的日子也会返回，数值全是 0
const fillDays = (list, url) => {
  const from = url.searchParams.get("start_date");
  const to = url.searchParams.get("end_date");
  if (!from || !to) return inRange(list, url);
  const byDate = new Map(list.map((r) => [r.date, r]));
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push(byDate.get(date) || { attribution: [], date, models: [], product_surface_usage_values: {} });
  }
  return out;
};

// 实测 credits 是相对值：查询区间里用量最多的那天合计为 100
const normalize = (list) => {
  const dayTotal = (r) => r.models.reduce((a, m) => a + m.credits, 0);
  const max = Math.max(0, ...list.map(dayTotal)) || 1;
  return list.map((r) => ({
    ...r,
    models: r.models.map((m) => ({ ...m, credits: (m.credits / max) * 100 })),
    product_surface_usage_values: Object.fromEntries(
      Object.entries(r.product_surface_usage_values).map(([k, v]) => [k, (v / max) * 100]),
    ),
  }));
};

function backend(url, headers, opts) {
  const p = url.pathname;
  const S = opts.scenario;
  if (headers.authorization !== `Bearer ${TOKEN}`) return [401, { detail: "Unauthorized" }];
  if (p === "/backend-api/wham/usage") return [200, S.usage()];
  if (p === "/backend-api/wham/accounts/check") {
    return [200, { default_account_id: ACCOUNT_ID, accounts: [{ id: ACCOUNT_ID, plan_type: "pro", account_user_role: "account-owner" }] }];
  }
  if (p === "/backend-api/wham/usage/plan_limit_history") {
    if (opts.noHistory || headers["chatgpt-account-id"] !== ACCOUNT_ID) {
      const detail = opts.noHistory
        ? `Unable to scope allowance history to ${EMAIL} ${ACCOUNT_ID} ${TOKEN}`
        : "Unable to scope allowance history to the authenticated account";
      return [400, { detail }];
    }
    return [200, S.history()];
  }
  if (p === "/backend-api/wham/usage/daily-workspace-user-token-usage-breakdown") {
    if (!S.team) return [400, { detail: "No active workspace found" }];
    return [200, { data: inRange(S.team, url), units: "credits", data_freshness_ts: "2026-11-02T04:00:00Z", group_by: "day" }];
  }
  if (p === "/backend-api/wham/usage/daily-token-usage-breakdown") return [200, { units: "percent", data: normalize(fillDays(S.breakdown, url)) }];
  if (p === "/backend-api/wham/analytics/daily-workspace-usage-counts") return [200, { data: inRange(S.totals, url), balance_unit: "credit", group_by: "day" }];
  if (p === "/backend-api/wham/rate-limit-reset-credits") return [200, S.resetCredits ? S.resetCredits() : resetCredits()];
  if (p === "/backend-api/wham/rate-limit-reset-credits/history") {
    const asOfIso = new Date(S.now).toISOString();
    const startIso = new Date(S.now - 30 * 86400000).toISOString();
    return [200, { events: S.resetEvents || [], window_start: startIso, as_of: asOfIso, next_cursor: null }];
  }
  return [404, { detail: "Not Found" }];
}

const stubPage = (dark) => `<!doctype html>
<html lang="zh-CN" class="${dark ? "dark" : "light"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ChatGPT</title>
<style>
  body { margin: 0; font: 15px/1.5 -apple-system, "PingFang SC", sans-serif; background: ${dark ? "#212121" : "#ffffff"}; color: ${dark ? "#ececec" : "#0d0d0d"}; }
  main { max-width: 720px; margin: 0 auto; padding: 48px 24px; }
  .bar { height: 12px; margin: 14px 0 28px; border-radius: 6px; background: ${dark ? "#333" : "#eee"}; }
  .bar.short { width: 60%; }
</style>
</head>
<body><main><h1>用量</h1><div class="bar"></div><div class="bar short"></div><div class="bar"></div></main></body>
</html>`;

const VIEW_HOOK = "const view = buildView(state.data, state.index);";

// 在页面里运行：面板上的关键文字，加上 buildView 的结果用来核对
const summarize = () => {
  const root = document.getElementById("cql-host")?.shadowRoot?.getElementById("cql-root") || document.getElementById("cql-root");
  const text = (el) => (el ? el.innerText.replace(/\s+/g, " ").trim() : "");
  const all = (sel) => [...root.querySelectorAll(sel)].map(text);
  const v = window.__cqlView;
  return {
    head: text(root.querySelector(".ql-head p")),
    num: text(root.querySelector(".ql-num")),
    pace: text(root.querySelector(".ql-pace")),
    legend: all(".ql-key"),
    short: text(root.querySelector(".ql-short")),
    figures: all(".ql-figure"),
    notices: all(".ql-notice"),
    models: [...root.querySelectorAll("button.ql-row")].map((r) =>
      [...r.children].slice(1).map((c) => text(c).replace(/(Fast|Ultrafast)$/, " $1")).join("  "),
    ),
    total: [...(root.querySelector(".ql-row-total")?.children || [])].slice(1).map(text).join("  "),
    folds: all(".ql-fold > summary"),
    check: v
      ? {
          current: v.current,
          settled: v.settled,
          hasSettled: v.hasSettled,
          live: v.live,
          quotaApprox: v.quotaApprox,
          quotaTotal: v.quotaTotal,
          quotaSum: v.models.reduce((a, m) => a + m.quota, 0),
          tokens: v.tokens,
          modelCount: v.models.length,
          estimated: v.estimated,
          estOverflow: v.estOverflow,
          atLeast: v.atLeast,
          unknownModels: v.unknownModels,
        }
      : null,
  };
};

async function shoot(opts) {
  const { mobile, dark, tag } = opts;
  const source = fs.readFileSync(SCRIPT_PATH, "utf8");
  if (!source.includes(VIEW_HOOK)) console.warn(`找不到「${VIEW_HOOK}」，无法核对模型合计`);
  const script = source.replace(VIEW_HOOK, `${VIEW_HOOK} window.__cqlView = view;`);

  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    deviceScaleFactor: mobile ? 3 : 2,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: dark ? "dark" : "light",
    reducedMotion: "reduce",
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const requests = [];
  await context.route("https://chatgpt.com/**", (route, request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/backend-api/")) {
      const [status, body] = backend(url, request.headers(), opts);
      requests.push(`${status} ${url.pathname}${url.search}`);
      return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    }
    if (url.pathname === "/api/auth/session") {
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ accessToken: TOKEN, user: { email: EMAIL } }) });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: stubPage(dark) });
  });

  // 只固定 Date；page.clock 会连 performance.getEntriesByType 一起换掉，诊断信息就读不到请求记录了
  await context.addInitScript((now) => {
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now() {
        return now;
      }
    }
    globalThis.Date = FixedDate;
  }, opts.scenario.now);

  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`页面异常：${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    const where = m.location()?.url ? `（${new URL(m.location().url).pathname}）` : "";
    problems.push(`console.${m.type()}：${m.text()}${where}`);
  });

  await page.goto("https://chatgpt.com/settings/usage");
  await page.addScriptTag({ content: script });
  await page.click("#cql-launch");
  await page.waitForSelector("#cql-root .ql-num, #cql-root .ql-retry");

  const views = [{ label: "本周期", ...(await page.evaluate(summarize)) }];

  fs.mkdirSync(OUT, { recursive: true });
  const saved = [];
  const save = async (name, fn) => {
    const file = opts.files?.[name] || path.join(OUT, `${tag}-${name}.png`);
    await fn(file);
    saved.push(path.relative(ROOT, file));
  };

  // 让视口刚好容下整个面板，再对面板单独截图
  const fullPanel = async (file) => {
    const height = await page.evaluate(() => {
      const r = document.getElementById("cql-host")?.shadowRoot?.getElementById("cql-root") || document.getElementById("cql-root");
      return r.scrollHeight + (r.offsetHeight - r.clientHeight);
    });
    const margin = mobile ? 8 : 24;
    await page.setViewportSize({ width: page.viewportSize().width, height: height + margin * 2 });
    await page.waitForFunction(() => {
      const r = document.getElementById("cql-host")?.shadowRoot?.getElementById("cql-root") || document.getElementById("cql-root");
      return r.scrollHeight <= r.clientHeight + 1;
    });
    await page.locator("#cql-root").screenshot({ path: file, animations: "disabled" });
  };
  const OLDER = "#cql-root [data-act=older]:not(:disabled)";
  const NEWER = "#cql-root [data-act=newer]:not(:disabled)";

  if (!opts.files) await save("viewport", (file) => page.screenshot({ path: file }));
  await save("panel", fullPanel);

  let diag = null;
  if (!opts.files) {
    // 用 ‹ 一路翻到最早的周期，每个都看一遍，再用 › 翻回来
    for (let k = 1; await page.$(OLDER); k += 1) {
      await page.click(OLDER);
      views.push({ label: `往前第 ${k} 个周期`, ...(await page.evaluate(summarize)) });
      await save(`older${k > 1 ? k : ""}-panel`, fullPanel);
    }
    while (await page.$(NEWER)) await page.click(NEWER);

    await page.evaluate(() => {
      const root = document.getElementById("cql-host")?.shadowRoot?.getElementById("cql-root") || document.getElementById("cql-root");
      root.querySelectorAll("details.ql-fold").forEach((d) => (d.open = true));
      root.querySelectorAll("button.ql-row").forEach((b, i) => i < 2 && b.click());
    });
    await page.click("#cql-root [data-act=diag]");
    await page.waitForFunction(() => (document.getElementById("cql-host")?.shadowRoot || document).querySelector("#cql-root .ql-diag textarea")?.value);
    diag = await page.$eval("#cql-root .ql-diag textarea", (t) => t.value);
    const diagFile = path.join(OUT, `${tag}-diag.json`);
    fs.writeFileSync(diagFile, diag);
    saved.push(path.relative(ROOT, diagFile));
    await save("open", fullPanel);

    // 折叠状态记在 localStorage 里，翻到上个周期时也是展开的
    if (await page.$(OLDER)) {
      await page.click(OLDER);
      await save("older-open", fullPanel);
    }
  }

  await browser.close();
  return { views, requests, problems, saved, diag };
}

function reportView(s) {
  console.log(`\n--- ${s.label} ---`);
  console.log(`页眉    ${s.head}`);
  console.log(`主数字  ${s.num}   ${s.pace}`);
  console.log(`图例    ${s.legend.join(" ／ ")}`);
  if (s.short) console.log(`短窗口  ${s.short}`);
  console.log(`数字    ${s.figures.join(" ／ ")}`);
  s.notices.forEach((t) => console.log(`提示    ${t}`));
  console.log("模型");
  s.models.forEach((t) => console.log(`  ${t}`));
  console.log(`  ${s.total}`);
  console.log(`折叠    ${s.folds.join(" ／ ")}`);

  if (!s.check) return;
  const { current, settled, hasSettled, live, quotaApprox, quotaTotal, quotaSum, modelCount } = s.check;
  // 有官网模型数据时合计应等于已结算；近似时等于已结算（大于 0 时）或实时。
  // 新周期的每日明细还没出来时没有模型，面板也不显示合计行
  const target = quotaApprox ? (hasSettled && settled > 1e-9 ? settled : live) : settled;
  const label = quotaApprox ? (hasSettled && settled > 1e-9 ? "已结算（近似）" : "实时（近似）") : "已结算";
  if (!modelCount) {
    console.log("核对    还没有模型数据，跳过合计核对");
  } else {
    const ok = Math.abs(quotaSum - target) < 1e-6 && Math.abs(quotaTotal - target) < 1e-6;
    console.log(`核对    模型占周额度合计 ${(quotaSum * 100).toFixed(3)}%，${label} ${(target * 100).toFixed(3)}%  ${ok ? "一致" : "不一致！"}`);
    if (!ok) process.exitCode = 1;
  }
  // wham 的 used_percent 是整数，允许 1% 的误差
  if (current && hasSettled && settled > live + 0.01) {
    console.log(`核对    已结算 ${(settled * 100).toFixed(1)}% 高于实时 ${(live * 100).toFixed(1)}%，周期很可能匹配错了！`);
    process.exitCode = 1;
  }
}

function report(label, { views, requests, problems, saved, diag }, opts) {
  console.log(`\n=== ${label} ===`);
  views.forEach(reportView);
  console.log("");

  if (diag) {
    const leaks = [ACCOUNT_ID, TOKEN, EMAIL].filter((secret) => diag.includes(secret));
    console.log(`诊断    ${diag.length} 字符，${leaks.length ? `泄露了 ${leaks.join("、")}！` : "没有泄露账号 ID、凭证和邮箱"}`);
    if (leaks.length) process.exitCode = 1;
    const { computed, samples } = JSON.parse(diag);
    if (computed) {
      if (opts.scenario === NEW_YEAR && !opts.noHistory) {
        const historySample = samples.find((sample) => sample.path.includes("plan_limit_history"));
        const current = computed.cycles[0];
        const previous = computed.cycles[1];
        const check = (label, matches) => {
          console.log(`核对    ${label}  ${matches ? "通过" : "不一致！"}`);
          if (!matches) process.exitCode = 1;
        };
        const settled = [0, 8.15, 0.66, 11.2, 14.99, 17.33, 62.53, 47.63, 79.6, 61.98, 89.5, 34, 38.6, 52.06];
        check("跨年诊断提供的 12 个每周窗口和 56 个短窗口", historySample?.periodCount === 68
          && historySample.weekly.length === 12 && historySample.short.length === 56
          && historySample.weekly.find((period) => period[0].startsWith("2026-12-18"))?.[2] === null
          && historySample.short.find((period) => period[0].startsWith("2026-12-20T04:49"))?.[2] === null);
        check("新周期实时额度与提前重置的旧周期边界", current?.start === "2027-01-01T01:40:25.000Z"
          && current.end === "2027-01-08T01:40:25.000Z" && current.current && current.settled === 0
          && views[0].check?.live === 0.02 && views[0].check.quotaApprox
          && previous?.start === "2026-12-30T06:53:31.240Z" && previous.end === current.start && previous.cut
          && views[1].check?.estimated && !views[1].check.estOverflow && !views[1].check.atLeast);
        check("官网结算与空用量、缺失每周记录的补全", computed.cycles.length === settled.length
          && Math.abs(computed.shortRatio - 0.15625) < 0.00001
          && computed.cycles.every((cycle, index) => cycle.settled === settled[index]
            && cycle.derived === [7, 8].includes(index) && cycle.partial === (index >= 11))
          && computed.cycles[7]?.start === "2026-12-18T00:55:06.000Z"
          && computed.cycles[7].end === "2026-12-19T21:47:54.000Z"
          && computed.cycles[8]?.start === "2026-12-12T04:34:06.592Z"
          && computed.cycles[8].end === computed.cycles[7].start);
        const totalTokens = NEW_YEAR.totals.reduce((total, row) => total + row.totals.text_total_tokens, 0);
        check("30 天 Token 跨周期守恒与最新三天真实分项", views.reduce((total, view) => total + (view.check?.tokens || 0), 0) === totalTokens
          && views[0].check?.tokens === 251353 && views[1].check?.tokens === 71438755
          && views[0].check.modelCount === 1 && !views[0].check.unknownModels.includes("gpt-6.3-astra"));
        check("手动重置卡记录与事件 ID 脱敏", samples.find((sample) => Array.isArray(sample.body?.credits))?.body.available_count === 0
          && samples.find((sample) => Array.isArray(sample.body?.events))?.body.events.length === 2
          && NEW_YEAR.resetEvents.every((event) => !diag.includes(event.id)));
        console.log("夹具    原诊断计数为 74，摘要只提供 68 个窗口；保留已知窗口，不补造其余 6 条");
      }
      const expected = opts.scenario?.expectedComputed;
      if (expected && !opts.noHistory) {
        const historySample = samples.find((s) => s.path.includes("plan_limit_history"));
        const current = views[0].check;
        const previous = views[1]?.check;
        const ok = historySample?.periodCount === (expected.weeklyCount ?? 8) + (expected.shortCount ?? 55)
          && historySample.weekly.length === (expected.weeklyCount ?? 8)
          && historySample.short.length === (expected.shortCount ?? 55)
          && current?.live === (expected.live ?? 0.62) && current?.quotaApprox === (expected.quotaApprox ?? true)
          && previous?.estimated === (expected.previousEstimated ?? true) && previous?.estOverflow === false && previous?.atLeast === false
          && computed.cycles.length === expected.amounts.length
          && Math.abs(computed.per100 - expected.per100) <= 1
          && computed.shortRatio === expected.shortRatio
          && computed.cycles.every((c, i) => Math.abs(c.amount - expected.amounts[i]) <= 2
            && c.settled === expected.settled[i] && c.current === (i === 0)
            && c.cut === (i >= 1 && i <= (expected.cutThrough ?? 4)) && c.partial === (i >= (expected.partialFrom ?? 7))
            && c.derived === (expected.derivedIndices ? expected.derivedIndices.includes(i) : false))
          && expected.resetDay.every((d, i) => computed.cycles[i].days.includes(d));
        console.log(`核对    新诊断的换算比例、周期用量及重置当天拆分  ${ok ? "一致（允许舍入误差）" : "不一致！"}`);
        if (!ok) process.exitCode = 1;
        if (opts.scenario === NULL_USAGE) {
          const cycle = computed.cycles[1];
          const restored = historySample?.weekly?.[1]?.[2] === null && historySample?.short?.[2]?.[2] === null
            && cycle?.start === "2026-12-18T00:55:06.000Z" && cycle.end === "2026-12-19T21:47:54.000Z"
            && cycle.days.join() === "2026-12-18,2026-12-19" && computed.cycles[2]?.end === cycle.start
            && previous?.tokens === 82841255 && previous.quotaApprox === false && views[1].num === "47.6%"
            && views[1].models.some((row) => row.includes("gpt-6-2-chat-thinking"))
            && views[1].notices.some((n) => n.includes("5 小时窗口")) && views[1].notices.some((n) => n.includes("数据可能不完整"));
          console.log(`核对    空用量、提前重置边界和补回的模型  ${restored ? "通过" : "不一致！"}`);
          if (!restored) process.exitCode = 1;
        }
        if (expected.model) {
          const priced = current?.modelCount === 1 && !current.unknownModels.includes(expected.model)
            && views[0].models.some((row) => row.includes(expected.model))
            && !views[0].notices.some((notice) => notice.includes("无公开 API 价格"));
          console.log(`核对    新模型的名称、金额计价及近似额度  ${priced ? "通过" : "不一致！"}`);
          if (!priced) process.exitCode = 1;
        }
        if (expected.prevModel) {
          const prevOk = views[1]?.models.some((row) => row.includes(expected.prevModel))
            && views[1]?.notices.some((notice) => notice.includes("缺少这个周期的每周记录"))
            && views[0]?.notices.some((notice) => notice.includes("缺少本周期的每周记录"));
          console.log(`核对    缺失每周记录的补全周期与提示  ${prevOk ? "通过" : "不一致！"}`);
          if (!prevOk) process.exitCode = 1;
        }
      }
      const unit = computed.unit === "credits" ? "credits" : "（相对值）";
      console.log(`换算    每 100% 周额度 ${computed.per100 ?? "—"} ${unit}`);
      computed.cycles.forEach((c) => {
        const comparable = computed.unit === "credits" || opts.scenario?.relativeTruth;
        const truth = comparable && opts.scenario?.truth?.find((t) => Math.abs(t.start - Date.parse(c.start)) < 60000);
        const real = truth && (c.partial ? truth.recent : truth.credits);
        const diff = real > 0 ? `差 ${(((c.amount - real) / real) * 100).toFixed(1)}%` : `差 ${(c.amount - real).toFixed(1)}`;
        const versus = truth ? `（实际${c.partial ? "（30 天内）" : ""} ${Math.round(real)}，${diff}）` : "";
        console.log(`  ${c.start.slice(5, 16)} – ${c.end.slice(5, 16)}  ${c.settled ?? "—"}%${c.cut ? " 提前重置" : ""}${c.partial ? " 明细不全" : ""}  ${c.amount} ${unit}${versus}`);
        const shared = c.days.filter((d) => d.includes(" "));
        if (shared.length) console.log(`      跨周期：${shared.join("，")}`);
      });
    }
  }

  console.log("请求");
  requests.forEach((r) => console.log(`  ${r}`));
  // 个人账号先探测 Team 接口拿到 400 是正常流程；--no-history 时历史接口失败也在预期内
  const expected = [/daily-workspace-user-token-usage-breakdown/];
  if (opts.noHistory) expected.push(/plan_limit_history|读取官网限额历史失败/);
  const real = problems.filter((p) => !expected.some((re) => re.test(p)));
  if (real.length) {
    console.log("页面报错");
    real.forEach((p) => console.log(`  ${p}`));
    process.exitCode = 1;
  } else {
    console.log(`页面报错  无${problems.length ? `（${problems.length} 条在预期内）` : ""}`);
  }
  console.log(`截图    ${saved.join("  ")}`);
}

(async () => {
  const args = new Set(process.argv.slice(2));
  if (args.has("--readme")) {
    for (const dark of [false, true]) {
      const file = path.join(ROOT, "docs", dark ? "screenshot-dark.png" : "screenshot.png");
      const result = await shoot({ mobile: false, dark, tag: "readme", scenario: BASE, files: { panel: file } });
      report(dark ? "README 深色" : "README 浅色", result, {});
    }
    return;
  }
  const scenarios = { reset: RESET, settled: SETTLED, month: MONTH, team: TEAM, limited: LIMITED, shift: SHIFT, stale: STALE, catchup: CATCHUP, astra: ASTRA, gap: GAP, "null-usage": NULL_USAGE, "new-year": NEW_YEAR };
  const name = Object.keys(scenarios).find((k) => args.has(`--${k}`)) || "";
  const scenario = scenarios[name] || BASE;
  const opts = { mobile: args.has("--mobile"), dark: args.has("--dark"), noHistory: args.has("--no-history"), scenario };
  const tag = [opts.mobile ? "mobile" : "desktop", opts.dark ? "dark" : "light", name, opts.noHistory ? "nohistory" : ""]
    .filter(Boolean)
    .join("-");
  report(tag, await shoot({ ...opts, tag }), opts);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
