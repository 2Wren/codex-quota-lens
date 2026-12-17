# 开发与验证

这里保留脚本结构、预览夹具依据和发布步骤。日常约束见 [AGENTS.md](../AGENTS.md)，数据逻辑见 [接口与计算参考](data-semantics.md)。

## 代码结构

文件内部按以下顺序组织，没有分隔注释，靠函数名定位：

1. 常量：`PRICES`、`COLORS`、`SOURCE_LABELS`
2. 格式化工具：`fmtPct`、`fmtTokensAs`、`fmtTime` 等
3. 模型与价格：`priceFor`、`usdFor`
4. 接口与登录：`fetchToken`、`api`、`resolveAccountId`
5. 限额窗口：`pickWindows`、`cycleRange`、`usedRatio`
6. 每日数据：`buildTeamDays`、`buildPersonalDays`、`loadDaily`
7. 官网历史：`loadHistory`、`parseHistory`、`shortToWeekly`
8. 周期：`buildCycles`、`usageIn`、`dayShares`、`unitsOf`、`creditScale`、`estimateQuota`、`splitDay`、`assignDays`
9. 汇总：`aggregateModels`、`shortCeiling`、`buildView(data, index)`、`load`。`load` 一次取回全部数据，`buildView` 给出某个周期界面所需的全部数据，渲染层只读它。
10. 渲染：`renderNav`、`renderHero`、`renderModels`、`renderWindows` 等，全部用字符串模板拼接。**插入任何接口数据前都要经过 `esc()` 转义。**
11. 诊断：`describe`、`exportDiagnostics`
12. 样式：`STYLE` 常量
13. 挂载与交互：`fitPanel`、`state`、`renderState`、`open`、`showCycle`、`onRootClick`、`ensureUI`。从按钮打开时回到当前周期，点「刷新」时停在正在看的周期；切换周期时加 `ql-static` 类，不重放额度条动画。

注释只写接口特性这类不看代码就想不到的事，不写分节标题。

## 调试与验证

```bash
node --check codex-quota-lens.user.js          # 语法检查
node dev/check-amounts.js                       # 金额与 Token 拆分、完整性提示
npm i --no-save playwright && npx playwright install chromium   # 首次使用前安装
node dev/preview.js                             # 桌面浅色
node dev/preview.js --mobile --dark             # iPhone 深色
node dev/preview.js --no-history                # 模拟官网历史读取失败，走近似值路径
node dev/preview.js --reset                     # 本周期中途提前重置，重置当天还没结算（可以和其他参数组合）
node dev/preview.js --settled                   # 同一次重置，结算越过重置时刻之后
node dev/preview.js --month                     # 生成的一个月用量，对照真值核对每个周期分到的 credits
node dev/preview.js --team                      # Team 账号，8 个提前结束的周期，历史里缺了一周
node dev/preview.js --limited                   # 周期自然结束后新周期刚开始，5 小时额度已用完
node dev/preview.js --shift                     # 12/2 诊断，官网调整计量后换算比例变小，上个周期末尾没有明细
node dev/preview.js --stale                     # 12/10 诊断，官网历史停更 8 天、漏掉重置周期，超上限回退「至少」
node dev/preview.js --catchup                   # 12/11 诊断，历史推进到 12/5，补回重置周期，核对跨周期拆分
node dev/preview.js --astra                     # 12/13 诊断，新增 6.3 Astra，核对 12/12 重置当天的拆分
node dev/preview.js --gap                       # 12/17 诊断，历史缺少 12/12 与 12/16 两个每周窗口，由 5 小时窗口补全
node dev/preview.js --readme                    # 重新生成 README 截图
```

