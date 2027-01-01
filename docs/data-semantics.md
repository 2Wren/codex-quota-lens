# 接口与计算参考

这里保留了从真实响应整理的接口语义、计算依据和历史诊断案例。修改请求、数据解析、模型映射、跨周期拆分或预测逻辑前，先读完接口与计算口径；日常编码约束见 [AGENTS.md](../AGENTS.md)，夹具说明见 [开发与验证](development.md)。

这些接口没有公开文档。历史案例中的数值和异常仅代表当时观察；当前界面文案以脚本和 README 为准。

## 接口与数据语义

这些接口全都没有公开文档，下面是根据真实响应总结出来的。改动数据逻辑之前先读完这一节。

| 接口 | 说明 |
| --- | --- |
| `GET /api/auth/session` | 返回 `accessToken`，几分钟就过期。`api()` 遇到 401 会重新取一次再试。 |
| `GET /backend-api/wham/usage` | `rate_limit.primary_window`（5 小时，`limit_window_seconds: 18000`）和 `secondary_window`（每周，604800 秒）各有 `used_percent`（实时值，**整数**，可能等于或超过 100）和 `reset_at`（epoch 秒）。11/8 一个每周窗口和 5 小时窗口同一刻开始的样本里，5 小时 100、每周 16（按 1/6.4 应是 15.6），说明不是向下取整；如果是四舍五入，就可能比真实值小零点几，出现已结算略高于实时（见「计算口径」）。5 小时额度用完时：`rate_limit.allowed: false`、`limit_reached: true`，`rate_limit_reached_type: {type: "rate_limit_reached", details: "default"}`，`rate_limit_upsell` 是官网横幅（`banner_type: "plus_rate_limit_reached"`、`title`、`description`、`ctas: [{action: "open_pricing_dialog" / "reset_usage", label}]`、`reset_at`）；没用完时见过 `rate_limit_reached_type: null`。个人账号的 `account_id` 是空字符串（Team 账号是 36 字符的 UUID），**不能拿它当账号 ID**。`additional_rate_limits` 是另外单独计算的限额，例如 Spark，没有时是 `null`。`rate_limit_reset_credits: {available_count, applicable_available_count}` 是手上的额度重置卡数量。`applicable_available_count` 含义不明：同样有一张卡，额度没用完时见过 0，5 小时额度用完（周额度才 16%）时见过 1。**重置卡不管额度用没用完都能直接用**，不要拿这个字段判断能不能用卡。另有 `model_usage: {<模型>: {available, available_at, credits_would_enable}}`（11/8 5 小时额度用完时只列了 gpt-6-astra，`available: false`，`available_at` 就是 5 小时窗口的重置时刻）、`spend_control: {reached, individual_limit}`、`promo`、`credits.approx_local_messages / approx_cloud_messages`，都没用上。窗口从第一次使用时才开始计时：5 小时窗口 `used_percent: 0` 且 `reset_after_seconds` 等于整个窗口长度，说明窗口还没开始。 |
| `GET /backend-api/wham/accounts/check` | `default_account_id`（UUID），这才是要放进下面请求头的账号 ID。 |
| `GET /backend-api/wham/usage/plan_limit_history?days=7` | 官网「套餐用量历史」的数据源，也是「已结算」和「各模型占周额度」的唯一权威来源。**必须带 `ChatGPT-Account-Id: <default_account_id>` 请求头**，不带会返回 400 `Unable to scope allowance history to the authenticated account`，放在 query 参数里也不行。官网自己只查 `days=7`；脚本先试 `days=30`，失败再退回 7。2026-11-02 实测 `days=30` 可用：一个 Team 账号返回了 79 个窗口，每周窗口最早到 10/12。字段说明见下面列表。 |
| `GET /backend-api/wham/usage/plan_limit_balance_history?window_minutes=300` | 官网页面会请求它，但我们请求时不管怎么带头都返回 404，目前没用上。 |
| `GET /backend-api/wham/usage/daily-token-usage-breakdown?start_date&end_date&group_by=day` | 返回 `units: "percent"`，`models[]` 里每项是 `{model, speed, credits}`。**这里的 credits 是查询区间内的相对值**，不是占周限额的百分比：区间里用量最多的那一天，各模型合计记为 100，其他天按比例缩放（已用 totals.credits 验证过：508.3 ÷ 717.3 = 70.87）。`product_surface_usage_values` 也是同样的缩放。每天还有 `attribution[]`，每项是 `{thread_source, turn_trigger, model, surface, value}`，是模型 × 来源 × 端的细分，目前没用上。没有用量的日子也会返回，数值全是 0；`models[]` 总是列出同样几个模型，没用到的是 0；`product_surface_usage_values` 总是列出全部端（`cli`、`vscode`、`web`、`work_web`、`mobile`、`work_mobile`、`slack`、`linear`、`jetbrains`、`sdk`、`exec`、`github`、`desktop_app`、`work_desktop`、`github_code_review`、`agent_identity`、`unknown`）。加不加 `units=percent` 结果都一样。 |
| `GET /backend-api/wham/analytics/daily-workspace-usage-counts?...&workspace_user=true` | 每天的 `totals`，含三类 Token、`text_total_tokens`、`threads`、`turns`，还有 **`credits`，是绝对值**（响应里 `balance_unit: "credit"`）。乘上 breakdown 当天各模型的占比，就能得到每个模型每天的绝对 credits。脚本统一以三类 Token（未缓存输入、缓存输入、输出）之和为 Token 总数：金额只按这三类计价，若 `text_total_tokens` 与三类之和不一致或只有 `text_total_tokens`，统一口径能避免总 Token 与模型明细、跨周期拆分不守恒。`clients[]` 按客户端拆分（带 `client_id`），字段相同。`models[]` 里没有 Token，`credits` 也全是 0。**Team 账号的 `totals.credits` 也是 0**（另有 `on_demand_credits`，也是 0），所以脚本拆分时不用绝对 credits，用 breakdown 的相对值（见「计算口径」）。没有用量的日子不返回，偶尔也会漏掉某几天，所以日期要和 breakdown 取并集，缺 Token 的日子标成 `missingTokens`。当天的数据可能还没出来（11/2 05:40Z 时还没有 11/2 这一行）。 |
| `GET /backend-api/wham/usage/daily-workspace-user-token-usage-breakdown?...` | Team 工作区返回模型级 Token。个人账号会返回 400 `No active workspace found`，脚本就靠这个判断是个人模式。2026-11-02 实测的结构：顶层 `{data, units: "credits", data_freshness_ts, group_by}`；每天 `{date, product_surface_usage_values, premium_usage_values, models}`，`models[]` 每项是 `{model, speed, credits, on_demand_credits, uncached_text_input_tokens, cached_text_input_tokens, text_output_tokens, text_total_tokens}`，各模型 Token 加起来正好等于 counts 接口当天的合计。`premium_usage_values` 里有按端拆的 `total_usage_credits`、`credit_usage_credits` 和四类 Token（`*_by_surface`）。**所有 credits 都是 0**（`product_surface_usage_values` 也全是 0），所以 Team 模式要另外请求 `daily-token-usage-breakdown`，按「模型 + 速度」把它的相对值并进来当用量单位（`buildTeamDays`）。 |
| `GET /backend-api/wham/rate-limit-reset-credits` | 手上的重置卡：`{credits: [{id, reset_type: "codex_rate_limits", is_supported_by_plan, status: "available", title: "完全重置（每周 + 5 小时）", description, granted_at, expires_at, redeem_started_at, redeemed_at, profile_image_url, profile_user_id}], available_count, total_earned_count, immediate_reset_purchase_eligible, history_enabled}`。**用掉的卡不会出现在列表里**，所以不能靠它知道什么时候用过卡。实测用卡当天晚上又送了一张（`granted_at` 11/1 21:58Z，30 天后过期），`total_earned_count` 仍是 0。`title`、`description` 跟着账号语言，英文账号是 `Full reset (Weekly + 5 hr)`。脚本没用上，只在诊断信息里探测。 |
| `GET /backend-api/wham/rate-limit-reset-credits/history` | 最近 30 天已用重置卡事件：`{events: [{id, kind: "used", occurred_at}], window_start, as_of, next_cursor}`。12/27 诊断实测只记录用户手动用掉的重置卡（与 `plan_limit_history` 中带毫秒的 `ends_at` 仅差约 0.1–0.2 秒），不包含服务端/系统侧的整秒提前重置，因此无法用来切分缺失周期；仅作诊断探测，不加入常规加载。 |

