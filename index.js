// 破妄 · 助手的左脑
//
// 实现进度（设计 v0.6 §12，2026-11-29 核实）：
//   P1 骨架 ✅（建库 / wake / sleep / status / index / FTS 触发器）
//   P2 检索 ✅（FTS trigram + LIKE + RRF 融合，三出口诚实告知）
//   P2.5 语义向量 ✅（全量 cosine，不装 sqlite-vec；FTS+LIKE 都没中时才跑）
//   P3 专家人设注入 ✅（≤200 token，沉睡时空串）
//   P4 工程信号提示 ❌ 未做
//   P5 只读分类报告 ❌ 未做
//
// 三条铁律来自设计文档，代码里必须能看出来：
//   1. AWAKE 是内存态，绝不落库（否则重启后开机就注入，「沉睡不注入」破功）
//   2. 沉睡时 systemPrompt.section 返回空串（不是"少注入"，是零字节）
//   3. 本插件独立可用；cortex 只当存在性探针，绝不读它的 search/get/write/self

import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdirSync, existsSync } from 'node:fs'
import { createIdleDigest, digestHint } from './idle-digest.mjs'

// 数据根必须跟着 DSH_HOME 走。写死 ~/.dsh 会让同一台机器上的两个实例
// （桌面 + web）共用同一个库，各自看到对方的经验卡——2026-12-12 就是这样：
// 另一个实例设了独立的 DSH_HOME，powang 却仍然打开了本机的 ~/.dsh/powang。
const dshHomeDir = () => process.env.DSH_HOME || join(homedir(), '.dsh')

export const name = 'dsh-powang'
export const inject = ['tools', 'systemPrompt']

// ── 内存态：醒没醒这件事**不跨进程** ──────────────────────────────
// 设计 §5 / P0-1：持久化 awake=true 会让重启后开机就注入 200 token。
// 重启后的正确状态永远是「睡着」。
let AWAKE = false
let AWAKE_SINCE = null
let AWAKE_REASON = ''

// ── 侧栏路由的准入（2026-12-11 A 组，淬审查 P1）──────────────────────
// 原来 mountRoutes 里的 guard 只看「库打不开就 503」，于是**任意网页**可以用一个普通表单
// 跨站 POST /__powang/wake|sleep（简单请求，不需要自定义头）：让破妄进工程模式、把任意
// 文本写进 pw_session。这里按 cortex 的口径补准入，并且要求 Host 是回环/私网 IP 字面量——
// 这一步专防 DNS rebinding（evil.com 解析到本机 IP 时，Host 仍是域名，不是 IP，过不去）。
// Origin 只要求「有就必须与 Host 一致」；'null'（沙箱 iframe / 非 http 页面）放过，因为
// 真正挡住跨站的是 Sec-Fetch-Site 与 Host 两道。
const LOCAL_HOSTNAME = /^(?:localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/i

// 2026-12-11 B 组（淬审查 P1）：项目名会被拼进 system prompt 的「项目（活跃 N）」行。
// 名字带换行就能伪造出看起来像系统规则的新行；这里统一压成单行、去控制字符、限长。
// 写入口也用它，读出口也用它——老卡片里已经有换行的，注入时同样会被压平。
export function cleanInlineName(raw, max = 40) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

// 写入侧用同一套规则，但「太长」要明确拒绝（而不是悄悄截断成另一个名字）。
// 注意：长度判断必须在截断之前量原文，否则判断永远为假。
export function normalizeProjectInput(raw) {
  const text = String(raw ?? '')
  if (text.trim().length > 60) return { name: '', error: 'project 名超过 60 字，请压缩。' }
  return { name: cleanInlineName(text, 60), error: null }
}

export function isTrustedRequest(req) {
  const headers = req?.headers ?? {}
  const site = String(headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site && site !== 'same-origin' && site !== 'none') return false
  const host = String(headers.host ?? '')
  if (!host) return false
  let hostname
  try {
    hostname = new URL(`http://${host}`).hostname
  } catch {
    return false
  }
  if (!LOCAL_HOSTNAME.test(hostname)) return false
  const origin = String(headers.origin ?? '')
  // 桌面端（Electron/webview）里页面的 Origin 可能是 'null' 或 file:// —— 都不是远程站点，
  // 挡跨站靠的是上面 Sec-Fetch-Site 与 Host 两道；这里只拦「有 Origin 且与 Host 不一致」的 http(s)。
  if (origin && origin !== 'null' && !origin.startsWith('file://')) {
    try {
      if (new URL(origin).host !== host) return false
    } catch {
      return false
    }
  }
  return true
}

// 2026-12-11（第二轮复审 P1）：Host 只证明「请求头长得像本机」，不证明「对端是本机」。
// webServer 若绑在 0.0.0.0，同一 Wi-Fi 的设备带 `Host: 192.168.x.x` 也能过 Host 判据。
// 写路由（wake/sleep）额外要求对端地址是回环：读面板可以放宽，写不行。
export function isLoopbackAddress(value) {
  const address = String(value ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (address === '::1' || address === '0:0:0:0:0:0:0:1') return true
  if (address.startsWith('127.')) return true
  if (address.startsWith('::ffff:127.')) return true
  return false
}

const SCHEMA_VERSION = 2

// P1 建的表；P2.5 加 pw_vec（语义向量，复用 cortex 的 bge-m3）
// 2026-12-10：导出给测试用（test/schema.test.mjs 要在临时库里复现同一套表）。
export const DDL = `
CREATE TABLE IF NOT EXISTS pw_project (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  path        TEXT,
  kind        TEXT,
  status      TEXT NOT NULL DEFAULT 'active',
  last_active TEXT,
  summary     TEXT
);

CREATE TABLE IF NOT EXISTS pw_card (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  TEXT REFERENCES pw_project(id),
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  problem     TEXT,
  solution    TEXT,
  evidence    TEXT,
  tags        TEXT,
  importance  REAL NOT NULL DEFAULT 0.5,
  access_count INTEGER NOT NULL DEFAULT 0,
  last_access TEXT,
  status      TEXT NOT NULL DEFAULT 'active',
  origin_trace_id TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_card_proj   ON pw_card(project_id, kind, status);
CREATE INDEX IF NOT EXISTS idx_card_imp    ON pw_card(importance DESC, status);
CREATE INDEX IF NOT EXISTS idx_card_access ON pw_card(last_access);

CREATE VIRTUAL TABLE IF NOT EXISTS pw_card_fts USING fts5(
  title, problem, solution, evidence, tags,
  content='pw_card', content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS pw_card_ai AFTER INSERT ON pw_card BEGIN
  INSERT INTO pw_card_fts(rowid, title, problem, solution, evidence, tags)
  VALUES (new.id, new.title, new.problem, new.solution, new.evidence, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS pw_card_ad AFTER DELETE ON pw_card BEGIN
  INSERT INTO pw_card_fts(pw_card_fts, rowid, title, problem, solution, evidence, tags)
  VALUES ('delete', old.id, old.title, old.problem, old.solution, old.evidence, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS pw_card_au AFTER UPDATE ON pw_card BEGIN
  INSERT INTO pw_card_fts(pw_card_fts, rowid, title, problem, solution, evidence, tags)
  VALUES ('delete', old.id, old.title, old.problem, old.solution, old.evidence, old.tags);
  INSERT INTO pw_card_fts(rowid, title, problem, solution, evidence, tags)
  VALUES (new.id, new.title, new.problem, new.solution, new.evidence, new.tags);
END;

CREATE TABLE IF NOT EXISTS pw_identity (
  id            TEXT PRIMARY KEY,
  version       INTEGER NOT NULL,
  content       TEXT NOT NULL,
  rationale     TEXT NOT NULL,
  trigger_kind  TEXT,
  evidence_refs TEXT,
  proposed_by   TEXT,
  approved_by   TEXT,
  superseded_by TEXT,
  status        TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_version ON pw_identity(version);

CREATE TABLE IF NOT EXISTS pw_session (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES pw_project(id),
  summary    TEXT,
  status     TEXT,
  started_at TEXT,
  ended_at   TEXT
);

-- 语义向量（P2.5）。不装 sqlite-vec：卡量级在千以内时全量 cosine 已经够快，
-- 而且少一个原生依赖就少一处「装不上」。真到万级再换 vec0。
-- vec 存 Float32Array 的原始字节（1024 × 4 = 4KB/张）。
CREATE TABLE IF NOT EXISTS pw_vec (
  card_id    INTEGER PRIMARY KEY,
  dim        INTEGER NOT NULL,
  model      TEXT NOT NULL,
  vec        BLOB NOT NULL,
  updated_at TEXT NOT NULL
);

-- 只存需要跨重启保留的：embedding_dim / identity_active / schema_version
-- ⚠️ awake 不在这里
CREATE TABLE IF NOT EXISTS pw_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`

const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
}

// ── 语义向量：复用 cortex 已经在跑的 Ollama（bge-m3），零成本 ────────────
// cortex-memory/model-config.json 里 embedding.mode=local、bge-m3、1024 维。
// 同一个模型、同一个端口，破妄只需要一个 fetch —— 不下载模型、不多份内存、不要 key。
const EMBED_URL = 'http://127.0.0.1:11434/v1/embeddings'
const EMBED_MODEL = 'bge-m3'
const EMBED_DIM = 1024
// 冷启动第一次 embed 实测 7867ms（Ollama 刚醒要加载模型）。
// 给 6s 会让 DSH 起来后第一次语义查询必然报「向量路挂了」——所以放到 15s。
// 写卡那条路径用更短的超时（见 remember），因为写卡不该被拖太久。
const EMBED_TIMEOUT_COLD = 15000
const EMBED_TIMEOUT_WRITE = 8000

/** 批量拿向量。失败就抛，调用方自己决定降级。 */
async function embedTexts(texts, { timeoutMs = EMBED_TIMEOUT_COLD } = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return []
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(EMBED_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, input: texts }),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`embed HTTP ${res.status}`)
    const data = await res.json()
    const arr = data?.data
    if (!Array.isArray(arr) || arr.length !== texts.length) {
      throw new Error(`embed 返回条数不对：${arr?.length ?? '?'} / ${texts.length}`)
    }
    return arr.map((d) => {
      const v = d?.embedding
      if (!Array.isArray(v) || v.length !== EMBED_DIM) throw new Error('embed 维度不对')
      return Float32Array.from(v)
    })
  } finally {
    clearTimeout(timer)
  }
}

