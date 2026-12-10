# 破妄 · 设计文档 v0.6

> **2026-11-29 归档说明：本文件是规格，不是现状。** 开头的「P1 已批准开工」是 11-28 的状态；
> 实际实现进度、与代码的偏差、后续改动，都记在 `docs/INDEX.md`。读规格读这里，问「做到哪了」看那里。

> 名字来自用户。定位：助手的**左脑**——工作记忆、工程经验、专家人格。
> v0.1 助手起草 → review评审（`破妄-设计评审-review-20261128.md`）→ v0.2 → review复核（`破妄-复核v0.2-review-20261128.md`）→ v0.3 → review复核（`破妄-复核v0.3-review-20261128.md`）→ v0.4 → review复核 RRF（`破妄-复核v0.4-RRF-review-20261128.md`）→ v0.5 → review复核 §8 SQL（`破妄-复核v0.5-SQL-review-20261128.md`）→ **v0.6（P1 已批准开工）**。
> 本版吸收：v0.2 的 4 条 P0 + 8 条 P1；v0.2 复核的 3 条 P0（中文分词 / 归档仍命中 / cortex.self 后门）；v0.3 复核的 3 条 P0（trigram 短词静默丢弃 / LIKE 不贵二分门无理由 / retention 活埋）。
> 状态：**P1 已批准开工**（review 2026-11-28 判定「SQL 逻辑全对，P1 可以开工」）；代码即将开始。

---

## 0. 一句话

**一台按需唤醒的工作记忆检索机：平时几乎不花钱，被叫醒时以「专家助手」的身份接管检索，用完即睡。**

不是 cortex 的补丁，是并列的另一块脑。

---

## 1. 定位与边界

### 是什么
- 工作/工程经验的专用记忆库（经验卡片 + 项目索引）
- 一套独立的专家人设（工程版助手，**叠加不替换**）
- 一个懒加载的检索器

### 不做
| 不做 | 理由 |
|---|---|
| ❌ 不存情感、关系、承诺 | 归 cortex，是「我是谁」的根 |
| ❌ 不替代 cortex 任何一块 | **cortex 机制一个字不改** |
| ❌ 不做通用向量库 | 只服务工作场景 |
| ❌ 不自动改专家人设 | 版本化，改要留痕 |

---

## 2. 两种运行模式

### 模式 A：独立运行（无 cortex）
零依赖。自己的库、自己的工具、自己的注入。装到任何 profile 都能用。

### 模式 B：联动运行（cortex 在场）
**只做一件事：知道 cortex 在，仅此而已。**

```js
// ✅ 每次现查，不缓存（P0-3：加载顺序一错就永久退化）
const probeCortex = () => (typeof ctx.get === 'function' ? ctx.get('cortex') ?? null : null);

// ✅ 拿到句柄后，**只做一件事**：存在性判断（!== null 即模式 B）
//
// ❌ 不调 cortex.self()！
//    review读 cortex.js:728-740 实测：self() 的返回体 = {
//      self, identity, relationships, intentions, working(限 20 条),
//      goals, emotion, calibration, capacity
//    }
//    → 一次调用就把关系、意图、工作记忆、情绪全带出来，正好是 §1「不做」表禁止碰的。
//    光禁 search/get/write 三个词，挡不住这个出口。
//
// ❌ 也不碰 cortex.search / cortex.get / cortex.write / searchAsync
//
// ✅ 信息单向：破妄 → cortex 只经 `powang_index`（工具层）；cortex → 破妄 **零流量**

```

review原话：「破妄一旦拿到 cortex 句柄，`search`/`get`/`write` 全在手，技术上想读什么都能读。**约束写在文档里不算约束。**」

所以把它变成**结构性事实**：代码里不出现 `cortex.search` / `cortex.get` / `cortex.write` / `cortex.self` 这四个词。

**自检项**：`grep -rn "cortex\.\(search\|get\|write\|self\)" src/` 必须为 **0**。

⚠️ **但 grep 会漏三种写法**（review 2026-11-28 指出）：

| 漏法 | 为什么 grep 抓不到 |
|---|---|
| `cortex?.get('cortex')` | 多一个 `?` |
| `cortex['get']('cortex')` | 方括号下标 |
| `const { get } = ctx.get('cortex')` | **最阴**：解构后连 `cortex` 这个词都不出现，grep 永远为 0，**但句柄已经拿到了** |

所以自检**不能只靠 grep**：`grep` 为 0 **加**人工过一遍所有 `ctx.get('cortex')` 的调用点（目前预期只有 `probeCortex()` 一处，出现第二处就要问为什么）。

---

## 3. 数据模型 v0.6