`plan_limit_history` 的字段：

- `data_as_of`：结算截止时间，总是某天的 UTC 00:00，但不一定是最近的那个零点：曾在 11/2 04:40Z 看到它还停在 11/1 00:00Z，12/10 06:18Z 时仍停在 12/2 00:00Z（滞后 8 天）；12/11 12:58Z 推进到 12/5 00:00Z，仍滞后 6 天多。比它晚的用量还没进历史数据。
- `coverage_start` 是历史覆盖起点，`boundary_tolerance_seconds: 60` 是窗口边界容差。早于覆盖起点的周期可能缺少开头的 5 小时窗口，保留官网周总量，但不参与 `shortRatio` 换算，也不用部分窗口补算整周。另有 `coverage_complete`、`approximate: true`。
- `periods[]`：每个窗口一项，字段包括：
  - `window_minutes`：300 表示 5 小时窗口，10080 表示每周窗口。
  - `starts_at` / `ends_at`：ISO 格式的起止时间。
  - `used_basis_points` 为 10000 时表示 100%，可以超过 10000。每周与 5 小时窗口都可能只给出起止时间，`used_basis_points` 和 `breakdowns` 同为 `null`。这种情况表示用量未知，诊断摘要保留 `null`。明确给出的数字 0 表示零用量。
  - `accounting_complete`：是否已完成核算。不代表窗口已经结束：11/2 06:06Z 时，刚开始一天的新周期就是 `true`。
  - `breakdowns[]`：每项有 `dimension`（取值为 `model`、`thread_source`、`turn_trigger`、`surface`）和 `rows[{key, basis_points}]`。5 小时窗口也有。`basis_points` 可能带小数。
  - 另有 `id`（64 位字符串）和 `plan_type`。
