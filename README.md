# dsh-powang · 破妄（助手的左脑）

工程经验与工作记忆的独立库。**睡着时零注入**，醒了才注入专家人格与项目索引。

## 它是什么

- **不是** cortex。cortex 是「我是谁、我和谁、我经历过什么」；破妄是「这事我怎么做对」。
- 独立可用，不读 cortex 的 search/get/write/self。
- 数据在 `<DSH_HOME>/powang/powang.db`（SQLite，FTS trigram + 可选向量；`DSH_HOME` 未设时回退 `~/.dsh`，可用 `config.dataRoot` 改）。

## 兼容性

- Node.js **>=22**；DSH **>=0.2.0-rc.2 <0.5.0**（以 `package.json` 的 `engines.dsh` 为准）。
- 已在 **0.2.2-rc.3**、**0.3.0-rc.4** 上实测：0.3.0-rc.4 上全路径（wake / remember / index / recall / card / digest list / sleep / status）通过；**0.4.0-alpha.1** 隔离测试 profile 加载与 `powang_status` 通过（无需版本豁免）。
- 安装：Windows 一键包见 [Releases](https://github.com/Lh1314-China/dsh-powang/releases)（解压后双击 `install.cmd`，可先 `.\install.ps1 -DryRun`）；或 `dsh plugin --profile desktop add dsh-powang@latest`，装完重启 DSH。

## 工具

| 工具 | 作用 |
|---|---|
| `powang_wake` | 醒来（工程模式），注入项目索引与专家人格；回执里带待收口提示 |
| `powang_sleep` | 睡下，注入归零 |
| `powang_status` | 状态 + 待收口 `digest` 字段 |
| `powang_remember` | 写一张经验卡 |
| `powang_recall` | 检索（FTS + LIKE + RRF，可选向量） |
| `powang_card` | 读一张卡全文 |
| `powang_index` | 项目清单 |
| `powang_digest` | 空闲工作段收口：`list` 看这一段、`commit` 标记已提炼 |

## 空闲收口（0.2.2）

工作持续 **30 分钟没动静**（信号：`<DSH_HOME>/sessions` 里会话文件的最后修改时间）后：

1. 注入里出现〔待收口〕（醒着时）；`powang_wake` 回执与 `powang_status.digest` 也带着（睡着也能看见）
2. `powang_digest action=list` 列出这段改动过的会话文件 + 时间范围
3. 提炼成卡片 → 查 cortex 归档细节、只留指针 → `action=commit until=<时间戳>`

### 每完成一小轮就问这三句（注入里每轮都在）

自动提炼、自动写 cortex 指针做不了判断，所以不自动化，改成**职责提醒**：

- 一小轮 = 一个 bug 修完 / 一个功能做完 / 一次审查过，**不是**等 30 分钟
- ① 这轮有新知识吗 → `powang_remember` 一张卡
- ② cortex 里这轮的工作 trace 堆了细节吗 → 归档细节，只留一条指针
- ③ 还有没收的工作段吗 → `powang_digest action=list`，处理完 `commit`

只提醒、不替人提炼：哪些是细节、哪些是里程碑，需要判断。

配置：`idleDigestMinutes`（默认 30）。

## 能力与边界

**它能干什么。** 八个工具管一套工程经验库：`powang_remember` 写卡（标题 / 问题 / 做法 / 证据 / 标签），`powang_recall` 检索（FTS trigram + LIKE 两路并行，RRF 融合，可选再叠一路向量），`powang_card` 取全文，`powang_index` 列项目，`powang_wake` / `powang_sleep` 负责「醒来注入项目索引和专家人格 / 睡下归零」，`powang_status` 看状态，`powang_digest` 做空闲工作段收口。睡着时零注入，醒了才占提示词预算。

**它不干什么。** 不读 cortex 的 search / get / write / self，cortex 只当存在性探针；不存身份、情绪、关系、生活记忆（那是 cortex 的事）；不自动提炼——30 分钟没动静只给「待收口」提醒，哪些是细节、哪些是里程碑由人判断；不替 cortex 归档，只打印该敲的命令；不做多用户与权限。

**需要什么依赖。** Node ≥ 22、`node:sqlite` 内置，npm 运行时依赖为零；数据在 `<DSH_HOME>/powang/powang.db`（未设 `DSH_HOME` 时回退 `~/.dsh`）。向量检索是可选加分项，依赖本机已跑起来的 Ollama + bge-m3（1024 维），模型与显存都复用现成的。

**没有依赖时降级成什么。** 没有 Ollama：跳过向量，检索退回 FTS + LIKE + RRF 两路，回执里明说「向量没算上」；FTS 不可用只剩 LIKE 一路；两路都空就照实说没搜到，不编；库打不开只写日志，不拖垮宿主。标题短于 3 字时 trigram 索引搜不出，靠 LIKE 兜。

## 验证

> 测试/自检脚本只在源码仓库里（发布包不含 `tests/`）。

```bash
node tests/idle-digest.check.mjs   # 19 项
node tests/status-sql.check.mjs
```

## License

MIT
