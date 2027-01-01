# Codex 额度透镜

在 ChatGPT 的用量页里看清 Codex 的周额度：用了多少、还剩多少、照这个速度什么时候用完，以及额度都花在了哪些模型上。

<p align="center">
  <img src="docs/screenshot.png" width="420" alt="浅色模式截图">
  <img src="docs/screenshot-dark.png" width="420" alt="深色模式截图">
</p>

## 能看到什么

- **实时已用与官网已结算**：官网的用量历史按 UTC 整点结算，比实时数字滞后。面板把两者分开显示，差值就是还没结算的部分。
- **用量节奏**：额度条上标出本周时间已经过去多少，并按当前速度估算额度什么时候用完（不会早于 5 小时额度允许的最快速度）。5 小时额度用完时，会先告诉你几点恢复。
- **各模型占周额度**：直接取官网「套餐用量历史」的数据，同一模型的 Standard 与 Fast 分开列。百分比只计已结算用量；有未结算用量时，金额下方列出提示，展开可查看 Token 和计算式。
- **折合 API 价格**：按 OpenAI API 公开价格折算已统计的 Token，并用已结算部分推算整周，注明推算依据的额度比例。点任意模型可以看到计算过程。
- **按周期查看**：用 ‹ › 切换过去 30 天里的每个周期，看每周用了多少、花在哪些模型上。用额度重置卡提前结束的周期会单独列出，标「提前重置」。
- **更多细节**：5 小时窗口、历史额度窗口、用量来源（包括记忆整理这类后台任务）、每日明细。
- 采用苹果系统风格的排版与控件，支持深色模式，适配手机触控。

## 安装

### Safari（Mac、iPhone、iPad）

1. 在 App Store 安装 [Userscripts](https://apps.apple.com/app/userscripts/id1463298887)。
2. 打开 Userscripts，设置一个脚本文件夹，把 `codex-quota-lens.user.js` 放进去。
3. 在 Safari 的扩展设置里启用 Userscripts，并允许它访问 chatgpt.com。

### Chrome、Edge、Firefox

安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)，然后打开[这个链接](https://raw.githubusercontent.com/2Wren/codex-quota-lens/main/codex-quota-lens.user.js)，扩展会弹出安装页面。脚本没有用到任何扩展专有的 API，但目前只在 Safari 上测试过。

脚本里写了更新地址，发布新版本后脚本管理器会自动提示更新。

## 使用

登录 ChatGPT，打开 <https://chatgpt.com/settings/usage>，点右下角的「Codex 额度」。

面板内按 `←` / `→` 切换周期，按 `R` 刷新，按 `Esc` 关闭。刷新时保留当前周期；刷新失败会继续显示上次读取的数据，并提示重试。

## 数据来源

脚本只在你的浏览器里运行，用你当前的登录状态请求 chatgpt.com 自己的接口：

| 接口 | 用途 |
| --- | --- |
| `/backend-api/wham/usage` | 实时已用比例、窗口重置时间 |
| `/backend-api/wham/accounts/check` | 账号 ID，查询官网用量历史时要带上 |
| `/backend-api/wham/usage/plan_limit_history` | 官网「套餐用量历史」（最近 30 天）：每个周期的起止、已结算比例、各模型与来源的占比 |
| `/backend-api/wham/usage/daily-token-usage-breakdown` | 每天各模型的相对消耗 |
| `/backend-api/wham/analytics/daily-workspace-usage-counts` | 每天的 Token 合计 |
| `/backend-api/wham/usage/daily-workspace-user-token-usage-breakdown` | Team 工作区的模型级 Token |
| `/backend-api/wham/rate-limit-reset-credits` | 只在导出诊断信息时请求，记录手上的额度重置卡 |
| `/backend-api/wham/rate-limit-reset-credits/history` | 只在导出诊断信息时请求，探测已用重置卡历史 |

这些都是 ChatGPT 网页自己使用的非公开接口，没有官方文档，随时可能变化。

## 估算说明

- 个人账号的每日统计只有 Token 合计。一天里用了多个模型时，脚本按各模型的费率把合计反推分配到每个模型，所以模型级的 Token 和金额是估算值。
- 金额按 OpenAI API 标准价折算，Fast 按 2 到 2.5 倍、Ultrafast 按 6 到 8 倍（看模型，Codex 订阅额度口径）。它只是等价参考，不是账单。价格表在脚本开头的 `PRICES` 里，来源是 [OpenAI API 定价](https://developers.openai.com/api/docs/pricing) 和 [Codex 速度说明](https://learn.chatgpt.com/docs/agent-configuration/speed)。
- 已支持 GPT-6.3 Astra：每百万 Token 输入 $8、缓存输入 $0.40、输出 $40，Fast 按 2 倍折算；目前不支持 Ultrafast。
- 已统计 API 折合金额以已有 Token 明细为准；有未结算用量时，数字下方列出已结算与未结算拆分（模型行显示「含未结算」或「未结算」）。两部分按官网结算截止时间划分，模型明细展开后也按同一时间拆分。每日明细可能晚于实时额度更新，因此未结算金额不一定覆盖全部未结算用量，不能直接用合计金额除以实时已用比例推算整周。读不到结算截止时间时，不拆分金额。
- 整周额度约合 = 已结算时段的金额 ÷ 同一时段的已用比例。数字下方注明用于推算的周额度比例；结果仅代表这部分用量的模型、速度和缓存比例。没有官网历史时，改用已统计金额除以实时比例粗估，可能偏低。
- 官网提示部分用量不可用的窗口标为「数据可能不完整」，不表示只是等待核算，也不保证之后会补齐。每周窗口有这一标记时，面板也会提示已结算额度与整周推算可能受影响。
- 官网有时会漏掉整条周记录，或只返回起止时间。脚本会保留已知的周期边界，用对应的 5 小时窗口和从其他周期算出的比例补出已结算额度与模型占比。如果一个窗口跨了两个周期，补算结果可能有偏差，面板会提示。
- 过去周期的用量无法补算时显示「—」，仍可查看已有的每日明细。单个 5 小时窗口的用量为空时也显示「—」。如果官网提供了周总量，仍采用该数值，包括明确返回的 0。
- 每日明细按 UTC 日统计，一天可能跨两个周期，比如用了重置卡的那天。已结算的部分按官网 5 小时窗口的用量拆开；还没结算的只能估算，界面上标「大约」或 ≈，等官网结算后会换成准确的数。过去的周期如果还没结算完，缺每日明细或期间漏掉了重置周期导致无法估算，界面上写「至少用了」。
- 每日明细最多查 30 天。最早那个周期如果开头超出了这个范围，它的 Token 和金额不全，不做推算。

## 隐私

脚本不收集、不上传任何数据，只和 chatgpt.com 通信。页面底部的「导出诊断信息」会生成一段文本，邮箱、ID 等字段已经打码，只有你手动复制它才会离开浏览器。

## 出问题了

ChatGPT 改版后脚本可能失效。打开面板，点底部的「导出诊断信息」，复制内容后[提一个 issue](https://github.com/2Wren/codex-quota-lens/issues)。

## 声明

这是个人项目，与 OpenAI 没有任何关联。

## 许可

[MIT](LICENSE)，作者 Wren。
