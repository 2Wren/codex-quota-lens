// ==UserScript==
// @name         Codex 额度透镜
// @namespace    codex-quota-lens
// @version      1.17
// @description  在 ChatGPT 用量页查看 Codex 周额度：实时与已结算用量、用量节奏、各模型与来源占比，以及折合 API 价格的估算。
// @author       Wren
// @match        https://chatgpt.com/*
// @grant        none
// @inject-into  content
// @run-at       document-end
// @noframes
// @homepageURL  https://github.com/2Wren/codex-quota-lens
// @supportURL   https://github.com/2Wren/codex-quota-lens/issues
// @updateURL    https://raw.githubusercontent.com/2Wren/codex-quota-lens/main/codex-quota-lens.user.js
// @downloadURL  https://raw.githubusercontent.com/2Wren/codex-quota-lens/main/codex-quota-lens.user.js
// ==/UserScript==

(function () {
  "use strict";

  if (window.__codexQuotaLens) return;
  window.__codexQuotaLens = true;

  const VERSION = "1.17";
  const TARGET_PATHS = ["/settings/usage", "/codex/cloud/settings/analytics"];
  const DAY_MS = 86400000;
  const WEEK_SECONDS = 604800;
  const EPS = 1e-9;
  const FOLD_KEY = "codex-quota-lens:folds";
  const RANGE_DAYS = 30;
  // 换算比例至少要用到多少已结算的周额度
  const QUOTA_SAMPLE = 0.5;

  // 美元 / 1M tokens（OpenAI API 标准价）；fast / ultrafast 为 Codex 订阅额度下相对 Standard 的倍率
  const PRICES = {
    "gpt-6.3-astra": { input: 8, cached: 0.4, output: 40, fast: 2 },
    "gpt-6.2-astra": { input: 8, cached: 0.4, output: 40, fast: 2, ultrafast: 6 },
    "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10, fast: 2, ultrafast: 6 },
    "gpt-6-astra": { input: 10, cached: 1, output: 50, fast: 2.5, ultrafast: 8 },
    "gpt-6.1-sol": { input: 2, cached: 0.1, output: 10, fast: 2.5, ultrafast: 8 },
    "gpt-6-sol": { input: 2, cached: 0.2, output: 10, fast: 2.5 },
    "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5, fast: 2.5 },
    "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5, fast: 2.5 },
    "gpt-5.6-sol": { input: 5, cached: 0.5, output: 30, fast: 2.5 },
    "gpt-5.6-terra": { input: 2, cached: 0.2, output: 12, fast: 2.5 },
    "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2, fast: 2.5 },
    "gpt-5.5": { input: 5, cached: 0.5, output: 30, fast: 2.5 },
    "gpt-5.4": { input: 2.5, cached: 0.25, output: 15, fast: 2 },
    "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5, fast: 2 },
  };

  const COLORS = ["#007AFF", "#30B0A8", "#AF52DE", "#FF9500", "#FF2D55", "#5856D6", "#64A2CF", "#8E8E93"];

  const svgIcon = (body, cls = "") =>
    `<svg class="ql-svg${cls ? ` ${cls}` : ""}" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    launch: svgIcon(`<path d="M2.5 5h11M2.5 8h7.5M2.5 11h9.5"/>`),
    refresh: svgIcon(`<path d="M13 8a5 5 0 1 1-1.35-3.42"/><path d="M13 3.5V6h-2.5"/>`),
    close: svgIcon(`<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>`),
    prev: svgIcon(`<path d="M9.5 4.5L6 8l3.5 3.5"/>`),
    next: svgIcon(`<path d="M6.5 4.5L10 8l-3.5 3.5"/>`),
    info: svgIcon(`<circle cx="8" cy="8" r="5.5"/><path d="M8 7.5v3M8 5.5h.01"/>`),
    diag: svgIcon(`<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M4.5 6.25L6.75 8 4.5 9.75M8.5 9.75H11.5"/>`),
    copy: svgIcon(`<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>`),
    check: svgIcon(`<path d="M3.5 8.5l3 3 6-6.5"/>`),
  };

  const SOURCE_LABELS = {
    user: "你的对话",
    memory_consolidation: "记忆整理",
    ambient_suggestions: "环境建议",
    thread_title: "生成会话标题",
    subagent: "子代理",
    automation: "自动化",
    system: "系统",
    guardian_review: "自动审查",
    unknown: "未分类",
  };


  const n = (v) => {
    if (typeof v === "string") v = v.replace(/,/g, "").trim();
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  const clamp01 = (v) => Math.min(1, Math.max(0, n(v)));
  const asArray = (v) => (Array.isArray(v) ? v : []);
  const sum = (list, fn) => list.reduce((acc, item) => acc + n(fn(item)), 0);
  const firstPositive = (...values) => {
    for (const v of values) {
      const x = n(v);
      if (x > 0) return x;
    }
    return 0;
  };
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const trim = (v, d = 2) => {
    const s = n(v).toFixed(d);
    return d > 0 ? s.replace(/\.?0+$/, "") : s;
  };

  const TOKEN_UNITS = [
    { suffix: "B", size: 1e9, digits: 2 },
    { suffix: "M", size: 1e6, digits: 2 },
    { suffix: "K", size: 1e3, digits: 1 },
  ];
  // 同一组数字统一用组内最大值的单位，方便直接比较
  const tokenUnit = (max) => TOKEN_UNITS.find((u) => Math.abs(n(max)) >= u.size) || null;
  const fmtTokensAs = (v, unit) => {
    const x = n(v);
    if (!unit) return String(Math.round(x));
    const text = (x / unit.size).toFixed(unit.digits);
    if (x > 0 && Number(text) === 0) return `<${(1 / 10 ** unit.digits).toFixed(unit.digits)}${unit.suffix}`;
    return `${text}${unit.suffix}`;
  };
  const fmtTokens = (v) => fmtTokensAs(v, tokenUnit(v));
  const fmtUsd = (v) => `$${n(v).toFixed(2)}`;
  const fmtPct = (ratio) => {
    if (!Number.isFinite(ratio)) return "—";
    const p = ratio * 100;
    if (p > 0 && p < 0.1) return "<0.1%";
    return `${p.toFixed(1)}%`;
  };

  const pad = (v) => String(v).padStart(2, "0");
  const utcDateKey = (ms) => new Date(ms).toISOString().slice(0, 10);
  const utcDayStart = (key) => {
    const s = String(key || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
    const [y, m, d] = s.split("-").map(Number);
    const ms = Date.UTC(y, m - 1, d);
    return new Date(ms).toISOString().slice(0, 10) === s ? ms : NaN;
  };
  // 官网的 ends_at 比 wham 的 reset_at 早几百毫秒，按分钟四舍五入，两边才显示成同一时刻
  const toMinute = (ms) => new Date(Math.round(n(ms) / 60000) * 60000);
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fmtTime = (ms) => {
    if (!Number.isFinite(Number(ms))) return "未知";
    const d = toMinute(ms);
    return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`;
  };
  const fmtClock = (ms) => {
    const d = toMinute(ms);
    return new Date().toDateString() === d.toDateString() ? hhmm(d) : fmtTime(ms);
  };
  const fmtSpan = (start, end) => {
    const sameDay = toMinute(start).toDateString() === toMinute(end).toDateString();
    return `${fmtTime(start)} – ${sameDay ? hhmm(toMinute(end)) : fmtTime(end)}`;
  };
  const fmtDay = (key) => {
    const [, m, d] = String(key).split("-");
    return `${Number(m)}/${Number(d)}`;
  };
  const fmtDuration = (ms) => {
    const minutes = Math.max(0, Math.round(ms / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
    if (hours > 0) return `${hours} 小时`;
    return `${minutes} 分钟`;
  };
  const fmtWindow = (minutes) =>
    minutes === 10080 ? "每周" : minutes % 1440 === 0 ? `${minutes / 1440} 天` : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;


  const modelName = (v) => {
    const name = String(v || "unknown")
      .trim()
      .toLowerCase()
      .replace(/-\d{4}-\d{2}-\d{2}$/, "");
    return name === "other" ? "unknown" : name;
  };
  const speedName = (v) => String(v || "standard").trim().toLowerCase();
  const itemModel = (item = {}) => modelName(item.model || item.model_id || item.model_name || item.name || item.id);
  const speedLabel = (speed) => (speed === "standard" ? "" : speed.charAt(0).toUpperCase() + speed.slice(1));

  const priceFor = (model, speed) => {
    const name = modelName(model);
    // -wm 是 ChatGPT Work 移动端的同款模型，按原模型计价
    const base = PRICES[name] || PRICES[name.replace(/-wm$/, "")];
    if (!base) return null;
    const s = speedName(speed);
    const k = s === "standard" ? 1 : n(base[s]);
    if (!k) return null;
    return { input: base.input * k, cached: base.cached * k, output: base.output * k, multiplier: k };
  };

  const tokenParts = (o = {}) => ({
    input: n(o.uncached_text_input_tokens),
    cached: n(o.cached_text_input_tokens),
    output: n(o.text_output_tokens),
  });
  const usdFor = (m) => {
    const p = priceFor(m.model, m.speed);
    if (!p) return null;
    return (m.input * p.input + m.cached * p.cached + m.output * p.output) / 1e6;
  };


  let accessToken = null;
  let tokenTask = null;
  let accountId = null;

  const refreshToken = () => tokenTask || (tokenTask = fetchToken().finally(() => { tokenTask = null; }));

  async function fetchToken() {
    try {
      const res = await fetch("/api/auth/session", {
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return null;
      const session = await res.json();
      return session?.accessToken || session?.access_token || null;
    } catch {
      return null;
    }
  }

  async function request(path, token) {
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (accountId && path.includes("plan_limit")) headers["ChatGPT-Account-Id"] = accountId;
    const res = await fetch(path, { headers, credentials: "include", cache: "no-store" });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const detail =
        json?.detail || json?.message || (typeof json?.error === "string" ? json.error : json?.error?.message) || text.slice(0, 160);
      const error = new Error(`${res.status}${detail ? ` ${detail}` : ""}`);
      error.status = res.status;
      error.detail = String(detail || "");
      throw error;
    }
    if (json === null) throw new Error("接口返回的不是 JSON");
    return json;
  }

  async function api(path) {
    if (!accessToken) accessToken = await refreshToken();
    if (!accessToken) throw new Error("没有拿到登录凭证，请确认已登录 ChatGPT 后刷新页面");
    const token = accessToken;
    try {
      return await request(path, token);
    } catch (error) {
      if (error.status !== 401) throw error;
      if (accessToken === token) accessToken = null;
      const fresh = accessToken || (accessToken = await refreshToken());
      if (!fresh) throw error;
      return request(path, fresh);
    }
  }

  // 官网限额历史要求 ChatGPT-Account-Id，个人账号用 accounts/check 里的 UUID
  async function resolveAccountId() {
    if (accountId) return accountId;
    try {
      const check = await api("/backend-api/wham/accounts/check");
      accountId = check?.default_account_id || asArray(check?.accounts)[0]?.id || null;
    } catch {
      accountId = null;
    }
    if (!accountId) {
      for (const entry of performance.getEntriesByType?.("resource") || []) {
        const match = /[?&]account_id=([0-9a-f-]{36})/i.exec(entry.name || "");
        if (match) {
          accountId = match[1];
          break;
        }
      }
    }
    return accountId;
  }


  const windowSeconds = (w) => firstPositive(w?.limit_window_seconds, w?.window_seconds, w?.duration_seconds);
  const toMs = (v) => {
    if (typeof v === "string") {
      const x = Number(v.trim());
      if (Number.isFinite(x) && x > 0) return x > 1e12 ? x : x * 1000;
      const parsed = Date.parse(v);
      return Number.isFinite(parsed) ? parsed : NaN;
    }
    const x = n(v);
    return x ? (x > 1e12 ? x : x * 1000) : NaN;
  };
  const isWindow = (v) =>
    v && typeof v === "object" && !Array.isArray(v) && ["limit_window_seconds", "window_seconds", "reset_at", "used_percent"].some((k) => k in v);

  const usedRatio = (w) => {
    if (!w) return 0;
    const ratio = firstPositive(w.used_ratio, w.usedRatio);
    if (ratio) return Math.max(0, ratio);
    const percent = firstPositive(w.used_percent, w.usedPercent);
    if (percent) return Math.max(0, percent / 100);
    const limit = firstPositive(w.limit);
    const used = firstPositive(w.used);
    const remaining = firstPositive(w.remaining);
    if (limit && used) return Math.max(0, used / limit);
    if (limit && remaining) return Math.max(0, (limit - remaining) / limit);
    return 0;
  };

  const pickWindows = (usage) => {
    const rl = usage?.rate_limit || usage?.rateLimit || usage?.rate_limits || {};
    const windows = [...asArray(rl.windows), ...Object.values(rl)].filter(isWindow);
    const timed = windows.filter((w) => windowSeconds(w) > 0);
    const weekly =
      [...timed].sort((a, b) => Math.abs(windowSeconds(a) - WEEK_SECONDS) - Math.abs(windowSeconds(b) - WEEK_SECONDS))[0] ||
      rl.secondary_window ||
      rl.primary_window ||
      null;
    const short =
      timed
        .filter((w) => w !== weekly && windowSeconds(w) < windowSeconds(weekly))
        .sort((a, b) => windowSeconds(a) - windowSeconds(b))[0] || null;
    return { weekly, short };
  };

  const cycleRange = (w, now) => {
    const reset = toMs(w?.reset_at || w?.resetAt || w?.resets_at);
    const duration = windowSeconds(w) * 1000;
    if (Number.isFinite(reset) && duration > 0) return { start: reset - duration, end: reset, known: true };
    return { start: now - WEEK_SECONDS * 1000, end: now, known: false };
  };


  const extractList = (payload) => {
    if (Array.isArray(payload)) return payload;
    for (const key of ["data", "items", "results", "daily"]) {
      if (Array.isArray(payload?.[key])) return payload[key];
    }
    return [];
  };

  const modelCredits = (row) => sum(asArray(row?.models), (m) => Math.max(0, n(m?.credits)));
  const surfaceCredits = (row) => sum(Object.values(row?.product_surface_usage_values || {}), (v) => Math.max(0, n(v)));
  const dayWeight = (row) => firstPositive(modelCredits(row), surfaceCredits(row));

  const makeDay = (key, weight, parts, total, models, flags = {}) => {
    let usd = 0;
    let unknownPricing = false;
    models.forEach((m) => {
      m.usd = m.total > EPS ? usdFor(m) : 0;
      if (m.usd === null) unknownPricing = true;
      else usd += m.usd;
    });
    return {
      key,
      ts: utcDayStart(key),
      weight,
      input: parts.input,
      cached: parts.cached,
      output: parts.output,
      total,
      models,
      usd,
      unknownPricing,
      missingTokens: false,
      absCredits: 0,
      shared: false,
      ...flags,
    };
  };

  // Team 接口有每个模型、每种速度的 Token，但 credits 全是 0（2026-11-02 实测），
  // 用量单位从每日明细接口补，那里的 credits 是相对值，和个人账号一样
  const buildTeamDays = (list, breakdownList) => {
    const byKey = (rows) => new Map(rows.map((r) => [String(r?.date || "").slice(0, 10), r]).filter(([key]) => key));
    const teamMap = byKey(list);
    const breakdownMap = byKey(breakdownList);
    const keys = [...new Set([...teamMap.keys(), ...breakdownMap.keys()])].filter((key) => Number.isFinite(utcDayStart(key))).sort();
    return keys
      .map((key) => {
        const row = teamMap.get(key);
        const breakdownRow = breakdownMap.get(key);
        const credits = new Map();
        asArray(breakdownRow?.models).forEach((m) => {
          const k = `${itemModel(m)}|${speedName(m.speed)}`;
          credits.set(k, (credits.get(k) || 0) + Math.max(0, n(m.credits)));
        });
        const models = asArray(row?.models).map((m) => {
          const p = tokenParts(m);
          const k = `${itemModel(m)}|${speedName(m.speed)}`;
          const c = credits.has(k) ? credits.get(k) : Math.max(0, n(m.credits));
          credits.delete(k);
          return { model: itemModel(m), speed: speedName(m.speed), input: p.input, cached: p.cached, output: p.output, total: p.input + p.cached + p.output, credits: c, estimated: false, fallback: false };
        });
        credits.forEach((c, k) => {
          const [model, speed] = k.split("|");
          if (c > EPS) models.push({ model, speed, input: 0, cached: 0, output: 0, total: 0, credits: c, estimated: false, fallback: false });
        });
        const total = sum(models, (m) => m.total);
        if (total <= EPS && !(sum(models, (m) => m.credits) > EPS)) return null;
        const parts = { input: sum(models, (m) => m.input), cached: sum(models, (m) => m.cached), output: sum(models, (m) => m.output) };
        return makeDay(key, firstPositive(dayWeight(breakdownRow), dayWeight(row)), parts, total, models, { missingTokens: total <= EPS });
      })
      .filter(Boolean);
  };

  const splitInteger = (total, shares) => {
    const t = Math.max(0, Math.round(n(total)));
    if (!shares.length) return [];
    const raw = shares.map((s) => t * clamp01(s));
    const out = raw.map(Math.floor);
    let rest = t - out.reduce((a, b) => a + b, 0);
    const order = raw.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((a, b) => b.f - a.f || a.i - b.i);
    for (let k = 0; rest > 0; k += 1, rest -= 1) out[order[k % order.length].i] += 1;
    return out;
  };

  // 个人账号每天只有 Token 合计：按「当日额度占比 ÷ 各模型综合费率」反推各模型的 Token
  const tokenShares = (weights, parts) => {
    const total = sum(weights, (w) => w.weight);
    const creditShares = weights.map((w) => w.weight / total);
    if (weights.length === 1) return { shares: [1], fallbacks: [false] };
    const all = parts.input + parts.cached + parts.output;
    if (all <= EPS) return { shares: creditShares, fallbacks: weights.map(() => true) };
    const mix = { input: parts.input / all, cached: parts.cached / all, output: parts.output / all };
    const rates = weights.map((w) => {
      const p = priceFor(w.model, w.speed);
      if (!p) return null;
      const rate = mix.input * p.input + mix.cached * p.cached + mix.output * p.output;
      return rate > EPS ? rate : null;
    });
    const known = rates.map((r, i) => ({ r, i })).filter((x) => x.r !== null);
    if (!known.length) return { shares: creditShares, fallbacks: weights.map(() => true) };
    const knownWeight = sum(known, (x) => weights[x.i].weight);
    const unknownShare = 1 - knownWeight / total;
    const average = known.reduce((acc, x) => acc + (x.r * weights[x.i].weight) / knownWeight, 0);
    const inverse = weights.map((w, i) => w.weight / (rates[i] ?? average));
    const inverseTotal = inverse.reduce((a, b) => a + b, 0);
    return { shares: inverse.map((v) => v / inverseTotal), fallbacks: rates.map((r) => r === null || unknownShare > 0.01) };
  };

  const buildPersonalDays = (totalsList, breakdownList) => {
    const byKey = (list) =>
      new Map(list.map((r) => [String(r?.date || "").slice(0, 10), r]).filter(([key]) => key));
    const totalsMap = byKey(totalsList);
    const breakdownMap = byKey(breakdownList);
    const keys = [...new Set([...totalsMap.keys(), ...breakdownMap.keys()])].filter((key) => Number.isFinite(utcDayStart(key))).sort();

    return keys
      .map((key) => {
        const totalsRow = totalsMap.get(key);
        const breakdownRow = breakdownMap.get(key);
        const totals = totalsRow?.totals || totalsRow || {};
        const parts = tokenParts(totals);
        const total = parts.input + parts.cached + parts.output;
        const absCredits = Math.max(0, n(totals.credits));
        const weight = dayWeight(breakdownRow);
        let weights = asArray(breakdownRow?.models)
          .map((m) => ({ model: itemModel(m), speed: speedName(m.speed), weight: n(m.credits) }))
          .filter((w) => w.weight > EPS);
        const hasBreakdown = weights.length > 0;

        if (total <= EPS) {
          if (weight <= EPS) return null;
          const models = weights.map((w) => ({ ...w, input: 0, cached: 0, output: 0, total: 0, credits: w.weight, estimated: false, fallback: false }));
          return makeDay(key, weight, parts, 0, models, { missingTokens: true, absCredits });
        }

        if (!hasBreakdown) weights = [{ model: "unknown", speed: "standard", weight: 1 }];
        const { shares, fallbacks } = tokenShares(weights, parts);
        const inputs = splitInteger(parts.input, shares);
        const cacheds = splitInteger(parts.cached, shares);
        const outputs = splitInteger(parts.output, shares);
        const estimated = weights.length > 1 || !hasBreakdown;
        const models = weights.map((w, i) => ({
          model: w.model,
          speed: w.speed,
          input: inputs[i],
          cached: cacheds[i],
          output: outputs[i],
          total: inputs[i] + cacheds[i] + outputs[i],
          credits: hasBreakdown ? w.weight : 0,
          estimated,
          fallback: fallbacks[i] || !hasBreakdown,
        }));
        return makeDay(key, weight, parts, total, models, { absCredits });
      })
      .filter(Boolean);
  };

  async function loadDaily(params) {
    const query = params.toString();
    const samples = [];
    const breakdownPath = `/backend-api/wham/usage/daily-token-usage-breakdown?${query}`;
    const teamPath = `/backend-api/wham/usage/daily-workspace-user-token-usage-breakdown?${query}`;
    // 两种账号都要用到这个每日明细，先发出去
    const breakdown = api(breakdownPath);
    breakdown.catch(() => {});
    let team = null;
    try {
      team = await api(teamPath);
      samples.push({ path: teamPath, body: team });
    } catch (error) {
      samples.push({ path: teamPath, error: error.message });
      if (!(error.status === 400 && /no active workspace/i.test(error.detail || error.message))) throw error;
    }
    if (team) {
      const rows = await breakdown.then(
        (body) => {
          samples.push({ path: breakdownPath, body });
          return extractList(body);
        },
        (error) => {
          samples.push({ path: breakdownPath, error: error.message });
          console.warn("[Codex 额度透镜] 读取每日明细失败，跨周期的日子只能按时长拆", error);
          return [];
        },
      );
      return { mode: "team", days: buildTeamDays(extractList(team), rows), samples };
    }
    const totalsParams = new URLSearchParams(params);
    totalsParams.set("workspace_user", "true");
    const totalsPath = `/backend-api/wham/analytics/daily-workspace-usage-counts?${totalsParams}`;
    const [rows, totals] = await Promise.all([breakdown, api(totalsPath)]);
    samples.push({ path: breakdownPath, body: rows }, { path: totalsPath, body: totals });
    return { mode: "personal", days: buildPersonalDays(extractList(totals), extractList(rows)), samples };
  }


  // 官网自己只查 days=7；先试 30 天拿到更多周期，不行再退回 7 天
  async function loadHistory() {
    const samples = [];
    try {
      if (!(await resolveAccountId())) return { payload: null, samples };
    } catch {
      return { payload: null, samples };
    }
    for (const days of [RANGE_DAYS, 7]) {
      const path = `/backend-api/wham/usage/plan_limit_history?days=${days}`;
      try {
        const payload = await api(path);
        samples.push({ path, body: payload });
        return { payload, samples };
      } catch (error) {
        samples.push({ path, error: error.message });
        console.warn(`[Codex 额度透镜] 读取官网限额历史失败（days=${days}）`, error);
      }
    }
    return { payload: null, samples };
  }

  // used_basis_points：10000 = 100%；data_as_of 为结算截止时刻
  const parseHistory = (payload, weekly, range, now) => {
    if (!payload || !Array.isArray(payload.periods)) return null;
    const periods = payload.periods
      .map((p) => {
        const breakdowns = {};
        asArray(p?.breakdowns).forEach((b) => {
          breakdowns[String(b?.dimension || "")] = asArray(b?.rows)
            .map((r) => ({ key: String(r?.key ?? ""), ratio: n(r?.basis_points) / 10000 }))
            .sort((a, b) => b.ratio - a.ratio);
        });
        return {
          minutes: n(p?.window_minutes),
          start: Date.parse(p?.starts_at),
          end: Date.parse(p?.ends_at),
          // 官网有时只返回窗口起止时间，null 表示用量未知，数字 0 才是零用量。
          used: p?.used_basis_points == null ? NaN : n(p.used_basis_points) / 10000,
          complete: Boolean(p?.accounting_complete),
          breakdowns,
        };
      })
      .filter((p) => Number.isFinite(p.start) && Number.isFinite(p.end));

    const boundary = n(payload.boundary_tolerance_seconds) * 1000 || 60000;
    const tolerance = Math.max(600000, boundary);
    const minutes = windowSeconds(weekly) / 60 || 10080;
    const reset = toMs(weekly?.reset_at || weekly?.resetAt);
    const same = periods.filter((p) => p.minutes === minutes);
    // 额度提前重置（比如用了重置卡）后，旧周期还留在历史里、ends_at 也不变，
    // 所以只认 ends_at 对得上 reset_at 的那个，不能按「包含当前时刻」兜底
    const current = Number.isFinite(reset)
      ? same.find((p) => Math.abs(p.end - reset) <= tolerance) || null
      : same.find((p) => p.start <= now && now < p.end) || null;

    // 提前结束的窗口有两种样子：结算到重置时刻之后，ends_at 会改成实际结束的时刻（整秒），比窗口长度短；
    // 还没结算到那时，ends_at 仍是原定时间，只能看到在它结束之前已经有同样长度的新窗口开始了
    // （新周期可能还没进历史，所以也拿 wham 的周期比）
    periods.forEach((p) => {
      const starts = periods.filter((q) => q !== p && q.minutes === p.minutes).map((q) => q.start);
      if (p.minutes === minutes && range.known) starts.push(range.start);
      const next = Math.min(...starts.filter((s) => s > p.start + tolerance && s < p.end - tolerance));
      const short = p.minutes > 0 && p.end - p.start < p.minutes * 60000 - tolerance;
      p.cutAt = Number.isFinite(next) ? next : short ? p.end : NaN;
    });

    return { asOf: Date.parse(payload.data_as_of), coverageStart: Date.parse(payload.coverage_start), periods, current, tolerance, boundary };
  };

  const periodEnd = (p) => (Number.isFinite(p.cutAt) ? p.cutAt : p.end);

  // 有窗口明确缺失用量时，不能把其余窗口当作整周合计，也不能用它们反推换算比例。
  const activeShortsIn = (history, shortMinutes, start, end) => {
    const boundary = history.boundary || 60000;
    if (Number.isFinite(history.coverageStart) && start < history.coverageStart - boundary) return [];
    const from = start - boundary;
    const until = Number.isFinite(history.asOf) ? Math.min(end, history.asOf) : end;
    const windows = history.periods.filter((p) => p.minutes === shortMinutes && p.start >= from && p.start < until && periodEnd(p) > start);
    return windows.some((p) => !Number.isFinite(p.used)) ? [] : windows.filter((p) => p.used > EPS);
  };

  // 没有跨周的 5 小时窗口时，周额度等于各个窗口的用量之和乘一个固定比例，按模型拆也一样
  // （Plus、Team 实测都是 1/6.4，也就是用满一个 5 小时窗口 = 周额度的 15.625%）。
  // 每个周期各算一个，取中位数，以防哪个周期的窗口不全；窗口按开始时刻归属，边界误差用官方的 60 秒
  const shortToWeekly = (history, minutes, shortMinutes) => {
    const periods = history?.periods || [];
    const ratios = periods
      .filter((w) => w.minutes === minutes && w.used >= 0.05)
      .map((w) => {
        const end = Number.isFinite(w.cutAt) ? w.cutAt : w.end;
        const used = sum(activeShortsIn(history, shortMinutes, w.start, end), (p) => p.used);
        return used > EPS ? w.used / used : NaN;
      })
      // 比 1 大说明这个周期的窗口缺了
      .filter((r) => Number.isFinite(r) && r < 1)
      .sort((a, b) => a - b);
    return ratios.length ? ratios[Math.floor(ratios.length / 2)] : NaN;
  };


  const clampTo = (v, lo, hi) => Math.min(hi, Math.max(lo, n(v)));
  const dayOf = (ms) => utcDayStart(utcDateKey(ms));

  const aggregateShort = (windows, shortRatio) => {
    const dims = new Map();
    windows.forEach((p) => {
      Object.entries(p.breakdowns || {}).forEach(([dim, rows]) => {
        const map = dims.get(dim) || new Map();
        rows.forEach((r) => {
          const k = dim === "model" ? modelName(r.key) : r.key;
          map.set(k, (map.get(k) || 0) + r.ratio * shortRatio);
        });
        dims.set(dim, map);
      });
    });
    const breakdowns = {};
    dims.forEach((map, dim) => {
      breakdowns[dim] = [...map.entries()]
        .map(([key, ratio]) => ({ key, ratio }))
        .sort((a, b) => b.ratio - a.ratio);
    });
    return {
      used: sum(windows, (p) => p.used) * shortRatio,
      complete: windows.every((p) => p.complete),
      breakdowns,
    };
  };

  // 周期列表：当前周期来自 wham，过去的来自官网历史里的每周窗口；被提前重置截断的，按重置时刻结束
  const buildCycles = (history, weekly, range, now, shortMinutes = 300, shortRatio = NaN) => {
    const minutes = windowSeconds(weekly) / 60 || 10080;
    const weekMs = minutes * 60000;
    const asOf = history?.asOf;
    const boundary = history?.boundary || 60000;
    const tolerance = history?.tolerance || 600000;
    const current = history?.current || null;
    const canDerive = Number.isFinite(asOf) && Number.isFinite(shortRatio) && shortRatio > 0;
    // 周记录只有起止时间时，沿用它的重置边界，只从 5 小时窗口补用量与明细。
    const settlement = (period, start, end, known = true) => {
      const missing = !Number.isFinite(period?.used);
      let derived = null;
      if (missing && canDerive && known && start < asOf) {
        const windows = activeShortsIn(history, shortMinutes, start, end);
        if (windows.length) derived = aggregateShort(windows, shortRatio);
      }
      const source = derived || period;
      const beforeStart = Number.isFinite(asOf) && start >= asOf;
      return {
        settled: source?.used ?? (beforeStart ? 0 : NaN),
        incomplete: period?.complete === false || derived?.complete === false,
        breakdowns: source?.breakdowns || {},
        derived: Boolean(derived),
        missingWeeklyUsage: Boolean(period) && missing,
      };
    };
    const cur = settlement(current, range.start, range.end, range.known);
    // wham 的 used_percent 是整数，可能比已结算还少零点几；差得更多说明周期对错了，照原样显示
    const percent = firstPositive(weekly?.used_percent, weekly?.usedPercent) || usedRatio(weekly) * 100;
    const behind = cur.settled * 100 - percent;
    const rounded = behind > 0 && behind < 1;
    const cycles = [
      {
        current: true,
        start: range.start,
        end: range.end,
        until: Math.min(range.end, now),
        known: range.known,
        ...cur,
        cut: false,
        live: rounded ? cur.settled : usedRatio(weekly),
        livePercent: rounded ? cur.settled * 100 : percent,
      },
    ];
    (history?.periods || [])
      .filter((p) => p.minutes === minutes && p !== current && p.start < range.start - tolerance)
      .forEach((p) => {
        const end = Number.isFinite(p.cutAt) ? p.cutAt : p.end;
        const past = settlement(p, p.start, end);
        cycles.push({
          current: false,
          start: p.start,
          end,
          until: Math.min(end, now),
          known: true,
          ...past,
          cut: Number.isFinite(p.cutAt),
          live: past.settled,
        });
      });
    // 官网历史偶尔会漏掉整个每周窗口（Team 11/2 缺过 10/15–10/20，Plus 12/17 缺了 12/12 与 12/16），
    // 但 5 小时窗口都在；已知周期之间若有未被覆盖的 5 小时窗口，按固定比例补出缺失周期
    if (canDerive) {
      const shorts = history.periods
        .filter((p) => p.minutes === shortMinutes && p.start < asOf && (p.used > EPS || !Number.isFinite(p.used)))
        .sort((a, b) => a.start - b.start);
      const known = cycles.filter((c) => c.known).sort((a, b) => a.start - b.start);
      for (let i = 0; i + 1 < known.length; i += 1) {
        const prev = known[i];
        const next = known[i + 1];
        if (prev.end >= next.start - boundary) continue;
        const orphans = shorts.filter((p) => p.start >= prev.end && p.start < next.start - boundary);
        if (!orphans.length) continue;
        const groups = [];
        orphans.forEach((p) => {
          const g = groups[groups.length - 1];
          const tail = g?.[g.length - 1];
          if (!g || Number.isFinite(tail.cutAt) || p.start >= g[0].start + weekMs - boundary) {
            groups.push([p]);
          } else {
            g.push(p);
          }
        });
        const nextFirst = shorts.find((p) => p.start >= next.start - boundary && p.start < next.end);
        const nextBound = nextFirst ? Math.min(next.start, nextFirst.start) : next.start;
        groups.forEach((g, k) => {
          if (g.some((p) => !Number.isFinite(p.used))) return;
          const start = g[0].start;
          const last = g[g.length - 1];
          const naturalEnd = start + weekMs;
          const bound = k + 1 < groups.length ? groups[k + 1][0].start : nextBound;
          const end = Number.isFinite(last.cutAt)
            ? last.cutAt
            : naturalEnd <= bound + tolerance
              ? naturalEnd
              : bound;
          const cut = Number.isFinite(last.cutAt)
            ? end < naturalEnd - tolerance
            : naturalEnd > bound + tolerance;
          const agg = aggregateShort(g, shortRatio);
          cycles.push({
            current: false,
            start,
            end,
            until: Math.min(end, now),
            known: true,
            settled: agg.used,
            incomplete: !agg.complete,
            breakdowns: agg.breakdowns,
            cut,
            derived: true,
            live: agg.used,
          });
        });
      }
    }
    return cycles.sort((a, b) => b.start - a.start);
  };

  // 5 小时窗口从第一次使用才开始计时，用量只会落在这些窗口里；重置会让它和每周窗口在同一时刻结束。
  // 官网给了每个窗口用了多少、各模型各多少，按窗口落在一段时间里的时长比例摊进去，就能估出这段时间的用量。
  // 窗口的用量只结算到 data_as_of，所以窗口按那一刻截止
  const usageIn = (history, lo, hi, keep = () => true) => {
    const out = { all: 0, models: new Map(), duration: 0, missing: false };
    const asOf = Number.isFinite(history?.asOf) ? history.asOf : Infinity;
    (history?.periods || [])
      .filter((p) => p.minutes > 0 && p.minutes < 1440 && keep(p))
      .forEach((p) => {
        const end = Math.min(Number.isFinite(p.cutAt) ? p.cutAt : p.end, asOf);
        const overlap = Math.min(end, hi) - Math.max(p.start, lo);
        if (end <= p.start || overlap <= 0) return;
        if (p.used > EPS || !Number.isFinite(p.used)) out.duration += overlap;
        if (!Number.isFinite(p.used)) {
          out.missing = true;
          return;
        }
        const f = overlap / (end - p.start);
        out.all += p.used * f;
        asArray(p.breakdowns?.model).forEach((r) => {
          const k = modelName(r.key);
          out.models.set(k, (out.models.get(k) || 0) + r.ratio * f);
        });
      });
    return out;
  };

  // 一天里几个周期各占多少。已结算的日子按 5 小时窗口的用量分，能细到每个模型（by: "5h"）；
  // 没结算或没有窗口记录就按时长分（by: "time"）。
  // 不属于任何已知周期的用量记作 lost：第一个已知周期开始之前的（更早的周期），
  // 和最后一个周期结束之后才开始的窗口（历史里缺了的周期，Team 账号实测缺过 10/15–10/20 一整周）
  const dayShares = (owners, ts, history, now, settled) => {
    const hi = Math.min(ts + DAY_MS, now);
    const spans = owners.map((c) => [Math.max(c.start, ts), Math.min(c.until, hi)]);
    if (settled) {
      // 周期自然结束后，5 小时窗口还会继续走，但下个周期开始之前不会有用量，所以这段空档算前一个周期的。
      // 在周期结束那一刻或之后才开始的窗口不可能有它的用量（Team 实测有窗口正好从重置那一刻开始）
      const lead = spans[0][0];
      const end = owners[owners.length - 1].until;
      const boundary = history?.boundary || 60000;
      const isOwnPrefix = (p) => lead > ts && p.start >= lead - boundary && p.start < lead && periodEnd(p) > lead;
      const parts = spans.map(([s], k) =>
        usageIn(history, s, k + 1 < spans.length ? spans[k + 1][0] : hi, (p) => p.start < owners[k].until),
      );
      const head = usageIn(history, ts, lead, (p) => !isOwnPrefix(p));
      const tail = usageIn(history, end, hi, (p) => p.start >= end);
      // 有空值时退回按窗口时长拆，仍要扣掉不属于任何已知周期的部分。
      if (head.missing || tail.missing || parts.some((u) => u.missing)) {
        const outside = head.duration + tail.duration;
        const duration = sum(parts, (u) => u.duration) + outside;
        return { by: "time", shares: parts.map((u) => u.duration / duration), lost: outside / duration, model: () => null };
      }
      const lost = (m) => (m ? (head.models.get(m) || 0) + (tail.models.get(m) || 0) : head.all + tail.all);
      const total = sum(parts, (u) => u.all) + lost();
      if (total > EPS) {
        const model = (m) => {
          const v = parts.map((u) => u.models.get(m) || 0);
          const t = sum(v, (x) => x) + lost(m);
          return t > EPS ? { shares: v.map((x) => x / t), lost: lost(m) / t } : null;
        };
        return { by: "5h", shares: parts.map((u) => u.all / total), lost: lost() / total, model };
      }
    }
    const plain = spans.map(([s, e]) => Math.max(0, e - s));
    const all = sum(plain, (v) => v);
    return { by: "time", shares: plain.map((v) => (all > 0 ? v / all : 1 / owners.length)), lost: 0, model: () => null };
  };

  // 拆分和换算都用每日明细里的相对 credits：同一次查询里它和绝对 credits 成正比，
  // 而且 Team 账号的 counts 接口 credits 全是 0，只有相对值可用
  const unitsOf = (d) => sum(d.models, (m) => m.credits);

  // 绝对 credits ÷ 相对值，用来把结果换回 credits；个人账号才有
  const creditScale = (days) => {
    const both = days.filter((d) => d.absCredits > EPS && unitsOf(d) > EPS);
    return both.length ? sum(both, (d) => d.absCredits) / sum(both, unitsOf) : NaN;
  };

  // 每 100% 周额度合多少（相对值）：最近几个周期里已结算整天的用量 ÷ 这些周期已结算用量之和。
  // 官网会调整计量（2026-11-25 前后更正 GPT-6.2，Plus 从约 1800 credits 降到约 1090），所以不能拿 30 天平均；
  // 比例每天又会差 20% 左右，所以从最近的周期往前取，已结算加起来够 QUOTA_SAMPLE 才停。
  // 只算属于这些周期的那部分：最早那天里更早周期的、历史里缺了的周期的用量都按 dayShares 扣掉
  const estimateQuota = (cycles, days, history, firstTs, now) => {
    const asOf = history?.asOf;
    if (!Number.isFinite(asOf)) return NaN;
    const covered = cycles.filter((c) => c.start >= firstTs && Number.isFinite(c.settled)).sort((x, y) => y.start - x.start);
    if (!covered.length) return NaN;
    let used = 0;
    const set = covered.filter((c) => {
      if (used >= QUOTA_SAMPLE) return false;
      used += c.settled;
      return true;
    });
    const from = dayOf(Math.min(...set.map((c) => c.start)));
    const settledDays = days.filter((d) => d.ts >= from && d.ts + DAY_MS <= asOf);
    if (settledDays.some((d) => d.total > EPS && !(unitsOf(d) > EPS))) return NaN;
    let units = 0;
    settledDays.forEach((d) => {
      const owners = cycles.filter((c) => c.start < d.ts + DAY_MS && c.until > d.ts).sort((x, y) => x.start - y.start);
      if (!owners.length) return;
      const { shares, lost } = dayShares(owners, d.ts, history, now, true);
      const outside = lost + sum(owners, (c) => (set.includes(c) ? 0 : shares[owners.indexOf(c)]));
      units += unitsOf(d) * Math.max(0, 1 - outside);
    });
    return used > 0.005 && units > EPS ? units / used : NaN;
  };

  // 把一天按比例拆成几份；最后一份拿余数，各份加起来正好等于原来那天
  const splitDay = (d, fractions, method) => {
    const left = d.models.map((m) => ({ input: m.input, cached: m.cached, output: m.output, credits: m.credits }));
    const relTotal = sum(d.models, (m) => m.credits);
    return fractions.map((fracOf, k) => {
      const last = k === fractions.length - 1;
      const models = d.models.map((m, j) => {
        const f = clamp01(fracOf(m.model));
        const take = (key) => (last ? left[j][key] : Math.min(left[j][key], Math.round(m[key] * f)));
        const piece = { ...m, input: take("input"), cached: take("cached"), output: take("output") };
        piece.credits = last ? left[j].credits : Math.min(left[j].credits, m.credits * f);
        ["input", "cached", "output", "credits"].forEach((key) => {
          left[j][key] -= piece[key];
        });
        piece.total = piece.input + piece.cached + piece.output;
        return piece;
      });
      const credits = sum(models, (m) => m.credits);
      const share = relTotal > EPS ? credits / relTotal : clamp01(fracOf(""));
      const parts = { input: sum(models, (m) => m.input), cached: sum(models, (m) => m.cached), output: sum(models, (m) => m.output) };
      return makeDay(d.key, relTotal > EPS ? credits : d.weight * share, parts, sum(models, (m) => m.total), models, {
        missingTokens: d.missingTokens,
        absCredits: d.absCredits * share,
        shared: true,
        splitBy: method,
      });
    });
  };

  // 每日数据按 UTC 日分桶，一天可能跨两个周期（提前重置当天，或上个周期结束、本周期开始在同一天）。拆法：
  // 已结算的日子按 5 小时窗口的官方用量拆，细到每个模型；
  // 还没结算、后一个是当前周期，就让它拿「实时用量 × 换算比例 − 它之后几天」，所以从最近的一天往回分；
  // 都不行就按时长。credits 和额度的比例每天都在变（Plus 实测 11/1 比前几天低 17%），能不用换算比例就不用
  const assignDays = (cycles, days, history, quota, now) => {
    const asOf = history?.asOf;
    const order = [...cycles].sort((a, b) => a.start - b.start);
    order.forEach((c) => {
      c.days = [];
      c.later = 0;
    });
    days
      .filter((d) => Number.isFinite(d.ts))
      .sort((a, b) => b.ts - a.ts)
      .forEach((d) => {
        const owners = order.filter((c) => c.start < d.ts + DAY_MS && c.until > d.ts);
        if (!owners.length) return;
        const settled = Number.isFinite(asOf) && d.ts + DAY_MS <= asOf;
        const shares = dayShares(owners, d.ts, history, now, settled);
        const keep = (piece, k) => {
          if (piece.shared && !(unitsOf(piece) > EPS) && !(piece.total > 0)) return;
          owners[k].days.push(piece);
          owners[k].later += unitsOf(piece);
        };
        if (owners.length === 1 && shares.lost < 0.005) {
          keep(d, 0);
          return;
        }
        const sole = shares.by === "5h" && shares.lost < 0.005
          ? shares.shares.findIndex((s) => s > 1 - 1e-6)
          : -1;
        if (sole >= 0 && d.models.every((m) => (shares.model(m.model)?.shares[sole] ?? 1) > 1 - 1e-6)) {
          keep(d, sole);
          return;
        }
        const b = owners[owners.length - 1];
        const total = unitsOf(d);
        let method = shares.by;
        let fractions;
        if (!settled && owners.length === 2 && b.current && Number.isFinite(quota) && total > EPS) {
          const s = clampTo(b.live * quota - b.later, 0, total) / total;
          method = "credits";
          fractions = [() => 1 - s, () => s];
        } else {
          const of = (model) => shares.model(model) || shares;
          fractions = owners.map((c, k) => (model) => of(model).shares[k]);
          // 多出来的那份属于历史里没有的更早周期，拆出来丢掉
          if (shares.lost > 0) fractions.push((model) => of(model).lost);
        }
        splitDay(d, fractions, method).forEach((piece, k) => {
          if (k < owners.length) keep(piece, k);
        });
      });
    order.forEach((c) => c.days.sort((x, y) => x.ts - y.ts));
  };

  const aggregateModels = (days) => {
    const map = new Map();
    days.forEach((d) =>
      d.models.forEach((m) => {
        if (m.total <= EPS && m.credits <= EPS) return;
        const key = `${m.model}|${m.speed}`;
        const row =
          map.get(key) ||
          { model: m.model, speed: m.speed, input: 0, cached: 0, output: 0, total: 0, credits: 0, usd: 0, unknownPricing: false, estimated: false, fallback: false };
        row.input += m.input;
        row.cached += m.cached;
        row.output += m.output;
        row.total += m.total;
        row.credits += m.credits;
        row.estimated ||= m.estimated;
        row.fallback ||= m.fallback;
        if (m.total > EPS) {
          if (m.usd === null) row.unknownPricing = true;
          else row.usd += m.usd;
        }
        map.set(key, row);
      }),
    );
    return [...map.values()];
  };

  // 每个 5 小时窗口最多用掉周额度的 ratio，窗口又要等第一次使用才开始计时，所以剩下的周额度最快也要再等几个窗口。
  // 返回最早用完的时刻，以及到 until 为止最多能用到多少
  const shortCeiling = (live, sw, ratio, now, until) => {
    if (!sw || !(ratio > 0) || !(sw.minutes > 0)) return null;
    const len = sw.minutes * 60000;
    const active = !sw.idle && Number.isFinite(sw.reset) && sw.reset > now;
    const room = active ? Math.max(0, 1 - sw.used) * ratio : 0;
    const next = active ? sw.reset : now;
    const need = 1 - live;
    const earliest = need <= room + EPS ? now : next + (Math.ceil((need - room) / ratio - EPS) - 1) * len;
    const reach = live + room + Math.max(0, Math.ceil((until - next) / len)) * ratio;
    return { earliest, reach };
  };

  const buildView = (data, index) => {
    const { mode, usage, short, history, now, cycles, quota, minutes, shortRatio } = data;
    const c = cycles[index];
    const asOf = history?.asOf;
    const days = [...c.days].sort((a, b) => a.ts - b.ts);
    const range = { start: c.start, end: c.end, known: c.known };
    const settled = c.settled;
    const hasSettled = Number.isFinite(settled);
    // 过去的周期没有实时值；结束时间晚于结算截止的，用每日明细里还没结算的 credits 估出剩下那段。
    // 如果结算停更太久、中间漏掉了重置周期，划进来的明细会远超单周期上限，这时放弃估算并按「至少」显示
    const unsettledUnits = !c.current && Number.isFinite(asOf) ? sum(days.filter((d) => d.ts + DAY_MS > asOf), unitsOf) : 0;
    const rawEstimated = !c.current && hasSettled && quota > EPS ? unsettledUnits / quota : 0;
    const estOverflow = rawEstimated > EPS && Math.max(0, n(settled)) + rawEstimated > 1.25;
    const estimated = estOverflow ? 0 : rawEstimated;
    // 结算截止之后、周期结束之前，有哪天连每日明细都没有（当天的明细常常还没出来），那天的用量就估不出来，实际可能更高
    const dailyDays = new Set(asArray(data.days).map((d) => d.ts));
    let atLeast = estOverflow || (unsettledUnits > EPS && !(quota > EPS));
    if (!c.current && hasSettled && Number.isFinite(asOf)) {
      for (let ts = dayOf(Math.max(asOf, c.start)); ts + 60000 < c.until; ts += DAY_MS) atLeast ||= !dailyDays.has(ts);
    }
    const live = c.current ? c.live : Math.max(0, settled) + estimated;
    const livePercent = c.current ? c.livePercent : live * 100;
    const pending = c.current ? (hasSettled ? Math.max(0, live - settled) : 0) : estimated;
    const canSplitAmounts = Number.isFinite(asOf);
    const settledDays = days.filter((d) => !Number.isFinite(asOf) || d.ts < asOf);
    const unsettledDays = days.filter((d) => Number.isFinite(asOf) && d.ts >= asOf);
    const amountParts = canSplitAmounts
      ? [settledDays, unsettledDays].map((part) => ({
          usd: sum(part, (d) => d.usd), total: sum(part, (d) => d.total),
          unknownPricing: part.some((d) => d.unknownPricing),
        }))
      : null;

    const models = aggregateModels(days);
    const totalCredits = sum(models, (m) => m.credits);
    models.forEach((m) => {
      m.share = totalCredits > EPS ? m.credits / totalCredits : 0;
      m.quota = NaN;
      m.approx = Number.isFinite(live);
    });

    const officialModels = asArray(c.breakdowns?.model);
    if (officialModels.length) {
      const officialMap = new Map(officialModels.map((r) => [modelName(r.key), r.ratio]));
      const creditsByModel = new Map();
      const countByModel = new Map();
      models.forEach((m) => {
        creditsByModel.set(m.model, (creditsByModel.get(m.model) || 0) + m.credits);
        countByModel.set(m.model, (countByModel.get(m.model) || 0) + 1);
      });
      models.forEach((m) => {
        // 官网这个周期里没有它：用量还没结算。不分摊额度，合计才等于已结算
        if (!officialMap.has(m.model)) {
          m.quota = 0;
          m.unsettled = true;
          m.approx = false;
          return;
        }
        const credits = creditsByModel.get(m.model) || 0;
        m.quota = officialMap.get(m.model) * (credits > EPS ? m.credits / credits : 1 / countByModel.get(m.model));
        m.approx = false;
      });
      officialMap.forEach((ratio, name) => {
        // 官网会列出用量为 0 的模型
        if (countByModel.has(name) || !(ratio > 0)) return;
        models.push({
          model: name, speed: "standard", input: 0, cached: 0, output: 0, total: 0, credits: 0, usd: 0,
          unknownPricing: false, estimated: false, fallback: false, share: 0, quota: ratio, approx: false,
        });
      });
    }
    // 新周期还没结算过时已结算是 0，先按实时比例近似
    const quotaApprox = !officialModels.length && Number.isFinite(live);
    const base = hasSettled && settled > EPS ? settled : live;
    models.forEach((m) => {
      if (!Number.isFinite(m.quota)) m.quota = m.share * base;
    });
    models.sort((a, b) => b.quota - a.quota || b.total - a.total);

    const quotaByName = new Map();
    models.forEach((m) => quotaByName.set(m.model, (quotaByName.get(m.model) || 0) + m.quota));
    const colorOf = new Map([...quotaByName.entries()].sort((a, b) => b[1] - a[1]).map(([name], i) => [name, COLORS[i % COLORS.length]]));
    models.forEach((m) => {
      m.color = colorOf.get(m.model);
    });

    if (canSplitAmounts) {
      const parts = [settledDays, unsettledDays].map((part) => new Map(
        aggregateModels(part).map((m) => [`${m.model}|${m.speed}`, m]),
      ));
      models.forEach((m) => {
        m.amountParts = parts.map((part) => part.get(`${m.model}|${m.speed}`) || {
          model: m.model, speed: m.speed, input: 0, cached: 0, output: 0, total: 0, credits: 0, usd: 0,
          unknownPricing: false, estimated: false, fallback: false,
        });
      });
    }
    const settledWeight = sum(settledDays, (d) => d.weight);
    const covered = settledDays.filter((d) => !d.missingTokens);
    const coveredShare = settledWeight > EPS ? sum(covered, (d) => d.weight) / settledWeight : 1;
    const coveredUsd = sum(covered, (d) => d.usd);
    const projectionBase = hasSettled ? settled * coveredShare : live;
    const projectedUsd = !c.partial && projectionBase > EPS && coveredUsd > 0 ? coveredUsd / projectionBase : NaN;

    // 窗口要等第一次使用才开始计时，没开始时 reset_after_seconds 等于整个窗口长度
    const shortWindow =
      c.current && short
        ? {
            used: usedRatio(short),
            percent: firstPositive(short.used_percent) || usedRatio(short) * 100,
            reset: toMs(short.reset_at),
            minutes: windowSeconds(short) / 60,
            idle: usedRatio(short) <= 0 && Math.abs(n(short.reset_after_seconds) - windowSeconds(short)) < 60,
          }
        : null;

    let elapsed = NaN;
    let exhaustAt = NaN;
    let endRatio = NaN;
    let exhaustCapped = false;
    if (c.current) {
      const span = range.end - range.start;
      elapsed = range.known && span > 0 ? clamp01((now - range.start) / span) : NaN;
      if (Number.isFinite(elapsed) && elapsed > 0.02 && live > 0.01) {
        const at = range.start + (now - range.start) / live;
        // 按平均速度外推可能比 5 小时窗口允许的还快（比如刚开始就把一个窗口用满了），取两者中晚的那个
        const ceiling = shortCeiling(live, shortWindow, shortRatio, now, range.end);
        exhaustCapped = Boolean(ceiling) && ceiling.earliest > at;
        const when = exhaustCapped ? ceiling.earliest : at;
        if (when < range.end) exhaustAt = when;
        endRatio = Math.min(live / elapsed, ceiling ? ceiling.reach : Infinity);
      }
    }

    const extraLimits = !c.current
      ? []
      : asArray(usage?.additional_rate_limits).flatMap((entry) =>
          [entry?.rate_limit?.primary_window, entry?.rate_limit?.secondary_window].filter(isWindow).map((w) => ({
            name: entry?.limit_name || entry?.metered_feature || "其他限额",
            minutes: windowSeconds(w) / 60,
            used: usedRatio(w),
            reset: toMs(w.reset_at),
          })),
        );

    const boundary = history?.boundary || 60000;
    const nextStart = cycles[index - 1]?.start ?? Infinity;
    const periods = (history?.periods || []).filter(
      (p) =>
        p.minutes !== minutes &&
        p.start >= c.start - boundary &&
        p.start < c.until &&
        periodEnd(p) > c.start &&
        (p.start < nextStart - boundary || periodEnd(p) <= nextStart),
    );
    // 周期自然结束时 5 小时窗口可能仍在计时，跨到下一期的部分没有独立用量。
    const shortMinutes = windowSeconds(short) / 60 || 300;
    const crossesWeek = c.derived && history.periods.some((p) => {
      if (p.minutes !== shortMinutes || !(p.used > EPS)) return false;
      const end = Math.min(Number.isFinite(p.cutAt) ? p.cutAt : p.end, asOf);
      return (p.start < c.start - boundary && end > c.start + boundary)
        || (p.start < c.end && end > nextStart + boundary);
    });
    const unknownModels = [...new Set(models.filter((m) => m.unknownPricing).map((m) => m.model))];

    return {
      mode, range, now, live, livePercent, settled, hasSettled, pending, asOf,
      current: c.current, cut: c.cut, derived: Boolean(c.derived), missingWeeklyUsage: c.missingWeeklyUsage, crossesWeek,
      partial: c.partial, incomplete: c.incomplete, estimated: estimated > 0.0005, estOverflow, atLeast,
      nav: { index, count: cycles.length },
      models, colorOf, days, quotaApprox,
      quotaTotal: quotaApprox ? base : settled,
      tokens: sum(days, (d) => d.total),
      usd: sum(days, (d) => d.usd),
      projectedUsd, projectionBase, amountParts,
      elapsed, exhaustAt, endRatio, exhaustCapped: exhaustCapped && Number.isFinite(exhaustAt), shortRatio,
      blocked: Boolean(shortWindow) && shortWindow.used >= 1 && Number.isFinite(shortWindow.reset) && shortWindow.reset > now,
      shortWindow, extraLimits, periods,
      sources: asArray(c.breakdowns?.thread_source).filter((r) => r.ratio > 0.00005),
      missingDays: days.filter((d) => d.missingTokens).length,
      timeSplitDays: days.filter((d) => d.splitBy === "time"),
      unknownModels,
    };
  };

  async function load(force) {
    const now = Date.now();
    if (!accessToken) accessToken = await refreshToken();
    if (!accessToken) throw new Error("没有拿到登录凭证，请确认已登录 ChatGPT 后刷新页面");
    if (force === true) accountId = null;
    // 和官网一样一次查 30 天，切换周期时不用再请求
    const firstTs = dayOf(now - (RANGE_DAYS - 1) * DAY_MS);
    const params = new URLSearchParams({ start_date: utcDateKey(firstTs), end_date: utcDateKey(now), group_by: "day" });
    const [usage, daily, historyResult] = await Promise.all([
      api("/backend-api/wham/usage"),
      loadDaily(params),
      loadHistory(),
    ]);
    const historyPayload = historyResult.payload;
    const rawSamples = [{ path: "/backend-api/wham/usage", body: usage }, ...historyResult.samples, ...daily.samples];
    const { weekly, short } = pickWindows(usage);
    const range = cycleRange(weekly, now);
    const history = parseHistory(historyPayload, weekly, range, now);
    const minutes = windowSeconds(weekly) / 60 || 10080;
    const shortMinutes = windowSeconds(short) / 60 || 300;
    const shortRatio = shortToWeekly(history, minutes, shortMinutes);
    const cycles = buildCycles(history, weekly, range, now, shortMinutes, shortRatio);
    const quota = estimateQuota(cycles, daily.days, history, firstTs, now);
    assignDays(cycles, daily.days, history, quota, now);
    cycles.forEach((c) => {
      c.partial = c.start < firstTs;
    });
    return { mode: daily.mode, usage, weekly, short, history, now, cycles, quota, shortRatio, days: daily.days, minutes, rawSamples };
  }


  const readFolds = () => {
    try {
      return JSON.parse(localStorage.getItem(FOLD_KEY) || "{}") || {};
    } catch {
      return {};
    }
  };
  const writeFold = (id, open) => {
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify({ ...readFolds(), [id]: open }));
    } catch {
      return;
    }
  };

  const mini = (ratio, color) =>
    `<span class="ql-mini"><i style="width:${(clamp01(ratio) * 100).toFixed(2)}%${color ? `;background:${color}` : ""}"></i></span>`;

  const cycleLabel = (v) =>
    `${v.current ? "本周期 " : ""}${esc(fmtTime(v.range.start))} – ${esc(fmtTime(v.range.end))}${v.cut ? `<span class="ql-tag">提前重置</span>` : ""}`;

  const renderNav = (v) => {
    const { index, count } = v.nav;
    if (count < 2) return `<span class="ql-nav-label" aria-live="polite" aria-atomic="true">${cycleLabel(v)}</span>`;
    return `<span class="ql-nav" role="group" aria-label="周期导航">
        <button type="button" class="ql-nav-btn" data-act="older" aria-label="上一个周期" title="上一个周期 (←)"${index >= count - 1 ? " disabled" : ""}>${ICON.prev}</button>
        <span class="ql-nav-label" aria-live="polite" aria-atomic="true">${cycleLabel(v)}</span>
        <button type="button" class="ql-nav-btn" data-act="newer" aria-label="下一个周期" title="下一个周期 (→)"${index <= 0 ? " disabled" : ""}>${ICON.next}</button>
      </span>`;
  };

  const renderHeader = (view) => `
    <header class="ql-head">
      <h2 id="cql-title">Codex 额度</h2>
      <p>${
        view
          ? `<span class="ql-mode">${view.mode === "team" ? "Team" : "个人"}</span>${renderNav(view)}`
          : "<span>正在读取</span>"
      }</p>
      <div class="ql-actions">
        <button type="button" class="ql-btn ql-icon" data-act="refresh" aria-label="刷新" title="刷新 (R)">${ICON.refresh}</button>
        <button type="button" class="ql-btn ql-icon" data-act="close" aria-label="关闭" title="关闭 (Esc)">${ICON.close}</button>
      </div>
    </header>`;

  const paceSentence = (v) => {
    if (!v.current) {
      const ended = v.cut ? `用了 ${esc(fmtDuration(v.range.end - v.range.start))}，${esc(fmtTime(v.range.end))} 提前重置。` : `${esc(fmtTime(v.range.end))} 结束。`;
      const lag = !(Number.isFinite(v.asOf) && v.asOf < v.range.end)
        ? ""
        : v.estimated
          ? `结算截至 ${esc(fmtTime(v.asOf))}，之后 ${fmtPct(v.pending)} 按每日明细估算${v.atLeast ? "（缺明细日未计入）" : ""}。`
          : v.estOverflow
            ? `结算截至 ${esc(fmtTime(v.asOf))}，后续明细超出单周期上限，暂不估算。`
            : `结算截至 ${esc(fmtTime(v.asOf))}，之后用量未计入。`;
      return ended + lag;
    }
    if (v.live >= 1) return `本周额度已用完，${esc(fmtTime(v.range.end))} 重置。`;
    const short = v.shortWindow ? esc(fmtWindow(v.shortWindow.minutes)) : "";
    // 5 小时额度用完时，这时最要紧的是几点能接着用；后面那句说的就是周额度了
    const blocked = v.blocked ? `${short}额度已用完，${esc(fmtClock(v.shortWindow.reset))} 恢复。` : "";
    if (Number.isFinite(v.exhaustAt)) {
      const early = `比重置早 ${esc(fmtDuration(v.range.end - v.exhaustAt))}`;
      if (v.exhaustCapped) {
        return `${blocked}${blocked ? "之后" : `受 ${short}额度限制，`}就算每个窗口都用满，周额度最早也要 ${esc(fmtTime(v.exhaustAt))} 才会用完，${early}。`;
      }
      return `${blocked}照现在的速度，${blocked ? "周额度" : "额度"}会在 ${esc(fmtTime(v.exhaustAt))} 左右用完，${early}。`;
    }
    if (Number.isFinite(v.endRatio)) {
      return `${blocked}照现在的速度，到 ${esc(fmtTime(v.range.end))} 重置时${blocked ? "周额度" : ""}大约用掉 ${fmtPct(Math.min(v.endRatio, 1))}。`;
    }
    return v.range.known ? `${blocked}${blocked ? "周额度 " : ""}${esc(fmtTime(v.range.end))} 重置。` : blocked;
  };

  const renderHero = (v) => {
    if (!v.current && !v.hasSettled) {
      return `<section class="ql-hero">
        <div class="ql-top">
          <div class="ql-num">—</div>
          <div class="ql-top-text">
            <p class="ql-lead">这个周期的用量未知</p>
            <p class="ql-pace">${paceSentence(v)}</p>
          </div>
        </div>
      </section>`;
    }
    // 超 100% 时按比例铺满额度条，避免末尾未结算段被裁掉
    const barScale = v.live > 1 ? v.live : 1;
    let segments = "";
    if (v.hasSettled) {
      const groups = [...v.colorOf.keys()]
        .map((name) => ({ name, color: v.colorOf.get(name), quota: sum(v.models.filter((m) => m.model === name), (m) => m.quota) }))
        .filter((g) => g.quota > EPS && v.settled > EPS);
      const major = groups.filter((g) => g.quota >= 0.004);
      const minor = sum(groups.filter((g) => g.quota < 0.004), (g) => g.quota);
      const scale = sum(groups, (g) => g.quota) > EPS ? v.settled / sum(groups, (g) => g.quota) : 1;
      segments = major
        .map((g) => `<span class="ql-seg" title="${esc(g.name)} ${fmtPct(g.quota)}" style="width:${(g.quota * scale / barScale * 100).toFixed(3)}%;background:${g.color}"></span>`)
        .join("");
      if (minor > EPS) segments += `<span class="ql-seg ql-seg-minor" title="其他 ${fmtPct(minor)}" style="width:${(minor * scale / barScale * 100).toFixed(3)}%"></span>`;
      if (!groups.length && v.settled > EPS) segments = `<span class="ql-seg" style="width:${(v.settled / barScale * 100).toFixed(3)}%;background:var(--accent)"></span>`;
      if (v.pending > 0.0005) segments += `<span class="ql-seg ql-seg-pending" title="尚未结算 ${fmtPct(v.pending)}" style="width:${(v.pending / barScale * 100).toFixed(3)}%"></span>`;
    } else {
      segments = `<span class="ql-seg" style="width:${(v.live / barScale * 100).toFixed(3)}%;background:var(--accent)"></span>`;
    }

    const marker = Number.isFinite(v.elapsed)
      ? `<span class="ql-marker" style="left:${(v.elapsed * 100).toFixed(2)}%"></span>
         <span class="ql-marker-label${v.elapsed < 0.12 ? " is-start" : v.elapsed > 0.88 ? " is-end" : ""}" style="left:${(v.elapsed * 100).toFixed(2)}%">时间过去 ${fmtPct(v.elapsed)}</span>`
      : "";

    const keys = v.estimated
      ? `
        <div class="ql-key"><span class="ql-swatch ql-swatch-settled"></span>已结算 <b>${fmtPct(v.settled)}</b><span class="ql-key-note">截至 ${esc(fmtTime(v.asOf))}</span></div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-pending"></span>尚未结算 <b>≈${fmtPct(v.pending)}</b><span class="ql-key-note">估算</span></div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-empty"></span>没用到 <b>≈${fmtPct(Math.max(0, 1 - v.live))}</b></div>`
      : !v.current
      ? `
        <div class="ql-key"><span class="ql-swatch ql-swatch-settled"></span>已用 <b>${fmtPct(v.settled)}</b>${
          Number.isFinite(v.asOf) && v.asOf < v.range.end ? `<span class="ql-key-note">截至 ${esc(fmtTime(v.asOf))}</span>` : ""
        }</div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-empty"></span>${v.atLeast ? "最多剩" : "没用到"} <b>${fmtPct(Math.max(0, 1 - v.settled))}</b></div>`
      : v.hasSettled
      ? `
        <div class="ql-key"><span class="ql-swatch ql-swatch-settled"></span>已结算 <b>${fmtPct(v.settled)}</b>${
          !Number.isFinite(v.asOf)
            ? ""
            : `<span class="ql-key-note">${v.asOf <= v.range.start ? "官网还没结算到本周期" : `截至 ${esc(fmtTime(v.asOf))}`}</span>`
        }</div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-pending"></span>尚未结算 <b>${fmtPct(v.pending)}</b></div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-empty"></span>剩余 <b>${fmtPct(Math.max(0, 1 - v.live))}</b></div>`
      : `
        <div class="ql-key"><span class="ql-swatch ql-swatch-settled"></span>已用 <b>${fmtPct(v.live)}</b><span class="ql-key-note">实时</span></div>
        <div class="ql-key"><span class="ql-swatch ql-swatch-empty"></span>剩余 <b>${fmtPct(Math.max(0, 1 - v.live))}</b></div>`;

    const lead = v.current ? "本周额度已用" : v.estimated ? "这个周期大约用了" : v.atLeast ? "这个周期至少用了" : "这个周期用了";
    const short = v.shortWindow
      ? `<div class="ql-short">
           <span>${esc(fmtWindow(v.shortWindow.minutes))}窗口</span>
           ${mini(v.shortWindow.used, "var(--text-1)")}
           <b>${esc(fmtPct(v.shortWindow.used))}</b>
           ${v.shortWindow.idle ? "<span>还没开始计时</span>" : Number.isFinite(v.shortWindow.reset) ? `<span>${esc(fmtClock(v.shortWindow.reset))} 重置</span>` : ""}
         </div>`
      : "";

    return `
      <section class="ql-hero">
        <div class="ql-top">
          <div class="ql-num">${esc(fmtPct(v.live).replace(/%$/, ""))}<small>%</small></div>
          <div class="ql-top-text">
            <p class="ql-lead">${lead}</p>
            <p class="ql-pace">${paceSentence(v)}</p>
          </div>
        </div>
        <div class="ql-bar${marker ? " ql-has-marker" : ""}" role="img" aria-label="${lead} ${fmtPct(v.live)}${v.hasSettled ? `，其中已结算 ${fmtPct(v.settled)}` : ""}">
          <div class="ql-fill">${segments}</div>
          ${marker}
        </div>
        <div class="ql-legend">${keys}</div>
        ${short}
      </section>`;
  };

  const hasAmountPart = (p) => Boolean(p) && (p.total > EPS || p.credits > EPS || p.usd > EPS);

  const renderAmountNote = (parts, compact = false) => {
    if (!parts || !hasAmountPart(parts[1])) return "";
    if (!hasAmountPart(parts[0])) return compact ? "未结算" : "全部未结算";
    if (compact) return `含未结算 ${fmtUsd(parts[1].usd)}${parts[1].unknownPricing ? "*" : ""}`;
    return `<span class="ql-amount-part">已结算 ${fmtUsd(parts[0].usd)}${parts[0].unknownPricing ? "*" : ""}</span> <span class="ql-amount-part">+ 未结算 ${fmtUsd(parts[1].usd)}${parts[1].unknownPricing ? "*" : ""}</span>`;
  };

  const renderFigures = (v) => {
    const star = v.unknownModels.length ? "*" : "";
    const none = v.partial && !(v.tokens > 0);
    const projected = Number.isFinite(v.projectedUsd);
    const basis = projected
      ? `按 ${fmtPct(v.projectionBase)} ${v.hasSettled ? "折算" : "粗估"}`
      : "";
    const amountNote = none ? "" : renderAmountNote(v.amountParts, false);
    return `
      <section class="ql-figures">
        <div class="ql-figure"><b>${none ? "—" : `${fmtUsd(v.usd)}${star}`}</b><span>已统计 API 折合</span>${amountNote ? `<small>${amountNote}</small>` : ""}</div>
        <div class="ql-figure"><b>${projected ? `${fmtUsd(v.projectedUsd)}${star}` : "—"}</b><span>${
          projected ? "整周额度约合" : "暂无推算"
        }</span>${basis ? `<small>${esc(basis)}</small>` : ""}</div>
        <div class="ql-figure"><b>${none ? "—" : fmtTokens(v.tokens)}</b><span>已统计 Tokens</span></div>
      </section>`;
  };

  const renderNotices = (v) => {
    const notes = [];
    if (v.derived && v.missingWeeklyUsage) {
      notes.push("官网周记录只有起止时间，由 5 小时窗口补算。");
    } else if (v.derived) {
      notes.push(
        v.current
          ? "缺少本周期的每周记录，由 5 小时窗口补算。"
          : "缺少这个周期的每周记录，由 5 小时窗口补算。",
      );
    }
    if (v.crossesWeek) notes.push("有 5 小时窗口跨了两个周期，补算可能有偏差。");
    if (v.incomplete) notes.push("官网提示部分用量不可用，数据可能不完整。");
    if (!v.hasSettled) {
      notes.push(v.current
        ? "未读到官网结算历史，模型占比为近似值（≈）。"
        : "官网未提供周用量，现有 5 小时窗口不足以补算。");
    }
    if (v.current && v.hasSettled && v.settled <= EPS && v.models.length) {
      notes.push("本周期尚未结算，模型占比为近似值（≈）。");
    }
    if (v.estOverflow) {
      notes.push(`结算停在 ${esc(fmtTime(v.asOf))}，后续明细超出单周期上限，可能混有之后的重置周期。`);
    }
    if (v.timeSplitDays.length) {
      notes.push(`${v.timeSplitDays.map((d) => esc(fmtDay(d.key))).join("、")} 跨周期，按时长估算拆分。`);
    }
    if (v.partial) {
      notes.push(
        v.tokens > 0
          ? "周期开头超出 30 天范围，Token 与金额不全。"
          : "用量早于 30 天范围，无 Token 与金额明细。",
      );
    }
    if (v.missingDays) notes.push(`有 ${v.missingDays} 天缺 Token 明细，未计入金额。`);
    if (v.unknownModels.length) notes.push(`${v.unknownModels.map(esc).join("、")} 无公开 API 价格，带 * 金额不含该模型。`);
    return notes.map((t) => `<p class="ql-notice">${ICON.info}<span>${t}</span></p>`).join("");
  };

  const modelCalculation = (m) => {
    const price = priceFor(m.model, m.speed);
    // 价格按每百万计，明细统一用 M；小数位按最小的那一项取够三位有效数字
    const nonzero = [m.input, m.cached, m.output].filter((x) => x > 0);
    const smallest = nonzero.length ? Math.min(...nonzero) / 1e6 : 1;
    const unit = { suffix: "M", size: 1e6, digits: Math.min(6, Math.max(3, Math.ceil(-Math.log10(smallest)) + 2)) };
    const parts = `
      <div class="ql-parts">
        <div><span>未缓存输入</span><b>${fmtTokensAs(m.input, unit)}</b></div>
        <div><span>缓存输入</span><b>${fmtTokensAs(m.cached, unit)}</b></div>
        <div><span>输出</span><b>${fmtTokensAs(m.output, unit)}</b></div>
      </div>`;
    if (m.total <= EPS) return `<p>无 Token 明细，无法折算金额。</p>`;
    if (!price) return `${parts}<p>无公开 API 价格，未计入金额。</p>`;
    const line = [
      [m.input, price.input],
      [m.cached, price.cached],
      [m.output, price.output],
    ]
      .map(([t, p]) => `${fmtTokensAs(t, unit)} × $${trim(p, 3)}/M`)
      .join(" + ");
    const notes = [];
    if (price.multiplier !== 1) notes.push(`${speedLabel(m.speed)} ${trim(price.multiplier, 2)}× 计价`);
    if (m.estimated) notes.push(m.fallback ? "Token 按平均费率估算" : "Token 按模型费率反推估算");
    return `${parts}<p class="ql-calc">${line} = ${fmtUsd(m.usd)}</p>${notes.length ? `<p>${notes.join("，")}</p>` : ""}`;
  };

  const modelDetail = (m) => {
    if (!m.amountParts) return modelCalculation(m);
    const [settledPart, unsettledPart] = m.amountParts;
    const hasS = hasAmountPart(settledPart);
    const hasU = hasAmountPart(unsettledPart);
    if (hasS && hasU) {
      return [
        ["已结算时段", settledPart],
        ["未结算时段", unsettledPart],
      ].map(([label, part]) => `<div class="ql-detail-part">
        <p class="ql-detail-label">${label}</p>
        ${modelCalculation(part)}
      </div>`).join("");
    }
    if (hasS) return modelCalculation(settledPart);
    if (hasU) {
      return `<div class="ql-detail-part">
        <p class="ql-detail-label">未结算时段</p>
        ${modelCalculation(unsettledPart)}
      </div>`;
    }
    return modelCalculation(m);
  };

  const renderModels = (v) => {
    if (!v.models.length) {
      return `<section class="ql-block"><h3>模型</h3><p class="ql-empty">本周期还没有已统计的用量，通常次日就会出现。</p></section>`;
    }
    const star = v.unknownModels.length ? "*" : "";
    const approx = (m) => (m.approx ? "≈" : "");
    const quotaLabel = v.quotaApprox ? "估算占周额度" : "已结算周额度";
    const mobileLabel = `<small class="ql-quota-label">${v.quotaApprox ? "估算" : "已结算"}</small>`;
    const unit = tokenUnit(v.tokens);
    const totalNote = v.tokens > 0 ? renderAmountNote(v.amountParts, true) : "";
    const rows = v.models
      .map(
        (m, i) => {
          const hasUnsettled = !m.amountParts || hasAmountPart(m.amountParts[1]);
          const note = m.total > EPS && !m.unknownPricing ? renderAmountNote(m.amountParts, true) : "";
          return `
        <button type="button" class="ql-row" data-row="${i}" aria-expanded="false" aria-controls="cql-detail-${i}">
          <span class="ql-dot" style="background:${m.color}"></span>
          <span class="ql-name">${esc(m.model)}${speedLabel(m.speed) ? `<span class="ql-tag">${esc(speedLabel(m.speed))}</span>` : ""}</span>
          <span class="ql-cell c-quota">${mobileLabel}${m.unsettled ? `<span title="${hasUnsettled ? "这部分用量还没进官网结算" : "官网该周期的限额历史里没有这个模型"}">—</span>` : `${approx(m)}${fmtPct(m.quota)}`}</span>
          <span class="ql-cell c-tok${m.total > EPS ? "" : " is-none"}">${m.total > EPS ? fmtTokensAs(m.total, unit) : "—"}</span>
          <span class="ql-cell c-usd">${m.total > EPS && !m.unknownPricing ? fmtUsd(m.usd) : "—"}${note ? `<small>${note}</small>` : ""}</span>
          <span class="ql-row-chev" aria-hidden="true">${ICON.next}</span>
        </button>
        <div class="ql-detail" id="cql-detail-${i}" data-detail="${i}" hidden>${modelDetail(m)}</div>`;
        },
      )
      .join("");
    return `
      <section class="ql-block">
        <div class="ql-block-head">
          <h3>模型</h3>
          <p class="ql-hint">${v.quotaApprox ? "占比为近似值，点一行看计算" : "点一行看计算"}</p>
        </div>
        <div class="ql-cols"><span></span><span>模型</span><span>${quotaLabel}</span><span>Tokens</span><span>API 折合</span></div>
        <div class="ql-rows">${rows}</div>
        <div class="ql-row ql-row-total">
          <span></span>
          <span class="ql-name">合计</span>
          <span class="ql-cell c-quota">${mobileLabel}${v.quotaApprox ? "≈" : ""}${fmtPct(v.quotaTotal)}</span>
          <span class="ql-cell c-tok${v.tokens > 0 ? "" : " is-none"}">${v.tokens > 0 ? fmtTokensAs(v.tokens, unit) : "—"}</span>
          <span class="ql-cell c-usd">${v.tokens > 0 ? `${fmtUsd(v.usd)}${star}` : "—"}${totalNote ? `<small>${totalNote}</small>` : ""}</span>
        </div>
      </section>`;
  };

  const fold = (id, title, meta, body, folds) => `
    <details class="ql-fold" data-fold="${id}"${folds[id] ? " open" : ""}>
      <summary><span>${title}</span>${meta ? `<span class="ql-sum-meta">${meta}</span>` : ""}<span class="ql-chev" aria-hidden="true">${ICON.next}</span></summary>
      <div class="ql-fold-body">${body}</div>
    </details>`;

  const renderWindows = (v, folds) => {
    const rows = [...v.periods]
      .sort((a, b) => b.minutes - a.minutes || b.start - a.start)
      .map(
        (p) => `
        <div class="ql-list-row">
          <span class="ql-label">${esc(fmtWindow(p.minutes))}<small>${esc(fmtSpan(p.start, Number.isFinite(p.cutAt) ? p.cutAt : p.end))}</small></span>
          ${mini(p.used, "var(--text-1)")}
          <span class="ql-val">${fmtPct(p.used)}</span>
          <span class="ql-extra">${
            Number.isFinite(p.cutAt)
              ? `<span title="额度提前重置，这个窗口没到原定时间就结束了">已重置</span>`
              : p.start <= v.now && v.now < p.end
                ? "进行中"
                : p.complete
                  ? "已结算"
                  : ""
          }${!p.complete ? `<span class="ql-window-incomplete" title="部分用量不可用；此周期的数据可能不完整">数据可能不完整</span>` : ""}</span>
        </div>`,
      );
    v.extraLimits.forEach((l) =>
      rows.push(`
        <div class="ql-list-row">
          <span class="ql-label">${esc(l.name)}<small>${esc(fmtWindow(l.minutes))}，独立计算</small></span>
          ${mini(l.used, "var(--text-1)")}
          <span class="ql-val">${fmtPct(l.used)}</span>
          <span class="ql-extra">${Number.isFinite(l.reset) ? `${esc(fmtClock(l.reset))} 重置` : ""}</span>
        </div>`),
    );
    if (!rows.length) return "";
    const hint = v.periods.length && Number.isFinite(v.asOf) ? `<p class="ql-hint ql-fold-hint">结算截至 ${esc(fmtTime(v.asOf))}</p>` : "";
    const body = `${hint}<div class="ql-list ql-list-windows">${rows.join("")}</div>`;
    return fold("windows", "额度窗口", `${rows.length} 个`, body, folds);
  };

  const renderSources = (v, folds) => {
    if (!v.sources.length) return "";
    const total = v.hasSettled ? v.settled : 0;
    const rows = v.sources
      .map(
        (r) => `
        <div class="ql-list-row">
          <span class="ql-label">${esc(SOURCE_LABELS[r.key] || r.key)}<small>${esc(r.key)}</small></span>
          ${mini(total > EPS ? r.ratio / total : 0, "var(--accent)")}
          <span class="ql-val">${fmtPct(r.ratio)}</span>
          <span class="ql-extra">${total > EPS ? `占 ${fmtPct(r.ratio / total)}` : ""}</span>
        </div>`,
      )
      .join("");
    const top = v.sources[0];
    const meta = top && total > EPS ? `${esc(SOURCE_LABELS[top.key] || top.key)}占 ${fmtPct(top.ratio / total)}` : "";
    const body = `<p class="ql-hint ql-fold-hint">占周额度比例</p><div class="ql-list ql-list-sources">${rows}</div>`;
    return fold("sources", "用量来源", meta, body, folds);
  };

  const dayNote = (d) =>
    [d.missingTokens ? "无 Token 明细" : "", d.shared ? (d.splitBy === "time" ? "跨周期，估算" : "跨周期") : ""].filter(Boolean).join("，");

  const renderDays = (v, folds) => {
    if (!v.days.length) return "";
    const totalWeight = sum(v.days, (d) => d.weight);
    const unit = tokenUnit(Math.max(...v.days.map((d) => d.total)));
    const rows = [...v.days]
      .sort((a, b) => b.ts - a.ts)
      .map(
        (d) => `
        <div class="ql-list-row">
          <span class="ql-label">${esc(fmtDay(d.key))}${dayNote(d) ? `<small>${dayNote(d)}</small>` : ""}</span>
          ${mini(totalWeight > EPS ? d.weight / totalWeight : 0, "var(--accent)")}
          <span class="ql-val">${totalWeight > EPS ? fmtPct(d.weight / totalWeight) : "—"}</span>
          <span class="ql-extra">${d.missingTokens ? "—" : fmtTokensAs(d.total, unit)}</span>
          <span class="ql-extra">${d.missingTokens ? "—" : `${fmtUsd(d.usd)}${d.unknownPricing ? "*" : ""}`}</span>
        </div>`,
      )
      .join("");
    const body = `<p class="ql-hint ql-fold-hint">按 UTC 日期统计${v.days.some((d) => d.shared) ? "，跨周期日期仅计本周期部分" : ""}</p>
      <div class="ql-list ql-list-days">
        <div class="ql-list-row ql-list-head"><span>日期</span><span></span><span>占比</span><span>Tokens</span><span>折合金额</span></div>
        ${rows}
      </div>`;
    return fold("days", "每日明细", `${v.days.length} 天`, body, folds);
  };

  const renderMethod = (v, folds) =>
    fold(
      "method",
      "计算说明",
      "",
      `<ul class="ql-method">
        <li>实时已用来自 ChatGPT 的限额接口，随用随变。</li>
        <li>已结算来自官网「套餐用量历史」，按 UTC 整点结算，所以会比实时少一截；两者之差就是还没结算的用量。</li>
        <li>用完时间按本周期到现在的平均速度外推。${
          Number.isFinite(v.shortRatio)
            ? `按官网历史，用满一个 5 小时窗口正好消耗周额度的 ${fmtPct(v.shortRatio)}，所以预测不会早于每个窗口都用满时最早能用完的时刻。`
            : ""
        }</li>
        <li>各模型占周额度是官网数据；同一模型的 Standard 与 Fast 按当天的额度消耗比例拆开。</li>
        <li>Token 来自每日统计。Team 工作区直接给出每个模型的 Token；个人账号每天只有合计，多个模型时按各模型费率反推分配，所以是估算。</li>
        <li>金额按已有 Token 明细折算，以官网结算截止时间分成已结算与未结算两部分；模型明细也按同一时间拆分 Token 和金额。每日明细与实时额度的更新时间不同，未结算金额不一定覆盖全部未结算用量。按 OpenAI API 公开价格计算，Fast 按 2 到 2.5 倍、Ultrafast 按 6 到 8 倍（看模型），只是等价参考，不是账单。分项分别四舍五入，显示值相加可能与合计相差 $0.01。</li>
        <li>整周额度约合等于已结算时段的金额除以同一时段的已用比例，仅代表这部分用量的模型、速度和缓存比例。数字下方标出用于推算的周额度比例；没有官网历史时，才用已统计金额除以实时比例粗估，可能偏低。</li>
        <li>每日统计按 UTC 日期分，一天可能跨两个周期（比如提前重置那天）。这时按官网 5 小时窗口的用量把当天拆开（重置会让 5 小时窗口同时结束，所以分得准），Token 和金额跟着拆；还没结算的先用实时用量估，再不行就按时长估。</li>
      </ul>`,
      folds,
    );

  const renderFooter = () => `
    <footer class="ql-foot">
      <span>Codex 额度透镜 ${VERSION}，由 Wren 制作</span>
      <button type="button" class="ql-link" data-act="diag">${ICON.diag}<span>导出诊断信息</span></button>
    </footer>
    <div class="ql-diag-slot"></div>`;

  const renderView = (v, refreshError = "") => {
    const folds = readFolds();
    return `
      ${renderHeader(v)}
      ${renderHero(v)}
      ${renderFigures(v)}
      ${refreshError ? `<p class="ql-notice" role="status">${ICON.info}<span>刷新未完成：${esc(refreshError)}。当前显示上次读取的数据，可稍后重试。</span></p>` : ""}
      ${renderNotices(v)}
      ${renderModels(v)}
      <div class="ql-folds">
        ${renderWindows(v, folds)}
        ${renderSources(v, folds)}
        ${renderDays(v, folds)}
        ${renderMethod(v, folds)}
      </div>
      ${renderFooter()}`;
  };

  const renderLoading = () => `
    ${renderHeader(null)}
    <section class="ql-hero">
      <p class="ql-lead">正在读取额度数据…</p>
      <div class="ql-bar ql-bar-loading"><div class="ql-fill"></div></div>
    </section>`;

  const renderError = (message) => `
    ${renderHeader(null)}
    <section class="ql-hero">
      <p class="ql-lead">没能读取额度数据</p>
      <p class="ql-pace">${esc(message)}</p>
      <button type="button" class="ql-btn ql-retry" data-act="refresh">重新读取</button>
    </section>
    ${renderFooter()}`;


  const redactText = (value) =>
    String(value)
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "<redacted:email>")
      .replace(/eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, "<redacted:jwt>")
      .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "<redacted:id>")
      .replace(/[A-Za-z0-9+/]{24,}={1,2}/g, "<redacted:b64>")
      .replace(/\b[\w-]{24,}\b/g, (s) => (/^[a-z]+(?:_[a-z]+)+$/.test(s) ? s : `<redacted:len=${s.length}>`));

  const describe = (value, depth = 0, key = "", maxItems = 3) => {
    if (depth > 8) return "…";
    if (Array.isArray(value)) {
      const items = value.slice(0, maxItems).map((x) => describe(x, depth + 1, key, maxItems));
      return value.length > maxItems ? [...items, `…共 ${value.length} 项`] : items;
    }
    if (value && typeof value === "object") {
      const out = {};
      Object.entries(value)
        .slice(0, 40)
        .forEach(([k, x]) => {
          out[describeKey(k)] = describe(x, depth + 1, k, maxItems);
        });
      return out;
    }
    if (typeof value === "string") {
      const masked = value === "" ? "<empty>" : `<redacted:len=${value.length}>`;
      // 链接里可能带用户 ID，只留域名
      if (/^https?:\/\//i.test(value)) {
        try {
          return `${new URL(value).origin}/<redacted>`;
        } catch {
          return masked;
        }
      }
      // 长串多半是 ID；但全小写、用下划线连起来的单词是枚举值（比如 thread_source），留着
      if (/@/.test(value) || /^eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?$/.test(value) || (/^[\w+/=-]{24,}$/.test(value) && !/^[a-z]+(_[a-z]+)+$/.test(value))) return masked;
      if (/email|name|user|account|org|workspace|id$|_id|token|phone|avatar|picture|session/i.test(key) && !/model|limit|window|units|speed/i.test(key)) {
        return masked;
      }
      const safe = redactText(value);
      return safe.length > 60 ? `${safe.slice(0, 60)}…` : safe;
    }
    return value;
  };
  const describeKey = (key) => describe(String(key), 0, "key");

  const describeError = (error) => {
    return describe(redactText(error?.message || error || ""), 0, "error");
  };

  const cleanDiagPath = (p) =>
    String(p)
      .replace(/([?&](?:access_token|account(?:_email|_id)?|auth(?:_token)?|client_id|email|id_token|org(?:anization)?_id|password|phone|profile_user_id|session(?:_id)?|token|user(?:_email|_id)?|workspace_id)=)[^&]*/gi, "$1<redacted>")
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "<redacted:email>")
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "<uuid>")
      .replace(/\b[\w-]{24,}\b/g, (value) =>
        /^[a-z]+(?:_[a-z]+)+$/.test(value) ? value : "<id>",
      );

  const diagPaths = (list) =>
    asArray(list)
      .filter((p) => /wham|usage|limit/i.test(String(p || "").split("?")[0]))
      .map(cleanDiagPath);

  const backendPaths = () =>
    [
      ...new Set(
        (performance.getEntriesByType?.("resource") || [])
          .map((e) => {
            try {
              const url = new URL(e.name, location.href);
              return url.origin === location.origin && url.pathname.startsWith("/backend-api/") ? url.pathname + url.search : null;
            } catch {
              return null;
            }
          })
          .filter(Boolean),
      ),
    ];

  const describeBody = (body, maxItems = 3) => {
    if (body && typeof body === "object" && !Array.isArray(body) && Array.isArray(body.data) && body.data.length > maxItems) {
      const skipped = body.data.length - maxItems;
      const tail = body.data.slice(-maxItems).map((x) => describe(x, 1, "data", maxItems));
      const out = {};
      Object.entries(body)
        .slice(0, 40)
        .forEach(([k, x]) => {
          out[describeKey(k)] = k === "data" ? [`…前 ${skipped} 项略（共 ${body.data.length} 项）`, ...tail] : describe(x, 1, k, maxItems);
        });
      return out;
    }
    return describe(body, 0, "", maxItems);
  };

  const formatSample = (path, body) => {
    const sample = { path: cleanDiagPath(path), body: describeBody(body, /plan_limit|reset-credits/.test(path) ? 12 : 3) };
    // 历史里窗口很多，抽样会漏掉每周窗口，单独列出来
    if (path.includes("plan_limit_history")) {
      sample.periodCount = asArray(body?.periods).length;
      const bp = (v) => (v == null ? null : Math.round(n(v) * 10) / 10);
      const models = (p) =>
        Object.fromEntries(
          asArray(asArray(p?.breakdowns).find((b) => b?.dimension === "model")?.rows).map((r) => [describeKey(modelName(r?.key)), bp(r?.basis_points)]),
        );
      const of = (minutes) => asArray(body?.periods).filter((p) => n(p?.window_minutes) === minutes);
      sample.weekly = of(10080).map((p) => [describe(p.starts_at), describe(p.ends_at), bp(p.used_basis_points), Boolean(p.accounting_complete), models(p)]);
      sample.short = of(300).map((p) => [describe(p.starts_at), describe(p.ends_at), bp(p.used_basis_points), Boolean(p.accounting_complete), models(p)]);
    }
    return sample;
  };

  let diagLoading = false;
  async function exportDiagnostics(root) {
    const slot = root.querySelector(".ql-diag-slot");
    if (!slot || diagLoading) return;
    diagLoading = true;
    slot.innerHTML = `<div class="ql-diag"><p class="ql-hint">正在收集…</p></div>`;
    try {
      const paths = backendPaths();
      await resolveAccountId();
      const extraProbes = [
        "/backend-api/wham/rate-limit-reset-credits",
        "/backend-api/wham/rate-limit-reset-credits/history",
      ];
      const probeFetch = async (path) => {
        try {
          return formatSample(path, await api(path));
        } catch (error) {
          return { path: cleanDiagPath(path), error: describeError(error) };
        }
      };
      let samples = [];
      if (state?.data?.rawSamples) {
        const reused = state.data.rawSamples.map((s) =>
          s.error ? { path: cleanDiagPath(s.path), error: describeError(s.error) } : formatSample(s.path, s.body),
        );
        const extras = await Promise.all(extraProbes.map(probeFetch));
        samples = [...reused, ...extras];
      } else {
        const rev = [...paths].reverse();
        const probes = [
          "/backend-api/wham/usage",
          `/backend-api/wham/usage/plan_limit_history?days=${RANGE_DAYS}`,
          ...extraProbes,
          ...[/daily-token-usage-breakdown/, /daily-workspace-usage-counts/, /daily-workspace-user-token-usage-breakdown/]
            .map((re) => rev.find((p) => re.test(p)))
            .filter(Boolean),
        ];
        const queue = [...new Set(probes)];
        for (let i = 0; i < queue.length; i += 1) {
          const path = queue[i];
          try {
            samples.push(formatSample(path, await api(path)));
          } catch (error) {
            samples.push({ path: cleanDiagPath(path), error: describeError(error) });
            if (path.includes(`days=${RANGE_DAYS}`)) queue.push("/backend-api/wham/usage/plan_limit_history?days=7");
          }
        }
      }
      const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
      const round = (v, k = 1) => (Number.isFinite(v) ? Math.round(v * k) / k : null);
      const small = (v) => (v > EPS && v < 0.01 ? Number(v.toPrecision(2)) : round(v, 100));
      // 有绝对 credits 时换算成 credits，没有时（Team）就是每日明细里的相对值
      const computed = state
        ? (() => {
            const { quota, cycles, days, mode, shortRatio } = state.data;
            const scale = creditScale(days);
            const amount = (u) => (Number.isFinite(scale) ? round(u * scale) : round(u, 100));
            return {
              mode,
              unit: Number.isFinite(scale) ? "credits" : "relative",
              per100: amount(quota),
              // 用满一个 5 小时窗口合多少周额度（Plus、Team 是 0.15625）
              shortRatio: round(shortRatio, 1e5),
              cycles: cycles.map((c) => ({
                start: iso(c.start),
                end: iso(c.end),
                settled: round(c.settled * 100, 100),
                current: c.current,
                cut: c.cut,
                derived: Boolean(c.derived),
                partial: Boolean(c.partial),
                amount: amount(sum(c.days, unitsOf)),
                days: c.days.map((d) => `${d.key}${d.shared ? ` ${d.splitBy} ${amount(unitsOf(d))}` : ""}`),
              })),
              // 日期、相对值、绝对 credits、Token 合计、各模型相对值
              days: days.map((d) => {
                const models = {};
                d.models.forEach((m) => {
                  const k = m.speed === "standard" ? m.model : `${m.model}:${m.speed}`;
                  if (m.credits > EPS) models[describeKey(k)] = small(m.credits);
                });
                return [d.key, round(unitsOf(d), 100), round(d.absCredits, 10), d.total, models];
              }),
            };
          })()
        : null;
      const report = JSON.stringify(
        {
          script: `Codex 额度透镜 ${VERSION}`,
          page: cleanDiagPath(location.pathname),
          time: new Date().toISOString(),
          account: accountId ? "已解析" : "未解析",
          paths: diagPaths(paths),
          computed,
          samples,
        },
        null,
        2,
      );
      slot.innerHTML = `
      <div class="ql-diag">
        <div class="ql-block-head"><h3>诊断信息</h3><button type="button" class="ql-btn" data-act="copy">${ICON.copy}<span>复制</span></button></div>
        <p class="ql-hint">个人信息已打码，可以直接发给开发者。</p>
        <textarea readonly aria-label="已脱敏的诊断信息"></textarea>
      </div>`;
      const textarea = slot.querySelector("textarea");
      textarea.value = report;
      slot.scrollIntoView({ block: "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    } finally {
      diagLoading = false;
    }
  }

  async function copyDiagnostics(root, button) {
    const textarea = root.querySelector(".ql-diag textarea");
    if (!textarea) return;
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    let ok = false;
    try {
      await navigator.clipboard.writeText(textarea.value);
      ok = true;
    } catch {
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    button.innerHTML = ok ? `${ICON.check}<span>已复制</span>` : `<span>请手动复制</span>`;
    setTimeout(() => {
      button.innerHTML = `${ICON.copy}<span>复制</span>`;
    }, 1600);
  }


  const STYLE = `
:host {
  all: initial;
  --s-1: 4px;
  --s-2: 8px;
  --s-3: 12px;
  --s-4: 16px;
  --pad: 24px;
  --r-panel: 22px;
  --r-launch: 22px;
  --r-control: 10px;
  --r-bar: 5px;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-num: ui-rounded, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;

  --bg-panel-solid: #F9F9FB;
  --bg-panel: rgba(249, 249, 251, 0.96);
  --bg-head: rgba(249, 249, 251, 0.92);
  --bg-group: rgba(255, 255, 255, 0.8);
  --bg-subtle: rgba(118, 118, 128, 0.08);
  --bg-hover: rgba(118, 118, 128, 0.14);
  --bg-track: rgba(118, 118, 128, 0.16);
  --border: rgba(60, 60, 67, 0.12);
  --border-strong: rgba(60, 60, 67, 0.2);
  --text-1: #1D1D1F;
  --text-2: #636366;
  --text-3: #6E6E73;
  --accent: #007AFF;
  --accent-text: #0066CC;
  --accent-fg: #FFFFFF;
  --accent-tint: rgba(0, 122, 255, 0.14);
  --accent-border: rgba(0, 122, 255, 0.36);
  --warn: #88520A;
  --warn-bg: rgba(255, 149, 0, 0.08);
  --shadow-panel: 0 16px 64px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.06);
  --shadow-sm: 0 4px 20px rgba(0, 0, 0, 0.12);
  font-family: var(--font-sans);
}
@media (prefers-color-scheme: dark) {
  :host(:not([data-theme="light"])) {
    --bg-panel-solid: #1C1C1E;
    --bg-panel: rgba(28, 28, 30, 0.96);
    --bg-head: rgba(28, 28, 30, 0.92);
    --bg-group: rgba(44, 44, 46, 0.8);
    --bg-subtle: rgba(118, 118, 128, 0.18);
    --bg-hover: rgba(118, 118, 128, 0.3);
    --bg-track: rgba(118, 118, 128, 0.28);
    --border: rgba(84, 84, 88, 0.65);
    --border-strong: rgba(142, 142, 147, 0.35);
    --text-1: #F5F5F7;
    --text-2: #AEAEB2;
    --text-3: #98989D;
    --accent: #0A84FF;
    --accent-text: #64AAFF;
    --accent-tint: rgba(10, 132, 255, 0.22);
    --accent-border: rgba(100, 170, 255, 0.5);
    --warn: #F2BF73;
    --warn-bg: rgba(255, 159, 10, 0.1);
    --shadow-panel: 0 16px 64px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.2);
    --shadow-sm: 0 4px 20px rgba(0, 0, 0, 0.4);
  }
}
:host([data-theme="dark"]) {
  --bg-panel-solid: #1C1C1E;
  --bg-panel: rgba(28, 28, 30, 0.96);
  --bg-head: rgba(28, 28, 30, 0.92);
  --bg-group: rgba(44, 44, 46, 0.8);
  --bg-subtle: rgba(118, 118, 128, 0.18);
  --bg-hover: rgba(118, 118, 128, 0.3);
  --bg-track: rgba(118, 118, 128, 0.28);
  --border: rgba(84, 84, 88, 0.65);
  --border-strong: rgba(142, 142, 147, 0.35);
  --text-1: #F5F5F7;
  --text-2: #AEAEB2;
  --text-3: #98989D;
  --accent: #0A84FF;
  --accent-text: #64AAFF;
  --accent-tint: rgba(10, 132, 255, 0.22);
  --accent-border: rgba(100, 170, 255, 0.5);
  --warn: #F2BF73;
  --warn-bg: rgba(255, 159, 10, 0.1);
  --shadow-panel: 0 16px 64px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.2);
  --shadow-sm: 0 4px 20px rgba(0, 0, 0, 0.4);
}

#cql-root *, #cql-root *::before, #cql-root *::after, #cql-launch, #cql-launch * {
  box-sizing: border-box; margin: 0; padding: 0; border: 0; background: none;
  font: inherit; color: inherit; letter-spacing: normal; text-transform: none; text-decoration: none;
}
#cql-root :focus-visible, #cql-launch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-control); }
#cql-root .ql-svg, #cql-launch .ql-svg { display: block; width: 16px; height: 16px; flex: none; }
#cql-root button, #cql-root summary, #cql-launch { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }

#cql-root {
  box-sizing: border-box;
  position: fixed; z-index: 2147483647; display: none;
  left: 50%; top: 24px; width: min(620px, calc(100vw - 24px));
  max-height: calc(100vh - 48px); max-height: calc(100dvh - 48px);
  overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
  scrollbar-width: thin; scrollbar-color: var(--border-strong) transparent;
  background: var(--bg-panel-solid); background: var(--bg-panel);
  -webkit-backdrop-filter: blur(24px) saturate(1.4); backdrop-filter: blur(24px) saturate(1.4);
  border: 1px solid var(--border); border-radius: var(--r-panel); box-shadow: var(--shadow-panel);
  color: var(--text-1); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; text-align: left;
  -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%;
  pointer-events: auto !important;
}
#cql-root:focus { outline: none; }
#cql-root::-webkit-scrollbar { width: 6px; height: 6px; }
#cql-root::-webkit-scrollbar-track { background: transparent; margin: 16px 0; }
#cql-root::-webkit-scrollbar-thumb { background: var(--border-strong); border: 1px solid transparent; border-radius: 999px; background-clip: padding-box; }
#cql-root::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
#cql-root::-webkit-scrollbar-corner { background: transparent; }
@supports selector(::-webkit-scrollbar) {
  #cql-root { scrollbar-width: auto; scrollbar-color: auto; }
}

#cql-root .ql-head {
  position: sticky; top: 0; z-index: 3;
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3);
  padding: var(--s-4) var(--pad);
  background: var(--bg-panel-solid); background: var(--bg-head);
  -webkit-backdrop-filter: blur(24px) saturate(1.4); backdrop-filter: blur(24px) saturate(1.4);
  border-bottom: 1px solid var(--border);
}
#cql-root .ql-head h2 { order: 1; font-size: 17px; font-weight: 600; line-height: 1.4; white-space: nowrap; }
#cql-root .ql-head p {
  order: 3; flex: 1 0 100%; min-width: 0;
  display: flex; align-items: center; gap: var(--s-3);
  color: var(--text-2); font-size: 12px; font-variant-numeric: tabular-nums;
}
#cql-root .ql-mode {
  flex: none; color: var(--text-2); font-size: 12px;
}
#cql-root .ql-nav { display: inline-flex; flex: 1; align-items: center; min-width: 0; border-radius: var(--r-control); background: var(--bg-subtle); }
#cql-root .ql-nav-label { display: inline-flex; flex: 1; align-items: center; justify-content: center; flex-wrap: wrap; gap: var(--s-1); min-width: 0; padding: var(--s-1); line-height: 1.5; }
#cql-root .ql-nav-btn {
  display: inline-flex; align-items: center; justify-content: center;
  flex: none; width: 36px; height: 36px; border-radius: var(--r-control);
  color: var(--accent-text); cursor: pointer;
  -webkit-appearance: none; appearance: none;
}
#cql-root .ql-nav-btn:disabled { opacity: 0.3; cursor: default; }
#cql-root .ql-actions { order: 2; margin-left: auto; display: flex; align-items: center; gap: var(--s-2); }
#cql-root .ql-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: var(--s-1);
  min-height: 36px; padding: 0 var(--s-3); border-radius: var(--r-control);
  background: var(--bg-subtle); color: var(--accent-text);
  font-size: 13px; font-weight: 500; line-height: 1; cursor: pointer;
  -webkit-appearance: none; appearance: none;
}
#cql-root .ql-btn:disabled { opacity: 0.5; cursor: default; }
#cql-root .ql-btn.ql-icon { width: 36px; padding: 0; border-radius: 50%; }
#cql-root .ql-btn[data-act="close"] { color: var(--text-2); }
#cql-root .ql-btn.is-spinning .ql-svg { animation: ql-spin 0.8s linear infinite; }
#cql-root .ql-retry { margin-top: var(--s-4); background: var(--accent-text); color: var(--accent-fg); }
#cql-root .ql-btn:not(:disabled):active, #cql-root .ql-nav-btn:not(:disabled):active, #cql-launch:active { opacity: 0.65; }

@media (hover: hover) {
  #cql-root .ql-btn:not(:disabled):hover, #cql-root .ql-nav-btn:not(:disabled):hover { background: var(--bg-hover); }
  #cql-root .ql-retry:not(:disabled):hover { opacity: 0.92; background: var(--accent-text); }
  #cql-root button.ql-row:hover, #cql-root .ql-fold > summary:hover { background: var(--bg-subtle); }
  #cql-root .ql-link:hover { background: var(--bg-subtle); }
  #cql-launch:hover { background: var(--bg-panel-solid); }
}

#cql-root .ql-hero { padding: var(--pad); }
#cql-root .ql-top { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2) 20px; }
#cql-root .ql-num { font-family: var(--font-num); font-size: 56px; font-weight: 600; line-height: 1.05; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
#cql-root .ql-num small { margin-left: 3px; font-size: 22px; font-weight: 500; letter-spacing: 0; color: var(--text-2); }
#cql-root .ql-top-text { flex: 1 1 240px; min-width: 0; }
#cql-root .ql-lead { font-size: 15px; font-weight: 600; color: var(--text-1); }
#cql-root .ql-pace { margin-top: 6px; color: var(--text-2); font-size: 13px; line-height: 1.6; }

#cql-root .ql-bar { position: relative; height: 10px; margin-top: 20px; border-radius: var(--r-bar); background: var(--bg-track); }
#cql-root .ql-fill {
  position: absolute; inset: 0; display: flex; overflow: hidden; border-radius: var(--r-bar);
  animation: ql-reveal 0.65s cubic-bezier(0.22, 1, 0.36, 1) both;
}
#cql-root .ql-seg { flex: none; height: 100%; }
#cql-root .ql-seg-minor { background: var(--text-3); }
#cql-root .ql-seg-pending, #cql-root .ql-swatch-pending {
  background: var(--accent-tint);
  background: repeating-linear-gradient(135deg, var(--accent-tint) 0, var(--accent-tint) 3px, var(--accent-border) 3px, var(--accent-border) 5px);
}
#cql-root .ql-bar-loading { margin-top: var(--s-3); }
#cql-root .ql-bar-loading .ql-fill { width: 32%; background: var(--border-strong); animation: ql-pulse 1.2s ease-in-out infinite alternate; }
#cql-root .ql-marker {
  position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; border-radius: 1px; background: var(--text-1);
}
#cql-root .ql-marker-label {
  position: absolute; top: 100%; margin-top: var(--s-2); transform: translateX(-50%);
  white-space: nowrap; color: var(--text-2); font-size: 11px; line-height: 1.2; font-variant-numeric: tabular-nums;
}
#cql-root .ql-marker-label.is-start { transform: translateX(0); }
#cql-root .ql-marker-label.is-end { transform: translateX(-100%); }

#cql-root .ql-legend { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-4); margin-top: var(--s-3); }
#cql-root .ql-has-marker + .ql-legend { margin-top: 30px; }
#cql-root .ql-key { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-1); color: var(--text-2); font-size: 12px; }
#cql-root .ql-key b { color: var(--text-1); font-family: var(--font-num); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
#cql-root .ql-key-note { color: var(--text-3); font-size: 11px; }
#cql-root .ql-swatch { flex: none; width: 10px; height: 10px; border-radius: 3px; margin-right: 2px; }
#cql-root .ql-swatch-settled { background: var(--accent); }
#cql-root .ql-swatch-empty { background: var(--bg-track); }

#cql-root .ql-short {
  display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2) var(--s-3);
  margin-top: var(--s-4); padding-top: var(--s-3);
  border-top: 1px solid var(--border); color: var(--text-2); font-family: var(--font-num); font-size: 12px; font-variant-numeric: tabular-nums;
}
#cql-root .ql-short b { color: var(--text-1); font-weight: 600; }
#cql-root .ql-short > span:first-child { font-family: var(--font-sans); }
#cql-root .ql-short .ql-mini { width: 96px; }
#cql-root .ql-mini { position: relative; display: block; height: 4px; overflow: hidden; border-radius: 2px; background: var(--bg-track); }
#cql-root .ql-mini i { position: absolute; top: 0; bottom: 0; left: 0; border-radius: 2px; background: var(--text-1); }

#cql-root .ql-figures {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 0 var(--pad); padding: 18px 0 20px;
  border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
}
#cql-root .ql-figure { min-width: 0; }
#cql-root .ql-figure + .ql-figure { padding-left: var(--s-4); }
#cql-root .ql-figure b {
  display: block; font-family: var(--font-num); font-size: 22px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere;
  letter-spacing: -0.02em; font-variant-numeric: tabular-nums;
}
#cql-root .ql-figure span { display: block; margin-top: 6px; color: var(--text-2); font-size: 11px; }
#cql-root .ql-figure small { display: block; margin-top: var(--s-1); color: var(--text-3); font-size: 11px; line-height: 1.5; }
#cql-root .ql-amount-part { display: inline-block; max-width: 100%; }

#cql-root .ql-notice {
  display: flex; align-items: flex-start; gap: var(--s-2);
  margin: var(--s-4) var(--pad) 0; padding: 10px var(--s-3);
  border-radius: var(--r-control);
  background: var(--warn-bg); color: var(--warn); font-size: 12px; line-height: 1.6;
}
#cql-root .ql-notice + .ql-notice { margin-top: var(--s-2); }
#cql-root .ql-notice .ql-svg { margin-top: 2px; }

#cql-root .ql-block { padding: var(--pad) var(--pad) var(--s-2); }
#cql-root .ql-block-head { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: var(--s-1) var(--s-4); margin-bottom: var(--s-3); }
#cql-root .ql-block h3, #cql-root .ql-diag h3 { font-size: 15px; font-weight: 600; line-height: 1.4; }
#cql-root .ql-hint { color: var(--text-3); font-size: 11px; line-height: 1.5; }
#cql-root .ql-empty { margin-top: var(--s-2); color: var(--text-2); font-size: 13px; }

#cql-root .ql-cols, #cql-root .ql-row {
  display: grid; grid-template-columns: 8px minmax(0, 1fr) 76px 70px 96px 12px; align-items: center; column-gap: 10px;
}
#cql-root .ql-cols { padding: 0 var(--s-2) var(--s-1); color: var(--text-3); font-size: 11px; }
#cql-root .ql-cols span:nth-child(n + 3) { text-align: right; }
#cql-root .ql-row {
  width: 100%; min-height: 44px; padding: 10px var(--s-2); text-align: left; cursor: pointer;
  font-size: 13px; font-variant-numeric: tabular-nums; -webkit-appearance: none; appearance: none;
}
#cql-root .ql-detail + .ql-row { border-top: 1px solid var(--border); }
#cql-root .ql-row .ql-cell { font-family: var(--font-num); }
#cql-root .ql-row .ql-name, #cql-root .ql-row .ql-quota-label { font-family: var(--font-sans); }
#cql-root .ql-row[aria-expanded="true"] { border-radius: var(--r-control); background: var(--bg-subtle); }
#cql-root .ql-row-total { margin-top: var(--s-1); border-top: 1px solid var(--border); cursor: default; font-weight: 600; }
#cql-root .ql-dot { width: 8px; height: 8px; border-radius: 50%; }
#cql-root .ql-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
#cql-root .ql-tag {
  display: inline-block; margin-left: var(--s-2); padding: 0 var(--s-1); border-radius: var(--r-bar);
  background: var(--bg-subtle); color: var(--text-2);
  font-size: 11px; font-weight: 500; line-height: 18px; vertical-align: 1px;
}
#cql-root .ql-cell { text-align: right; }
#cql-root .c-quota { font-weight: 600; }
#cql-root .ql-quota-label { display: none; }
#cql-root .c-tok, #cql-root .c-usd { color: var(--text-2); }
#cql-root .c-usd small { display: block; max-width: 96px; margin: 2px 0 0 auto; color: var(--text-3); font-size: 11px; font-weight: 400; line-height: 1.5; white-space: nowrap; }
#cql-root .ql-row-total .c-tok, #cql-root .ql-row-total .c-usd { color: var(--text-1); }
#cql-root .ql-row-chev { display: flex; justify-content: flex-end; color: var(--text-3); transition: transform 0.16s ease; }
#cql-root .ql-row-chev .ql-svg { width: 12px; height: 12px; }
#cql-root .ql-row[aria-expanded="true"] .ql-row-chev { transform: rotate(90deg); }
#cql-root .ql-detail {
  margin: var(--s-1) var(--s-2) var(--s-3) 26px;
  padding: var(--s-3); border-radius: var(--r-control);
  background: var(--bg-subtle); color: var(--text-2); font-size: 12px;
}
#cql-root .ql-detail[hidden] { display: none; }
#cql-root .ql-detail p + p { margin-top: var(--s-1); }
#cql-root .ql-detail-part + .ql-detail-part { margin-top: var(--s-3); }
#cql-root .ql-detail-label { margin-bottom: var(--s-1); color: var(--text-1); font-weight: 600; }
#cql-root .ql-parts { display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-4); margin-bottom: var(--s-2); }
#cql-root .ql-parts span { display: block; font-size: 11px; color: var(--text-3); }
#cql-root .ql-parts b { display: block; color: var(--text-1); font-family: var(--font-num); font-weight: 600; font-size: 12px; font-variant-numeric: tabular-nums; }
#cql-root .ql-calc { color: var(--text-1); font-family: var(--font-num); font-variant-numeric: tabular-nums; }

#cql-root .ql-folds { margin: var(--s-4) var(--pad) 0; border-radius: 14px; background: var(--bg-group); }
#cql-root .ql-fold + .ql-fold { border-top: 1px solid var(--border); }
#cql-root .ql-fold > summary {
  display: flex; align-items: center; gap: var(--s-2); min-height: 52px; padding: var(--s-3) var(--s-4);
  border-radius: var(--r-control); list-style: none; cursor: pointer; font-size: 14px; font-weight: 500;
}
#cql-root .ql-fold > summary::-webkit-details-marker { display: none; }
#cql-root .ql-sum-meta { min-width: 0; margin-left: auto; color: var(--text-3); font-size: 12px; font-weight: 400; }
#cql-root .ql-chev { display: inline-flex; color: var(--text-3); transition: transform 0.16s ease; }
#cql-root .ql-fold > summary > span:first-child + .ql-chev { margin-left: auto; }
#cql-root .ql-fold[open] .ql-chev { transform: rotate(90deg); }
#cql-root .ql-fold-body { padding: 0 var(--s-4) var(--s-4); }
#cql-root .ql-fold-hint { margin-bottom: var(--s-2); }

#cql-root .ql-list-row {
  display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(60px, 1fr) 56px 72px; align-items: center; gap: var(--s-3);
  padding: var(--s-2) 0; font-size: 12px; font-variant-numeric: tabular-nums;
}
#cql-root .ql-list-windows .ql-list-row { grid-template-columns: minmax(0, 1.4fr) minmax(60px, 1fr) 56px 104px; }
#cql-root .ql-list-days .ql-list-row { grid-template-columns: 80px minmax(48px, 1fr) 56px 68px 72px; }
#cql-root .ql-list-head { padding-bottom: var(--s-1); color: var(--text-3); font-size: 11px; }
#cql-root .ql-list-head span:nth-child(n + 3) { text-align: right; }
#cql-root .ql-label { min-width: 0; font-weight: 500; color: var(--text-1); }
#cql-root .ql-label small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-3); font-size: 11px; font-weight: 400; }
#cql-root .ql-val { text-align: right; font-weight: 600; color: var(--text-1); }
#cql-root .ql-extra { text-align: right; white-space: nowrap; color: var(--text-2); }
#cql-root .ql-val, #cql-root .ql-extra { font-family: var(--font-num); }
#cql-root .ql-window-incomplete { display: block; font-size: 11px; color: var(--warn); }
#cql-root .ql-list-row.is-current .ql-label { color: var(--accent-text); }
#cql-root .ql-method { padding-left: var(--s-4); color: var(--text-2); font-size: 12px; line-height: 1.65; max-width: 48em; }
#cql-root .ql-method li + li { margin-top: var(--s-2); }

#cql-root .ql-foot {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--s-2) var(--s-4);
  padding: var(--s-4) var(--pad); color: var(--text-3); font-size: 11px;
}
#cql-root .ql-link {
  display: inline-flex; align-items: center; gap: var(--s-1); min-height: 36px; padding: var(--s-1) var(--s-2);
  border-radius: var(--r-control); color: var(--accent-text); font-size: 12px; cursor: pointer;
}
#cql-root .ql-diag { padding: 0 var(--pad) var(--pad); }
#cql-root .ql-diag textarea {
  display: block; width: 100%; height: 220px; margin-top: var(--s-2); padding: var(--s-3);
  border-radius: var(--r-control); border: 1px solid var(--border-strong); background: var(--bg-subtle);
  color: var(--text-1); font: 11.5px/1.5 var(--font-mono);
  resize: vertical; -webkit-user-select: text; user-select: text;
}

#cql-launch {
  position: fixed; right: 16px; right: calc(16px + env(safe-area-inset-right, 0px));
  bottom: 16px; bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  z-index: 2147483646; display: none; align-items: center; gap: var(--s-2);
  height: 44px; padding: 0 18px; border-radius: var(--r-launch);
  border: 1px solid var(--border);
  background: var(--bg-panel-solid); background: var(--bg-panel);
  -webkit-backdrop-filter: blur(24px) saturate(1.4); backdrop-filter: blur(24px) saturate(1.4);
  color: var(--accent-text); box-shadow: var(--shadow-sm);
  font: 600 14px/1 var(--font-sans); cursor: pointer; pointer-events: auto !important;
  -webkit-appearance: none; appearance: none;
}

@keyframes ql-reveal { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
@keyframes ql-pulse { from { opacity: 0.45; } to { opacity: 1; } }
@keyframes ql-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
#cql-root.ql-static .ql-fill { animation: none; }
@media (prefers-reduced-motion: reduce) {
  #cql-root .ql-fill, #cql-root .ql-bar-loading .ql-fill, #cql-root .ql-btn.is-spinning .ql-svg { animation: none; }
  #cql-root .ql-chev, #cql-root .ql-row-chev { transition: none; }
}

#cql-root[data-compact] { --pad: 20px; }
#cql-root[data-compact] .ql-head { gap: var(--s-2); padding-top: var(--s-3); padding-bottom: var(--s-3); }
#cql-root[data-compact] .ql-mode { display: none; }
#cql-root[data-compact] .ql-nav-btn { width: 44px; height: 44px; }
#cql-root[data-compact] .ql-btn, #cql-root[data-compact] .ql-link { min-height: 44px; }
#cql-root[data-compact] .ql-btn.ql-icon { width: 44px; }
#cql-root[data-compact] .ql-top { align-items: baseline; gap: var(--s-3); }
#cql-root[data-compact] .ql-num { font-size: 50px; }
#cql-root[data-compact] .ql-num small { font-size: 20px; }
#cql-root[data-compact] .ql-top-text { flex-basis: 100%; }
#cql-root[data-compact] .ql-legend { gap: var(--s-2) var(--s-3); }
#cql-root[data-compact] .ql-figure + .ql-figure { padding-left: var(--s-2); }
#cql-root[data-compact] .ql-figure b { font-size: 20px; }
#cql-root[data-compact] .ql-cols { display: none; }
#cql-root[data-compact] .ql-row {
  grid-template-columns: 8px minmax(0, 1fr) auto 12px; grid-template-areas: "dot name quota chev" ". tok usd .";
  row-gap: 6px; column-gap: var(--s-2); padding: var(--s-3) var(--s-1);
}
#cql-root[data-compact] .ql-dot { grid-area: dot; }
#cql-root[data-compact] .ql-name { grid-area: name; }
#cql-root[data-compact] .c-quota { grid-area: quota; }
#cql-root[data-compact] .ql-row-chev { grid-area: chev; }
#cql-root[data-compact] .ql-quota-label { display: inline; margin-right: var(--s-1); color: var(--text-3); font-size: 10px; font-weight: 400; }
#cql-root[data-compact] .c-tok { grid-area: tok; text-align: left; font-size: 12px; }
#cql-root[data-compact] .c-tok::after { content: " tokens"; }
#cql-root[data-compact] .c-tok.is-none::after { content: none; }
#cql-root[data-compact] .c-usd { grid-area: usd; font-size: 12px; }
#cql-root[data-compact] .ql-row-total > span:first-child { display: none; }
#cql-root[data-compact] .ql-detail { margin-left: 20px; margin-right: var(--s-1); }
#cql-root[data-compact] .ql-list-row, #cql-root[data-compact] .ql-list-windows .ql-list-row, #cql-root[data-compact] .ql-list-days .ql-list-row {
  grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: "label val extra" "bar bar bar"; gap: var(--s-1) var(--s-3);
}
#cql-root[data-compact] .ql-list-row > :nth-child(1) { grid-area: label; }
#cql-root[data-compact] .ql-list-row > :nth-child(2) { grid-area: bar; }
#cql-root[data-compact] .ql-list-row > :nth-child(3) { grid-area: val; }
#cql-root[data-compact] .ql-list-row > :nth-child(4) { grid-area: extra; }
#cql-root[data-compact] .ql-list-days .ql-list-row { grid-template-columns: minmax(0, 1fr) auto auto auto; grid-template-areas: "label val extra usd" "bar bar bar bar"; }
#cql-root[data-compact] .ql-list-days .ql-list-row > :nth-child(5) { grid-area: usd; }
#cql-root[data-compact] .ql-list-head { display: none; }
`;


  const isTargetPage = () => TARGET_PATHS.some((p) => location.pathname.startsWith(p));
  const getHost = () => document.getElementById("cql-host");
  const getPanel = () => getHost()?.shadowRoot?.getElementById("cql-root") || null;
  const syncTheme = (host) => {
    if (!host) return;
    const cl = document.documentElement.classList;
    if (cl.contains("dark")) host.dataset.theme = "dark";
    else if (cl.contains("light")) host.dataset.theme = "light";
    else delete host.dataset.theme;
  };

  const fitPanel = () => {
    const root = getPanel();
    if (!root || root.style.display !== "block") return;
    const vv = window.visualViewport;
    const vw = vv ? vv.width : document.documentElement.clientWidth;
    const vh = vv ? vv.height : window.innerHeight;
    const margin = vw <= 600 ? 8 : 24;
    const width = Math.min(620, vw - margin * 2);
    root.toggleAttribute("data-compact", width <= 600);
    Object.assign(root.style, {
      left: `${(vv ? vv.offsetLeft : 0) + (vw - width) / 2}px`,
      top: `${(vv ? vv.offsetTop : 0) + margin}px`,
      width: `${width}px`,
      maxHeight: `${vh - margin * 2}px`,
    });
  };

  let loading = false;
  let state = null;

  const renderState = (root, fallbackAction = "", busy = loading) => {
    const active = getPanelShadowActive();
    const focused = root.contains(active);
    const selector = active?.dataset?.act
      ? `[data-act="${active.dataset.act}"]`
      : active?.dataset?.row
        ? `[data-row="${active.dataset.row}"]`
        : active?.matches?.("summary")
          ? `[data-fold="${active.parentElement.dataset.fold}"] > summary`
          : "";
    const view = buildView(state.data, state.index);
    root.innerHTML = renderView(view, state.error);
    const refresh = root.querySelector('[data-act="refresh"]');
    if (refresh) {
      refresh.disabled = busy;
      refresh.classList.toggle("is-spinning", busy);
    }
    if (focused && root.style.display === "block") {
      const control = selector ? root.querySelector(`${selector}:not(:disabled)`) : null;
      const fallback = fallbackAction ? root.querySelector(`[data-act="${fallbackAction}"]:not(:disabled)`) : null;
      (control || fallback || root).focus({ preventScroll: true });
    }
  };

  // 从按钮打开时回到当前周期；点「刷新」时停在正在看的那个周期
  let lastTrigger = null;
  async function open(eventOrKeep) {
    if (eventOrKeep && typeof eventOrKeep === "object") lastTrigger = eventOrKeep.currentTarget || lastTrigger;
    const keep = eventOrKeep === true;
    syncTheme(getHost());
    const root = getPanel();
    if (!root || loading) return;
    loading = true;
    const isRefresh = keep === true;
    root.style.display = "block";
    root.setAttribute("aria-busy", "true");
    shadowLaunch()?.setAttribute("aria-expanded", "true");
    if (state) {
      if (!isRefresh) state.index = 0;
      state.error = "";
      root.classList.add("ql-static");
      renderState(root);
    } else {
      root.classList.remove("ql-static");
      root.innerHTML = renderLoading();
    }
    fitPanel();
    if (!isRefresh) {
      root.scrollTop = 0;
      root.querySelector('[data-act="close"]')?.focus({ preventScroll: true });
    }
    try {
      const data = await load(isRefresh);
      const keepStart = state?.data.cycles[state.index]?.start ?? NaN;
      state = { data, index: Math.max(0, data.cycles.findIndex((c) => Math.abs(c.start - keepStart) < 60000)) };
      renderState(root, isRefresh ? "refresh" : "close", false);
    } catch (error) {
      console.error("[Codex 额度透镜]", error);
      const message = error?.message || String(error);
      if (state) {
        state.error = message;
        renderState(root, isRefresh ? "refresh" : "close", false);
      } else {
        const focused = root.contains(getPanelShadowActive());
        root.innerHTML = renderError(message);
        if (focused && root.style.display === "block") root.querySelector('[data-act="close"]')?.focus({ preventScroll: true });
      }
    } finally {
      loading = false;
      root.setAttribute("aria-busy", "false");
      fitPanel();
    }
  }

  const close = () => {
    const root = getPanel();
    if (root) {
      root.style.display = "none";
      shadowLaunch()?.setAttribute("aria-expanded", "false");
      const trigger = lastTrigger || shadowLaunch();
      trigger?.focus?.();
    }
  };
  const shadowLaunch = () => getHost()?.shadowRoot?.getElementById("cql-launch") || null;

  const showCycle = (root, act) => {
    if (!state) return;
    const index = state.index + (act === "older" ? 1 : -1);
    if (index < 0 || index >= state.data.cycles.length) return;
    state.index = index;
    root.classList.add("ql-static");
    renderState(root);
    root.scrollTop = 0;
    const active = getPanelShadowActive();
    if (!active || active === document.body || active === document.documentElement || active === root) {
      const again = root.querySelector(`[data-act="${act}"]:not(:disabled)`) || root.querySelector(".ql-nav-btn:not(:disabled)");
      again?.focus();
    }
  };
  const getPanelShadowActive = () => getHost()?.shadowRoot?.activeElement || null;

  const onRootClick = (event) => {
    const root = event.currentTarget;
    const action = event.target.closest("[data-act]");
    if (action) {
      const act = action.dataset.act;
      if (act === "close") close();
      else if (act === "refresh") open(true);
      else if (act === "older" || act === "newer") showCycle(root, act);
      else if (act === "diag") exportDiagnostics(root);
      else if (act === "copy") copyDiagnostics(root, action);
      return;
    }
    const row = event.target.closest("button.ql-row");
    if (row) {
      const detail = root.querySelector(`[data-detail="${row.dataset.row}"]`);
      const expanded = row.getAttribute("aria-expanded") === "true";
      row.setAttribute("aria-expanded", String(!expanded));
      if (detail) detail.hidden = expanded;
    }
  };

  const onRootToggle = (event) => {
    const details = event.target;
    if (details?.matches?.("details[data-fold]")) writeFold(details.dataset.fold, details.open);
  };

  const onRootKeydown = (event) => {
    const root = event.currentTarget;
    if (root.style.display !== "block" || event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (/INPUT|TEXTAREA|SELECT|SUMMARY/.test(target?.tagName || "") || target?.isContentEditable) return;
    if (!["ArrowLeft", "ArrowRight", "r", "R"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "ArrowLeft") showCycle(root, "older");
    else if (event.key === "ArrowRight") showCycle(root, "newer");
    else open(true);
  };

  const isolate = (el) => {
    ["pointerdown", "mousedown", "touchstart"].forEach((type) => el.addEventListener(type, (e) => e.stopPropagation()));
  };

  const ensureUI = () => {
    if (!document.body) return;

    let host = getHost();
    if (!host) {
      host = document.createElement("div");
      host.id = "cql-host";
      host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;";
      document.body.appendChild(host);
    }
    syncTheme(host);

    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (!shadow.querySelector("style")) {
      const style = document.createElement("style");
      style.textContent = STYLE;
      shadow.appendChild(style);
    }

    let launch = shadow.getElementById("cql-launch");
    if (!launch) {
      launch = document.createElement("button");
      launch.id = "cql-launch";
      launch.type = "button";
      launch.setAttribute("aria-haspopup", "dialog");
      launch.setAttribute("aria-controls", "cql-root");
      launch.setAttribute("aria-expanded", "false");
      launch.innerHTML = `${ICON.launch}<span>Codex 额度</span>`;
      launch.addEventListener("click", open);
      isolate(launch);
      shadow.appendChild(launch);
    }

    let root = shadow.getElementById("cql-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "cql-root";
      root.tabIndex = -1;
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-labelledby", "cql-title");
      root.setAttribute("aria-busy", "false");
      root.addEventListener("click", onRootClick);
      root.addEventListener("keydown", onRootKeydown);
      root.addEventListener("toggle", onRootToggle, true);
      isolate(root);
      shadow.appendChild(root);
    }

    const onTarget = isTargetPage();
    launch.style.display = onTarget ? "inline-flex" : "none";
    if (!onTarget) {
      root.style.display = "none";
      launch.setAttribute("aria-expanded", "false");
    }
  };

  try {
    performance.setResourceTimingBufferSize?.(2000);
  } catch {
    // Safari 旧版本不支持
  }

  window.visualViewport?.addEventListener("resize", fitPanel);
  window.visualViewport?.addEventListener("scroll", fitPanel);
  window.addEventListener("resize", fitPanel);
  ensureUI();
  setInterval(ensureUI, 1000);
})();