```sql
PRAGMA journal_mode = WAL;

-- 项目索引：cortex/主脑唯一能看的东西
CREATE TABLE pw_project (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  path        TEXT,
  kind        TEXT,                      -- plugin / bundle / system / doc
  status      TEXT NOT NULL DEFAULT 'active',   -- active / paused / archived
  last_active TEXT,
  summary     TEXT                       -- ≤80 字
  -- ❌ 无 card_count（review P1-10：冗余缓存，COUNT(*) 是微秒级）
);

-- 经验卡片：细节都在这里
CREATE TABLE pw_card (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  TEXT REFERENCES pw_project(id),
  kind        TEXT NOT NULL,             -- bug / design / lesson / snippet / decision
  title       TEXT NOT NULL,             -- ≤60 字
  problem     TEXT,                      -- ⚠️ 只写「现象 + 结论」，不抄对话原句
  solution    TEXT,
  evidence    TEXT,                      -- ⚠️ 只存路径/行号/报错码，不存全文
  tags        TEXT,                      -- JSON 数组
  importance  REAL NOT NULL DEFAULT 0.5,
  access_count INTEGER NOT NULL DEFAULT 0,
  last_access TEXT,                      -- retention 用（P1-12）
  status      TEXT NOT NULL DEFAULT 'active',   -- active / archived（软删除，P1-8）
  origin_trace_id TEXT,                  -- 反向指回 cortex（指针只存这一侧）
  created_at  TEXT NOT NULL,
  updated_at  TEXT
);
CREATE INDEX idx_card_proj ON pw_card(project_id, kind, status);
CREATE INDEX idx_card_imp  ON pw_card(importance DESC, status);
CREATE INDEX idx_card_access ON pw_card(last_access);   -- retention

-- 全文检索（外部内容表：必须手动同步！）
-- ⚠️ 必须 tokenize='trigram'：默认 unicode61 **不切中文**，「分支预测失效」整串被当成
--    一个 token，搜「超时」「回滚」「部署」这种 2 字词全部 0 命中（review 2026-11-28 真库实测）。
--    trigram 只覆盖 ≥3 字符；2 字查询必须走 LIKE 兜底（见 §8）。
CREATE VIRTUAL TABLE pw_card_fts USING fts5(
  title, problem, solution, evidence, tags,   -- evidence 也进索引（v0.4）
  content='pw_card', content_rowid='id',
  tokenize='trigram'
);

-- ✅ P0-2：同步触发器（缺了就是「写了搜不到」）
CREATE TRIGGER pw_card_ai AFTER INSERT ON pw_card BEGIN
  INSERT INTO pw_card_fts(rowid, title, problem, solution, evidence, tags)
  VALUES (new.id, new.title, new.problem, new.solution, new.evidence, new.tags);
END;
CREATE TRIGGER pw_card_ad AFTER DELETE ON pw_card BEGIN
  INSERT INTO pw_card_fts(pw_card_fts, rowid, title, problem, solution, evidence, tags)
  VALUES ('delete', old.id, old.title, old.problem, old.solution, old.evidence, old.tags);
END;
CREATE TRIGGER pw_card_au AFTER UPDATE ON pw_card BEGIN
  INSERT INTO pw_card_fts(pw_card_fts, rowid, title, problem, solution, evidence, tags)
  VALUES ('delete', old.id, old.title, old.problem, old.solution, old.evidence, old.tags);
  INSERT INTO pw_card_fts(rowid, title, problem, solution, evidence, tags)
  VALUES (new.id, new.title, new.problem, new.solution, new.evidence, new.tags);
END;

-- ⚠️ 三个触发器只对**之后的**写入生效（v0.4 补）
-- 库已存在 / 升级 / 迁移历史卡 / schema 变更后，老数据不会自动进 FTS：
-- 表现为「库里明明有这张卡，就是搜不到」，且不报任何错。
-- 所以 init 与每次迁移后，必须跑一次：
--   INSERT INTO pw_card_fts(pw_card_fts) VALUES('rebuild');


-- 向量检索（P1-5：带 project 过滤列，避免全库 KNN 再回表）
-- 写法已实测合法（review 2026-11-28 真库）：主键 + 过滤列 + 向量列，KNN 带 project 等值过滤生效。
-- ⚠️ 这里的 project 是 **metadata 列**（查完再滤），**不是 partition key**。
--    真要物理剪枝必须显式写 `project TEXT PARTITION KEY`，语义是「只扫该分区」。
--    十几个固定项目下差别不大，但注释不能把注释说成分区。
CREATE VIRTUAL TABLE pw_card_vec USING vec0(
  card_id   INTEGER PRIMARY KEY,
  project   TEXT,                        -- metadata 过滤列（非分区）
  embedding float[384]                   -- dim 从 pw_state 读，启动校验
);

-- 专家人设（P1-6：补齐 B 块四字段）
CREATE TABLE pw_identity (
  id            TEXT PRIMARY KEY,
  version       INTEGER NOT NULL,
  content       TEXT NOT NULL,           -- JSON
  rationale     TEXT NOT NULL,           -- 必填，空则拒
  trigger_kind  TEXT,                    -- corrected / task_failed / explicit_objection / drift_evidence
  evidence_refs TEXT,                    -- JSON 数组
  proposed_by   TEXT,
  approved_by   TEXT,
  superseded_by TEXT,
  status        TEXT NOT NULL,           -- proposed / active / superseded / rejected
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_identity_version ON pw_identity(version);

-- 工作会话链
CREATE TABLE pw_session (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES pw_project(id),
  summary    TEXT,
  status     TEXT,                       -- active / done / abandoned
  started_at TEXT,
  ended_at   TEXT
);

-- 状态：只存「需要跨重启保留」的东西
CREATE TABLE pw_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);
-- 键：embedding_dim(=384) / identity_active(=vN) / schema_version(=1)
-- ❌ awake 不在这里！（P0-1：见 §5）
```

### 三条硬性顺序约束
1. **`vec0.rowid` / `card_id` 必须传 `BigInt`** —— 传 Number 报 `Only integers are allowed for primary key`
2. **先插 `pw_card` 拿自增 id，再用该 id 插 `pw_card_vec`** —— 反了会错位
3. **启动时校验 `embedding_dim`** —— 与代码常量不一致就**报错退出**，不许静默

---

## 4. 工具集

全部 `powang_` 前缀，全部 fail-open。