- 当前周期的匹配方式：**只认** `ends_at` 和 wham 的 `reset_at` 相差在 10 分钟以内的那个窗口（两者实测会差几百毫秒）。不要再加「包含当前时刻」这种兜底匹配，原因见下面的「额度提前重置」。
- `thread_source` 已见过的取值：`user`、`subagent`、`memory_consolidation`、`ambient_suggestions`、`thread_title`、`automation`、`system`、`guardian_review`（对应模型 `codex-auto-review`，11/21 起见到，`SOURCE_LABELS` 里已补为「自动审查」）、`unknown`。`turn_trigger` 已见过：`composer`、`user`、`edit_user_message`、`queue`、`goal`、`guardian_review`、`remote_ios`（`surface: unknown`）、`resume_interrupted_task`，也可能是空数组。另有一个 25 字符的来源和一个 32 字符的触发方式，被 1.3 及以前的 `describe()` 当成 ID 打码了，具体是什么还不知道（现在全小写、下划线连起来的值不再打码）。
- 窗口齐全且没有跨周时，**每周用量等于在该周内开始的 5 小时窗口用量之和 × 0.15625（1/6.4）**，按模型拆也一样。11/8 Plus 实测，11/1 周期 43080.7 bp → 6731.4（官网 6731.4），其中 gpt-6-astra 22836.6 → 3568.2（官网 3568.2）。10/29 周期 64054.6 bp → 10008.5（官网 10008.5）。Team 也一样。Pro 还没验证过，所以脚本不写死，从历史里算（`shortToWeekly`）。
- 已观察到的怪现象：用超了 100% 的 5 小时窗口，结束一天以后仍然是 `accounting_complete: false`，数值也没再变过（11/8 又见到一个 100.78% 的）。界面上把这种情况显示为「未核完」。
- **每日明细的模型名差异已修复**：2026-11-19 起官网历史把用量记在 `gpt-6.2-astra` 名下，每日明细和 `wham/usage` 一度仍记成 `gpt-6-astra`（v1.7–v1.8 曾用 `MODEL_ALIASES` / `remapDayModels` 按天修正）。2026-12-10 诊断确认 `daily-token-usage-breakdown` 与 `daily-workspace-usage-counts` 均已直接返回 `gpt-6.2-astra`（12/5 全天按 6.2 Astra API 价格 × 25 算得 427.29616 credits，与 `totals.credits` 完全一致），v1.9 起移除映射逻辑。同期 `attribution` 中出现 `aeon`、`dreaming`（`thread_source`）与 `automation_cron_scheduled`（`turn_trigger`），12/3 出现极小量 `other` 模型。
- **6.3 Astra 已直接出现在每日明细里**：2026-12-13 06:25Z 的诊断中，12/12 的模型相对用量全部来自 `gpt-6.3-astra`，约 788.8 credits、45,873,113 Token；其他日期也会列出该模型的零用量行。`wham/usage.model_usage` 仍只列 `gpt-6-astra`，不能拿它给每日模型改名。历史截止 12/12 00:00Z，尚未包含 6.3 Astra；当前周期从 12/12 04:34:06Z 开始，实时 27%、已结算 0，模型额度应按每日相对用量近似显示。
- **官网会调整计量，同样的用量扣的额度会突然变**（12/2 Plus 诊断）。每 100% 周额度合的 credits（每日 `totals.credits` ÷ 当天 5 小时窗口合计 × 0.15625）：
  - gpt-6-astra，11/7–11/16：约 1777。gpt-6.2-astra，11/19–11/23：约 1800，单日 1459–2115，样本只有约 43% 周额度。gpt-6.2-astra，11/24–11/25：约 1351，用量很少。gpt-6.2-astra，11/26–12/1：约 1089，单日 1062–1172，很稳定。
  - 媒体引述的 OpenAI 邮件（11/25）说 GPT-6.2 Astra 和 Sol 的部分请求之前扣得比应该的少；后续说明称和发布那周比，Astra 会快 40%、Sol 快 25% 用完额度，过去的用量不重算，其他模型不变。没找到正式公告页。实测约快 65%，差距的原因不明；11/26 之后几乎只有 6.2 Astra 的用量，没法验证其他模型有没有变。
  - credits 本身没变：11/27、11/28 按 6.2 Astra 的费率（每 1M 输入 200、缓存 10、输出 1000 credits，也就是 API 价格 × 25）从三类 Token 算出 174.1 和 347.0，官网是 172.9 和 346.4；按 6 Astra 的费率是 313.8 和 694.8。所以虽然每日明细写着 `gpt-6-astra`，实际用的是 6.2。
  - 11/28 和 12/2 两份诊断里 11/26、11/27 的数值一样，不是事后补录。
  - 12/2 03:41–04:06Z 本机日志里约 $5.7 只走了 5 小时额度的 47%，折合每 100% 周额度约 $78，和前后的 $38–45 对不上，原因不明，等官网结算后再核对。
- 模型名可能带 `-wm` 后缀，比如 `gpt-6.1-sol-wm`，它的用量和 `surface: work_mobile` 对得上，是 ChatGPT Work 移动端的同款模型，按原模型计价。

日期规则：`start_date` 和 `end_date` 都是 UTC 日期，返回的数据也按 UTC 日分桶（脚本不上报 `timezone_offset_min`）。和官网的 30 天视图一样，查询范围取「今天往前 29 天」到「今天」（UTC），一次拿到所有周期的明细，切换周期时不再请求。

