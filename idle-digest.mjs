/**
 * 空闲工作段检测（破妄 0.3.0）
 *
 * 需求（用户 2026-12-04）：工作结束后（持续 30 分钟没动静）把这段工作记忆提炼到破妄，
 * 然后检查 cortex、只留指针。
 *
 * 这里只做**检测与提醒**，不做提炼：提炼需要判断（哪些是细节、哪些是指针），
 * 那是助手的事。破妄负责「到点叫一声，并把这段时间的现场列出来」。
 *
 * 信号源：<DSH_HOME>/sessions/**\/*.zstd 的最大 mtime。
 * DSH 的会话日志是 zstd 压缩的，读不了正文也不需要——只要「最后有动静」的时间。
 *
 * 状态文件：<dataRoot>/idle-state.json
 *   { lastDigestAt: number }  —— 上一次提炼覆盖到的时间（毫秒）
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const STATE_FILE = 'idle-state.json'

/** 递归扫目录，返回文件 { path, mtimeMs, size }。读不了就跳过，不抛。 */
function walkFiles(dir, out, depth = 0) {
  if (depth > 6) return out
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      walkFiles(p, out, depth + 1)
    } else if (e.isFile()) {
      try {
        const st = statSync(p)
        out.push({ path: p, mtimeMs: st.mtimeMs, size: st.size })
      } catch {
        /* 单个文件读不到不影响整体 */
      }
    }
  }
  return out
}

/**
 * 扫会话目录，找出「最后有动静」的时刻和近期改动的文件。
 * @returns {{ maxMtime: number, files: Array<{path:string,mtimeMs:number,size:number}>, root: string }|null}
 */
export function scanSessions(sessionsRoot) {
  if (!sessionsRoot || !existsSync(sessionsRoot)) return null
  const files = walkFiles(sessionsRoot, [])
  if (!files.length) return null
  let maxMtime = 0
  for (const f of files) if (f.mtimeMs > maxMtime) maxMtime = f.mtimeMs
  return { maxMtime, files, root: sessionsRoot }
}

export function createIdleDigest({ dataRoot, sessionsRoot, idleMinutes = 30, log = () => {} }) {
  const stateFile = join(dataRoot, STATE_FILE)
  let lastDigestAt = 0

  // 读状态：读不到就当 0（首次）
  try {
    const raw = readFileSync(stateFile, 'utf8')
    const j = JSON.parse(raw)
    const n = Number(j?.lastDigestAt)
    if (Number.isFinite(n) && n > 0) lastDigestAt = n
  } catch {
    /* 首次 / 坏文件：从 0 开始 */
  }

  const save = () => {
    try {
      if (!existsSync(dataRoot)) mkdirSync(dataRoot, { recursive: true })
      writeFileSync(stateFile, JSON.stringify({ lastDigestAt }, null, 2), 'utf8')
    } catch (e) {
      log(`⚠️ idle-state 写不进去：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * 算当前是否「有东西待提炼」。
   * 条件：最后一个动静 >= idleMinutes 分钟前，且那个动静晚于上次提炼时间。
   * @returns {{ due: boolean, idleMs: number, until: number, files: Array, reason?: string }}
   */
  const inspect = (now = Date.now()) => {
    const scan = scanSessions(sessionsRoot)
    if (!scan) return { due: false, idleMs: 0, until: 0, files: [], reason: '没有会话目录或里面没有文件' }
    const idleMs = Math.max(0, now - scan.maxMtime)
    const idleEnough = idleMs >= idleMinutes * 60000
    const newer = scan.maxMtime > lastDigestAt
    if (!idleEnough) return { due: false, idleMs, until: scan.maxMtime, files: [], reason: `还在动（${Math.round(idleMs / 60000)} 分钟前）` }
    if (!newer) return { due: false, idleMs, until: scan.maxMtime, files: [], reason: '空闲了，但这一段已经提炼过' }
    // 只列这段时间里改过的文件（上限 20 条，避免刷屏）
    const files = scan.files
      .filter((f) => f.mtimeMs > lastDigestAt)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 20)
    return { due: true, idleMs, until: scan.maxMtime, files }
  }

  /** 标记「这段已提炼」 */
  const commit = (until) => {
    const t = Number(until)
    if (!Number.isFinite(t) || t <= 0) throw new Error('commit 需要一个有效的 until 时间戳')
    lastDigestAt = Math.max(lastDigestAt, t)
    save()
    return lastDigestAt
  }

  return { inspect, commit, getLastDigestAt: () => lastDigestAt, statePath: stateFile }
}

/**
 * 把 inspect() 的结果渲染成一句提示。due 为 false 时返回空串（零注入）。
 * 抽成纯函数是为了能被测试：注入、powang_wake、powang_status 三处共用，
 * 免得「提醒文案」各写一份、改一处漏两处。
 * @param {{due:boolean,idleMs:number,files:Array}} st
 * @param {{compact?:boolean}} opts compact=true 用于状态面板/唤醒回执这类短位置
 */
export function digestHint(st, opts = {}) {
  if (!st?.due) return ''
  const mins = Math.max(1, Math.round(Number(st.idleMs ?? 0) / 60000))
  const n = Array.isArray(st.files) ? st.files.length : 0
  if (opts.compact) return `〔待收口〕${mins} 分钟没动静，${n} 个会话文件待提炼。`
  return (
    `〔待收口〕有 ${mins} 分钟没动静的工作段还没提炼（${n} 个会话文件）。` +
    '先用 powang_digest action=list 列出来；落成卡片、检查过 cortex 之后 action=commit。'
  )
}