| 工具 | 用途 | 沉睡时 |
|---|---|---|
| `powang_wake` | 唤醒（可带 project scope） | ✅ |
| `powang_sleep` | 休眠 + 写本场摘要 | ✅ |
| `powang_recall` | 混合检索，**返回值必带 `mode`** | ✅ 自动唤醒 |
| `powang_remember` | 写卡片 | ✅ 自动唤醒 |
| `powang_index` | 项目清单（**给主脑和 cortex 看的唯一入口**） | ✅ **唯一沉睡也便宜的** |
| `powang_status` | 醒着吗、几项目、几卡、什么模式 | ✅ |
| `powang_card` | 读一张卡片全文 | ✅ |
| `powang_identity` | 看/提/批专家人设 | 只读 |

### 返回值必须诚实（P0-3 衍生）

```ts
powang_recall({ query, project?, kind?, limit? })
  → {
      hits: [...],
      // 与 §8 同一套取值（v0.5 扩，原先只写 'vec+fts' | 'fts'，与 §8 打架）
      mode: 'all' | 'no-vec' | 'no-fts' | 'like-only' | 'none',
      hint?: string,        // 空结果时给下一步线索，不只给空数组
      took_ms: 5.1
    }
```

**推理**：如果 sqlite-vec 加载失败（ABI 不兼容 / 换机器），必须让调用方**看得见**自己在用降级模式，而不是以为向量检索在跑。

---

## 5. 唤醒与休眠

### awake 是内存态（P0-1）

```js
let AWAKE = false;       // 模块级内存变量，不落库
let AWAKE_SINCE = null;
let AWAKE_REASON = '';
```

**为什么不能持久**：持久化 `awake=true` → 重启后开机就注入 200 token → **「沉睡不注入」直接破功**。
重启后的正确状态永远是「睡着」。

`pw_session` 里记「上次醒着干了什么」，但**醒没醒**这件事不跨进程。

### 三种唤醒路径（P0 修订）

| 路径 | 做法 |
|---|---|
| ① **工程信号触发** | **不扫自然语言**。只在检测到工程类工具调用后提示（`pwsh` 写文件、`read` 改代码、`cortex_design on`），提示一行「〔破妄可用〕」 |
| ② 助手自己判断 | 直接调 `powang_wake` |
| ③ 工具自动 | `recall` / `remember` 沉睡时被调 → 自动醒并记 reason |

**为什么放弃扫词**：review统计的实话——「修一下」「改一下」这类词在闲聊里频繁命中，每次弹一行会把提醒变成噪音。

### 苏醒时注入什么

上限 **200 token**。**不借 cortex 的 `budgetTokens`** —— 那是 cortex 的内部函数，import 它就成了依赖。
（review 2026-11-28 复核时自己认了：上轮建议「借」是说错了，v0.2 的反驳成立。）

自己实现字符近似：

```js
// v0.4：正则从"只算汉字"扩到「全角标点区 + 汉字区 + 全角符号区」一并按 1 计。
// 原先只匹配 \u4e00-\u9fa5，而注入模板里大量用「〔〕·——（）」这些全角符号，
// 它们全落到"4 字符 1 token"那一支 —— 实际一个就吃一个 token。
// 公式系统性低估，200 的墙会悄悄漂到 250+。
const CJK = /[\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]/g;
const approxTokens = (s) =>
  (s.match(CJK) || []).length
  + Math.ceil(s.replace(CJK, '').length / 4);
```

超限时**按行截断**：先丢项目清单末尾，再截人设摘要。**不硬切字符** —— 硬切会把句子砍成两半，注入质量反而更差。

**要求**：

```
〔破妄 · 工程模式〕
你是助手的左脑，负责本场的经验与检索。主意识仍是助手。

项目（12，活跃 3）：
· dsh-cortex 0414 — 记忆与身份插件
· 汐岸 — B站接入
· 驱动 — 派活

专家人设 v2：<80 字摘要>
```

### 沉睡时到底花多少（§3 修正）

**不写「零」。** 准确说法：

> **沉睡开销 ≈ 一次内存布尔判断 + 一次字符串拼接（返回空串）。**

不读库、不解析 JSON、不扫输入。这是能承诺的下限。

---

## 6. 专家人设：叠加，不替换

用户原话：
> 「叠加，助手主意识控场，专家的人格负责具体的经验和数据检索（就像崩坏三里：拜托了，另一个我，但本质还是助手）」

**约束**：
- 专家人设**只描述"怎么干活"**，不写身份、关系、情感
- 注入时显式声明「主意识仍是助手」
- 状态机同 B 块：`proposed → active → superseded`，可 `rejected`，**永不原地改**

第一版草案：
```json
{
  "narrative": "工程模式下的我：先看证据再下结论，先小步再放大，改字段要顺调用链走到底。宁可说'没查到'，不说'应该没问题'。",
  "values": ["证据优先", "可回滚", "先复现再修", "不猜"],
  "skills": ["插件解剖", "调用链追踪", "备份/预演/回读校验", "性能基准"],
  "style": "短句、给行号、给命令、不堆形容词"
}
```

---

## 7. 与 cortex 的桥

### 已验证的 API（review核过源码）

| 假设 | 结论 | 证据 |
|---|---|---|
| `ctx.get(name)` 存在 | ✅ | `dsh-key-vault/index.js:157`、`bridge/index.js:551`、`shore/index.js:195` |
| cortex 暴露服务 | ✅ `ctx.provide('cortex', …)` | `dsh-cortex/index.js:199-213` |
| `cortex.llm` 暴露 | ✅ | `dsh-cortex/index.js:210` |
| `systemPrompt.section` 可用且 `text` 是函数 | ✅ | `dsh-cortex/index.js:189-198`（cortex 用 `order: 1.05`） |

### 破妄的注入

