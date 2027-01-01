#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../codex-quota-lens.user.js"), "utf8");
const context = vm.createContext({ window: {} });
const end = source.indexOf("  const STYLE =");
assert.ok(end > 0, "找不到样式常量前的计算与渲染代码");
vm.runInContext(source.slice(0, end) + "globalThis.check = { modelName, trim, usedRatio, utcDayStart, buildTeamDays, buildPersonalDays, parseHistory, shortToWeekly, activeShortsIn, dayShares, buildCycles, estimateQuota, assignDays, buildView, renderHero, renderFigures, renderModels, renderWindows, renderNotices, renderDays, modelDetail, diagPaths, formatSample, describe, describeError, exportDiagnostics };})();", context);
const { modelName, trim, usedRatio, utcDayStart, buildTeamDays, buildPersonalDays, parseHistory, shortToWeekly, activeShortsIn, dayShares, buildCycles, estimateQuota, assignDays, buildView, renderHero, renderFigures, renderModels, renderWindows, renderNotices, renderDays, modelDetail, diagPaths, formatSample, describe, describeError, exportDiagnostics } = context.check;
const model = (name, input, cached = 0, output = 0) => ({
  model: name, speed: "standard", credits: 0,
  uncached_text_input_tokens: input, cached_text_input_tokens: cached, text_output_tokens: output,
  text_total_tokens: input + cached + output,
});
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} 应等于 ${b}`);

// 11/11 来自用户诊断；11/12 为合成数据，用来验证未结算模型与金额拆分。
const days = buildTeamDays([
  { date: "2026-11-11", models: [model("gpt-6.1-sol", 1488425, 14062720, 79089)] },
  { date: "2026-11-12", models: [model("gpt-6.1-sol", 4655000), model("gpt-6-astra", 851000)] },
], []);
const start = Date.parse("2026-11-11T07:59:39Z");
const finish = Date.parse("2026-11-18T07:59:39Z");
const data = {
  mode: "team", usage: {}, now: Date.parse("2026-11-12T18:01:03Z"), minutes: 10080,
  history: { asOf: Date.parse("2026-11-12T00:00:00Z"), periods: [] },
  cycles: [{ start, end: finish, until: finish, known: true, current: true, partial: false,
    settled: 0.0533569816, live: 0.49, livePercent: 49, days,
    breakdowns: { model: [{ key: "gpt-6.1-sol", ratio: 0.0533569816 }] },
  }],
};
const checkTotals = (v) => {
  close(v.amountParts[0].usd + v.amountParts[1].usd, v.usd);
  assert.equal(v.amountParts[0].total + v.amountParts[1].total, v.tokens);
  for (const m of v.models) {
    for (const field of ["usd", "input", "cached", "output", "total"]) {
      close(m.amountParts[0][field] + m.amountParts[1][field], m[field]);
    }
  }
};
let view = buildView(data, 0);
checkTotals(view);
close(view.amountParts[0].usd, 5.174012);
close(view.amountParts[1].usd, 17.82);
assert.equal(view.projectedUsd.toFixed(2), "96.97");
const sol = view.models.find((m) => m.model === "gpt-6.1-sol");
close(sol.amountParts[1].usd, 9.31);
const astra = view.models.find((m) => m.model === "gpt-6-astra");
assert.equal(astra.amountParts[0].usd, 0);
assert.equal(astra.unsettled, true);
assert.match(renderFigures(view), /已结算 \$5\.17/);
assert.match(renderFigures(view), /\+ 未结算 \$17\.82/);
assert.match(renderModels(view), /已结算时段/);
assert.match(renderModels(view), /未结算时段/);
assert.match(renderModels(view), /含未结算 \$9\.31/);

data.history.asOf = Date.parse("2026-11-13T00:00:00Z");
view = buildView(data, 0);
checkTotals(view);
assert.equal(view.amountParts[1].usd, 0);
assert.doesNotMatch(renderFigures(view), /未结算/);
assert.doesNotMatch(renderModels(view), /未结算/);
assert.doesNotMatch(modelDetail(view.models[0]), /已结算时段|未结算时段/);
data.history.asOf = Date.parse("2026-11-11T00:00:00Z");
data.cycles[0].settled = 0;
data.cycles[0].breakdowns = {};
view = buildView(data, 0);
checkTotals(view);
assert.equal(view.amountParts[0].usd, 0);
assert.match(renderFigures(view), /全部未结算/);

data.history = null;
data.cycles[0].settled = NaN;
view = buildView(data, 0);
assert.equal(view.amountParts, null);
assert.equal(view.models[0].amountParts, undefined);
assert.doesNotMatch(renderFigures(view), /无法区分已结算与未结算|未结算/);
assert.doesNotMatch(renderModels(view), /ql-detail-label/);

data.history = { asOf: Date.parse("2026-11-12T00:00:00Z"), periods: [] };
data.cycles[0].settled = 0.1;
data.cycles[0].days = buildTeamDays([
  { date: "2026-11-11", models: [model("unknown-model", 100)] },
], [{ date: "2026-11-12", models: [{ model: "gpt-6.1-sol", credits: 10 }] }]);
view = buildView(data, 0);
checkTotals(view);
assert.equal(view.amountParts[0].unknownPricing, true);
assert.equal(view.missingDays, 1);
assert.equal(view.amountParts[1].usd, 0);
assert.match(renderModels(view), /无公开 API 价格/);
assert.match(renderModels(view), /无 Token 明细/);
assert.doesNotMatch(renderModels(view), /c-usd">—<small>/);
assert.match(renderModels(view), /ql-row-total[\s\S]*\$0\.00\*/);
assert.match(renderDays(view, {}), /\$0\.00\*/);

const astra63Days = buildPersonalDays([
  countsAstra63("2026-12-11", 155),
  countsAstra63("2026-12-12", 310),
], [
  { date: "2026-12-11", models: [{ model: "gpt-6.3-astra", speed: "standard", credits: 100 }] },
  { date: "2026-12-12", models: [{ model: "gpt-6.3-astra", speed: "fast", credits: 100 }] },
]);
function countsAstra63(date, credits) {
  return { date, totals: {
    credits, uncached_text_input_tokens: 500000, cached_text_input_tokens: 5000000,
    text_output_tokens: 5000, text_total_tokens: 5505000,
  } };
}
const astra63Data = {
  mode: "personal", usage: {}, now: Date.parse("2026-12-13T06:25:22.420Z"), minutes: 10080,
  history: { asOf: Date.parse("2026-12-12T00:00:00Z"), periods: [] },
  cycles: [{ start: Date.parse("2026-12-11T00:00:00Z"), end: Date.parse("2026-12-18T00:00:00Z"),
    until: Date.parse("2026-12-18T00:00:00Z"), known: true, current: true, partial: false,
    settled: 0.1, live: 0.3, days: astra63Days,
    breakdowns: { model: [{ key: "gpt-6.3-astra", ratio: 0.1 }] },
  }],
};
view = buildView(astra63Data, 0);
checkTotals(view);
assert.equal(view.tokens, 11010000);
close(view.amountParts[0].usd, 6.2);
close(view.amountParts[1].usd, 12.4);
close(view.usd, 18.6);
close(view.models.reduce((total, row) => total + row.quota, 0), 0.1);
assert.equal(view.models.length, 2);
for (const row of view.models) {
  assert.equal(row.model, "gpt-6.3-astra");
  assert.equal(row.total, 5505000);
  assert.equal(row.fallback, false);
}
assert.doesNotMatch(renderModels(view), /无公开 API 价格/);
assert.match(renderModels(view), /gpt-6\.3-astra/);
assert.match(renderFigures(view), /\+ 未结算 \$12\.40/);
assert.match(renderModels(view), /<small>未结算<\/small>/);
assert.match(renderModels(view), /含未结算 \$12\.40/);
astra63Data.cycles[0].days = buildTeamDays([
  { date: "2026-12-11", models: [{ ...model("gpt-6.3-astra", 500000, 5000000, 5000), speed: "ultrafast" }] },
], []);
view = buildView(astra63Data, 0);
assert.equal(view.models[0].unknownPricing, true);
assert.match(renderModels(view), /无公开 API 价格/);

const period = { start, end: finish, minutes: 10080, used: 0.1, complete: false, breakdowns: {} };
const cycles = buildCycles({ current: period, periods: [period], asOf: data.history.asOf },
  { limit_window_seconds: 604800, used_percent: 49 }, { start, end: finish, known: true }, data.now);
assert.equal(cycles[0].incomplete, true);
data.cycles[0].incomplete = cycles[0].incomplete;
view = buildView(data, 0);
assert.match(renderNotices(view), /数据可能不完整/);
for (const state of [
  { end: start + 18000000 },
  { end: finish },
  { end: finish, cutAt: start + 18000000 },
]) {
  view.periods = [{ ...period, minutes: 300, ...state }];
  const html = renderWindows(view, {});
  assert.match(html, /class="ql-window-incomplete"/);
  assert.doesNotMatch(html, /未核完|数值一般不再变化/);
}
view.periods[0].complete = true;
assert.doesNotMatch(renderWindows(view, {}), /class="ql-window-incomplete"/);

const staleDays = buildTeamDays(
  [{ date: "2026-12-01", models: [model("gpt-6.2-astra", 1000)] }, { date: "2026-12-02", models: [model("gpt-6.2-astra", 1000)] }],
  [{ date: "2026-12-01", models: [{ model: "gpt-6.2-astra", speed: "standard", credits: 30 }] }, { date: "2026-12-02", models: [{ model: "gpt-6.2-astra", speed: "standard", credits: 150 }] }],
);
const staleData = {
  mode: "personal", usage: {}, now: Date.parse("2026-12-10T06:00:00Z"), minutes: 10080, quota: 100, days: staleDays,
  history: { asOf: Date.parse("2026-12-02T00:00:00Z"), periods: [] },
  cycles: [{
    start: Date.parse("2026-12-01T12:00:00Z"), end: Date.parse("2026-12-06T13:00:00Z"), until: Date.parse("2026-12-06T13:00:00Z"),
    known: true, current: false, cut: true, partial: false, settled: 0.3, live: 0.3, days: staleDays,
    breakdowns: { model: [{ key: "gpt-6.2-astra", ratio: 0.3 }] },
  }],
};
view = buildView(staleData, 0);
assert.equal(view.estOverflow, true);
assert.equal(view.estimated, false);
assert.equal(view.atLeast, true);
close(view.live, 0.3);
assert.match(renderHero(view), /这个周期至少用了/);
assert.match(renderHero(view), /暂不估算/);
assert.match(renderNotices(view), /超出单周期上限/);

staleData.quota = 200;
view = buildView(staleData, 0);
assert.equal(view.estOverflow, false);
assert.equal(view.estimated, true);
close(view.live, 1.05);

assert.deepEqual(
  diagPaths([
    "/backend-api/wham/usage",
    "/backend-api/wham/usage?user_email=preview@example.com&org_id=6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3&id_token=preview-access-token-0123456789abcdef&days=30",
    "/backend-api/pageConfigs/usage_limits",
    "/backend-api/conversations?limit=20",
    "/backend-api/messaging/rooms/6b10494ad01883e890e8904b845bc013/messages?limit=32",
    "/backend-api/wham/items/6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3/6b10494ad01883e890e8904b845bc013?limit=10",
  ]),
  [
    "/backend-api/wham/usage",
    "/backend-api/wham/usage?user_email=<redacted>&org_id=<redacted>&id_token=<redacted>&days=30",
    "/backend-api/pageConfigs/usage_limits",
    "/backend-api/wham/items/<uuid>/<id>?limit=10",
  ],
);
const diagnosticError = describeError(new Error(
  "403 Unable to scope account preview@example.com 6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3 preview-access-token-0123456789abcdef",
));
assert.doesNotMatch(diagnosticError, /preview@example\.com|6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3|preview-access-token-0123456789abcdef/);
assert.match(diagnosticError, /403 Unable to scope account/);
assert.match(describeError(new Error("No active workspace found")), /No active workspace found/);
const diagnosticBody = JSON.stringify(describe({
  "preview@example.com": "email",
  "6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3": "account",
  "preview-access-token-0123456789abcdef": "token",
}));
assert.doesNotMatch(diagnosticBody, /preview@example\.com|6f2d9c41-8b7e-4a35-9e10-c4a7b2d8e5f3|preview-access-token-0123456789abcdef/);

const mkPeriod = (minutes, s, e, bp, complete, models = [["gpt-6.3-astra", bp]]) => ({
  window_minutes: minutes,
  starts_at: s,
  ends_at: e,
  used_basis_points: bp,
  accounting_complete: complete,
  breakdowns: bp == null ? null : [
    { dimension: "model", rows: models.map(([key, basis_points]) => ({ key, basis_points })) },
    { dimension: "thread_source", rows: [{ key: "user", basis_points: bp }] },
  ],
});

// text_total_tokens 与三类 Token 不一致或缺三类 Token 时，统一按三类 Token 之和计算，跨周期拆分不丢 Token
{
  const mismatchDay = buildPersonalDays([
    { date: "2026-10-30", totals: { uncached_text_input_tokens: 1000, cached_text_input_tokens: 2000, text_output_tokens: 500, text_total_tokens: 4000, credits: 10 } },
  ], [
    { date: "2026-10-30", models: [{ model: "gpt-6.1-sol", speed: "standard", credits: 100 }] },
  ]);
  assert.equal(mismatchDay[0].total, 3500);
  const owners = [
    { start: Date.parse("2026-10-30T00:00:00Z"), end: Date.parse("2026-10-30T12:00:00Z"), until: Date.parse("2026-10-30T12:00:00Z"), current: false, settled: 0.1, days: [], later: 0 },
    { start: Date.parse("2026-10-30T12:00:00Z"), end: Date.parse("2026-11-06T12:00:00Z"), until: Date.parse("2026-11-06T12:00:00Z"), current: true, live: 0.1, settled: 0, days: [], later: 0 },
  ];
  const mismatchHistory = { asOf: Date.parse("2026-11-01T00:00:00Z"), periods: [] };
  assignDays(owners, mismatchDay, mismatchHistory, NaN, Date.parse("2026-11-02T00:00:00Z"));
  assert.equal(owners.reduce((total, c) => total + c.days.reduce((sub, d) => sub + d.total, 0), 0), 3500);
  const totalOnlyDay = buildPersonalDays([
    { date: "2026-10-30", totals: { text_total_tokens: 5000, credits: 10 } },
  ], [
    { date: "2026-10-30", models: [{ model: "gpt-6.1-sol", speed: "standard", credits: 100 }] },
  ]);
  assert.equal(totalOnlyDay[0].total, 0);
  assert.equal(totalOnlyDay[0].missingTokens, true);
  const teamMismatch = buildTeamDays([
    { date: "2026-10-30", models: [{ ...model("gpt-6.1-sol", 1000, 2000, 500), text_total_tokens: 4000 }] },
  ], []);
  assert.equal(teamMismatch[0].total, 3500);
}

// 缺失每周历史记录时（当前周期与中间周期均缺），按 5 小时窗口与 shortRatio 补出周期
{
  const nowGap = Date.parse("2026-12-17T09:00:37.340Z");
  const weeklyGap = { used_percent: 23, limit_window_seconds: 604800, reset_at: 1797999513 };
  const rangeGap = { start: Date.parse("2026-12-16T04:18:33.000Z"), end: Date.parse("2026-12-23T04:18:33.000Z"), known: true };
  const payloadGap = {
    data_as_of: "2026-12-17T00:00:00Z",
    boundary_tolerance_seconds: 60,
    periods: [
      mkPeriod(10080, "2026-12-06T13:08:45.271Z", "2026-12-12T03:58:59Z", 6198.5, false, [["gpt-6.2-astra", 6198.5]]),
      mkPeriod(300, "2026-12-07T11:42:21Z", "2026-12-07T16:42:21Z", 39670.4, true, [["gpt-6.2-astra", 39670.4]]),
      mkPeriod(300, "2026-12-12T04:34:06.592Z", "2026-12-12T09:34:06.592Z", 8403.2, true, [["gpt-6.3-astra", 8403.2]]),
      mkPeriod(300, "2026-12-15T07:53:46.960Z", "2026-12-15T12:53:46.960Z", 1976.8, true, [["gpt-6.3-astra", 1976.8]]),
      mkPeriod(300, "2026-12-16T04:18:10.770Z", "2026-12-16T09:18:10.770Z", 1018.1, true, [["gpt-6.3-astra", 891.1], ["gpt-6-2-thinking", 127]]),
      mkPeriod(300, "2026-12-16T10:32:51.660Z", "2026-12-16T15:32:51.660Z", 5489.8, false, [["gpt-6.3-astra", 5489.8]]),
    ],
  };
  const hGap = parseHistory(payloadGap, weeklyGap, rangeGap, nowGap);
  const ratioGap = shortToWeekly(hGap, 10080, 300);
  assert.ok(Math.abs(ratioGap - 0.15625) < 1e-4);
  const cyclesGap = buildCycles(hGap, weeklyGap, rangeGap, nowGap, 300, ratioGap);
  assert.equal(cyclesGap.length, 3);
  assert.equal(cyclesGap[0].current, true);
  assert.equal(cyclesGap[0].derived, true);
  assert.equal(cyclesGap[0].incomplete, true);
  close(cyclesGap[0].settled, (1018.1 + 5489.8) * ratioGap / 10000);
  assert.equal(cyclesGap[1].current, false);
  assert.equal(cyclesGap[1].derived, true);
  assert.equal(cyclesGap[1].cut, true);
  assert.equal(cyclesGap[1].incomplete, false);
  assert.equal(cyclesGap[1].start, Date.parse("2026-12-12T04:34:06.592Z"));
  assert.equal(cyclesGap[1].end, Date.parse("2026-12-16T04:18:10.770Z"));
  close(cyclesGap[1].settled, (8403.2 + 1976.8) * ratioGap / 10000);
  assert.equal(cyclesGap[2].derived, false);

  // 缺 shortRatio 时不凭空补算，且 estimateQuota 不因单个周期缺 settled 而失效
  const cyclesNoRatio = buildCycles(hGap, weeklyGap, rangeGap, nowGap, 300, NaN);
  assert.equal(cyclesNoRatio.length, 2);
  assert.ok(Number.isNaN(cyclesNoRatio[0].settled));
  const qDays = buildPersonalDays(
    [{ date: "2026-12-07", totals: { credits: 728, uncached_text_input_tokens: 1000, cached_text_input_tokens: 0, text_output_tokens: 100, text_total_tokens: 1100 } }],
    [{ date: "2026-12-07", models: [{ model: "gpt-6.2-astra", speed: "standard", credits: 100 }] }],
  );
  const qVal = estimateQuota(cyclesNoRatio, qDays, hGap, Date.parse("2026-12-01T00:00:00Z"), nowGap);
  close(qVal, 100 / 0.61985);

  // 渲染提示与单日唯一归属不误标跨周期
  const gapDays = buildPersonalDays(
    [
      { date: "2026-12-12", totals: { credits: 788.8, uncached_text_input_tokens: 719068, cached_text_input_tokens: 44957440, text_output_tokens: 196605, text_total_tokens: 45873113 } },
      { date: "2026-12-16", totals: { credits: 387.2, uncached_text_input_tokens: 300000, cached_text_input_tokens: 18000000, text_output_tokens: 59682, text_total_tokens: 18359682 } },
    ],
    [
      { date: "2026-12-12", models: [{ model: "gpt-6.3-astra", speed: "standard", credits: 100 }] },
      { date: "2026-12-16", models: [{ model: "gpt-6.3-astra", speed: "standard", credits: 49.09 }] },
    ],
  );
  assignDays(cyclesGap, gapDays, hGap, 1000, nowGap);
  assert.deepEqual(Array.from(cyclesGap[0].days, (d) => `${d.key}:${d.shared}`), ["2026-12-16:false"]);
  assert.deepEqual(Array.from(cyclesGap[1].days, (d) => `${d.key}:${d.shared}`), ["2026-12-12:false"]);
  const gapData = { mode: "personal", usage: {}, short: null, history: hGap, now: nowGap, cycles: cyclesGap, quota: 1000, minutes: 10080, shortRatio: ratioGap, days: gapDays };
  const vCur = buildView(gapData, 0);
  const vPrev = buildView(gapData, 1);
  assert.match(renderNotices(vCur), /缺少本周期的每周记录/);
  assert.match(renderNotices(vPrev), /缺少这个周期的每周记录/);
}

// 周记录有时间却没有用量。构造 0.2 的换算比例，并让新周期首个窗口恰好在旧周期结束时开始。
{
  const now = Date.parse("2026-12-19T06:00:00Z");
  const range = { start: Date.parse("2026-12-18T12:00:23Z"), end: Date.parse("2026-12-25T12:00:23Z"), known: true };
  const weekly = { used_percent: 31, limit_window_seconds: 604800, reset_at: range.end / 1000 };
  const anchor = [
    mkPeriod(10080, "2026-12-05T00:00:00Z", "2026-12-12T00:00:00Z", 1000, true),
    mkPeriod(300, "2026-12-05T00:00:00Z", "2026-12-05T05:00:00Z", 5000, true),
  ];
  const past = mkPeriod(10080, "2026-12-12T02:00:00Z", "2026-12-18T12:00:00Z", null, false);
  const current = mkPeriod(10080, "2026-12-18T12:00:00Z", "2026-12-25T12:00:00Z", 3150, false);
  const shorts = [
    mkPeriod(300, "2026-12-12T06:00:00Z", "2026-12-12T11:00:00Z", 2000, true),
    mkPeriod(300, "2026-12-18T09:00:00Z", "2026-12-18T12:00:00Z", 3000, true, [["gpt-6.3-astra", 2900], ["gpt-6-2-chat-thinking", 100]]),
    mkPeriod(300, "2026-12-18T12:00:00Z", "2026-12-18T17:00:00Z", 9000, true),
    mkPeriod(300, "2026-12-19T00:00:00Z", "2026-12-19T05:00:00Z", 9000, true),
  ];
  const empty = mkPeriod(300, "2026-12-18T17:00:00Z", "2026-12-18T22:00:00Z", null, false);
  const parse = (periods, coverage_start) => parseHistory({ periods, coverage_start, data_as_of: "2026-12-19T00:00:00Z" }, weekly, range, now);
  const history = parse([...anchor, past, current, ...shorts, empty]);
  const ratio = shortToWeekly(history, 10080, 300);
  close(ratio, 0.2);
  assert.ok(Number.isNaN(shortToWeekly(parse([past, current, ...shorts, empty]), 10080, 300)));
  const cycles = buildCycles(history, weekly, range, now, 300, ratio);
  assert.equal(cycles.length, 3);
  assert.equal(cycles[0].derived, false);
  close(cycles[0].settled, 0.315);
  close(cycles[0].live, 0.315);
  assert.equal(cycles[1].start, Date.parse(past.starts_at));
  assert.equal(cycles[1].end, Date.parse(past.ends_at));
  assert.equal(cycles[1].cut, true);
  assert.equal(cycles[1].derived, true);
  assert.equal(cycles[1].incomplete, true);
  close(cycles[1].settled, 0.1);
  close(cycles[1].breakdowns.model[0].ratio, 0.098);
  close(cycles[1].breakdowns.thread_source[0].ratio, 0.1);

  const days = buildTeamDays(
    [{ date: "2026-12-18", models: [model("gpt-6.3-astra", 1000)] }],
    [{ date: "2026-12-18", models: [{ model: "gpt-6.3-astra", credits: 20 }] }],
  );
  assignDays(cycles, days, history, NaN, now);
  const dataset = { mode: "team", usage: {}, now, minutes: 10080, history, cycles, days };
  const previous = buildView(dataset, 1);
  const live = buildView(dataset, 0);
  assert.equal(previous.days[0].splitBy, "time");
  assert.equal(previous.tokens + live.tokens, 1000);
  assert.equal(previous.tokens, Math.round(1000 * 3 / 13));
  checkTotals(previous);
  checkTotals(live);
  close(previous.models.reduce((total, m) => total + m.quota, 0), previous.settled);
  assert.match(renderNotices(previous), /周记录只有起止时间/);
  assert.match(renderNotices(previous), /数据可能不完整/);
  assert.doesNotMatch(renderNotices(previous), /窗口跨了两个周期/);
  assert.match(renderWindows(live, {}), /class="ql-val">—</);

  const zero = { ...past, used_basis_points: 0 };
  const blank = { ...current, used_basis_points: null, breakdowns: null };
  const other = buildCycles(parse([zero, blank, ...shorts]), weekly, range, now, 300, ratio);
  assert.equal(other[1].derived, false);
  assert.equal(other[1].settled, 0);
  assert.equal(other[0].derived, true);
  close(other[0].settled, 0.18);
  close(other[0].live, 0.31);

  const unknown = buildCycles(history, weekly, range, now, 300, NaN);
  assert.equal(unknown[1].derived, false);
  assert.ok(Number.isNaN(unknown[1].settled));
  assignDays(unknown, days, history, NaN, now);
  const missing = buildView({ ...dataset, cycles: unknown }, 1);
  checkTotals(missing);
  assert.equal(missing.tokens, previous.tokens);
  assert.ok(Number.isNaN(missing.projectedUsd));
  assert.match(renderHero(missing), /用量未知/);
  assert.doesNotMatch(renderHero(missing) + renderModels(missing), /NaN|0\.0%|≈—/);
  assert.match(renderNotices(missing), /不足以补算/);
  assert.ok(Number.isNaN(buildCycles(parse([blank, ...shorts, empty]), weekly, range, now, 300, ratio)[0].settled));

  // 最早一周只有后半段的短窗口，不能当整周样本或用它们补整周用量。
  const truncated = parse([...anchor, past, current, ...shorts, empty], "2026-12-13T00:00:00Z");
  assert.ok(Number.isNaN(shortToWeekly(truncated, 10080, 300)));
  const partial = buildCycles(truncated, weekly, range, now, 300, ratio);
  assert.ok(Number.isNaN(partial[1].settled));
  close(partial[2].settled, 0.1);

  // 旧周期缺失时，重置前那 3 小时仍须扣掉。新周期的空值不能把整天都归给它。
  const alone = parse([current, ...shorts, empty]);
  const onlyCurrent = buildCycles(alone, weekly, range, now);
  assignDays(onlyCurrent, days, alone, NaN, now);
  assert.equal(onlyCurrent[0].days[0].total, 769);

  const crossing = mkPeriod(300, "2026-12-18T10:00:00Z", "2026-12-18T15:00:00Z", 5000, true);
  const overlap = parse([past, current, crossing]);
  const overlapCycles = buildCycles(overlap, weekly, range, now, 300, ratio);
  assignDays(overlapCycles, days, overlap, NaN, now);
  assert.match(renderNotices(buildView({ ...dataset, history: overlap, cycles: overlapCycles }, 1)), /窗口跨了两个周期/);
}

// 2026-12-27 诊断回归：other 归一为 unknown、微小未知价格不连累已定价模型、已结算缺模型文案、窗口边界不重叠与前缀不丢弃
{
  assert.equal(modelName("other"), "unknown");
  const now1203 = Date.parse("2026-12-05T00:00:00Z");
  const wPrev = mkPeriod(10080, "2026-12-02T06:17:00.424Z", "2026-12-03T07:27:36Z", 3400.4, true, [["gpt-6.2-astra", 3400.4]]);
  const wNext = mkPeriod(10080, "2026-12-03T07:51:37.273Z", "2026-12-06T13:08:24.676Z", 8950, true, [["gpt-6.2-astra", 8788], ["gpt-6.2-sol", 161.3], ["unknown", 0.7]]);
  const sPrev = mkPeriod(300, "2026-12-03T05:12:03.607Z", "2026-12-03T07:27:36Z", 9412.4, true, [["gpt-6.2-astra", 9412.4]]);
  const sNext = mkPeriod(300, "2026-12-03T07:51:37.274Z", "2026-12-03T12:51:37.274Z", 7216.1, true, [["gpt-6.2-astra", 7160.1], ["gpt-6.2-sol", 54.8], ["unknown", 0.7]]);
  const range1203 = { start: Date.parse(wNext.starts_at), end: Date.parse(wNext.ends_at), known: true };
  const h1203 = parseHistory({ periods: [wPrev, wNext, sPrev, sNext], data_as_of: "2026-12-05T00:00:00Z", boundary_tolerance_seconds: 60 },
    { used_percent: 90, limit_window_seconds: 604800, reset_at: range1203.end / 1000 }, range1203, now1203);
  const c1203 = buildCycles(h1203, { used_percent: 90, limit_window_seconds: 604800 }, range1203, now1203);
  const d1203 = buildPersonalDays(
    [{ date: "2026-12-03", totals: { credits: 317.5, uncached_text_input_tokens: 400000, cached_text_input_tokens: 15600000, text_output_tokens: 133452, text_total_tokens: 16133452 } }],
    [{ date: "2026-12-03", models: [{ model: "gpt-6.2-astra", speed: "standard", credits: 32.71 }, { model: "gpt-6.2-sol", speed: "standard", credits: 0.14 }, { model: "other", speed: "standard", credits: 0.002 }] }],
  );
  const astra1203 = d1203[0].models.find((m) => m.model === "gpt-6.2-astra");
  const sol1203 = d1203[0].models.find((m) => m.model === "gpt-6.2-sol");
  const unk1203 = d1203[0].models.find((m) => m.model === "unknown");
  assert.equal(astra1203.fallback, false);
  assert.equal(sol1203.fallback, false);
  assert.equal(unk1203.fallback, true);
  assignDays(c1203, d1203, h1203, NaN, now1203);
  const ds1203 = { mode: "personal", usage: {}, now: now1203, minutes: 10080, history: h1203, cycles: c1203, days: d1203 };
  const vNext = buildView(ds1203, 0);
  const vPrev = buildView(ds1203, 1);
  assert.deepEqual(Array.from(vPrev.unknownModels), []);
  assert.deepEqual(Array.from(vNext.unknownModels), ["unknown"]);
  assert.equal(vNext.models.filter((m) => m.model === "unknown").length, 1);

  // 已结算但官网周历史里缺少某模型时，提示文案不误报「还没进官网结算」
  const settledMissingDays = buildTeamDays([
    { date: "2026-12-20", models: [model("gpt-6.2-sol", 1000)] },
    { date: "2026-12-26", models: [model("gpt-6.2-sol", 1000)] },
  ], []);
  const settledMissingData = {
    mode: "team", usage: {}, now: Date.parse("2026-12-27T00:00:00Z"), minutes: 10080,
    history: { asOf: Date.parse("2026-12-25T00:00:00Z"), periods: [] },
    cycles: [{ start: Date.parse("2026-12-20T00:00:00Z"), end: Date.parse("2026-12-27T00:00:00Z"), until: Date.parse("2026-12-27T00:00:00Z"),
      known: true, current: true, partial: false, settled: 0.1, live: 0.2, days: [settledMissingDays[0]],
      breakdowns: { model: [{ key: "gpt-6.3-astra", ratio: 0.1 }] } }],
  };
  assert.match(renderModels(buildView(settledMissingData, 0)), /官网该周期的限额历史里没有这个模型/);
  settledMissingData.cycles[0].days = [settledMissingDays[1]];
  assert.match(renderModels(buildView(settledMissingData, 0)), /这部分用量还没进官网结算/);

  // 边界容差内的已截断旧短窗不进入下个周期；buildView.periods 不重复收容 5 分钟前的旧窗；dayShares 不把本周期容差前缀记作 lost
  const nowB = Date.parse("2026-12-18T00:00:00Z");
  const cStart = Date.parse("2026-12-16T04:18:33Z");
  const cEnd = Date.parse("2026-12-23T04:18:33Z");
  const prevEnd = Date.parse("2026-12-16T04:18:10Z");
  const sOldCut = { minutes: 300, start: Date.parse("2026-12-16T04:17:50Z"), end: prevEnd, cutAt: prevEnd, used: 0.5, complete: true, breakdowns: {} };
  const sOld5m = { minutes: 300, start: Date.parse("2026-12-16T04:13:00Z"), end: prevEnd, cutAt: prevEnd, used: 0.5, complete: true, breakdowns: {} };
  const sPrefix = { minutes: 300, start: Date.parse("2026-12-16T04:18:11Z"), end: Date.parse("2026-12-16T09:18:11Z"), cutAt: NaN, used: 0.2, complete: true, breakdowns: {} };
  const hB = { asOf: Date.parse("2026-12-17T00:00:00Z"), coverageStart: Date.parse("2026-12-01T00:00:00Z"), boundary: 60000, tolerance: 600000, periods: [sOld5m, sOldCut, sPrefix] };
  assert.deepEqual(Array.from(activeShortsIn(hB, 300, cStart, cEnd)), [sPrefix]);
  const ownerCur = { start: cStart, end: cEnd, until: cEnd, known: true, current: true, partial: false, settled: 0.03, live: 0.03, days: [], breakdowns: {} };
  const ownerPrev = { start: Date.parse("2026-12-12T04:34:00Z"), end: prevEnd, until: prevEnd, known: true, current: false, partial: false, settled: 0.1, live: 0.1, days: [], breakdowns: {} };
  const vB = buildView({ mode: "personal", usage: {}, now: nowB, minutes: 10080, history: hB, cycles: [ownerCur, ownerPrev], days: [] }, 0);
  assert.deepEqual(Array.from(vB.periods), [sPrefix]);
  const vBPrev = buildView({ mode: "personal", usage: {}, now: nowB, minutes: 10080, history: hB, cycles: [ownerCur, ownerPrev], days: [] }, 1);
  assert.deepEqual(Array.from(vBPrev.periods), [sOld5m, sOldCut]);
  const hPrefix = { ...hB, periods: [sPrefix] };
  const dsPrefix = dayShares([ownerCur], Date.parse("2026-12-16T00:00:00Z"), hPrefix, nowB, true);
  assert.equal(dsPrefix.lost, 0);
  close(dsPrefix.shares[0], 1);
}

// 实时用量超 100% 时不截断，图例、主数字、无障碍标签与 pending 一致；额度条宽度按总用量归一
{
  assert.equal(usedRatio({ used_percent: 105 }), 1.05);
  assert.equal(usedRatio({ used_ratio: 1.2 }), 1.2);
  assert.equal(usedRatio({ used_percent: 0 }), 0);
  const now = Date.parse("2026-12-30T12:00:00Z");
  const endMs = now + 4 * 86400000;
  const weekly = { used_percent: 105, limit_window_seconds: 604800, reset_at: endMs / 1000 };
  const range = { start: endMs - 604800000, end: endMs, known: true };
  const cycles = buildCycles(null, weekly, range, now);
  cycles.forEach((c) => { c.days = []; });
  const overView = buildView({ mode: "personal", usage: {}, short: null, history: null, now, cycles, quota: NaN, minutes: 10080, shortRatio: NaN, days: [] }, 0);
  close(overView.live, 1.05);
  close(overView.livePercent, 105);
  const hero = renderHero(overView);
  assert.match(hero, /<div class="ql-num">105\.0<small>%<\/small><\/div>/);
  assert.match(renderHero({ ...overView, live: 0.0005, livePercent: 0.05 }), /<div class="ql-num">&lt;0\.1<small>%<\/small><\/div>/);
  assert.match(hero, /本周额度已用 105\.0%/);
  assert.match(hero, /剩余 <b>0\.0%<\/b>/);
  assert.match(hero, /本周额度已用完/);
  assert.match(hero, /width:100\.000%;background:var\(--accent\)/);
  cycles[0].settled = 0.95;
  cycles[0].hasSettled = true;
  cycles[0].breakdowns = { model: [{ key: "gpt-6.1-sol", ratio: 0.95 }] };
  const settledOverHero = renderHero(buildView({ mode: "personal", usage: {}, short: null, history: null, now, cycles, quota: NaN, minutes: 10080, shortRatio: NaN, days: [] }, 0));
  assert.match(settledOverHero, /width:90\.476%/);
  assert.match(settledOverHero, /width:9\.524%/);
  assert.equal(trim(10, 0), "10");
  assert.equal(trim(0, 0), "0");
  assert.equal(trim(12.5, 1), "12.5");
}

// 非法日期字符串不参与分桶或渲染成 NaN/月日 NaN
{
  assert.equal(utcDayStart("2026-02-30"), NaN);
  assert.equal(utcDayStart("2026-13-01"), NaN);
  assert.equal(utcDayStart("invalid"), NaN);
  assert.equal(utcDayStart("2024-02-29"), Date.parse("2024-02-29T00:00:00Z"));
  const invalidDays = buildPersonalDays([
    { date: "2026-02-30", totals: { uncached_text_input_tokens: 100, credits: 10 } },
    { date: "2026-12-30", totals: { uncached_text_input_tokens: 200, credits: 20 } },
  ], []);
  assert.deepEqual(Array.from(invalidDays, (d) => d.key), ["2026-12-30"]);
  const invalidTeam = buildTeamDays([
    { date: "invalid", models: [model("gpt-6.1-sol", 100)] },
    { date: "2026-12-30", models: [model("gpt-6.1-sol", 200)] },
  ], []);
  assert.deepEqual(Array.from(invalidTeam, (d) => d.key), ["2026-12-30"]);
}

// JWT、base64、报错内嵌长 token、sample.path query 参数与页面地址脱敏
{
  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef";
  const b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ+/abcdefghijklmno=";
  assert.doesNotMatch(JSON.stringify(describe({ token: jwt, other: jwt, b64 })), /eyJhbGci|ABCDEFGHIJKLMN/);
  assert.match(describe(jwt), /redacted/);
  assert.match(describe(`token: Bearer ${jwt}`), /<redacted:jwt>/);
  const msg = describeError(new Error(`401 invalid bearer token: ${jwt} and key ${b64} for a@b.co`));
  assert.doesNotMatch(msg, /eyJhbGci|ABCDEFGHIJKLMN|a@b\.co/);
  assert.match(msg, /401 invalid bearer token/);
  const sample = formatSample("/backend-api/wham/usage?access_token=secret-token-1234567890123456&user_email=a@b.co", { ok: true });
  assert.doesNotMatch(sample.path, /secret-token|a@b\.co/);
  assert.match(sample.path, /access_token=<redacted>&user_email=<redacted>/);
}

async function checkDiagnosticExport() {
  const privateModel = "user-12345678901234567890123456789";
  const privateEmail = "private-person@example.test";
  const privateThread = "b5b59db5-84fa-4c39-a79c-a13cb77b9864";
  const models = [[privateModel, 50], [privateEmail, 20], ["gpt-6.3-astra", 10], ["other", 20]];
  const historyBody = {
    data_as_of: "2026-12-31T00:00:00Z",
    periods: [10080, 300].map((minutes) => ({
      window_minutes: minutes,
      starts_at: "2026-12-30T06:53:31.240000Z",
      ends_at: "2027-01-06T06:53:31.240000Z",
      used_basis_points: 100,
      accounting_complete: true,
      breakdowns: [{ dimension: "model", rows: models.map(([key, basisPoints]) => ({ key, basis_points: basisPoints })) }],
    })),
  };
  const sample = formatSample("/backend-api/wham/usage/plan_limit_history?days=30", historyBody);
  for (const summary of [sample.weekly, sample.short]) {
    assert.doesNotMatch(JSON.stringify(summary), /user-12345678901234567890123456789|private-person@example\.test/);
    assert.equal(summary[0][0], historyBody.periods[0].starts_at);
    assert.equal(summary[0][1], historyBody.periods[0].ends_at);
    assert.equal(summary[0][4]["gpt-6.3-astra"], 10);
    assert.equal(summary[0][4].unknown, 20);
  }
  const invalidDates = formatSample("/backend-api/wham/usage/plan_limit_history?days=30", {
    periods: historyBody.periods.map((period) => ({ ...period, starts_at: privateModel, ends_at: privateEmail })),
  });
  assert.doesNotMatch(JSON.stringify(invalidDates), /user-12345678901234567890123456789|private-person@example\.test/);

  const diagnosticDays = buildPersonalDays([{ date: "2026-12-30", totals: { credits: 100, uncached_text_input_tokens: 100 } }], [{
    date: "2026-12-30",
    models: models.map(([modelName, credits]) => ({ model: modelName, credits, speed: "standard" })),
  }]);
  context.state = { data: {
    quota: 100, mode: "personal", shortRatio: 0.15625, days: diagnosticDays,
    cycles: [{ start: Date.parse("2026-12-30T06:53:31Z"), end: Date.parse("2027-01-06T06:53:31Z"),
      settled: 0.1, current: true, cut: false, days: diagnosticDays }],
    rawSamples: [{ path: "/backend-api/wham/usage/plan_limit_history?days=30", body: historyBody }],
  } };
  context.location = { pathname: `/c/${privateThread}`, origin: "https://chatgpt.com", href: `https://chatgpt.com/c/${privateThread}` };
  context.performance = { getEntriesByType: () => [] };
  context.URL = URL;
  context.fetch = async (requestPath) => {
    const body = requestPath === "/api/auth/session" ? { accessToken: "test-access-token" }
      : requestPath === "/backend-api/wham/accounts/check" ? { default_account_id: "test-account-id" } : {};
    return { ok: true, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const textarea = { value: "" };
  const slot = { innerHTML: "", querySelector: () => textarea, scrollIntoView: () => {} };
  await exportDiagnostics({ querySelector: () => slot });
  const report = JSON.parse(textarea.value);
  assert.doesNotMatch(textarea.value, /user-12345678901234567890123456789|private-person@example\.test|b5b59db5-84fa-4c39-a79c-a13cb77b9864|test-access-token|test-account-id/);
  assert.equal(report.page, "/c/<uuid>");
  assert.equal(report.computed.days[0][0], "2026-12-30");
  assert.equal(report.computed.days[0][4]["gpt-6.3-astra"], 10);
  assert.equal(report.computed.days[0][4].unknown, 20);
  assert.match(JSON.stringify(report.computed.days[0][4]), /redacted/);
  assert.equal(report.computed.cycles[0].start, "2026-12-30T06:53:31.000Z");
  assert.equal(report.computed.cycles[0].end, "2027-01-06T06:53:31.000Z");
}

checkDiagnosticExport().then(() => {
  console.log("通过：金额与 Token 拆分守恒、真实结算金额、新模型、全结算、未结算、缺历史、未知价格、缺 Token、数据完整性提示、超上限回退、缺失每周记录补全、空用量与零用量区分、诊断路径与错误脱敏、other 归一化与窗口边界、超 100% 实时与日期/令牌边界、历史模型摘要与完整诊断导出脱敏。");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
