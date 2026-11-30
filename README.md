# 破妄 · dsh-powang

版本 0.2.0 · MIT

把工程经验沉淀成可检索的卡片：踩过的坑写一条、下次按文件名或报错码搜一条、要看细节再读全文。唤醒时只在系统提示里注入一段 ≤200 token 的工程摘要，睡下时注入 **0 字节**。

## 它能做什么

- **写**：`powang_remember` 把「现象 + 怎么解决 + 证据路径」记成卡片；项目名不存在会自动建，不用先在别处建档。
- **搜**：`powang_recall` 双路并行——FTS5（trigram 分词）+ LIKE，两路各自排名后用 RRF 融合；可再按项目筛、按类型筛。
- **读**：`powang_card` 取单张卡片全文（recall 只返回摘要）。
- **醒睡**：`powang_wake` / `powang_sleep` 控制工程模式。醒着才往系统提示里加摘要，睡着什么都没有；不唤醒就零开销。
- **看清单**：`powang_index` 列项目（沉睡时也能调用，很便宜）；`powang_status` 报告醒没醒、库在哪、几个项目几张卡、schema 版本。
- **语义兜底**（可选）：本机 Ollama 的 `bge-m3`（1024 维）只在前两路都没命中时才跑，用来接住「换个说法」的查询。
- **侧栏面板**：左侧栏的「破妄」里显示项目列表与卡片，带搜索框（文件名 / 报错码 / 关键词）、刷新按钮，卡片可按重要度或编号排序。
- **不吞异常**：索引没建上、向量没算上、query 超过 8 个词被截断、某张卡向量维度对不上，都会写在返回值里，不假装成功。

### 工具

| 工具 | 做什么 |
| --- | --- |
| `powang_wake` | 进工程模式。参数 `project`（这次唤醒针对哪个项目，写在返回里）、`reason`（唤醒原因，会记下来）。顺手给还没算向量的老卡补向量（批量 20 张一次）。 |
| `powang_sleep` | 退出工程模式、注入归零。参数 `summary`（本场摘要，会存进 pw_session）。 |
| `powang_status` | 醒着没、库路径、项目数、卡片数、schema 版本。不连数据库以外的任何东西。 |
| `powang_index` | 列项目清单。参数 `status`：`active`（默认）/ `all`。 |
| `powang_remember` | 写一张卡片。参数 `title`（必填，≤60 字）、`project`、`kind`（bug / design / lesson / snippet / decision）、`problem`、`solution`、`evidence`、`tags`、`importance`（0–1，默认 0.5）。写完会立即回读索引，告诉你搜不搜得到。 |
| `powang_recall` | 检索。参数 `query`（必填，最多用前 8 个词）、`project`、`kind`、`limit`（默认 5，上限 20）。返回摘要 + 命中路径（fts / like / vec）。 |
| `powang_card` | 读一张卡的全文。参数 `id`（数字）。 |

## 装之前要知道

- **要 Node.js 22 以上**：用的是 Node 内置的 `node:sqlite`，不装 sqlite-vec、不编译原生模块。
- **重启后一定是睡着的**：醒没醒只存内存（这是刻意的，否则重启会带着 200 token 自动注入）。要工程模式，每次重启后手动 `powang_wake` 一次。
- **数据在本机**：`~/.dsh/powang/powang.db`（SQLite，WAL 模式，卸载时做 checkpoint）。删掉这个目录等于清空；想换位置就在 `cordis.patch.yml` 的 `config.dataRoot` 指一个新目录。
- **语义路是可选的**：没装 Ollama 也完全可用，只是检索少一路兜底；写卡照样成功，返回值里标「向量没算上」。
- **`powang_recall` 不是纯只读**：命中的卡会 `access_count + 1` 并写 `last_access`。
- **标题少于 3 个字符时 FTS 搜不到**：trigram 分词对两字词无效，这类卡靠 LIKE 路命中，返回值和 `powang_remember` 都会提示。
- **注入有预算**：摘要按近似 token 计数封顶 200，超了就只砍自己的尾巴（逐行），不会挤掉别人的系统提示。
- **只走本机**：除可选的 Ollama 回环 `127.0.0.1:11434` 外不发网络请求；侧栏面板读的是本机 `/__powang/*` 路由。

## 和谁一起用

| 插件 | 为什么 |
| --- | --- |
| `dsh-cortex-memory` | cortex 记情景与自我，破妄记工程经验，两个库互不读写、各自迁移互不影响；如果 cortex 已经在本机跑了 `bge-m3`，破妄直接复用同一个 Ollama 端点，不用再下一套模型。 |
| `dsh-shiori-bridge` | 卡片库按机器共用一份：A 会话里 `powang_remember` 写的卡，B 会话 `powang_recall` 一样搜得到，跨会话接着排障不用重新交代背景。 |

## 需要额外装的软件

### Ollama（可选，只影响语义兜底）

不装也能用：检索仍有 FTS + LIKE 两路。装了之后，前两路都没命中时会用本机向量再搜一次，能接住「换个说法问同一件事」。

- 官方下载页：<https://ollama.com/download>
- 装完拉一次模型（1024 维，约 1.2 GB）：

```powershell
ollama pull bge-m3
```

- 插件的请求地址固定是 `http://127.0.0.1:11434/v1/embeddings`；Ollama 没在跑时它只降级，不报错中断。

## 安装

### 一键包（Windows，推荐给不熟悉命令行的人）

1. 解压 `dsh-powang-0.2.0.zip`；
2. 双击 `install.cmd`；
3. 想先看它要做什么，就在 PowerShell 里跑 `.\install.ps1 -DryRun`（不会改任何东西）。

脚本会找 `dsh` 命令、校验 SHA256、备份 profile 的 `package.json`，再装进 `desktop` profile。装完**重启 DSH**。

### npm

```powershell
dsh plugin --profile desktop add dsh-powang@0.2.0
```

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-powang
```

卡片库留在 `~/.dsh/powang/`，要一起清就删掉这个目录。

## 许可

MIT © 2026 Lh1314-China。问题与建议请走 [Issues](https://github.com/Lh1314-China/dsh-powang/issues)。