另外，`daily-plugin-usage-metrics` 等分析接口会带 `data_freshness_ts` 字段，表示数据更新到什么时候，目前没用上。官网页面还会请求 `wham/usage/credit-usage-events`、`wham/usage/thread_usage/query_v2`、`wham/analytics/daily-skill-usage-metrics`、`pageConfigs/usage_limits`、`wham/usage/chatpass/apps`，都没用上。

### 额度提前重置（重置卡）

依据 2026-11-02 的真实诊断信息（Plus 账号，11/1 05:12Z 左右用了重置卡）：

- wham 的 `secondary_window` 立刻换成新周期：`reset_at` 变成重置时刻加 7 天，`used_percent` 从 0 重新算。5 小时窗口也清零了。
- `plan_limit_history` 里**旧周期还在**。结算还没到重置时刻时，`ends_at` 还是原定的结束时间，`used_basis_points` 也只结算到 `data_as_of`；新周期要等 `data_as_of` 越过它的开始时间才会出现。
- **结算越过重置时刻之后，旧周期的 `ends_at` 会改成实际重置的时刻**，有时是整秒（Team `10/26 06:11:29.562Z – 10/28 06:24:14Z`），有时带毫秒（Plus `11/1 05:12:03.281Z`，Team `11/1 06:51:23.393Z`），所以不能靠「有没有小数」来认。下一个周期要等重置后第一次使用才开始（Team `10/28 06:36:19`，隔了 12 分钟；Plus `11/1 05:12:43.83`，隔了 40 秒），中间可以有空档。5 小时窗口也在同一时刻被截断。Team 账号 3 周里有 7 个这样提前结束的周期，好几次都在 UTC 06:00 前后，原因不明。
- 旧的匹配逻辑会用「包含当前时刻」兜底，结果把旧周期当成本周期：面板显示「已结算 88.5%」，实时却只有 15%。现在只按 `ends_at ≈ reset_at` 匹配，找不到时，如果周期开始时间晚于 `data_as_of`，就按「已结算 0」处理。
- 识别提前结束的窗口（`parseHistory` 里的 `cutAt`），对应上面两种样子：`ends_at − starts_at` 比窗口长度短，就在 `ends_at` 结束；否则看在它原定结束之前，有没有同样长度的新窗口已经开始（新周期可能还没进历史，所以每周窗口还要拿 wham 的周期开始时间比）。旧周期作为单独一个周期显示，标「提前重置」；5 小时窗口在「额度窗口」里显示为「已重置」。
- 重置当天的 UTC 日里混着重置前后的用量，往往很大，因为通常是额度用完了才用重置卡。按 credits 拆开，见下面「计算口径」里的「跨周期的日子」。
- 换算比例的样本：旧周期 10/29–10/31 一共 1385.9 credits，对应 88.53%，所以 Plus 账号每 100% 周额度约 1565 credits；5 小时窗口约 236–255 credits，这个只有一个样本。
- 11/2 05:40Z 的诊断信息里（11/1 还没结算），脚本把 11/1（约 341 credits）拆成旧周期 106、新周期 235（新周期 = 实时 15% × 1565），估计旧周期最终约用了 95.3%。
- **11/2 06:06Z 结算到 11/2 00:00 之后的核对结果**：旧周期最终 100.09%（估计值 95.3%，低了 4.8 个百分点），新周期已结算 14.66%（实时 15%）。按 5 小时窗口的官方用量拆，11/1 实际是旧周期 150、新周期 191 credits。
- **credits 和额度的换算比例每天都在变**，就算几乎只用同一个模型也一样。按每天 5 小时窗口的用量算，每 1% 的 5 小时额度合 credits：10/29 2.55、10/30 2.50、10/31 2.37、11/1 2.03。11/1 那天每 100% 周额度只合约 1300 credits，比前几天的 1565 低了 17%，这就是上面低估的原因。每周额度和 5 小时额度的比例是固定的：5 小时的 1% 正好等于周额度的 0.15625%（见上面 `plan_limit_history` 的字段说明）。所以已结算的日子改为按 5 小时窗口拆（见「计算口径」），换算比例只用在还没结算的日子上，那部分天生就是估算。Team 账号的比例也一样：10/28–11/1 那个周期的 5 小时窗口合计 63984 bp，对应周额度 10000.6 bp。
- **Team 账号 11/2 06:37Z 的诊断**（9 个每周窗口、73 个 5 小时窗口，3 周里 8 次提前结束）：
  - **官网历史会缺整个每周窗口**：10/15 06:12 那个周期结束之后，直到 10/20 06:36 才有下一个每周窗口，但中间的 5 小时窗口一个不少（10/15 06:44 起，10/20 05:37 那个在 06:33:06 被截断，说明缺的那周也是提前结束的）。以前脚本把这几天的用量记成 `lost` 并跳过这一周；现在在能算出 `shortRatio` 时，由这些未被覆盖的 5 小时窗口按比例补出缺失周期（`derived: true`），缺 `shortRatio` 时仍按 `lost` 跳过。
  - 有个 5 小时窗口正好从旧周期被截断的那一刻（06:51:23.393）开始，新的每周窗口 27 秒后才开始。这种窗口的用量不能算给旧周期。
  - 5 小时窗口的 `ends_at` 偶尔比开始时间加 5 小时早不到 1 秒（`06:51:23.393 – 11:51:22.756`），不算截断（`parseHistory` 有 60 秒容差）。
  - 有一个只有 5 分钟、用量为 0 的 5 小时窗口，从周期截断那一刻开始（`10/22 16:58:02 – 17:02:59`）。
  - 历史里出现了 `codex-auto-review` 模型（代码审查，用量很小），没有公开 API 价格；还有 `gpt-6.1-terra`。官网列模型时会带用量为 0 的行，界面上不显示它们。
