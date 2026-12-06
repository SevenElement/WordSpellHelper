# Boss 加赛实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在普通答题结束后加入红色 WARNING 闪屏和不限题数的 Boss 加赛，直到 Boss 被击败或蓝队基地失守。

**Architecture:** 战斗引擎增加 Boss 单位、攻击参数和 Boss 胜负原因。页面在普通题结束时进入短暂警告状态，随后停止普通敌兵波次并循环试玩词库；答对继续派兵，Boss 和基地血量决定结局。

**Tech Stack:** 原生 JavaScript 模块、Canvas、HTML/CSS；继续使用现有图片和单文件构建脚本，不加运行库。

**Spec:** `docs/superpowers/specs/2026-11-29-boss-stage-design.md`

## Global Constraints

- Boss 在普通题全部答完后登场，作为不限题数的独立加赛。
- Boss 登场前战场画布显示半透明红闪约 1.4 秒，答题区和页面其他部分可见；显示 “WARNING” 和“Boss 来袭”，期间暂停战斗和答题倒计时。
- Boss 初始值：普通兵体型的 1.7 倍、12 点血、普通兵 65% 的速度、每 1.2 秒攻击一次、每次造成 2 点伤害。
- Boss 战沿用每题 20 秒出兵时间；答对派一名蓝兵，错答或超时不派兵。
- 独立试玩的八个词在 Boss 阶段随机排序并循环；正式练习模块保持不变。
- 不增加或运行自动化测试；用脚本语法检查和单文件生成作为实现检查。

## Review Focus

- WARNING 期间手动暂停或切到后台时，警告计时和战斗都保持暂停；半透明闪屏仅覆盖战场画布。
- Boss 被击败时显示 Boss 胜利结果；蓝队基地先归零时显示基地失守。
- Boss 阶段跨过八个词后仍能继续出题，且题号继续增加。
- 答错、揭晓或超时不会派兵；答对只派一个兵。
- Boss 出现后不再生成普通敌兵；已在场的小兵仍按原规则战斗。

---

### Task 1: 扩展战斗引擎支持 Boss

**Files:**
- Modify: `prototype/five-lane-study/battle-engine.mjs`

**Interfaces:**
- Produces: `Battle.spawnBoss() -> Unit | null`，生成橙队 Boss，属性为 `kind: 'boss'`、`hp/maxHp: 12`、`attackDamage: 2`、`attackPeriod: 1.2`、`speed: RULES.speed * 0.65`。
- Produces: `Battle.enterBossStage() -> void`，停止后续普通敌兵波次，并启用 Boss 胜负规则。
- Produces: `Battle.endReason`，取值 `bossDefeated`、`baseLost`、`baseVictory` 或 `draw`，供页面显示正确结局。

- [x] **Step 1: 为单位增加可选攻击伤害、攻击间隔、移动速度和种类字段**，普通兵默认值不变。
- [x] **Step 2: 实现 `spawnBoss()` 和 `enterBossStage()`**，Boss 从敌方一端出发，普通敌兵不再刷新。
- [x] **Step 3: 用攻击者的伤害字段结算小兵和基地受击**；普通阶段双方基地仍决定胜负；Boss 阶段忽略敌方基地血量，只由 Boss 血量和蓝队基地血量决定胜负。Boss 被击败时蓝队获胜，蓝队基地归零时 Boss 获胜，同时归零时记录平局。
- [x] **Step 4: 运行 `node --check prototype/five-lane-study/battle-engine.mjs`**，确认模块语法有效。

### Task 2: 接上警告、Boss 问题循环和胜负流程

**Files:**
- Modify: `prototype/five-lane-study/app.js`
- Modify: `prototype/five-lane-study/index.html`

**Interfaces:**
- Consumes: `Battle.spawnBoss()`、`Battle.enterBossStage()` 和 `Battle.endReason` from Task 1。
- Produces: 状态 `bossWarning`、`bossAnswer` 和 Boss 题号展示 `Boss 加赛 · N`。

- [x] **Step 1: 普通题答完后切到 `bossWarning`**，在战场画布上显示半透明警告 1.4 秒；该状态不推进战斗，也不扣答题时间。
- [x] **Step 2: 警告结束后进入 Boss 阶段**，呼叫 `enterBossStage()` 和 `spawnBoss()`，并把顶部右侧的敌方基地显示换成 Boss 名称和血量。
- [x] **Step 3: 添加随机题目顺序循环**，每轮使用 Fisher–Yates 洗牌；循环边界避免连续重复同一个词。
- [x] **Step 4: Boss 阶段沿用 20 秒单题倒计时和当前答题结果**；答对派兵后马上显示下一题，错答或揭晓不派兵。
- [x] **Step 5: 根据 `endReason` 显示 Boss 被击败、基地失守或平局，并在结局后关闭答题选项。**
- [x] **Step 6: 运行 `node --check prototype/five-lane-study/app.js`**，确认页面模块语法有效。

### Task 3: 绘制 Boss、更新试玩说明并生成单文件

**Files:**
- Modify: `prototype/five-lane-study/app.js`
- Modify: `prototype/five-lane-study/index.html`
- Modify: `prototype/five-lane-study/README.md`
- Modify: `docs/superpowers/specs/2026-11-29-boss-stage-design.md`
- Generate: `prototype/five-lane-study/standalone.html`

**Interfaces:**
- Consumes: Boss 单位字段和 `bossAnswer` 页面状态 from Tasks 1–2。
- Produces: 放大 1.7 倍、带方块王冠和独立红色血条的 Boss 画面；战场区域内 1.4 秒半透明红闪警告；更新后的试玩规则。

- [x] **Step 1: 让 Canvas 按 Boss 的 `kind` 放大角色并绘制红色血条**，普通兵外观和血条保持原样。
- [x] **Step 2: 加入半透明 WARNING / Boss 来袭红闪样式**，警告只覆盖战场画布，答题区保持可见，结束后自动收起。
- [x] **Step 3: 更新 README 和设计稿**，写明 Boss 会持续出题到 Boss 或基地结束，以及试玩词库会循环。
- [x] **Step 4: 运行 `node prototype/five-lane-study/build-preview.mjs`**，重新生成离线单文件试玩。
- [x] **Step 5: 再运行两条 `node --check` 命令**，并确认构建日志报告单线攻防试玩文件已生成。

