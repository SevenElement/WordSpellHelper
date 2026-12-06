# 方块小队美术更新实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为单线战场加入统一方块风格的背景、蓝橙双方各四种士兵和一个 Boss，并保持离线试玩可用。

**Architecture:** 以已生成的概念总览作为风格参考，生成八张士兵动作图、一张 Boss 动作图和一张战场背景图。页面按队伍轮换四种士兵外观；Canvas 绘制统一背景和角色，现有战斗规则不变。

**Tech Stack:** 内置 imagegen、HTML Canvas、原生 JavaScript、现有 esbuild 单文件脚本；不增加运行库。

**Spec:** `docs/superpowers/specs/2026-11-29-voxel-game-art-design.md`

## Global Constraints

- 角色保持原创的 Minecraft-inspired 方块造型，不使用 Minecraft 原版角色、标志或文字。
- 九种角色共用现有移动、生命和攻击规则，只改变外观。
- 每张角色图为透明背景 4×4 动作表；行依次是待机、行走、攻击、受击。
- 蓝、橙双方各四种小兵外观，Boss 使用单独图片并朝向蓝队。
- 新图片嵌入 `standalone.html`，试玩断网仍能打开。
- 不新增或运行自动化测试；执行脚本语法检查、单文件生成和画面检查。

## Review Focus

- 九个动作图格子能整齐分成 4×4，脚底位置和角色大小看起来一致。
- 透明边缘没有彩色杂点，动作变化不造成头盔、盾牌或武器跳动。
- Boss 在现有 230px 高的战场中不遮挡基地血量或普通小兵。
- 背景在桌面和窄屏裁切时仍保留水平道路，不让远景细节盖过小兵。
- 单文件包含全部新图，离线打开不依赖图片文件请求。

---

### Task 1: 生成角色动作图和战场背景

**Files:**
- Read: `prototype/five-lane-study/art-direction-concept-v1.png`
- Create: `prototype/five-lane-study/blue-guard.png`
- Create: `prototype/five-lane-study/blue-archer.png`
- Create: `prototype/five-lane-study/blue-spearman.png`
- Create: `prototype/five-lane-study/blue-miner.png`
- Create: `prototype/five-lane-study/orange-raider.png`
- Create: `prototype/five-lane-study/orange-heavy.png`
- Create: `prototype/five-lane-study/orange-crossbow.png`
- Create: `prototype/five-lane-study/orange-magma.png`
- Create: `prototype/five-lane-study/boss.png`
- Create: `prototype/five-lane-study/battle-background.png`

**Interfaces:**
- Produces: 九张透明 4×4 动作图；每行是待机、行走、攻击、受击，每格同视角且脚底基线一致。
- Produces: 一张横向方块草地战场背景，中间有清楚的水平土路，不画角色、UI 或文字。

- [x] **Step 1: 以概念总览和现有蓝橙角色为参考**，生成盾剑守卫、弓箭手、长枪兵、矿工、斧兵、重装锤兵、弩手、熔岩守卫和石头 Boss 的透明动作图。
- [x] **Step 2: 生成横向草地与土路背景**，颜色细节压低，留出角色和血条的清晰空间。
- [x] **Step 3: 检查图片尺寸、动作格子、透明边缘和角色比例**；试玩尺寸下动作表可用，放大查看仍有少量彩色边缘杂点，正式使用前应修边。

### Task 2: 将背景图接入 Canvas

**Files:**
- Modify: `prototype/five-lane-study/app.js`
- Modify: `prototype/five-lane-study/index.html`

**Interfaces:**
- Consumes: `battle-background.png` from Task 1。
- Produces: `paintBackdrop()` 使用新横向背景，并在当前固定战场尺寸上保留道路和两端营地可读性。

- [x] **Step 1: 加载并绘制背景图片**，替换临时草地和土路底色；保留基地受击闪光。
- [x] **Step 2: 让背景适配现有桌面与窄屏画布**，确保道路保持水平并处于士兵脚下。

### Task 3: 接入九种角色并生成离线试玩

**Files:**
- Modify: `prototype/five-lane-study/app.js`
- Modify: `prototype/five-lane-study/build-preview.mjs`
- Modify: `prototype/five-lane-study/README.md`
- Modify: `docs/superpowers/specs/2026-11-29-voxel-game-art-design.md`
- Generate: `prototype/five-lane-study/standalone.html`

**Interfaces:**
- Consumes: 九张 4×4 角色图 from Task 1。
- Produces: 蓝队四种外观轮换；敌军四种外观轮换；Boss 使用独立动作图并面向蓝队。

- [x] **Step 1: 按现有四行动作状态映射角色图**，所有角色沿用现有血条、移动速度和战斗数值。
- [x] **Step 2: 让每队小兵轮换四种外观**，演示画面展示双方全部兵种；Boss 固定显示自己的动作图、朝向蓝队并保留 Boss 血条。
- [x] **Step 3: 扩展 `build-preview.mjs`**，把背景和九张角色图全部内嵌进试玩单文件。
- [x] **Step 4: 更新试玩说明**，记录角色类型、背景素材和当前仍未精修的项目。
- [x] **Step 5: 执行计划中的语法检查和单文件生成，并查看桌面、窄屏和 Boss 画面。**