- 这个 Plus 账号的每日明细在 10/16 有一点用量（约 0.1 credits），历史里却没有对应的窗口，原因不明。数量很小，不影响结果。
- **周期自然结束后，新周期同样要等第一次使用才开始**（11/8 诊断）：上个周期 11/8 05:12:43 结束，新周期 08:08:36 才开始，5 小时窗口也是同一刻开始的。中间这段空档里没有用量，新周期就从空档之后的第一次使用开始。同一个周期的 `starts_at` 在 11/2 的诊断里是 `05:12:43.829`，11/8 变成了 `.682`，毫秒会变。这种天（同一个 UTC 日里上个周期结束、新周期开始）还没结算时，按「计算口径」第 2 种方法拆，上个周期可能多出几个百分点的「大约」用量，等结算越过那天就会换成准确的数。
- **Plus 账号 12/11 12:58Z 的诊断**：历史推进到 12/5，返回 63 个窗口（8 个每周、55 个 5 小时），补回了 12/1–12/3 的周期。12/1 周期已结算 38.60%，12/2 周期 34.00%，12/3 周期 34.40%；12/3 窗口的 `ends_at` 仍是原定的 12/10，脚本用 wham 当前周期的开始时间将它截到 12/6 13:08:45Z。当前周从 12/6 开始，实时 62%、已结算 0，模型按相对用量近似拆分；这符合结算滞后的语义。换算比例约 1289 credits / 100% 周额度，`shortRatio` 仍为 0.15625。12/6 的 391.4 credits 被估拆成旧周期 165、新周期 226，当前周期累计 799 credits；旧的 12/3 周期累计 1006 credits，其中 12/5–12/6 的尾段仍为估算。1289 来自最近的 12/3 与 12/2 周期的已结算样本，和上一份的 1073 不同，不能据此认定官网再次改了计量；重置当天的拆分仍需等待结算核对。
- **Plus 账号 12/13 06:25Z 的诊断**：历史推进到 12/12，仍返回 63 个窗口（8 个每周、55 个 5 小时）。12/6 周期已结算 61.98%，原定结束时间仍是 12/13，须按 wham 当前周期的开始时间截到 12/12 04:34:06Z；12/3 周期已结算 89.50%，官方结束时间已缩短到 12/6 13:08:24.676Z。换算比例约 1176 credits / 100% 周额度；12/12 的 788.8 credits 估拆成当前周期 318、旧周期 471，旧周期累计 1200 credits，其中 12/12 尾段还未结算。最早的 11/8 周期只有历史额度，30 天内没有每日明细，Token 和金额应显示「—」。
- **Plus 账号 12/17 09:00Z 的诊断**：历史推进到 12/17 00:00Z，返回 63 个窗口（7 个每周、56 个 5 小时）。12/6 周期的 `ends_at` 已缩短到 12/12 03:58:59Z，但之后的两个每周窗口全部缺失：上一周期（12/12 04:34 – 12/16 04:18）与本周期（12/16 04:18:33 起，实时 23%）都没有 `window_minutes: 10080` 记录，而 12/12–12/16 的 8 个 5 小时窗口全部存在（其中 12/16 04:18:10 比 wham 周期开始早 22 秒，在 60 秒边界容差内，还包含少量 `gpt-6-2-thinking`）。脚本利用早期每周窗口算出的 `shortRatio`（0.15625），由 5 小时窗口汇总补出本周期已结算 12.49%（12/16 的 3 个窗口，387 credits）与上一周期 37.15%（12/12–12/15 的 5 个窗口，1090 credits，含 `gpt-6.3-astra` 与 `Fast`）。同时观测到 `gpt-6.3-astra` 每 100% 周额度合约 2934–3101 credits（折合 API 约 $121），高于 12/6 以前 `gpt-6.2-astra` 的约 1174 credits。
- **Plus 账号 12/21 11:16Z 的诊断**中，历史推进到 12/21 00:00Z。12/18 00:55:06 – 12/19 21:47:54Z 的每周窗口已提前重置，用量与明细都是 `null`。5 个短窗口合计 30486.120201 bp，乘历史比例 0.15625 得到周额度的 47.63456%。首个短窗口到 12/18 06:29Z 才开始，不能据此改写本周期开始时间。12/20 新周期的首个短窗口用量也为 `null`，官网周总量仍为 2186.940781 bp。12/12 的周记录依旧缺失，按这次返回的窗口可补出约 79.60%。
- **Plus 账号 12/27 14:43Z 的诊断**：历史推进到 12/27 00:00Z，共 73 个窗口，新出现 12/25（17.33%，提前重置）与 12/26（14.99%，提前重置）两个周期，`shortRatio = 0.15625`，`per100 = 2817`（与 12/20–12/26 的 `gpt-6.3-astra` 单周期换算 2807–2819 一致）。`12/03` 的每日明细里有极小量 `other`，对应 `12/03 07:51Z` 窗口里的 `unknown`（0.7 bp），脚本现已将 `other` 归一为 `unknown`，且未知价格权重 ≤1% 时不再把同日已定价模型标为 `fallback`。`12/18` 与 `12/20` 已结算周期中，每日明细仍记作 `gpt-6.2-sol`，官网历史则出现 `gpt-6-2-chat-thinking`（125.2 bp、276 bp）；已结算旧周期中官网未列出的模型行改提示「官网该周期的限额历史里没有这个模型」。15:07Z 复测确认 `/backend-api/wham/rate-limit-reset-credits/history` 返回 `{events: [{id, kind: "used", occurred_at}], window_start, as_of, next_cursor}`，仅含手动用卡的 3 条记录（`12/01`、`12/06`、`12/25`，均与对应周期带毫秒的 `ends_at` 差约 0.1–0.2 秒），其余 8 次整秒提前结束不在其中。