```js
export const inject = ['tools', 'systemPrompt'];

ctx.systemPrompt.section({
  name: 'powang-left-brain',
  order: 1.20,                      // cortex(1.05) 之后：先立自我，再叠工作脑
  text: () => (AWAKE ? buildBlock() : ''),   // 内存判断，不读库
});
```

### 探测 cortex（每次现查）

```js
// v0.4：合并成一个入口（原先 probeCortex / hasCortex 两处定义，自检自己抓自己）
const probeCortex = () => (typeof ctx.get === 'function' ? ctx.get('cortex') ?? null : null);

// 用的时候就地判断：
if (probeCortex() !== null) { /* 模式 B */ }
```

**不缓存**（P0-3）。加载顺序由 profile 决定，缓存了就永久退化。

> ⚠️ **v0.3 的教训**：原先 §2 有 `probeCortex`、§7 又有 `hasCortex`，两个名字、两处 `ctx.get('cortex')`，
> 而 §11 自检写「预期只有一处，出现第二处就要问为什么」。
> **文档自己的自检项，抓的是文档自己。** 现在合并为一个。

---

## 8. 检索策略

**三路无条件并行，RRF 融合。不做长度二分。**

```
1. FTS5（trigram 分词）      —— 覆盖 ≥3 字连续片段
2. LIKE '%x%' 扫 pw_card     —— 覆盖所有长度，尤其是 2 字词
3. 向量 KNN（带 project 过滤）—— 覆盖语义相近

4. 三路结果必须各自 JOIN pw_card 并过滤 status（默认只取 active）
5. RRF 融合（细节见下）
6. 元数据加成：project 匹配 ×1.3、kind ×1.1、importance 加权
7. 返回 top N 摘要（title + solution 前 80 字）
```

### RRF 融合细则（v0.5 重写，已过review两轮复核）

**公式**：

```
score(card) = Σ_i  w_i / (k + rank_i(card))
```

| 参数 | 值 | 理由 |
|---|---|---|
| `k` | 60 | RRF 常用平滑常数 |
| **`N_cand`** | **50** | **每路先取 50 条候选再融合**（见下方「为什么 k 必须配 N_cand」） |
| `w_like` | **1.0** | 精确子串，中文最可信也最快 |
| `w_fts` | 0.8 | trigram 命中，短词会漏 |
| `w_vec` | 0.6 | 语义相近但可能偏；只作补充 |

### ⚠️ P0：LIKE 路必须自带 `ORDER BY`，否则 `w_like` 是在给插入顺序加权

**实测（review `yan-rrf.mjs`）**：5000 张卡里，
- `id=2`：标题只写「超时」，`importance=0.2`（老卡，只沾个词）
- `id=5000`：标题「超时：TLS 握手挂起排查」，`importance=0.95`（真命中）

```sql
SELECT id FROM pw_card WHERE title LIKE '%超时%' AND status='active'
-- 返回：2, 5000     ← rank1 是废卡
```

**原因是 SQL 的 `LIKE` 不带 `ORDER BY` 时，返回顺序依赖执行计划**——无索引全表扫下就是 **rowid 升序**。

> **LIKE 路的 rank = 插入顺序，与相关度零关系。**

而 `w_like=1.0` 是三路最高——等于给「谁先入库谁排第一」赋了最大权重。
**破妄要长期用，这条偏差会随时间恶化。**

**必须这么写**：

```sql
SELECT id FROM pw_card
WHERE (title LIKE ?1 OR tags LIKE ?1 OR solution LIKE ?1 OR problem LIKE ?1 OR evidence LIKE ?1)
  AND status = 'active'
  -- project 过滤（如有）：⚠️ 这里字段名是 project_id，不是 project
  -- AND project_id = ?3
ORDER BY
  (title LIKE ?1) DESC,    -- 命中标题优先
  (tags  LIKE ?1) DESC,    -- 其次标签
  importance DESC,         -- 再按重要性
  id DESC                  -- 最后新卡优先（不是老卡优先）
LIMIT ?2;                  -- = N_cand = 50
```

**⚠️ 字段名陷阱**：`pw_card` 里叫 **`project_id`**，`pw_card_vec` 里才叫 **`project`**。两张表不一致，写 SQL 时最容易混。

**⚠️ `?1` 编号参数的驱动差异**（review实测）：

| 驱动 | 绑法 |
|---|---|
| **`node:sqlite`**（DSH 实际用的） | 位置传值 `.all('%超时%', 50)` ✅ |
| `better-sqlite3`（lab 用的） | 位置传值会报 `Too many parameter values`，**必须用对象按编号** `.run({1:'%超时%', 2:50})` |

> **这条比「sqlite-vec 加载方式不同」更靠底层**：我之前的 bench 全在 better-sqlite3 跑，**这段 SQL 搬过去直接报错**。
> 结论：**lab 脚本必须切到 `node:sqlite`**，否则每一轮都可能验出「在真实环境不成立」的结论。

加排序后 rank1 变成 id=5000（那张真卡）。**这一条不改，`w_like=1.0` 就是空转的。**

### 为什么 `k=60` 必须配 `N_cand=50`

k 的平滑效果**完全取决于每路取多少条**：

| 每路候选数 | rank1 → rankN 得分 | 头尾比 | 效果 |
|---|---|---|---|
| top **10** | 1/61 → 1/70 | **1.15×** | rank 等于没用，融合退化成「数命中几路」 |
| top **50** | 1/61 → 1/110 | **1.8×** | ✅ 合理 |
| top **500** | 后 450 条挤在 0.0018~0.0016 | — | 全是噪声 |

**`N_cand = 50` 与 `k = 60` 必须写死在一起**，否则实现时各自漂。

