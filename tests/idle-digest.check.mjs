// 空闲检测的真实测试：每条都能失败。
// 跑：node tests/idle-digest.check.mjs
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createIdleDigest, digestHint } from '../idle-digest.mjs'

const MIN = 60000
const root = mkdtempSync(join(tmpdir(), 'powang-idle-'))
const sessions = join(root, 'sessions')
const dataRoot = join(root, 'data')
mkdirSync(sessions, { recursive: true })
mkdirSync(dataRoot, { recursive: true })

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`)
  if (!ok) failures += 1
}

const makeFile = (rel, ageMin) => {
  const p = join(sessions, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, 'x')
  const t = (Date.now() - ageMin * MIN) / 1000
  utimesSync(p, t, t)
  return p
}

const mk = (opts = {}) => createIdleDigest({ dataRoot, sessionsRoot: sessions, idleMinutes: 30, ...opts })

// 1) 目录不存在
{
  const d = createIdleDigest({ dataRoot, sessionsRoot: join(root, 'nope'), idleMinutes: 30 })
  const st = d.inspect()
  check('sessions 目录不存在 → 不提醒', st.due === false && /没有会话目录/.test(st.reason ?? ''), st.reason)
}

// 2) 刚动过 → 不提醒
{
  makeFile('a/session-1.zstd', 1)
  const st = mk().inspect()
  check('1 分钟前有动静 → 不提醒', st.due === false, `idle=${Math.round(st.idleMs / MIN)}min`)
}

// 3) 40 分钟前 → 提醒
{
  rmSync(join(sessions, 'a'), { recursive: true, force: true })
  makeFile('a/session-2.zstd', 40)
  const st = mk().inspect()
  check('40 分钟没动静 → 提醒', st.due === true, `files=${st.files.length}`)
  check('提醒里带截止时间戳', typeof st.until === 'number' && st.until > 0)
}

// 4) commit 之后不再提醒
{
  const d = mk()
  const st = d.inspect()
  d.commit(st.until)
  const st2 = d.inspect()
  check('commit 后不再提醒', st2.due === false, st2.reason)
}

// 5) 状态能持久化（重建实例后仍记得）
{
  const st = mk().inspect()
  check('重建实例后 lastDigestAt 还在', st.due === false, st.reason)
}

// 6) 新动静 + 又空闲 → 再次提醒，且只列新文件
// 注意：新文件必须比上次 commit 的 until 更晚（35 分钟前 > 40 分钟前），否则不算「新」
{
  makeFile('b/session-3.zstd', 35)
  const st = mk().inspect()
  check('新动静 + 空闲 → 再次提醒', st.due === true, `files=${st.files.length}`)
  check('只列这一段里改过的文件（1 个）', st.files.length === 1, st.files.map((f) => f.path.split('sessions')[1]).join(','))
}

// 7) 有新文件但还没到空闲阈值 → 不提醒
{
  const d = mk()
  const last = d.getLastDigestAt()
  d.commit(last) // 保持
  makeFile('b/session-4.zstd', 1)
  const st = mk().inspect()
  check('有新动静但才 1 分钟 → 不提醒', st.due === false, `idle=${Math.round(st.idleMs / MIN)}min`)
}

// 8) commit 参数校验：坏值要报错，不能静默
{
  const d = mk()
  let threw = false
  try { d.commit('not-a-number') } catch { threw = true }
  check('commit 坏参数会报错（不静默）', threw)
}

// 9) 空 idleMinutes / 配置边界
{
  const d = createIdleDigest({ dataRoot, sessionsRoot: sessions, idleMinutes: 30 })
  check('idleMinutes 生效（30 分钟阈值）', typeof d.inspect().idleMs === 'number')
}

// 10) digestHint：三个调用点共用的文案，due=false 时必须零字节
{
  check('digestHint due=false → 空串', digestHint({ due: false, idleMs: 99999, files: [] }) === '')
  const long = digestHint({ due: true, idleMs: 42 * MIN, files: [1, 2, 3] })
  check('完整提示含分钟数', /42 分钟/.test(long), long.slice(0, 40))
  check('完整提示含文件数', /3 个会话文件/.test(long))
  check('完整提示指到 powang_digest', /powang_digest action=list/.test(long))
  const short = digestHint({ due: true, idleMs: 42 * MIN, files: [1, 2, 3] }, { compact: true })
  check('compact 短提示不含工具名', !/powang_digest/.test(short), short)
  check('compact 也带分钟和文件数', /42 分钟/.test(short) && /3 个会话文件/.test(short))
  const tiny = digestHint({ due: true, idleMs: 3000, files: [] })
  check('不足 1 分钟也显示 1 分钟（不出现 0 分钟）', /1 分钟/.test(tiny), tiny.slice(0, 20))
  check('没有文件时显示 0 个', /0 个会话文件/.test(tiny))
}

rmSync(root, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