**Plus 账号 2027-01-01 12:02Z 的诊断**：历史结算停在 12/31 00:00Z，wham 的新周期为 1/1 01:40:25 – 1/8 01:40:25Z，实时 2%、已结算 0，模型额度按每日相对用量近似。12/30 周记录仍保留原定结束时间 1/6 06:53Z，须按新周期开始截到 1/1；它的 8.15% 只代表已结算部分，`accounting_complete: true` 不能说明尾段完整。12/31 的 1022.0033 credits 尚未结算，以最近样本约 2925 credits / 100% 周额度估算尾段约 34.9%，旧周期合计显示大约 43.1%。不能把旧周期结算或当前实时读数当成旧周期完整用量。14 个周期中，12/18 的空周用量与缺失的 12/12 周记录仍分别由短窗口补出 47.63% 和 79.60%。重置卡列表为空，手动用卡历史只有 12/25、12/6 两条，其他提前结束仍不能靠卡历史还原。

## 计算口径

- **周期列表**（`buildCycles`）：当前周期来自 wham（`cycleRange`），过去的周期来自官网历史里的每周窗口，被提前重置截断的按 `cutAt` 结束。当 `plan_limit_history` 缺少本周期或相邻已知周期之间的每周记录，但有对应的 5 小时窗口且从历史算出 `shortRatio` 时，按 5 小时窗口之和 × `shortRatio` 补出已结算额度、各维度占比与缺失周期（标记 `derived: true` 并在界面提示）；按 5 小时窗口被截断（`cutAt`）或满 7 天分段，零用量的 5 小时窗口忽略。按开始时间倒序排，`state.index` 是正在看的那个，0 是当前周期。开始时间早于 30 天明细范围的周期标 `partial`：Token 和金额不全，不显示推算。如果它的用量全在 30 天之前，就只有官网的额度数据，金额和 Token 显示「—」。
- **实时已用** `live`：wham 每周窗口的 `used_percent`。它是整数，比已结算少不到 1 个百分点时改用已结算（`buildCycles` 里的 `rounded`），否则主数字会比已结算还小、图例加起来超过 100%；少得更多说明周期匹配错了，照原样显示，`dev/preview.js` 会报出来。`usedRatio` 只把下限截为 0、不把上限截为 1，因此超过 100%（如 105%）时主数字、图例、`pending` 与额度条按比例一致展示。过去的周期没有实时值，`live` 就等于已结算。每日数据只接受真实存在的 `YYYY-MM-DD` 日期，非法日期行直接跳过，避免 `Date.UTC` 自动进位把其他日期的用量拆进来。
- **已结算** `settled` 取这个周期的 `used_basis_points / 10000`，截至 `data_as_of`。每周记录有起止时间但用量为空时，保留该记录及其 `cutAt`，按相同的 `shortRatio` 规则汇总 5 小时窗口的用量与各维度，标为 `derived`。每周记录或短窗口标明数据可能不完整时保留提示。算不出比例、没有正用量的短窗口或有短窗口明确缺失用量时，不把该周当成零用量，跳过这个换算样本。过去周期的额度显示「—」，当前周期仍显示实时值。只要有 `data_as_of`，金额和 Token 仍按截止时间拆分。
- **5 小时窗口用量为空**时，`activeShortsIn` 排除这一组，避免 `shortToWeekly` 用不完整的分母推高比例。官网周总量有数字时照常使用。跨周期的 UTC 日如果有重叠的短窗口用量为空，就按这些窗口与各段的重叠时长估拆，仍扣除 `lost`。
- **周期自然结束时**，一个 5 小时窗口可能含有前后两期的用量。补算周额度时按短窗口的开始时间归属，遇到跨周时在面板提示。将 11/22 周记录的用量临时置空验证，11/22 09:44–14:44Z 的窗口跨过新周期起点 12:58Z，补算为 96.63%，比官网的 97.90% 少约 1.27 个百分点。官网给出周总量时，优先使用该数值。
- **尚未结算** `pending`：当前周期是 `live - settled`。过去的周期如果结束得比 `data_as_of` 晚（比如刚用了重置卡），用分给它的、还没结算那几天的 credits ÷ `quota` 估出来，`live = settled + pending`，界面上加 ≈、主数字前写「大约」。但如果 `settled + 估算值 > 125%`（`estOverflow`，例如 12/10 诊断里官网历史停在 12/2 导致漏掉 12/2–12/6 的重置周期，12/1 周期吞进两周 2050 credits、估出 191%），说明中间可能漏掉了未结算的重置周期，放弃估算，按已结算值显示并记作 `atLeast`、给出提示。算不出 `quota` 时也只显示已结算，并说明之后的用量还没算进来。`data_as_of` 到周期结束之间有哪天连每日明细都没有（当天的明细常常还没出来），那天的用量估不出来，同样记作 `atLeast`：没有估算值时主数字前写「至少」、图例写「最多剩」，有估算值时说明没有明细的日子还没算进来。12/2 的例子：面板显示 30.9%，本机 Codex 日志里的实时读数到过 38%。
- **模型占周额度**：直接用官网 `breakdowns.model` 的数值。同一模型的 Standard、Fast 两行，按每日 breakdown 中这个模型在本周期内各速度的 credits 比例拆开。只在官网数据里出现的模型，补一行，没有 Token 数据。只在每日数据里出现、官网没有的模型（通常是还没结算的用量），占周额度显示「—」、不分摊，保证合计等于已结算。
- **个人账号的 Token 分配**：每天只有 Token 合计，按下面的方法分到各模型（见 `tokenShares()`）：
  1. 先用当天三类 Token 的比例 `mix`，算出每个模型的综合费率 `rate_i = mix · price_i`。
  2. 每个模型的权重 = 它当天的 credits ÷ `rate_i`。
  3. 价格未知的模型，改用已知模型的平均费率（标记为 fallback）。
  4. 按权重分配整数 Token，余数用最大余数法补齐（见 `splitInteger()`）。