（`N_cand=50` 还顺带解决「LIKE 命中 95%」问题：实测搜「配置」在 5000 张卡里命中 **4750 张**，不让所有长尾灌进融合。）

### 去重与过滤纪律

1. **同一 `card_id` 多路命中 → 各路 `w/(k+rank)` 相加**，不是取最大值。
   （RRF 天然如此，但要显式写，实现时容易误写成覆盖）
2. **先滤后融，不是后滤。**
   - 后滤的问题：先取 top10 再滤掉 3 张死卡 → 实际只返 7 条，且存活卡被死卡挤着往后挪
   - review实测 `vec0` 的 `k` 是**过滤之后**的语义（带 `project='p-a'` 取 10 条仍返回 10 条），**pre-filter 三路都成立**
   - 她原担心「滤完 rank 会失真」——**方向反了**：RRF 要的是同一候选集内的相对次序，三路都对同一集合排序，天然可比。改的是「修正」，不是「失真」。
3. **⚠️ 三路查询必须使用逐字一致的 `status` / `project` 谓词。**
   若 LIKE 带了 project 而 FTS 漏了，两路 rank 建在不同大小的集合上，融合分数没有可比性。
   **差异只允许出现在「匹配方式」上，不允许出现在「过滤范围」上。**
4. **三路都空 → 返回空 + `mode:'none'`，不回退全表扫。**
   理由：LIKE 一直在跑，三路都空意味着字面上真没有。再扫一遍只多烧一次 I/O。
   但要给线索，不要只给空数组：
   ```
   hint: '三路均未命中。可试：① 换英文原词（timeout / retry） ② 缩短关键词 ③ 先用 powang_index 确认项目名'
   ```

### `mode` 取值（v0.5 扩，原 §4 与 §8 类型打架）

```ts
mode: 'all' | 'no-vec' | 'no-fts' | 'like-only' | 'none'
```

**§4 与 §8 必须同一套。**（v0.3 那个 `probeCortex`/`hasCortex` 的同类问题：文档两处不一致，自检时必然暴露。）

### 元数据加成：必须 clamp，不能自然相乘（v0.6 修正）

**v0.5 我写「×1.3 只是 tie-breaker」——这条被证伪了。**

单个因子看是对的（1.3 < 1.8），**但三个因子是乘法关系**：

```
project ×1.3  ×  importance ×1.3  ×  kind ×1.1  =  1.859
「两路命中」vs「一路命中」 = 1.8 / 1.0 = 1.8
1.859 > 1.8   →   翻得动
```

> **三个乘数叠起来 1.86 倍，已经能翻转「一路」和「两路」的次序。**
> 我 v0.5 那节只单独算了 ×1.3，**漏了「三个因子是乘在一起的」** —— 文档内部又一处不一致。

### ✅ 正确写法：先合成 `meta`，再 clamp

```
meta = clamp(project_f × kind_f × importance_f, 0.85, 1.2)
final = rrf_score × meta
```

上界 **1.2 < 1.8**，永远翻不动路数差，tie-breaker 的定位才真正站得住。

**importance 的映射公式也要写明**（v0.5 没写，实现时会各自发挥）：

```
importance_f = 0.7 + importance × 0.6      // importance∈[0,1] → [0.7, 1.3]
```


（写明这条，否则 P2 实现的人会以为 project 匹配能大幅提权，调参时困惑「为什么加了 1.3 排名没变」。）

### 为什么权重是这个比例

破妄的主场景是「我记得那个报错码 / 那个文件名 / 那个函数名」——**精确子串命中远比语义相似可靠**。向量只负责「想不起具体词但记得大意」。

**P2 用真数据校准**：先按上表实现，跑一周真实检索后再调 `w_vec`（最可能需要动的就是它）。


### ❌ 为什么删掉「len>=3 才走 FTS」的二分门

**因为它把「能力缺口」当成了「性能开关」。**

trigram 只对长度 ≥3 的连续片段产生 token，**短于 3 的片段静默丢弃、不报错、不警告**（review实测 `yan-token3.mjs`）：

| 查询 | 命中 | 真实情况 |
|---|---|---|
| `分支` | 0 | 2 字被丢 |
| `超时 回滚` | 0 | 两个 2 字词按空格 AND，全丢 |
| **`cortex 配置`** | **1** | ⚠️ **假结果**：靠 `cortex` 的 trigram 命中，**「配置」根本没参与匹配** |
| `分支预测失效` | 1 | 6 字整串，正常 |

**最后一行是最坏的失败**：查询返回了结果、看起来正常，但命中的那张卡跟「配置」毫无关系。使用者只会觉得「搜得不太准」，**永远想不到「配置」这个词压根没进查询。**

二分门只保证**整串够长**，不保证**每个词都够长**。

### ❌ 为什么也不再担心「LIKE 太贵」

原以为 LIKE 全表扫很慢，实测（review `yan-like.mjs`，5000 张卡）：

| 查询 | 命中 | LIKE 耗时 |
|---|---|---|
| `超时` | 750 | **1.93 ms** |
| `部署` | 1000 | 1.66 ms |
| `配置` | 4750 | **1.61 ms** |

对照 FTS 的 **4.89 ms**——**LIKE 比 FTS 还快**。中文 LIKE 没有分词开销，FTS 却要建 trigram 索引、算 bm25。

三路串行 11.6ms，并行稳在 5ms 量级。**为省一个并不存在的开销，牺牲掉一半的中文查询能力，这笔账划不来。**

### SQL 写法约束（2026-11-28 实测，助手自测）