`dev/preview.js` 会把所有接口换成模拟数据，时钟固定在数据对应的那一刻。默认场景按 2026-10-31 的诊断信息和 v1.1 的 README 截图重建，补了上个周期 10/22–10/29 的每日数据（Pro 每 100% 合 10000 credits）；`--reset` 场景用的是 2026-11-02 05:40Z 的诊断信息，11/1 只有合计是真的，各模型怎么分是编的；`--settled` 用的是 06:06Z 的诊断信息（旧周期结算完 100.09%、新周期 14.66%），11/1 应拆成旧周期 150、新周期 191 credits；`--month` 按真实规则（窗口从第一次使用开始计时、重置卡、换算比例每天在 0.85–1.15 倍之间浮动）生成一个月的用量，会打印每个周期分到的 credits 和真值的差，正常应在 0.5% 以内，误差主要来自跨午夜的 5 小时窗口；明细不全的周期只和 30 天内那部分比；`--team` 用的是 Team 账号 11/2 06:37Z 的诊断信息，所有窗口和每天的 Token 合计是真的，每日明细的相对值是把 5 小时窗口的用量摊到每天编出来的（窗口里越靠前用得越多），真值按同样的单位比，除了 6.4% 那个小周期（差 7.7%，跨午夜的窗口），其余都在 1% 以内；`--limited` 用的是 Plus 账号 11/8 10:08Z 的诊断信息（11/2 之后的 5 小时窗口和各维度、每日明细各模型的相对值、每天的 credits 和 Token 合计是真的，每周窗口由 5 小时窗口 × 0.15625 推出），时钟拨到 11:45Z 让时间进度过 2%，应显示「5 小时额度已用完，21:09 恢复。之后就算每个窗口都用满，周额度最早也要 11/9 22:09 才会用完」，换算比例 1573（只取 11/1 那个周期，v1.7 及以前取 30 天平均是 1550）、上个周期 1059 credits、旧周期 1536，11/1 拆成 150 和 191，后三项都和真实诊断一致；本周期还没有每日明细，模型合计的核对会跳过。诊断信息里的 `computed.shortRatio` 在真实数据的夹具里都应是 0.15625（`--month` 按构造是 0.15，默认夹具的 5 小时窗口是编的，不用管）。`--shift` 和 `--stale` 是同一个 Plus 账号（`plusScenario`），分别用 12/2 06:56Z 和 12/10 06:18Z 的诊断信息，窗口和每天的 credits、Token 合计是真的，三类 Token 的比例是编的，所以金额和真实面板有出入；换算比例应是 1073（按 30 天平均是 1476）。`--shift` 下上个周期应显示「这个周期至少用了 30.9%」「最多剩 69.1%」；`--stale` 下官网历史仍停在 12/2、漏掉 12/2–12/6 重置周期，12/1 周期累计约 2050 credits（超出单周期上限），应放弃估算并同样显示「这个周期至少用了 30.9%」与超上限提示。每次都会用 ‹ 翻遍所有周期，逐个打印、核对、截图（`*-older*-panel.png`）。时钟只替换 `Date`，不要换成 `page.clock`：它会把 `performance.getEntriesByType` 一起换掉，诊断信息里就看不到请求记录了。它会打印面板上的关键文字和页面报错，并把截图和导出的诊断信息存到 `dev/out/`。它会自动检查三件事：模型合计是否等于已结算（或近似时等于实时），已结算有没有超过实时（超过说明周期匹配错了），诊断信息里有没有泄露账号 ID、凭证和邮箱。**每次改界面都要跑一遍，然后打开截图亲眼看看**，桌面、手机、深色三种至少各看一次。改了数据逻辑，要确认每个周期的模型占周额度合计仍然等于已结算（默认夹具下本周期 41.1%、上个周期 96.2%），并跑一遍 `--month`。zsh 里用循环跑多个参数组合时，变量要写成 `${=f}`，否则不会按空格拆开。

真实接口只能在用户的浏览器里验证。需要真实数据时，请用户打开面板，点底部的「导出诊断信息」，把内容贴过来。诊断报告会列出页面实际请求过的 backend 地址（来自 Resource Timing），ChatGPT 改版后，先拿它对比找出新接口。拿到新的响应结构后，同步更新 `dev/preview.js` 里的夹具数据。

`--catchup` 延续 `--shift` / `--stale` 的 Plus 账号，固定在 12/11 12:58Z。历史截止 12/5，包含 8 个每周窗口与 55 个 5 小时窗口；当前周实时 62%、已结算 0，应走模型近似分配。换算比例约 1289，12/6 拆成旧周期 165、新周期 226 credits，当前周期累计 799、上个周期 1006 credits，上个周期应恢复「大约」估算，不能再触发超上限回退。预览会自动核对换算比例、9 个周期的累计用量及 12/6 拆分；诊断里的模型相对值与部分窗口只有小数舍入后的值，累计 credits 允许相差 2。12/5–12/7 的三类 Token 来自接口抽样，其余日期只知道合计，沿用旧夹具的三类比例，所以金额没有真实值可供比较。参考语义及具体数值见 [接口与计算参考](data-semantics.md)。

`--astra` 延续同一账号，固定在 12/13 06:25Z，历史截止 12/12。沿用 `--catchup` 的旧窗口与 Token 明细，补入新诊断的窗口和每日模型相对值。当前周实时 27%、已结算 0，只应显示 `gpt-6.3-astra`，额度合计为近似 27%，金额应能按公开价格折算。新模型在之前日期的零用量行不应生成模型行。换算比例约 1176，12/12 拆成当前周期 318、旧周期 471 credits；9 个周期的累计用量分别约为 318、1200、1076、469、446、560、1292、1512、0。预览自动核对窗口数量、模型计价、周期用量和重置当天拆分。12/12 只知道三类 Token 合计 45,873,113，分项比例为合成值；其他未抽样日期及部分窗口也只有舍入值，金额没有真实值可供比较，累计 credits 允许相差 2。可组合 `--mobile --dark` 或 `--no-history` 验证手机、深色和降级路径。

`--gap` 延续同一账号，固定在 12/17 09:00Z，历史截止 12/17 00:00Z，返回 63 个窗口（7 个每周、56 个 5 小时）。12/6 周期的结束时间已缩到 12/12 03:58:59Z，但 12/12 与 12/16 两个每周窗口缺失、8 个 5 小时窗口全部存在。脚本应由 5 小时窗口按 `shortRatio`（0.15625）补出本周期已结算 12.49%（387 credits，含 `gpt-6-2-thinking`）与上一周期 37.15%（1090 credits，含 `gpt-6.3-astra` 标准与 Fast），换算比例约 1976，9 个周期用量分别约为 387、1090、728、1076、469、446、560、1292、808，且 12/12、12/16 均不误标跨周期。12/11–12/13 三类 Token 来自接口抽样，12/14–12/16 仅知 Token 合计，分项比例为合成值。`--team` 同样会补出缺失的 10/15 06:44 – 10/20 06:33 周期（94.65%）。

## 发布流程

1. 同时改 `@version` 和 `VERSION`。
2. 运行 `node --check` 和 `dev/preview.js`，看截图。
3. 功能有变化就更新 README；界面有变化就运行 `--readme` 重新生成截图。
4. `git commit -m "v1.2：改了什么"`，然后 `git push`（remote 用 SSH：`git@github.com:2Wren/codex-quota-lens.git`）。
5. 可选：`gh release create v1.2 --notes "改了什么"`。