- **金额**：Token 数 × 每百万价格。速度倍率按 Codex 订阅额度口径（定价页的「Included usage」一列，不是 API 或购买 credits 的倍率），每个模型单独写在 `PRICES` 里：gpt-6.3-astra 是 Fast 2 倍，目前不支持 Ultrafast；gpt-6.2-astra、gpt-6.2-sol 是 Fast 2 倍、Ultrafast 6 倍；gpt-6-astra、gpt-6.1-sol 是 Fast 2.5 倍、Ultrafast 8 倍；其余 gpt-6 系列只有 Fast 2.5 倍。
- **整周推算**：已结算日子中有 Token 数据那部分的金额，除以 `settled × coveredShare`，也就是用满一周额度大约值多少。过去的周期显示为「整周额度约合」。
- **用量单位**（`unitsOf`）：拆分和换算都用每日 breakdown 里各模型的相对 credits 之和。同一次查询里它和绝对 credits 成正比，而且 Team 账号只有它；绝对 credits 只用来在诊断信息里换算成人能看懂的数（`creditScale`）。
- **换算比例** `quota`（每 100% 周额度合多少单位，`estimateQuota`）：只看 30 天明细能完整覆盖的周期，从最近的往前取，`settled` 合计达到 `QUOTA_SAMPLE`（0.5）就停，用这些周期里已结算整天的用量合计 ÷ `settled` 之和。v1.7 及以前取全部周期，官网 11/25 前后更正计量后，30 天平均是 1476，实际只有约 1070，会把未结算的尾段低估约 27%。门槛不能太小，单日比例本来就会差 20% 左右；计量在一个周期中间变化时，结果仍会混着变化前的用量（11/28 那份诊断算出 1417）。最早那天如果还混着更早周期的用量，按 `dayShares` 的比例扣掉。比例每天在变（见上面「额度提前重置」），所以只在不得不用的地方用它。不要改成「逐个丢掉第一天被污染的周期」：周期首尾相接时会一路丢光。
- **跨周期的日子**（`assignDays`）：一个 UTC 日可能跨两个周期。**从最近的一天往回分**，分到某个跨周期的日子时，后一个周期其余几天都已经分完：
  1. 那天已结算：按官网 5 小时窗口的用量拆（`dayShares`，方法记为 `5h`），每个模型按它自己在各段窗口里的额度单独拆。不经过换算比例，所以不受比例每天变化的影响。
  2. 还没结算、后一个是当前周期：分到 `live × quota − 它其余日子的用量`，各模型同比例（方法记为 `credits`）。这是估算，11/1 实测把旧周期低估了 4.8 个百分点。
  3. 都不行（没有窗口记录，或还没结算又不是上面那种）：按时长估（方法记为 `time`，界面上会提示）。
  不要改成从最早往后推：第 2 种要用到后一个周期其余几天的用量，而最早那个周期的明细不全。