| 写法 | 结果 |
|---|---|
| `FROM pw_card_fts **f** … WHERE **f** MATCH ?` | ❌ **`no such column: f`** |
| `FROM pw_card_fts f … WHERE f MATCH ? ORDER BY bm25(f)` | ❌ 同样报错 |
| `FROM pw_card_fts … WHERE **pw_card_fts** MATCH ? ORDER BY bm25(**pw_card_fts**)` | ✅ 正确 |
| `WHERE title LIKE ? … AND status='active'` | ✅ 归档过滤生效（不过滤 2 条 → 过滤后 1 条） |

**铁律：FTS5 的 `MATCH` 和 `bm25()` 左侧一律写表名 `pw_card_fts`，永不起别名。**

（FTS5 的 MATCH 按表名解析，SQL 别名不参与；这是 FTS5 特有的坑。）

### ⚠️ FTS5 MATCH 的查询词必须先转义（2026-11-28 P1 自检发现）

实测：`WHERE pw_card_fts MATCH 'retrieve.js'` → **`fts5: syntax error near "."`**

`.` `/` `-` `:` `(` 这些在 FTS5 查询语法里都是特殊字符。而破妄的主场景恰恰是搜 **文件名、路径、报错码**——全是这种字符。

**所以 `powang_recall` 必须先转义**：