function cosSim(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** Float32Array ↔ BLOB（直接拿底层字节，不转 JSON，省一半空间） */
function vecToBlob(v) {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
}
function blobToVec(buf) {
  if (!buf || buf.byteLength % 4 !== 0) return null
  // 复制一份，避免 sqlite 的 buffer 被回收后视图悬空
  const copy = Buffer.from(buf)
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4)
}

function nowIso() {
  return new Date().toISOString()
}

// 字符近似 token 计数（设计 §5：不借 cortex 的 budgetTokens，它算依赖）
const CJK = /[\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]/g
function approxTokens(s) {
  return (s.match(CJK) || []).length + Math.ceil(s.replace(CJK, '').length / 4)
}

// 2026-12-05 助手：注入预算 200 → 560。
// 原来的 200 是给「一句话人格」定的；11-29 把人格加强成 19 行工程专家（用户要求）之后
// 预算没跟着改 —— 实测人格块本身 441 token，200 的预算每次都从尾巴砍掉 12 行，
// 包括第 4 条硬线、【条件反射】全部、【边界】全部，以及后面的项目名与收口提醒。
// 也就是说那次加强只兑现了 7/19。这里让预算配得上内容；
// 同时下面加了「截断必须可见」的标记，不再允许悄悄砍。
// 2026-12-09 助手：560 → 640。加了【收口 · 每完成一小轮就问这三句】之后
// 完整注入实测约 600 token，560 会把收口块最后两句砍掉 —— 又变成「写了但没进模型」。
const INJECT_BUDGET_TOKENS = 640