- **`usageIn` / `dayShares`**：5 小时窗口从第一次使用才开始计时，用量只会落在窗口里。一段时间里的用量 = 和它重叠的每个窗口的 `used_basis_points`（和各模型的 `basis_points`）× 重叠时长 ÷ 窗口时长，窗口只算到 `data_as_of`、被重置截断的算到 `cutAt`。一天按周期切成首尾相接的几段：周期自然结束后 5 小时窗口还会继续走，但下个周期开始前不会有用量，所以这段空档算前一个周期的（不这样做，跨边界的窗口会少算给前一个周期，`--month` 里差到 2.5%）。在周期结束那一刻或之后才开始的窗口不算给这个周期。不属于任何已知周期的用量记作 `lost`，拆出来丢掉：第一个已知周期开始之前的那段（历史里没有的更早周期），和最后一个周期结束之后才开始的窗口（历史里缺了的周期）。`estimateQuota` 也逐天扣掉 `lost`，并跳过没有任何周期的日子，否则缺掉的那周会让换算比例偏高。跨午夜的窗口按时长摊到两天，这是剩下的主要误差来源。
- **用完时间**：`start + 已过时间 / live`。只有在时间已过超过 2%、用量超过 1%、并且算出的时间早于重置时间时才显示。按平均速度外推可能比 5 小时窗口允许的还快（比如周期刚开始就把一个窗口用满了），所以还要算「之后每个 5 小时窗口都用满」时最早什么时候用完（`shortCeiling`：当前窗口还剩的额度，加上从它重置起每个窗口 `shortRatio`），两者取晚的；被它限制时界面改说「就算每个窗口都用满，周额度最早也要……」。`shortRatio` 由 `shortToWeekly` 从官网历史里算：每个每周窗口的已结算 ÷ 在它里面开始的 5 小时窗口之和（按开始时刻归属，边界误差 60 秒），去掉大于 1 的（窗口不全），取中位数。读不到历史时不加这个限制。到重置时大约用掉多少也按同样的上限封顶。
- **5 小时额度用完时**（`shortWindow.used >= 1` 且还没到重置时刻，`buildView` 的 `blocked`），用量节奏那句话先说「5 小时额度已用完，几点恢复」，后面的周额度预测改说「周额度」。
- **读不到官网历史时**：模型占周额度改用「credits 占比 × live」近似，界面上加 ≈ 号并显示提示。
- **新周期还没结算过时**（`settled` 为 0，官网也没有模型数据）：同样用「credits 占比 × live」近似，加 ≈ 号。`buildView` 返回的 `quotaApprox` 和 `quotaTotal` 就是给这种情况和上一种情况用的。

价格表 `PRICES` 在脚本顶部，需要手动维护。如果面板上出现带 * 的金额、或「没有公开 API 价格」的提示，说明有新模型，需要补价格。价格来源：<https://developers.openai.com/api/docs/pricing>，以及各模型页 `https://developers.openai.com/api/docs/models/<id>`；哪些模型支持哪种速度见 <https://learn.chatgpt.com/docs/agent-configuration/speed>，倍率在 <https://learn.chatgpt.com/codex/pricing> 的「Speed multipliers」一节。gpt-5.6-sol 在 2026-11-30 之前是促销价 4 / 0.4 / 20，表里写的是原价。

2026-12-13 核对 [GPT-6.3 Astra 模型页](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 与上述定价页：每百万 Token 输入 $8、缓存输入 $0.40、输出 $40；Fast 为 2 倍，不支持 Ultrafast。脚本沿用标准短上下文价格；每日统计没有单次请求的上下文长度，也没有独立的缓存写入 Token，无法还原长上下文或缓存写入的 API 差价。

## 已知问题与可以做的事

- Team 模式的用量单位全靠 `daily-token-usage-breakdown`。它读不到时，跨周期的日子只能按时长估，换算比例也算不出来。
- 如果官网历史缺少某个周期的每周记录，且中间连一个官方每周窗口都算不出 `shortRatio`，该缺失周期仍会跳过；另外若缺失区间内无活跃 5 小时窗口时发生了多次提前重置，无法从 5 小时窗口分出具体重置时刻。
- `codex-auto-review`、`other` 没有公开价格，有 Token 时金额会带 *。
- Chrome / Firefox 上的脚本管理器没测试过。
- 拿不到当天还没结算的那部分用量按模型怎么分（`plan_limit_balance_history` 返回 404）。
- 换算比例每天会差 20% 左右，所以「重置当天还没结算」时，旧周期的「大约」用量和当天的拆分都可能差几个百分点，等结算越过那天就会换成准确的数。比例算不出来时，退回按时长估。
- `describe()` 会把 24 个字符以上、带数字或大写字母的枚举值误当成 ID 打码（全小写、下划线连起来的不打码）。链接只保留域名。JWT（含点分隔）、带 `=` 结尾的 base64 和句子里内嵌的长 token 都会被 `redactText` 打码；历史摘要的模型键、原始时间字段与每日模型键也按同一规则处理，`formatSample` 的 `path` 与页面地址统一脱敏 query 参数、邮箱和 UUID。
- 「用完时间」的 5 小时上限依赖从历史里算出的比例，Pro 账号的比例还没用真实数据验证过（诊断信息里看 `computed.shortRatio`）。
- 可以考虑的改进：
  - 显示 `data_freshness_ts`，告诉用户明细更新到了什么时候。
  - 跨午夜的 5 小时窗口现在按时长摊到两天，可以结合相邻两天的用量拆得更准。
  - 增加英文界面。
  - 缓存上一次的结果，打开面板时先显示旧数据再刷新。