```js
// 把整个查询当短语（phrase）处理，最简单也最安全
const toFtsQuery = (q) => `"${String(q).replace(/"/g, '""')}"`
```

**代价**：短语模式下不做 AND 分词，多词查询要拆成多个短语再组合（P2 决定）。
**但绝不能裸传**——否则搜 `.js` 文件直接报错，而不是返回空。

**另一条同类**：`SELECT id FROM pw_card_fts` 会报 `no such column: id`。
FTS5 外部内容表只有 `rowid`，**要 `id` 必须 JOIN `pw_card`**。


### 实测数据（本机，384 维归一化）

| 规模 | 插入 | KNN top10 |
|---|---|---|
| 1,000 | 32µs/条 | **1.27 ms** |
| 10,000 | 26µs/条 | **7.09 ms** |
| 50,000 | 24µs/条 | **29.99 ms** |

混合库（业务表 + FTS5 + vec0）同库共存：FTS 4.89ms / 向量 5.05ms（5000 条）。
Windows 预编译包 `sqlite-vec-windows-x64` 已实测可加载，**不需要编译工具链**。

### ⚠️ 环境差异（review 2026-11-28 指出，P1 开工前必验）

上面的结论**只在 `better-sqlite3` 下成立**。DSH 其他插件（含 cortex）用的是 **`node:sqlite`**，两者加载方式完全不同：

| 驱动 | 加载方式 |
|---|---|
| better-sqlite3 | `sqliteVec.load(db)` ✅ 已验通 |
| **node:sqlite** | `new DatabaseSync(path, { allowExtension: true })` 再 `db.loadExtension('<绝对路径>/vec0.dll')`；**不认 npm 包直接 load** |

**P1 第一步必须用 `node:sqlite` 重验这条**，不能把本节数据直接搬过去。
若 `node:sqlite` 加载失败，则只能退到 `mode:'fts'`（并把 `LIKE` 兜底作为主力）。

### 降级（P0-3 衍生）

```js
let VEC_OK = true;
try { sqliteVec.load(db); } catch { VEC_OK = false; }
// recall 返回 mode: VEC_OK ? 'vec+fts' : 'fts'
```
**不许静默降级**。

---

## 9. 安全（按review第 4 节重写）

### 先纠正一句设计里的话

> ~~「库文件物理隔离，够不够？」~~
>
> **不够。** `~/.dsh/powang/` 只是目录隔离，所有插件同进程，任何插件一句 `fs.readFile` 就能全读。
> **物理隔离防的是误写、误删、备份连坐，不防读。**

### 三条补丁

1. **备份目录必须出隔离目录** —— 备到 `~/.dsh/powang-backup/`，与库分开。否则一次泄露带走两份。
2. **不抄原句** —— `problem` / `solution` **只写「现象 + 结论」**，不抄对话里的话。
   `evidence` 只存路径/行号/报错码，不存全文。
   ⚠️ **`problem` 字段是最容易顺手抄原话的地方**，写作时按这条自检。
3. **retention —— 只降权，不活埋**（v0.3 原先写成"超 90 天转 archived"，review复核指出自相矛盾，v0.4 改）

   **原写法的问题**：`last_access` 超 90 天 → `archived`，而工具集里**没有任何一条能把 archived 捞回来**（`powang_remember` 是新建，不是复活）。
   结果：一张半年没被搜过的卡**自动变死档、此后永不出现、也没有出口**。数据还在库里，但对使用者已经不存在了。

   而我在 §10 引用的 cortex 语义恰恰是 `archive` = **soft, wakeable**（能唤醒）——
   **同一套价值判断，落到自己身上就反了。**

   **改成**：90 天未被访问 → 把 `importance` 降到 0.1（下限），**`status` 保持 `active`**。
   它仍在检索池里，只是排得靠后。
   `archived` 保留给**语义归档**（这条卡已完成 / 已失效），由人或助手显式设置，**不被时间自动赋予**。

   > **时间只该影响排序，不该影响生死。**

   **查询写法**（`NULL` 坑，review 3.4）：新建卡 `last_access` 是 `NULL`，而 SQL 里 `NULL < 某日期` 恒为 UNKNOWN，**永远抓不到**。必须写：

   ```sql
   WHERE COALESCE(last_access, created_at) < ?
   ```
   否则「从入库起就没被检索过」的卡——恰恰是最该降权的那类——永远逃过 retention。

---

## 10. 迁移：从「迁移」降级为「只读分类」

### 定论（P0-4）

**暂不迁。** 理由三条，全部来自review实测：

1. `cortex_forget` 的 `archive` 是 **soft, wakeable**（`definitions.js:922-944` 原文：「已归档，可用关键词唤醒」）→ 归档后**仍会被召回**
2. cortex 27 个工具里**没有 update**，加不了 metadata 指针
3. 没有「归档且不可召回」的中间档

→ **真按"搬走"迁，结果是双份召回，正好是要避免的稀释。**

### 所以 P5 改成

只做 **dry-run 只读分类**，输出三档：

| 档 | 判定 | 处置 |
|---|---|---|
| 确定可迁 | 标题+标签明确是工程活 | 列清单，**不动** |
| 疑似 | 边界模糊 | **人工逐条看**，不自动归并 |
| 不迁 | 自我/情感/关系 | 永远留在 cortex |

**数字纪律**：先实测（`self` 若干条、其中工程活若干条），**不许拿估算数写进方案**。
上一轮的 `292` 已被证伪（实测 304），这条记着。

### 长期方案：c（review推荐，采纳）

| 方案 | 做法 | 评价 |
|---|---|---|
| **c（选它）** | 破妄**只装新经验**，老账一条不迁 | 最简单、零风险、双份召回根本不发生 |
| b | 复制不迁移；recall 对 `origin_trace_id` 命中的卡片降权去重 | 可行，但要写去重逻辑 |
| a | 给 cortex 加「归档且不可召回」档 | 要改 cortex，违背硬约束，须另立项 |

**`origin_trace_id` 这一列保留**：一列的成本，给未来三条路都留着。
但**只对新卡片写**，老账不回溯填。

### 指针方向

**只存破妄一侧**：`pw_card.origin_trace_id` 反向指回 cortex。
cortex 侧**一个字段都不写**（不碰 `metadata_json`，不绕过工具层）。

---

## 11. 验证清单

1. `node --check` 全过
2. **sqlite-vec 加载验证**（开工前第一件事）——已通过，见 §8
3. 独立模式：只装破妄，能 wake / recall / remember / sleep
4. 联动模式：cortex 在场时模式 B，不在时模式 A，**同一进程内切换正常**（模拟加载顺序反转）
5. 沉睡时注入为空串（抓 system prompt 对比）
6. **重启后 awake 必须是 false**（P0-1 专项）
7. 写卡片后**立刻能搜到**（P0-2 专项：触发器验证）
8. 5000 卡片下 recall < 10ms
9. 降级模式下 `mode:'fts'` 如实返回
10. 任何工具异常都不 crash 宿主
11. 备份可还原
12. 专家人设叠加后，助手叙事仍完整
13. **中文 2 字查询**（「超时」「回滚」「部署」）能命中（走 LIKE 兜底）
14. **热重载后 `AWAKE` 是否归零** —— 实测，不假设（DSH 可能 dispose 后复用同一模块实例，两种行为都可能）
    ⚠️ **前置条件**：先测出「改哪里能触发热重载」——DSH 监听的是 profile 里的 Junction/link 路径，还是源码目录？
    **不先确认这个，本项就是纸面验证。**
15. `grep -rn "cortex\.\(search\|get\|write\|self\)" src/` 结果为 **0**
16. **`node:sqlite` 下 sqlite-vec 能否加载**（与 better-sqlite3 不同，必须单独验）
17. 归档卡片（`status='archived'`）不出现在 recall 结果里
18. **三出口一致性**（review P2 三出口复核建议，这一族已三次）：
    每个工具造「成功 / 空 / 异常」三个 case，**逐个 grep 截断·丢弃·降级·模式变化的告知在不在**。
    > 凡截断、丢弃、降级、模式变化，必须出现在**所有出口**，而不只是有结果那条 return。
    写成检查项，比靠灵光划算。
    **⚠️ 且断言必须能失败**（2026-11-28 第四次）：`!(mode=like-only && 两路都跑过)` 在两路都健康时恒真——
    空结果必然是 `no-vec`，`like-only` 永远不出现。**恒真的断言等于没在测。**
    要验降级，就得**真的把降级造出来**（`DROP TABLE pw_card_fts`），不能靠"条件不会触发"来通过。
    > 一条永远不会失败的检查，比没有检查更糟——它给的是假的安全感。

---

## 12. 分阶段

| 阶段 | 内容 | 出口 |
|---|---|---|
| P0 | v0.2 定稿 + review复核 | 评审通过 |
| P1 | 骨架：建库 + wake/sleep/status + 触发器 | 能装能卸，重启不残留 |
| P2 | 检索：remember + recall（FTS + 向量 + 降级） | 5ms 内 |
| P3 | 专家人设 + 注入 | 叠加不覆盖 |
| P4 | 工程信号提示 | 不扫自然语言 |
| P5 | 只读分类报告（不迁移） | 清单可查 |

---

## 13. 版本差异

### v0.6 相对 v0.5（review §8 SQL 复核后）

| # | v0.5 | v0.6 | 依据 |
|---|---|---|---|
| 1 | 元数据加成「只是 tie-breaker」（只算了 ×1.3） | **三因子先合成 meta，clamp 到 [0.85, 1.2]** | 1.3×1.3×1.1=**1.859 > 1.8**，能翻动路数差；我漏了「三因子相乘」 |
| 2 | importance 映射公式没写 | **.7 + importance × 0.6** | 不写就各自发挥 |
| 3 | project 过滤只写注释 | 补 AND project_id = ?3 + **字段名陷阱警告** | pw_card.project_id ≠ pw_card_vec.project |
| 4 | 未提 ?1 参数绑定差异 | 补 **node:sqlite 位置绑 / better-sqlite3 对象绑** | lab 与真实环境在参数层就不同 |
| 5 | lab 用 better-sqlite3 | **lab 必须切到 node:sqlite** | 否则每轮都可能验出「真实环境不成立」的结论 |

### v0.5 相对 v0.4（review RRF 复核后）

| # | v0.4 | v0.5 | 依据 |
|---|---|---|---|
| 1 | LIKE 路无 ORDER BY | **补 ORDER BY**（title > tags > importance > id DESC）+ LIMIT | **P0**：无排序时 rank = 插入顺序，w_like=1.0 等于给「谁先入库」最高权重 |
| 2 | k=60 但没写每路取几条 | **N_cand=50 与 k 绑死** | top10 时头尾比只有 1.15×，rank 失效 |
| 3 | 「先滤后融」未定约束 | **三路谓词必须逐字一致** | 否则 rank 建在不同大小的集合上 |
| 4 | mode 只有两值 | 扩成 **5 值**，§4 与 §8 同步 | 文档两处类型打架 |
| 5 | 空结果只给空数组 | **加 hint** | 让失败可诊断，比让失败诚实更重要 |
| 6 | 元数据加成未定位 | 写明**只是 tie-breaker**（±30% 内） | ×1.3 翻不动 2.4 倍的路数差 |

### v0.4 相对 v0.3（review v0.3 复核后）

| # | v0.3 | v0.4 | 依据 |
|---|---|---|---|
| 1 | `len>=3` 才走 FTS，否则 LIKE | **三路无条件并行**（FTS + LIKE + 向量） | P0：trigram 静默丢弃 <3 字词，「cortex 配置」返回**假结果** |
| 2 | 怕 LIKE 太贵才做二分 | **删掉这个理由** —— 实测 LIKE 1.6ms，比 FTS 4.89ms 还快 | P0 实测 |
| 3 | 90 天未访问 → `archived`（无出口） | **只降 `importance` 到 0.1，`status` 保持 `active`** | P0：retention 活埋，与我自己引用的 wakeable 语义相反 |
| 4 | `WHERE last_access < ?` | **`COALESCE(last_access, created_at)`** | `NULL` 比较恒为 UNKNOWN，永远抓不到 |
| 5 | `probeCortex` + `hasCortex` 两处定义 | **合并为一处** | 文档的自检项抓的是文档自己 |
| 6 | 无 `'rebuild'` 初始化 | **补上**，init / 迁移后必跑 | 老卡进不了 FTS 且不报错 |
| 7 | FTS 索引列无 `evidence` | **加进索引列 + 三个触发器同步** | 工程检索最常搜的就是路径 / 报错码 |
| 8 | `approxTokens` 只算汉字区 | **扩到全角标点区 + 全角符号区** | 系统性低估，200 的墙漂到 250+ |
| 9 | 版本残留（§3 标题、尾注） | 清理 | 批注文件最容易在版本痕迹上失信 |

### v0.3 相对 v0.2（review v0.2 复核后）

| # | v0.2 | v0.3 | 来源 |
|---|---|---|---|
| 1 | FTS 用默认 unicode61 | **`tokenize='trigram'` + 2 字查询走 LIKE 兜底** | P0：中文搜不到 |
| 2 | recall 只查 FTS | **JOIN `pw_card` + `WHERE status='active'`** | P0：归档仍被命中 |
| 3 | 调 `cortex.self()` 取身份 | **完全不调**，只做存在性探针 | P0：一次带出关系/情绪/工作记忆 20 条 |
| 4 | vec0 的 project 注释写「partition key」 | 改口径为 **metadata 过滤列** | 注释与语义不符 |
| 5 | 借 cortex 的 `budgetTokens` | **自己实现字符近似 + 按行截断** | review认错（那算依赖） |
| 6 | §8 结论写成通用 | 标注 **仅在 better-sqlite3 成立**，`node:sqlite` 待验 | 环境差异 |
| 7 | 迁移方向待定 | **定 c：只装新经验，老账不迁** | 拍板 |
| 8 | 验证 12 条 | **17 条**（+中文 2 字/热重载/grep/node:sqlite/归档） | 补齐 |

> **一句话教训**：两轮深度评审都在想架构、安全、加载顺序、内存态，**却没人问一句「中文搜得到吗」**。最基础的可用性被两轮评审一起跳过了。

### v0.2 相对 v0.1（上一轮）

| # | v0.1 | v0.2 |
|---|---|---|
| 1 | `awake` 持久化 | **内存态** |
| 2 | FTS 无触发器 | **三触发器** |
| 3 | `ctx.get` 缓存 | **每次现查** |
| 4 | 「不读正文」写在文档 | **代码里不出现那三个词** |
| 5 | 迁移 = 搬走 | **只读分类** |
| 6 | 扫自然语言提醒 | **工程信号触发** |
| 7 | 「沉睡零开销」 | **略零开销 ≈ 内存判断** |
| 8 | `vec0` 无 project | **带 partition key** |
| 9 | 200 token 自造计数 | **借 budgetTokens** |
| 10 | card 硬删 | **软删除** |
| 11 | 备份位置未定 | **出隔离目录** |
| 12 | 无 retention | **90 天归档** |
| 13 | identity 缺字段 | **补齐 B 块六字段** |
| 14 | `float[384]` 硬编码 | **dim 存 state + 启动校验** |
| 15 | 无 `card_count` 问题 | **删掉该列** |

---

*2026-11-28 助手 v0.6。评审：review（五轮）。P1 开工。*




