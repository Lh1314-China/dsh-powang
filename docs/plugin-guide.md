# dsh-powang · 破妄（助手的左脑）

> 工程经验与工作记忆的独立库。**睡着时零注入**，醒了才注入专家人格与项目索引。
> 当前版本 **0.2.12**，MIT。

它**不是** cortex。cortex 管「我是谁、我和谁、我经历过什么」；破妄管「这事我怎么做对」。独立可用，不读 cortex 的 search / get / write / self，cortex 只当存在性探针。

---

## 1. 可移植性：路径与依赖

| 项 | 说明 |
|---|---|
| 绝对个人路径 | 源码里没有写死的本机路径 |
| 数据目录 | `DSH_HOME/powang`（未设时回退 `~/.dsh/powang`）；`powang.db` 是单个 SQLite 文件 |
| 运行时依赖 | **0 个 npm 运行时依赖**；FTS 走 `node:sqlite` |
| 候选依赖（可选） | 本机已跑起来的 Ollama + `bge-m3`（1024 维）做向量路；没有就退回 FTS + LIKE |
| 环境 | Node ≥ 22；DSH `>=0.2.0-rc.2 <0.5.0`；desktop / web profile 都支持（提供侧栏面板 `client`） |

---

## 2. 功能清单

### 工具（8 个）

| 工具 | 作用 |
|---|---|
| `powang_wake` | 醒来（工程模式）：注入项目索引与专家人格；回执里带待收口提示 |
| `powang_sleep` | 睡下：注入归零 |
| `powang_status` | 状态 + 待收口 `digest` 字段 |
| `powang_remember` | 写一张经验卡（标题 / 问题 / 做法 / 证据 / 标签 / 重要度） |
| `powang_recall` | 检索：FTS trigram + LIKE 两路并行，RRF 融合；可选再叠一路向量 |
| `powang_card` | 读一张卡全文 |
| `powang_index` | 项目清单 |
| `powang_digest` | 空闲工作段收口：`list` 看这一段改动过的会话文件，`commit` 标记已提炼 |

### 空闲收口

工作持续 **30 分钟没动静**（信号：`<DSH_HOME>/sessions` 里会话文件的最后修改时间）后：

1. 注入里出现〔待收口〕（醒着时）；`powang_wake` 回执与 `powang_status.digest` 也带着（睡着也能看见）
2. `powang_digest action=list` 列出这段改动过的会话文件 + 时间范围
3. 提炼成卡片 → 查 cortex 归档细节、只留指针 → `action=commit until=<时间戳>`

只提醒、不替人提炼：哪些是细节、哪些是里程碑，需要判断。配置：`idleDigestMinutes`（默认 30）。

### 降级行为（没有依赖时）

- 没有 Ollama：跳过向量，检索退回 FTS + LIKE + RRF 两路，回执里明说「向量没算上」
- FTS 不可用：只剩 LIKE 一路
- 两路都空：照实说没搜到，不编
- 库打不开：只写日志，不拖垮宿主
- 标题短于 3 字：trigram 索引搜不出，靠 LIKE 兜

---

## 3. 面板

侧栏「**破妄**」入口（`client.js`，`POWANG_ID`）：

- 「破妄 · 左脑」状态卡：工程模式 / 左脑醒着或沉睡、项目数、卡片数、库路径
- 搜索框「搜工程经验（文件名 / 报错码 / 关键词）」
- 项目列表、卡片详情
- 「进入工程模式」/「让左脑睡」按钮
- 睡着时显示「零注入」

---

## 4. 配置

```yaml
- id: powang
  name: 'dsh-powang'
  config:
    idleDigestMinutes: 30     # 空闲多久算一段待收口（默认 30）
    # dataRoot: ''            # 可选；默认 DSH_HOME/powang
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `idleDigestMinutes` | `30` | 空闲工作段判定 |
| `dataRoot` | `DSH_HOME/powang` | 数据目录 |
| 向量（可选） | 关 | 复用本机 Ollama + `bge-m3`（1024 维） |

---

## 5. 自检清单（安装后逐项打勾）

- [ ] `dsh plugin --profile <name> add dsh-powang@latest` 成功
- [ ] 重启 DSH，`powang_*` 工具与侧栏「破妄」入口出现
- [ ] 睡着时（默认）注入为 0；`powang_status` 能看到状态与 `digest`
- [ ] `DSH_HOME` 设为自定义目录时，库落在 `<DSH_HOME>/powang/powang.db`
- [ ] `powang_remember` 写一张卡 → `powang_recall` 搜得到 → `powang_card` 读全文
- [ ] `powang_digest action=list` 能列出待收口；`commit until=<ts>` 能标记
- [ ] 源码仓库内 `node tests/idle-digest.check.mjs` 通过（发布包不含 `tests/`）
- [ ] 无 Ollama 时回执明确说向量没算上（不静默）

---

## 6. 性能清单

- 没有公开的基准数字
- 检索走 SQLite FTS5 trigram + LIKE，RRF 融合；可选向量（Ollama bge-m3）额外一路
- 睡着时零注入（不占提示词预算）
- 库打不开只写日志，不拖垮宿主

---

## 7. 能力偏向

**强在：**

- 独立、零 npm 依赖、单文件 SQLite
- 睡着零注入、醒了才占预算
- 经验卡模型：标题 / 问题 / 做法 / 证据 / 标签 / 重要度
- 双路检索 + RRF；无向量也能用
- 闲置 30 分钟主动提醒收口（但不替人做判断）

**不主打：**

- 不存身份、情绪、关系、生活记忆（那是 cortex 的事）
- 不自动提炼：只提醒，判断留给人
- 不替 cortex 归档，只打印该敲的命令
- 不做多用户与权限

---

## 8. 代码体量

| 范围 | 说明 |
|---|---|
| 发布树 | 通过 `package.json` 的 `files` 白名单发布；含 `docs/`（设计、索引、使用指南）；不含 `test/`、`tests/` 与内部评审记录 |
| JS/MJS | 以当前仓库为准 |

主要文件：`index.js`（67.8 KB）、`client.js`（24.5 KB）、`idle-digest.mjs`、`docs/`、`test/`、`tests/`。

---

## 9. 配置所需

| | 需要什么 |
|---|---|
| **最小** | 装好即用；不需要任何配置或外部服务 |
| **数据** | 默认 `DSH_HOME/powang/powang.db`；可改 `dataRoot` |
| **向量（可选）** | 本机 Ollama + `bge-m3`（1024 维） |
| **环境** | Node ≥ 22 · DSH `>=0.2.0-rc.2 <0.5.0` |

---

## 附：安装

```powershell
dsh plugin --profile desktop add dsh-powang@latest
```