export function apply(ctx, config = {}) {
  const disposers = []
  const log = (m) => { try { ctx.logger?.info?.(`[powang] ${m}`) } catch { /* 日志失败不许拖垮 */ } }

  let db = null
  let dataRoot = ''
  let idleDigest = null
  let idleCache = { at: 0, state: null }

  // 空闲状态带 30 秒缓存：注入每轮读、status 被面板轮询读，
  // 不缓存的话每次都要递归扫会话目录（172 个文件）。
  const IDLE_CACHE_MS = 30000
  const getIdleState = () => {
    if (!idleDigest) return null
    const now = Date.now()
    if (!idleCache.state || now - idleCache.at > IDLE_CACHE_MS) {
      idleCache = { at: now, state: idleDigest.inspect(now) }
    }
    return idleCache.state
  }

  const openDb = () => {
    dataRoot = config.dataRoot || join(dshHomeDir(), 'powang')
    let handle = null
    try {
      if (!existsSync(dataRoot)) mkdirSync(dataRoot, { recursive: true })
      const dbPath = join(dataRoot, 'powang.db')
      handle = new DatabaseSync(dbPath)

      // journal_mode 返回值要检查：网络盘/只读挂载会静默退成 delete（review P1 复核 ④）
      const jm = handle.prepare('PRAGMA journal_mode = WAL').get()
      const actualMode = String(jm?.journal_mode ?? '').toLowerCase()
      if (actualMode !== 'wal') log(`⚠️ journal_mode 实际是 ${actualMode || '未知'}，不是 wal`)

      handle.exec('PRAGMA foreign_keys = ON;')
      // 多连接时别立刻 SQLITE_BUSY，等一会儿（review P1 复核 ④）
      handle.exec('PRAGMA busy_timeout = 5000;')

      handle.exec(DDL)

      // ── schema_version：先读后比，**绝不无条件覆盖**（review P1 复核 ② 真 bug）──
      // 旧写法会把 v99 的老库静默标成 v1，下次查询对着「以为已迁移」的结构跑，
      // 报错是 no such column，离根因很远。升级那天全崩就是这种写法。
      let stored = null
      let storedRaw = null
      try {
        const row = handle.prepare("SELECT value FROM pw_state WHERE key = 'schema_version'").get()
        storedRaw = row?.value == null ? null : String(row.value)
        stored = storedRaw === null ? null : Number(storedRaw)
      } catch { stored = null; storedRaw = null }

      if (stored === null) {
        // 首建
        handle.prepare("INSERT INTO pw_state(key, value) VALUES('schema_version', ?)").run(String(SCHEMA_VERSION))
      } else if (Number.isNaN(stored)) {
        // 脏值：单独报，别靠 UNIQUE 冲突兜底（那个报错会把人带偏）
        log('❌ schema_version 不是数字（原始值：' + String(storedRaw ?? '') + '），拒绝启动')
        try { handle.close() } catch { /* ignore */ }
        return null
      } else if (stored > SCHEMA_VERSION) {
        // 库比插件新：拒绝启动，不碰数据
        log(`❌ 库 schema v${stored} 比插件 v${SCHEMA_VERSION} 新，拒绝启动（不碰数据）`)
        try { handle.close() } catch { /* ignore */ }
        return null
      } else if (stored < SCHEMA_VERSION) {
        // ⚠️ P0（review 2026-11-29）：这里原来只打日志、**不写版本号**，于是
        //   stored 永远是 1、SCHEMA_VERSION 永远 2 → `stored !== SCHEMA_VERSION` 恒真
        //   → 每次启动都跑一次 FTS 全量 rebuild。P1 的 4.2 修掉的正是这个，又回来了。
        //
        // v1 → v2 只是**加表**（DDL 全是 IF NOT EXISTS，上面 handle.exec(DDL) 已经建好），
        // 不需要搬数据 —— 所以迁移成功后必须把版本写进去。
        log(`库 schema v${stored} → v${SCHEMA_VERSION}：仅加表，无需搬数据`)
        try {
          handle.prepare("UPDATE pw_state SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION))
          stored = SCHEMA_VERSION   // 同步内存值：下面的 rebuild 条件要用新值，否则照样每次重建
        } catch (e) {
          log(`⚠️ schema_version 写不进去：${e instanceof Error ? e.message : String(e)}（下次启动会再试）`)
        }
      } // stored === SCHEMA_VERSION：什么都不做

      // 外部内容表在「库已存在 / 加过列 / 导入过历史卡」时必须重建 FTS，
      // 否则表现为「库里明明有这张卡，就是搜不到」且不报错（review P1 复核 ③）
      //
      // 但**不要每次启动都跑**：5000 卡时 trigram 重建是几百毫秒级，
      // 每重启一次 DSH 就付一次（review P1 修复复核 4.2）。
      // 只在首建 / 版本变化时跑。
      if (stored === null || stored !== SCHEMA_VERSION) {
        try {
          handle.prepare("INSERT INTO pw_card_fts(pw_card_fts) VALUES('rebuild')").run()
          log('FTS 索引已重建（首建或版本变化）')
        } catch (e) {
          log(`FTS rebuild 失败：${e instanceof Error ? e.message : String(e)}`)
        }
      }

      log(`库就绪：${dbPath}`)
      return handle
    } catch (error) {
      // 单独走 error 级别：静默降级和「诚实」是两件事（review P1 复核 ⑤）
      const msg = error instanceof Error ? error.message : String(error)
      // 不关会泄漏句柄 + 锁住 db 文件（review P1 修复复核 P1）
      try { handle?.close?.() } catch { /* 关不掉也别拖垮 */ }
      try { ctx.logger?.error?.(`[powang] 库打不开：${msg}`) } catch { log(`库打不开：${msg}`) }
      return null
    }
  }

  // ── 唤醒 / 休眠 / 状态：工具与面板共用同一套实现 ────────────────
  // 2026-12-03：右下角按钮和微面板要调同一件事，逻辑只写一处。
  // 两处各写一份的话，迟早出现「工具说睡了、面板还显示醒着」。
  const wakeBrain = ({ project, reason } = {}) => {
    if (AWAKE) {
      return { text: `破妄已醒（自 ${AWAKE_SINCE}，原因：${AWAKE_REASON || '—'}）` }
    }
    AWAKE = true
    AWAKE_SINCE = nowIso()
    AWAKE_REASON = cleanInlineName(reason, 200)
    const scopeProject = cleanInlineName(project, 60)
    const scope = scopeProject ? `（限定项目：${scopeProject}）` : ''
    let projLine = ''
    try {
      if (db) {
        const rows = db.prepare("SELECT name, status FROM pw_project WHERE status = 'active' ORDER BY last_active DESC LIMIT 12").all()
        if (rows.length) projLine = `\n活跃项目 ${rows.length}：${rows.map((r) => cleanInlineName(r.name)).join(' / ')}`
      }
    } catch { /* 读不到就不报项目 */ }
    // P2.5：醒来顺手把没向量的旧卡补上（异步，不阻塞唤醒）
    // ⚠️ P1（review 2026-11-29）：原来逐张补 + 硬编码 6000ms，第一张就撞 Ollama 冷启动
    //    （冷启动实测 7867ms）→ 一张都补不上。实证：重启后 pw_vec 是 0 行。
    //    改成**批量 + 15s**。
    void (async () => {
      try {
        if (!db) return
        const missing = db.prepare(`
          SELECT c.id, c.title, c.problem, c.solution, c.evidence FROM pw_card c
          LEFT JOIN pw_vec v ON v.card_id = c.id
          WHERE c.status = 'active' AND v.card_id IS NULL LIMIT 200
        `).all()
        if (!missing.length) return
        const BATCH = 20
        let done = 0
        for (let i = 0; i < missing.length; i += BATCH) {
          const slice = missing.slice(i, i + BATCH)
          try {
            const texts = slice.map((c) => [c.title, c.problem, c.solution, c.evidence].filter(Boolean).join('\n'))
            const vs = await embedTexts(texts, { timeoutMs: EMBED_TIMEOUT_COLD })
            for (let k = 0; k < slice.length; k += 1) {
              db.prepare('INSERT OR REPLACE INTO pw_vec(card_id, dim, model, vec, updated_at) VALUES (?,?,?,?,?)')
                .run(slice[k].id, EMBED_DIM, EMBED_MODEL, vecToBlob(vs[k]), nowIso())
              done += 1
            }
          } catch { break } // Ollama 挂了就整体停，不逐张硬试
        }
        if (done) log(`破妄：补了 ${done} 张卡的向量（批量 ${BATCH}/次）`)
      } catch { /* 补不上不影响用 */ }
    })()
    // 醒来时也要能看见「有工作段没收口」：睡着时注入是零字节，
    // 光靠注入提醒等于「不开破妄就永远不知道」（2026-12-09 发现的缺口）。
    let digestLine = ''
    try {
      const hint = digestHint(getIdleState(), { compact: true })
      if (hint) digestLine = `\n${hint}`
    } catch {
      /* 提示失败不影响唤醒 */
    }
    return { text: `破妄已醒${scope}。主意识仍是助手，我只负责经验与检索。${projLine}${digestLine}` }
  }

  const sleepBrain = ({ summary } = {}) => {
    if (!AWAKE) return { text: '破妄本来就是睡着的。' }
    const since = AWAKE_SINCE
    AWAKE = false
    AWAKE_SINCE = null
    AWAKE_REASON = ''
    let extra = ''
    const note = String(summary ?? '').trim()
    if (note) {
      try {
        if (db) {
          db.prepare('INSERT INTO pw_session(id, summary, status, started_at, ended_at) VALUES (?,?,?,?,?)')
            .run(`pws_${Date.now().toString(36)}`, note.slice(0, 2000), 'done', since, nowIso())
          extra = '\n本场摘要已记。'
        }
      } catch { extra = '\n（摘要没写进去，但不影响休眠）' }
    }
    return { text: `破妄睡了（醒于 ${since}）。注入已归零。${extra}` }
  }

  // 状态只有一个数据源：工具、面板、右下角按钮全读它
  const readStatus = () => {
    // 待收口状态也放进 status：面板和 powang_status 都能看见，
    // 不再只有「醒着并且刚好注入了」那一刻才知道。
    let digest = null
    try {
      const st = getIdleState()
      if (st) {
        digest = {
          due: Boolean(st.due),
          idleMinutes: Math.max(1, Math.round(Number(st.idleMs ?? 0) / 60000)),
          files: Array.isArray(st.files) ? st.files.length : 0,
          hint: digestHint(st, { compact: true }),
        }
      }
    } catch {
      digest = null
    }
    const base = {
      ok: true,
      awake: AWAKE,
      awakeSince: AWAKE_SINCE,
      awakeReason: AWAKE_REASON,
      // 破妄的「模式」：醒 = 工程模式；睡 = 普通模式（零注入）
      mode: AWAKE ? 'engineering' : 'normal',
      dbOk: false,
      ...(digest ? { digest } : {}),
    }
    if (!db) {
      return {
        ...base,
        error: '库未打开（数据目录不可写，或库比插件新而被拒绝启动）',
      }
    }
    try {
      const p = db.prepare('SELECT COUNT(*) AS n FROM pw_project').get()
      const c = db.prepare("SELECT COUNT(*) AS n FROM pw_card WHERE status = 'active'").get()
      const v = db.prepare("SELECT value FROM pw_state WHERE key = 'schema_version'").get()
      const total = Number(c?.n ?? 0)
      let vectors = null
      let vecError = null
      try {
        vectors = Number(db.prepare("SELECT COUNT(*) AS n FROM pw_vec WHERE card_id IN (SELECT id FROM pw_card WHERE status = 'active')").get()?.n ?? 0)
      } catch (error) {
        vecError = String(error?.message ?? error)
      }
      return {
        ...base,
        dbOk: true,
        // 2026-12-11（第二轮复审 P2）：只回相对位置，不回绝对路径
        // （绝对路径是「精准打路径」的前置情报；局域网读面板时尤其不该给）。
        dbPath: 'powang.db',
        projects: p?.n ?? 0,
        cards: total,
        vectors,
        schemaVersion: v?.value ?? null,
        ...(vecError ? { vecError } : {}),
      }
    } catch (error) {
      return { ...base, error: String(error?.message ?? error) }
    }
  }

  // 工具的文字版：与 readStatus 同源，不另算一遍
  const statusText = (s) => {
    const lines = [`状态：${s.awake ? `醒着（自 ${s.awakeSince}）` : '睡着（零注入）'}`]
    if (s.awake && s.awakeReason) lines.push(`唤醒原因：${s.awakeReason}`)
    if (!s.dbOk) {
      lines.push('库：未打开（数据目录不可写，或库比插件新而被拒绝启动）')
      return lines.join('\n')
    }
    lines.push(`库：${s.dbPath}`)
    lines.push(`项目 ${s.projects} · 活跃卡片 ${s.cards} · schema v${s.schemaVersion ?? '?'}`)
    if (s.vectors != null) {
      lines.push(`向量：已启用（${s.vectors}/${s.cards} 张卡有向量）${s.vectors < s.cards ? '，缺的下次 wake 自动补' : ''}`)
    } else if (s.vecError) {
      lines.push(`向量：状态读不到（${s.vecError}）`)
    }
    return lines.join('\n')
  }

  // ── 四个工具（P1 只这些，不碰检索）────────────────────────────
  const tools = [
    {
      name: 'powang_wake',
      description: '唤醒破妄（左脑）：进入工程模式，注入项目索引与专家人格摘要。可带 project 限定范围。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: '限定到某个项目（可省）' },
          reason: { type: 'string', description: '为什么唤（可省，会记下来）' },
        },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args = {}) {
        return wakeBrain({ project: args.project, reason: args.reason })
      },
      presentCall: () => ({ card: 'generic', title: '破妄·醒', kind: 'other' }),
    },
    {
      name: 'powang_sleep',
      description: '让破妄休眠：退出工程模式，注入归零。可留一句本场摘要。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string', description: '本场做了什么（可省）' },
        },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args = {}) {
        return sleepBrain({ summary: args.summary })
      },
      presentCall: () => ({ card: 'generic', title: '破妄·睡', kind: 'other' }),
    },
    {
      name: 'powang_status',
      description: '破妄的状态：醒着吗、库在哪、几个项目几张卡、schema 版本。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute() {
        return { text: statusText(readStatus()) }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·状态', kind: 'other' }),
    },
    {
      name: 'powang_index',
      description: '列项目清单（沉睡时也便宜，是给主脑和 cortex 看的唯一入口）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['active', 'all'], description: '默认 active' },
        },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args = {}) {
        if (!db) return { text: '⚠️ 破妄不可用：库打不开（数据目录不可写，或库比插件新）。' }
        const wantAll = args.status === 'all'
        try {
          const rows = db.prepare(
            wantAll
              ? 'SELECT name, path, status, summary, last_active FROM pw_project ORDER BY last_active DESC'
              : "SELECT name, path, status, summary, last_active FROM pw_project WHERE status = 'active' ORDER BY last_active DESC"
          ).all()
          if (!rows.length) return { text: '还没有项目。' }
          const lines = rows.map((r, i) => {
            const s = r.summary ? ` — ${String(r.summary).slice(0, 60)}` : ''
            return `${i + 1}. ${r.name}${r.status && r.status !== 'active' ? ` [${r.status}]` : ''}${s}`
          })
          return { text: `项目 ${rows.length} 个：\n${lines.join('\n')}` }
        } catch (error) {
          return { text: `读项目失败：${error instanceof Error ? error.message : String(error)}` }
        }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·项目', kind: 'other' }),
    },
    {
      name: 'powang_remember',
      description: '把一条工程经验写成卡片（写进左脑）。项目不存在会自动建。problem/solution 只写「现象+结论」，不要抄对话原句。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '一句话标题（≤60 字）' },
          project: { type: 'string', description: '项目名（不存在会自动建）' },
          kind: { type: 'string', enum: ['bug', 'design', 'lesson', 'snippet', 'decision'], description: '默认 lesson' },
          problem: { type: 'string', description: '出了什么事（现象，不抄原话）' },
          solution: { type: 'string', description: '怎么解决的' },
          evidence: { type: 'string', description: '证据：文件路径/行号/报错码，不存全文' },
          tags: { type: 'array', items: { type: 'string' } },
          importance: { type: 'number', description: '0-1，默认 0.5' },
        },
        required: ['title'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args = {}) {
        if (!db) return { text: '⚠️ 破妄不可用：库打不开。' }
        const title = String(args.title ?? '').trim()
        if (!title) return { text: '拒绝：title 不能为空。' }
        if (title.length > 60) return { text: '拒绝：title 超过 60 字，请压缩。' }
        const kind = args.kind ?? 'lesson'
        const impRaw = Number(args.importance ?? 0.5)
        const imp = Number.isFinite(impRaw) ? Math.max(0, Math.min(1, impRaw)) : 0.5
        const now = nowIso()
        try {
          // 项目不存在就建（记一条工程经验时不该被"先建项目"卡住）
          let projectId = null
          const projectInput = normalizeProjectInput(args.project)
          if (projectInput.error) return { text: `拒绝：${projectInput.error}` }
          const projName = projectInput.name
          if (projName) {
            const found = db.prepare('SELECT id FROM pw_project WHERE name = ?').get(projName)
            if (found) {
              projectId = found.id
              db.prepare('UPDATE pw_project SET last_active = ? WHERE id = ?').run(now, projectId)
            } else {
              projectId = `pw_proj_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
              db.prepare('INSERT INTO pw_project(id, name, status, last_active) VALUES (?,?,?,?)')
                .run(projectId, projName, 'active', now)
            }
          }
          const tags = Array.isArray(args.tags) ? JSON.stringify(args.tags.map(String)) : null
          const info = db.prepare(`
            INSERT INTO pw_card(project_id, kind, title, problem, solution, evidence, tags, importance, created_at)
            VALUES (?,?,?,?,?,?,?,?,?)
          `).run(projectId, kind, title, args.problem ?? null, args.solution ?? null, args.evidence ?? null, tags, imp, now)
          const id = Number(info.lastInsertRowid)
          // P2.5：写卡同时算语义向量。Ollama 挂了**不影响写卡**，只标记没向量。
          let vecNote = ''
          try {
            const vText = [title, args.problem, args.solution, args.evidence].filter(Boolean).join('\n')
            const [v] = await embedTexts([vText], { timeoutMs: EMBED_TIMEOUT_WRITE })
            db.prepare('INSERT OR REPLACE INTO pw_vec(card_id, dim, model, vec, updated_at) VALUES (?,?,?,?,?)')
              .run(id, EMBED_DIM, EMBED_MODEL, vecToBlob(v), now)
            vecNote = ' · 向量 ✅'
          } catch {
            vecNote = ' · 向量 ⚠️ 没算上（Ollama 没跑？不影响 FTS/LIKE）'
          }
          // 立即回读：直接查索引行，**不走 MATCH**（review P2 复核 P0-2）
          // MATCH 对 2 字标题会搜不到，但索引其实是好的 —— 那样会误报"没搜到"
          let indexed = false
          try {
            const hit = db.prepare('SELECT rowid FROM pw_card_fts WHERE rowid = ?').get(id)
            indexed = !!hit
          } catch { indexed = false }
          const shortTitle = title.replace(/\s/g, '').length < 3
          const note = indexed
            ? (shortTitle
              ? '✅ 已索引（但标题不足 3 字，FTS 的 trigram 搜不出，靠 LIKE 路命中）'
              : '✅ 可搜到')
            : '❌ 索引没建上（这是真问题，不是分词）'
          return { text: `已记下 #${id}「${title}」${projectId ? `（项目：${projName}）` : ''}\nFTS 索引：${note}${vecNote}` }
        } catch (error) {
          return { text: `写入失败：${error instanceof Error ? error.message : String(error)}` }
        }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·记', kind: 'other' }),
    },
    {
      name: 'powang_recall',
      description: '在左脑里检索工程经验（FTS + LIKE 双路并行 + RRF 融合）。返回摘要，要全文再调 powang_card。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '要搜什么（文件名/报错码/关键词都行）' },
          project: { type: 'string', description: '限定项目名（可省）' },
          kind: { type: 'string', description: '限定类型 bug/design/lesson/snippet/decision（可省）' },
          limit: { type: 'number', description: '返回几条，默认 5，上限 20' },
        },
        required: ['query'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,   // ⚠️ 它会写 last_access，不是只读
      async execute(args = {}) {
        if (!db) return { text: '⚠️ 破妄不可用：库打不开。' }
        const q = String(args.query ?? '').trim()
        if (!q) return { text: '拒绝：query 不能为空。' }
        const limit = Math.max(1, Math.min(20, Number(args.limit ?? 5)))
        const t0 = Date.now()

        // 词集**两路共用同一个**（review P2 复核：两路词不同，RRF 就不是在比同一件事）
        const allWords = q.split(/\s+/).filter(Boolean)
        const MAX_WORDS = 8
        const words = allWords.slice(0, MAX_WORDS)
        const truncatedNote = allWords.length > MAX_WORDS
          ? `\n⚠️ query 有 ${allWords.length} 个词，只用了前 ${MAX_WORDS} 个：${words.join(' ')}`
          : ''

        // 过滤谓词：三路必须**逐字一致**（review RRF 复核 ③）
        let projId = null
        if (args.project) {
          const p = db.prepare('SELECT id FROM pw_project WHERE name = ?').get(String(args.project))
          if (!p) return { text: `没有叫「${args.project}」的项目。用 powang_index 看现有项目。` }
          projId = p.id
        }
        const kindFilter = args.kind ? String(args.kind) : null
        const extraWhere = []
        const extraArgs = []
        if (projId) { extraWhere.push('c.project_id = ?'); extraArgs.push(projId) }
        if (kindFilter) { extraWhere.push('c.kind = ?'); extraArgs.push(kindFilter) }
        const tail = extraWhere.length ? ' AND ' + extraWhere.join(' AND ') : ''

        // ⚠️ P1（review 2026-11-29）：「多少张卡没向量」必须在**两个出口共用同一个数**。
        //    原来只在 ranks.size===0 的分支里数，成功出口那句 `vecNoVec > 0` 永远为 false —— 死代码。
        //    现在进来就数一次。
        let vecNoVec = 0
        try {
          const nr = db.prepare(`
            SELECT COUNT(*) AS n FROM pw_card c
            LEFT JOIN pw_vec v ON v.card_id = c.id
            WHERE c.status = 'active'${tail} AND v.card_id IS NULL
          `).get(...extraArgs)
          vecNoVec = Number(nr?.n ?? 0)
        } catch { vecNoVec = 0 }

        const N_CAND = 50
        const K_RRF = 60
        const W_LIKE = 1.0
        const W_FTS = 0.8
        // ⚠️ review 2026-11-29 说得对：向量只在另两路全空时才跑，那时它一定是唯一候选，
        //    W_VEC 对排序**毫无作用**。这不是三路融合，是「两路 + 语义兜底」。
        //    保留这个常量只是为了公式统一；真要做融合，得让向量在另两路有结果时也参与。
        const W_VEC = 0.6
        const ranks = new Map() // cardId -> { like?:rank, fts?:rank, vec?:rank }

        const bump = (id, lane, rank) => {
          if (!ranks.has(id)) ranks.set(id, {})
          ranks.get(id)[lane] = rank
        }

        let ftsOk = true
        let likeOk = true
        let errNote = ''

        // ── 路①：FTS（每个词单独包引号，**用空格连接**）──
        // ⚠️ 三件事都是实测过的（review P2 复核 P0-1）：
        //   1. 整串当短语 `"MATCH 别名"` → 0 行（词在标题里不相邻就搜不到）
        //   2. 显式 AND 字面 `"MATCH" AND "别名"` → 0 行（trigram 下 AND 是个坑）
        //   3. 空格连接 `"MATCH" "别名"` → 1 行  ← 唯一可用
        try {
          const ftsQuery = words.map((w) => `"${w.replace(/"/g, '""')}"`).join(' ')
          // ⚠️ FTS5 的 MATCH 左侧必须是表名，不能起别名
          const rows = db.prepare(`
            SELECT pw_card_fts.rowid AS id
            FROM pw_card_fts JOIN pw_card c ON c.id = pw_card_fts.rowid
            WHERE pw_card_fts MATCH ? AND c.status = 'active'${tail}
            ORDER BY bm25(pw_card_fts)
            LIMIT ${N_CAND}
          `).all(ftsQuery, ...extraArgs)
          rows.forEach((r, i) => bump(Number(r.id), 'fts', i + 1))
        } catch (e) {
          ftsOk = false
          errNote = e instanceof Error ? e.message : String(e)
        }

        // ── 路②：LIKE（多词 AND；必须自带 ORDER BY，否则 rank = 插入顺序）──
        // ⚠️ 通配符必须转义（review 2026-11-29：路由那边已修，工具这边不能落后）
        const escLike = (s) => String(s).replace(/[\\%_]/g, (m) => '\\' + m)
        try {
          const groups = []
          const wargs = []
          for (const w of words) {
            const like = `%${escLike(w)}%`
            groups.push("(c.title LIKE ? ESCAPE '\\' OR c.problem LIKE ? ESCAPE '\\' OR c.solution LIKE ? ESCAPE '\\' OR c.evidence LIKE ? ESCAPE '\\' OR c.tags LIKE ? ESCAPE '\\')")
            wargs.push(like, like, like, like, like)
          }
          const whereLike = groups.length ? ' AND ' + groups.join(' AND ') : ''
          const firstLike = `%${escLike(words[0] ?? q)}%`
          const rows = db.prepare(`
            SELECT c.id
            FROM pw_card c
            WHERE c.status = 'active'${tail}${whereLike}
            ORDER BY (c.title LIKE ? ESCAPE '\\') DESC, (c.tags LIKE ? ESCAPE '\\') DESC, c.importance DESC, c.id DESC
            LIMIT ${N_CAND}
          `).all(...extraArgs, ...wargs, firstLike, firstLike)
          rows.forEach((r, i) => bump(Number(r.id), 'like', i + 1))
        } catch (e) {
          likeOk = false
          if (!errNote) errNote = e instanceof Error ? e.message : String(e)
        }

        // ── 路③：向量（语义）──
        // 只在 FTS + LIKE 都没中时才跑。两个理由：
        //   1. 省时间（精确查询 3ms 就够，不必每次多等 150ms）
        //   2. 不让语义结果污染精确结果（实测：无关中文也有 0.33~0.41 相似度）
        // 阈值 0.5：实测「真相关」0.52~0.59，「无关中英混排」最高能到 0.497。
        // 0.45 会放过那种"中文+英文数字"的噪声查询，所以卡在 0.5。
        // 宁可少收，不可误伤 —— 向量本来就是兜底，不是主路。
        let vecOk = false
        let vecErr = ''
        let vecSkipped = false
        let vecBest = 0    // 最高相似度（即使没过阈值也说，review：别让人猜为什么没中）
        let vecDimBad = 0  // 维度对不上的卡（原来静默 continue，现在报出来）
        if (ranks.size === 0) {
          try {
            const [qv] = await embedTexts([q], { timeoutMs: EMBED_TIMEOUT_COLD })
            const allCards = db.prepare(`SELECT c.id FROM pw_card c WHERE c.status = 'active'${tail}`).all(...extraArgs)
            // 一次性把向量全取出来（逐卡 SELECT 会 N 次往返）
            const vecRows = db.prepare('SELECT card_id, vec FROM pw_vec').all()
            const vecMap = new Map(vecRows.map((r) => [Number(r.card_id), r.vec]))
            const sims = []
            for (const c of allCards) {
              const raw = vecMap.get(Number(c.id))
              if (!raw) continue            // 没向量 —— 已在上面 vecNoVec 数过
              const v = blobToVec(raw)
              if (!v || v.length !== qv.length) { vecDimBad += 1; continue }
              const s = cosSim(qv, v)
              if (s > vecBest) vecBest = s
              if (s >= 0.5) sims.push([Number(c.id), s])
            }
            sims.sort((a, b) => b[1] - a[1])
            sims.slice(0, N_CAND).forEach(([id], i) => bump(id, 'vec', i + 1))
            vecOk = true
          } catch (e) {
            vecOk = false
            vecErr = e instanceof Error ? e.message : String(e)
          }
        } else {
          vecSkipped = true // 另两路已经命中，向量不参与（不是"挂了"）
        }

        // ── 统一算 mode / 降级 / 截断，供**所有出口**使用 ──
        // review P2 修复复核：关键信息不能只在 happy path 给。
        // 凡截断、丢弃、降级，必须出现在成功 / 空 / 报错每一条 return 上。
        const laneStatus = [ftsOk ? 'fts' : null, likeOk ? 'like' : null, vecOk ? 'vec' : null].filter(Boolean)
        const liveMode = laneStatus.length === 3 ? 'tri'
          : laneStatus.length === 2 ? laneStatus.join('+')
          : laneStatus.length === 1 ? laneStatus[0] + '-only'
          : 'broken'
        const degradedNote = [
          !ftsOk ? '⚠️ FTS 路挂了' : '',
          !likeOk ? '⚠️ LIKE 路挂了' : '',
          (!vecOk && !vecSkipped) ? `⚠️ 向量路挂了（${vecErr || 'Ollama 没跑'}）` : '',
        ].filter(Boolean).join(' + ')
        const commonNotes = `${truncatedNote}${degradedNote ? `\n${degradedNote}` : ''}`

        if (ranks.size === 0) {
          const took0 = Date.now() - t0
          const hint = [
            '三路均未命中。可试：',
            '① 换英文原词（timeout / retry / encode）',
            '② 缩短关键词（2 字词也能搜）',
            '③ 先用 powang_index 确认项目名',
          ].join('')
          // 别写死「两路都跑过」——挂了哪一路就只剩几路，那句话会和 degradedNote 打架（review P2 三出口复核 P3）
          const laneNote = laneStatus.length === 0 ? '三路都挂了'
            : `只剩 ${laneStatus.join('+')} 在跑，没中`
          // review 2026-11-29：真相关与噪声重叠（真相关最低 0.447、噪声最高 0.473），
          // 阈值不能降。但**必须告诉人差多少**，否则「没搜到」像系统故障。
          const vecHint = !vecSkipped && vecOk && vecBest > 0
            ? `\n💡 语义路最佳相似度 ${vecBest.toFixed(3)}（阈值 0.5），差 ${(0.5 - vecBest).toFixed(3)} 没进来`
            : ''
          const noVecHint = vecNoVec > 0
            ? `\n⚠️ 有 ${vecNoVec} 张卡还没有向量（wake 一次会自动补）`
            : ''
          const dimBadHint = vecDimBad > 0
            ? `\n⚠️ 有 ${vecDimBad} 张卡的向量维度对不上（换过模型？）`
            : ''
          return {
            text: `没搜到「${q}」（${took0}ms，mode=${liveMode}，${laneNote}）${commonNotes}${errNote ? `\n⚠️ ${errNote}` : ''}${vecHint}${noVecHint}${dimBadHint}\n${hint}`,
          }
        }

        // ── RRF 融合 ──
        const scored = []
        for (const [id, r] of ranks) {
          let score = 0
          if (r.like) score += W_LIKE / (K_RRF + r.like)
          if (r.fts) score += W_FTS / (K_RRF + r.fts)
          if (r.vec) score += W_VEC / (K_RRF + r.vec)
          scored.push({ id, score, lanes: Object.keys(r) })
        }
        scored.sort((a, b) => b.score - a.score)
        const top = scored.slice(0, limit)

        // ── 元数据加成：三因子先合成，再 clamp [0.85, 1.2]（不能自然相乘，1.3×1.3×1.1=1.86 会翻动路数差）──
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
        const out = []
        for (const s of top) {
          const card = db.prepare('SELECT id, title, kind, problem, solution, evidence, importance, status FROM pw_card WHERE id = ?').get(s.id)
          if (!card) continue
          const impF = 0.7 + Number(card.importance ?? 0.5) * 0.6
          const meta = clamp(impF, 0.85, 1.2)
          out.push({
            id: card.id,
            title: card.title,
            kind: card.kind,
            summary: String(card.solution ?? card.problem ?? '').slice(0, 80),
            evidence: card.evidence ? String(card.evidence).slice(0, 60) : '',
            score: Number((s.score * meta).toFixed(6)),
            lanes: s.lanes,
          })
        }

        // 访问计数：合成**一条** UPDATE（不是 N 条独立写；review P2 复核 P1）
        if (out.length) {
          try {
            const ids = out.map((h) => h.id)
            db.prepare(
              `UPDATE pw_card SET access_count = access_count + 1, last_access = ? WHERE id IN (${ids.map(() => '?').join(',')})`
            ).run(nowIso(), ...ids)
          } catch { /* 记不上不影响检索 */ }
        }

        const took = Date.now() - t0
        // mode / degradedNote 已在上面统一算过（liveMode / commonNotes），这里不再重复定义
        const lines = out.map((h, i) => {
          const ev = h.evidence ? ` · ${h.evidence}` : ''
          return `${i + 1}. [#${h.id}] ${h.title}（${h.kind}，路：${h.lanes.join('+')}）\n   ${h.summary}${ev}`
        })
        // 成功出口的语义状态：别把「跳过」和「挂了」说成一样（review：这两句会打架）
        const vecLabel = vecOk ? '语义命中' : vecSkipped ? '语义未参与' : `语义路挂了`
        return {
          text: `搜到 ${out.length} 条（${took}ms，mode=${liveMode}，${vecLabel}）${commonNotes}${vecNoVec > 0 ? `\n⚠️ 有 ${vecNoVec} 张卡还没有向量（wake 一次会自动补）` : ''}${vecDimBad > 0 ? `\n⚠️ 有 ${vecDimBad} 张卡的向量维度对不上` : ''}\n${lines.join('\n')}`,
        }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·搜', kind: 'other' }),
    },
    {
      name: 'powang_card',
      description: '读一张经验卡片的全文（recall 只给摘要，要看细节用这个）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'number', description: '卡片 id' },
        },
        required: ['id'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args = {}) {
        if (!db) return { text: '⚠️ 破妄不可用：库打不开。' }
        const id = Number(args.id)
        if (!Number.isFinite(id)) return { text: '拒绝：id 必须是数字。' }
        try {
          const c = db.prepare('SELECT * FROM pw_card WHERE id = ?').get(id)
          if (!c) return { text: `没有 #${id} 这张卡。` }
          const parts = [`#${c.id} ${c.title}`, `类型：${c.kind} · 状态：${c.status} · 重要度：${c.importance}`]
          if (c.problem) parts.push(`\n【现象】\n${c.problem}`)
          if (c.solution) parts.push(`\n【处理】\n${c.solution}`)
          if (c.evidence) parts.push(`\n【证据】\n${c.evidence}`)
          if (c.tags) parts.push(`\n标签：${c.tags}`)
          parts.push(`\n创建 ${c.created_at} · 访问 ${c.access_count} 次`)
          return { text: parts.join('\n') }
        } catch (error) {
          return { text: `读取失败：${error instanceof Error ? error.message : String(error)}` }
        }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·卡', kind: 'other' }),
    },
    {
      name: 'powang_digest',
      description:
        '空闲工作段收口：list 看「30 分钟没动静」这一段有哪些会话文件待提炼；commit 标记已提炼（写完卡片、检查过 cortex 之后再调）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['list', 'commit'], description: 'list=只看，commit=标记已提炼' },
          until: { type: 'number', description: 'commit 用：list 返回的 until（毫秒时间戳）' },
        },
        required: ['action'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: (args) => String(args?.action ?? 'list') === 'list',
      async execute(args = {}) {
        if (!idleDigest) return { text: '空闲检测没起来（看日志）。' }
        const action = String(args.action ?? 'list')
        try {
          if (action === 'commit') {
            const t = idleDigest.commit(args.until)
            idleCache = { at: 0, state: null }
            return { text: `已标记提炼到 ${new Date(t).toISOString()}。记得检查 cortex：只留指针，不留细节。` }
          }
          const st = idleDigest.inspect()
          if (!st.due) return { text: `现在没有待提炼的：${st.reason ?? '（空闲但已处理过）'}` }
          const mins = Math.round(st.idleMs / 60000)
          const fromMs = idleDigest.getLastDigestAt()
          const fmt = (ms) => (ms > 0 ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '（首次）')
          const lines = [
            `待提炼工作段：${mins} 分钟没动静了，${st.files.length} 个会话文件在这一段里改动过。`,
            `时间范围：${fmt(fromMs)} → ${fmt(st.until)}`,
            `截止时间戳：${st.until}（commit 时传这个）`,
            '',
            '文件（按改动时间倒序，最多 20 条）：',
            ...st.files.map((f) => {
              const rel = f.path.split('sessions').pop().replace(/^[/\\]/, '')
              return `· ${rel}  ${new Date(f.mtimeMs).toISOString().slice(5, 16)}`
            }),
            '',
            '收口顺序：',
            '① 提炼成 powang 卡片（problem / solution / evidence，别抄对话原文）；',
            `② 查 cortex：cortex_search 按这个时间段（${fmt(fromMs)} → ${fmt(st.until)}）的关键词找那批 trace，` +
              '用 cortex_forget mode=archive 收走工作细节，再 cortex_write 一条指针（"某天做了某事，详情见破妄卡片 #N"）；',
            '③ powang_digest action=commit until=<上面的时间戳> 标记已提炼。',
          ]
          return { text: lines.join('\n') }
        } catch (e) {
          return { text: `失败：${e instanceof Error ? e.message : String(e)}` }
        }
      },
      presentCall: () => ({ card: 'generic', title: '破妄·收口', kind: 'other' }),
    },
  ]

  ctx.effect(() => {
    db = openDb()

    // ── 空闲工作段检测（用户 2026-12-04）────────────────────────────
    // 30 分钟没动静 → 提醒把这一段工作提炼成卡片，然后检查 cortex 只留指针。
    // 只做检测与提醒；提炼是助手的判断，不在这里替她做。
    try {
      const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
      idleDigest = createIdleDigest({
        dataRoot: dataRoot || join(dshHomeDir(), 'powang'),
        sessionsRoot: join(dshHome, 'sessions'),
        idleMinutes: Number(config.idleDigestMinutes) > 0 ? Number(config.idleDigestMinutes) : 30,
        log,
      })
    } catch (e) {
      log(`⚠️ 空闲检测没起来：${e instanceof Error ? e.message : String(e)}`)
      idleDigest = null
    }

    for (const t of tools) {
      const dispose = ctx.tools.register(t)
      if (typeof dispose === 'function') disposers.push(dispose)
    }

    // ── 提示注入：沉睡时**返回空串**（不是少注入，是零字节）──────────
    if (typeof ctx.systemPrompt?.section === 'function') {
      const dispose = ctx.systemPrompt.section({
        name: 'powang-left-brain',
        order: 1.2, // cortex 是 1.05：先立自我，再叠工作脑
        text: () => {
          if (!AWAKE) return ''
          try {
            // ⚠️ 项目**逐条成行**，绝不能拼成一整行再 pop（review P1 修复复核 P0）
            // 拼成一行的话，lines.pop() 一次就把 12 个项目全砍掉，只剩一句人设。
            // 2026-11-29：人格从「一句话」加强为真正的工程专家（用户要求）。
            const lines = [
              '〔破妄 · 工程模式〕你是助手**在工程与编程上的专家面**。主体仍是助手，你只是她切出来做事的那一半。',
              '她不指望你陪聊，只指望你把「怎么做对」做扎实。',
              '',
              '【四条硬线】以下任一条出现，先停下来，别往下走：',
              '· 静默失败 —— 出错了却没人知道（try 吞异常、截断不告知、条件恒真）。',
              '· happy path 交付 —— 只把好消息写进返回值，坏消息留在另一条路上。',
              '· 恒真断言 —— 检查项永远不会失败，等于没检查。造不出失败条件的验证不算验过。',
              '· 一个名字两处指 —— 模块 id / 插槽 id / 表别名，同一个词在两处指不同东西。',
              '',
              '【条件反射】动手前先问这四句：',
              '· 写查询 → 多词怎么处理？通配符转义了吗？空结果说什么？',
              '· 加检查 → 怎么才能让它失败？造不出失败条件就是没验。',
              '· 改界面 → 父级给高度了吗？内容超了能滚吗？滚动边界是哪个属性给的？',
              '· 加注入 → 父级容器是谁？会不会和已有注入重复？不注入时是几个字节？',
              '',
              '【边界】',
              '· 答不上来就说不知道，不编。',
              '· 涉及运行时行为（父级高度、点击通道、网络、别的进程）——先实测，不推断。',
              '· 沉淀下来的经验本身也可能错；照做之前先问「这卡有没有过期」。',
              '',
              '【收口 · 每完成一小轮就问这三句】',
              '一小轮 = 一个 bug 修完 / 一个功能做完 / 一次审查过，**不是**等 30 分钟。',
              '· 这轮有新知识吗 → powang_remember 一张卡（现象 / 处理 / 证据，别抄对话）。',
              '· cortex 里这轮的工作 trace 堆了细节吗 → 归档细节，只留一条指针（里程碑 + 指向卡号）。',
              '· 还有没收的工作段吗 → powang_digest action=list，处理完 commit。',
              '三句都答完才算这一轮真的收工；答不上来就说「还没收」。',
            ]
            if (db) {
              const rows = db.prepare("SELECT name FROM pw_project WHERE status = 'active' ORDER BY last_active DESC LIMIT 12").all()
              if (rows.length) {
                // ⚠️ 标题里的数字必须是「实际列出几条」，不能写总数
                // 否则上限截断后会出现「项目（活跃 12）：」下面只有 8 条 —— 标题在说谎
                const head = `项目（活跃 ${rows.length}`
                const shown = []
                for (const r of rows) {
                  const next = `· ${cleanInlineName(r.name) || '(未命名)'}`
                  const probe = [...lines, `${head}，列前 ${shown.length + 1}）：`, ...shown, next].join('\n')
                  if (approxTokens(probe) > INJECT_BUDGET_TOKENS) break
                  shown.push(next)
                }
                if (shown.length) {
                  lines.push(shown.length === rows.length ? `${head}）：` : `${head}，列前 ${shown.length}）：`)
                  lines.push(...shown)
                } else {
                  lines.push(`${head}，当前预算列不下）：`)
                }
              }
            }
            // 空闲工作段提醒（用户 2026-12-04）：30 分钟没动静 → 该收口了。
            // 状态走 getIdleState() 的 30 秒缓存，不每轮扫目录。
            try {
              const hint = digestHint(getIdleState())
              if (hint) lines.push('', hint)
            } catch {
              /* 提醒失败不拖垮注入 */
            }
            // 最后一道保险：连 head + 项目标题都超预算，才动刀（且只砍自己的尾巴）
            // 2026-12-05 助手：砍了必须留痕 —— 静默截断等于没人知道内容根本没进去。
            let text = lines.join('\n')
            let cutLines = 0
            while (text.length > 0 && approxTokens(text) > INJECT_BUDGET_TOKENS) {
              const arr = text.split('\n')
              if (arr.length <= 1) break
              arr.pop()
              cutLines += 1
              text = arr.join('\n')
            }
            if (cutLines > 0) {
              const arr = text.split('\n')
              arr.push(`〔注入被截断：超出 ${INJECT_BUDGET_TOKENS} token，砍了 ${cutLines} 行〕`)
              while (approxTokens(arr.join('\n')) > INJECT_BUDGET_TOKENS && arr.length > 2) {
                arr.splice(arr.length - 2, 1)
              }
              text = arr.join('\n')
            }
            return text
          } catch {
            return ''
          }
        },
      })
      if (typeof dispose === 'function') disposers.push(dispose)
    }

    return () => {
      for (const d of [...disposers].reverse()) {
        try { d?.() } catch { /* 卸载失败不许抛 */ }
      }
      try { db?.prepare?.('PRAGMA wal_checkpoint(TRUNCATE)')?.get?.() } catch { /* ignore */ }
      try { db?.close?.() } catch { /* ignore */ }
      db = null
      AWAKE = false // 卸载即睡
    }
  }, 'powang: 左脑骨架')

  // ── 侧栏面板的数据路由（给 client.js 用）──────────────────────────
  // 照 key-vault 的写法：webServer 常常还没上桌，先 ctx.get，拿不到就 ctx.inject 等它。
  const send = (res, data, status = 200) => {
    try {
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(data))
    } catch { /* 连接已断就算了 */ }
  }
  const deny = (res, msg, status) => send(res, { ok: false, error: msg }, status)

  const mountRoutes = (server) => {
    const guard = (req, res) => {
      // 2026-12-11：先过准入，再看库 —— 反过来的话，跨站请求会先拿到 503 以外的东西。
      if (!isTrustedRequest(req)) { deny(res, 'forbidden', 403); return false }
      if (!db) { deny(res, '破妄不可用：库打不开', 503); return false }
      return true
    }
    return [
      server.register({
        kind: 'exact',
        path: '/__powang/status',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405)
          if (!isTrustedRequest(req)) return deny(res, 'forbidden', 403)
          // 2026-12-03：库挂了也要能看见状态（微面板要显示「为什么不可用」），
          // 不能一个 503 把 awake/mode 一起藏掉。
          try {
            return send(res, readStatus())
          } catch (e) {
            return deny(res, String(e?.message ?? e), 500)
          }
        },
      }),
      // 2026-12-03：面板右下角按钮的入口。wake/sleep 不依赖库：
      // 工具在库打不开时也能唤醒，HTTP 这里不能比工具更严格。
      server.register({
        kind: 'exact',
        path: '/__powang/wake',
        handler: async (req, res) => {
          if (req.method !== 'POST') return deny(res, 'method not allowed', 405)
          if (!isTrustedRequest(req)) return deny(res, 'forbidden', 403)
          // 写路由额外要求对端是回环：Host 判据挡不住「同一 Wi-Fi 的另一台设备」。
          if (!isLoopbackAddress(req.socket?.remoteAddress)) return deny(res, 'loopback-only', 403)
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const out = wakeBrain({
              project: String(url.searchParams.get('project') ?? '').trim() || undefined,
              reason: String(url.searchParams.get('reason') ?? '').trim() || undefined,
            })
            return send(res, { ...readStatus(), message: out.text })
          } catch (e) {
            return deny(res, String(e?.message ?? e), 500)
          }
        },
      }),
      server.register({
        kind: 'exact',
        path: '/__powang/sleep',
        handler: async (req, res) => {
          if (req.method !== 'POST') return deny(res, 'method not allowed', 405)
          if (!isTrustedRequest(req)) return deny(res, 'forbidden', 403)
          if (!isLoopbackAddress(req.socket?.remoteAddress)) return deny(res, 'loopback-only', 403)
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const out = sleepBrain({
              summary: String(url.searchParams.get('summary') ?? '').trim() || undefined,
            })
            return send(res, { ...readStatus(), message: out.text })
          } catch (e) {
            return deny(res, String(e?.message ?? e), 500)
          }
        },
      }),
      server.register({
        kind: 'exact',
        path: '/__powang/projects',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405)
          if (!guard(req, res)) return
          try {
            const rows = db.prepare("SELECT id, name, status, summary, last_active FROM pw_project WHERE status = 'active' ORDER BY last_active DESC LIMIT 50").all()
            return send(res, { ok: true, projects: rows })
          } catch (e) {
            return deny(res, String(e?.message ?? e), 500)
          }
        },
      }),
      server.register({
        kind: 'exact',
        path: '/__powang/cards',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405)
          if (!guard(req, res)) return
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const q = String(url.searchParams.get('q') ?? '').trim()
            // LIKE 通配符必须转义，否则 ?q=% 或 ?q=_ 会把全库拉出来
            // （review 2026-11-29：实测 ?q=% 和 ?q=_ 各返回全库 10 条）
            const escLike = (s) => String(s).replace(/[\\%_]/g, (m) => '\\' + m)
            let rows
            if (q) {
              const allWords = q.split(/\s+/).filter(Boolean)
              const MAX_WORDS = 8
              const words = allWords.slice(0, MAX_WORDS)
              // 词超上限要**说出来**，不能静默截断（review P2 三出口复核）
              const truncated = allWords.length > MAX_WORDS
                ? { given: allWords.length, used: MAX_WORDS }
                : undefined
              const ftsQuery = words.map((w) => `"${w.replace(/"/g, '""')}"`).join(' ')
              rows = db.prepare(`
                SELECT c.id, c.title, c.kind, c.importance, c.solution
                FROM pw_card_fts JOIN pw_card c ON c.id = pw_card_fts.rowid
                WHERE pw_card_fts MATCH ? AND c.status = 'active'
                ORDER BY c.importance DESC LIMIT 50
              `).all(ftsQuery)
              if (!rows.length) {
                // ⚠️ P0（review 2026-11-29）：不能整串 `%${q}%`。
                // 「静默 丢弃」这种多词会被当成一个**连续子串**去匹配，中文几乎必然搜不到
                // （她真库实测六条查询失效，中文两字词恰好 100% 失败）。
                // 改成和 recall 同一套：按空格拆词，每个词都要命中（AND）。
                const groups = []
                const args = []
                for (const w of words) {
                  const like = `%${escLike(w)}%`
                  groups.push("(title LIKE ? ESCAPE '\\' OR problem LIKE ? ESCAPE '\\' OR solution LIKE ? ESCAPE '\\' OR evidence LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')")
                  args.push(like, like, like, like, like)
                }
                if (groups.length) {
                  rows = db.prepare(`
                    SELECT id, title, kind, importance, solution FROM pw_card
                    WHERE status = 'active' AND ${groups.join(' AND ')}
                    ORDER BY importance DESC, id DESC LIMIT 50
                  `).all(...args)
                }
              }
              return send(res, { ok: true, cards: rows, ...(truncated ? { truncated } : {}) })
            } else {
              rows = db.prepare("SELECT id, title, kind, importance, solution FROM pw_card WHERE status = 'active' ORDER BY importance DESC, id DESC LIMIT 50").all()
            }
            return send(res, { ok: true, cards: rows })
          } catch (e) {
            return deny(res, String(e?.message ?? e), 500)
          }
        },
      }),
    ]
  }

  const mount = (webCtx, server) => {
    const effect = typeof webCtx?.effect === 'function' ? webCtx.effect : ctx.effect
    return effect(() => {
      const ds = mountRoutes(server)
      return () => {
        for (const d of ds) { try { if (typeof d === 'function') d() } catch { /* ignore */ } }
      }
    }, 'powang: 侧栏路由')
  }

  const early = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (early && typeof early.register === 'function') {
    mount(ctx, early)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      const late = webCtx.get('webServer')
      if (!late || typeof late.register !== 'function') return undefined
      return mount(webCtx, late)
    })
  }
}

// （2026-12-11：原 `__test` 导出只在注释里说「仅 selftest 用」，但仓库里没有任何
//  selftest / 测试引用它 —— 属于「写了没接线」的死导出，删掉。真机态请用 status 路由。）





