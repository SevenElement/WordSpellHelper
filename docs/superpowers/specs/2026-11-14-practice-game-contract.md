# 单词练习与未来游戏 · 接口 v1

正式练习页内置一个默认收起的单线攻防战场。蓝队小兵由答题结果派出，敌军按波次前进，整局题目结算后进入 Boss 收尾阶段。战场只展示练习进度，不改变题目、计时、成绩、错题记录或成绩页流程。外部挂载口仍保留，便于自动化检查或以后替换游戏画面。

## 接口签名

下面是实现和测试共用的 TypeScript 声明。一个 feed 只代表一局。只有已提交的存档变化才对外可见。一个会话通过随机编号识别，昵称、题目拼写、待答的选项及答案不会进入快照。

```ts
export type BlankResult = "firstTry" | "afterRetry" | "revealed"
export type Difficulty = "low" | "medium" | "high"
export type GamePhase = "answer" | "review" | "finished" | "endedEarly"
export type Dispose = () => void

export interface WordResult {
  readonly questionId: string
  readonly blanks: readonly BlankResult[]
  readonly points: number
}

export interface PracticeSnapshot {
  readonly version: 1
  readonly sessionId: string
  readonly revision: number
  readonly difficulty: Difficulty
  readonly questionCount: number
  readonly phase: GamePhase
  readonly questionNumber: number | null
  readonly completedWords: readonly WordResult[]
}

export interface PracticeFeed {
  subscribe(listener: (state: PracticeSnapshot) => void): Dispose
}

export type MountGame = (host: HTMLElement, feed: PracticeFeed) => Dispose
```

`MountGame` 是扩展入口 `mountGame(host, feed)` 的类型。正式页面默认挂载内置战场；测试可通过 `window.__wordSpellMountGame` 注入观察者覆盖它。区域默认收起，用户可以主动展开或收起。传入的网页元素由宿主创建。扩展只操作它的子内容。返回的释放函数取消订阅并清理自己添加的内容；重复调用应当安全。

## 字段与进度含义

- `sessionId` 在本局创建时固定。继续旧局，沿用原编号。新开一局得到新编号。切换昵称先释放当前视图和订阅，后续只能读取当前昵称选定的局。
- `revision` 是该局对外进度的正整数序号，从 1 开始。每次持久化后，只有对外字段发生变化才递增一次。一笔操作同时改变阶段与结果，只增加一次。练习引擎单独校验所有内部写入，包括选错和计时。游戏序号不能用来判断旧标签页是否还能写数据。
- `questionCount` 是本局实际题数，取 1～25。`questionNumber` 从 1 开始，指当前正在作答或复看的题。两个结束阶段要传 `null`。开局失败或当前难度没有合格词时不会新建 feed。
- `completedWords` 按完成顺序排列，每道题在本局只有一个 `questionId`。低、中档 `blanks` 只有一项，高档有两项，均按从左到右排列。数值 `points` 采用练习模块已保存的计分。低、中档三种结果分别为 10、6、0 分；高档每空是 5、3、0 分。对外没有部分得分。
- `answer` 表示孩子正在做一道挖空题，也包括首错后等待重试、第二错后等待揭晓以及双空只完成第一空。此时已完成词数等于当前题号减一。题面直接显示挖空词。
- `review` 表示本词全部完成，孩子正在看标亮的完整拼写。已完成词数等于当前题号。最后一题也是先进入这个阶段。
- `finished` 表示题目已全部结算并进入成绩。恢复后再次查看成绩，沿用同一份结果。若开始新局时仍停在已全答完的末题看词页，先按完整局结算旧局。`endedEarly` 表示孩子明确结束一局尚未做完的练习，快照保留已完成的词。半做完的词保存在本地作答历史中。
- `version` 是接口格式版本。v1 消费者忽略不认识的附加字段；遇到不支持的格式版本时收起扩展，保留练习。改变已定义字段含义或阶段集合时应升版。

## 接入及退出顺序

1. 宿主从当前昵称的已提交存档生成初始快照，注册当前 feed，再调用挂载函数。订阅时立即同步交付当前快照；后续在成功保存后按序通知。交给订阅者的数组、对象需与可写存档隔离，一个观察者的修改不能影响存档或其他观察者。
2. 首错、第二错、双空第一空完成、保存用时都无需发送新快照。最后一空有结果，保存“整词得分＋进入看词”成功后发送一次 `review`。失败时保留原版本；重试成功后只结算一次。
3. 点下一题并保存后发送新题号的 `answer`。点「查看成绩」并保存后发送 `finished`。中途主动结束发送 `endedEarly`。关页、切后台和切昵称均保留未完成局。
4. 重新订阅立即显示最新状态。通过新出现的 `questionId` 判断哪些词是后来完成的。重复通知、页面重绘、恢复旧局、订阅中途离开都不能重复派兵。恢复备份或换局时宿主作废旧 feed，先取消旧订阅，再从新存档创建新 feed。旧通知不能进入新视图。
5. 未加载扩展时，页面直接显示题号。扩展挂载、回调或释放异常由宿主捕获并隔离，取消该扩展的订阅，清理区域。取消后不再调用该 listener，其他订阅者继续收到更新。分发在存档成功之后，孩子继续答题无需等待扩展完成。

## 对接样例

一局高档共 8 题，第一词的两个空分别一次答对和重试答对。第一次进入该局时的快照是 `revision=1, phase=answer, questionNumber=1, completedWords=[]`。答完这个词收到：

```json
{
  "version": 1,
  "sessionId": "session-01",
  "revision": 2,
  "difficulty": "high",
  "questionCount": 8,
  "phase": "review",
  "questionNumber": 1,
  "completedWords": [
    {"questionId": "q-01", "blanks": ["firstTry", "afterRetry"], "points": 8}
  ]
}
```

点下一题后，版本变为 3、阶段为 answer、题号为 2，已完成结果仍是一项。内置战场只把新完成且得分大于 0 的整词记为一次出兵；不读取单词、拼写或选项内容。

## 一期接口验收

测试用一个收集快照的函数和一个调用失败的观察者即可。以下是要先写出预期，再实现的用例：

- 一词局开场直接收到 answer。两次错选停在同一个版本；点「看正确拼法」后收到 review，包含 0 分的一个结果。关页恢复立即收到同一快照，点「查看成绩」后收到 finished。
- 双空题第一空正确时没有新结果。第二空重试正确后收到一个 8 分结果。若第一空揭晓、第二空一次答对，结果为 5 分。保存失败时观察者收不到结算，重试成功只收到一次。
- 8 题局完整答完 1 题后提前结束，endedEarly 的题号为空、结果只有 1 个。1 题局末题已经结算时始终按完整练习进入成绩。
- 连续两次订阅，各自立刻收到当前状态。取消一方两次都安全；取消后剩余一方继续收到通知。订阅者抛错或试图改写数组，原始存档、另一观察者和答题功能均可继续使用。
- 恢复备份、切昵称、换局分别测试一次。旧订阅停止，新的首次通知读到的是新上下文。卸掉观察者，仍可从选昵称一直完成到查看个人成绩。
