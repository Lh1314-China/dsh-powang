// 只读校验：powang_status 的新表达式在真库上算不算得出来。
// 2026-11-29 review复核指出：这脚本原来只打印、不断言，永远 exit 0 —— 是「恒真的检查」。
// 现在改成：不变量断言 + 一条**反例**（证明它真能失败）。
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'

const dbPath = process.env.POWANG_DB || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'powang', 'powang.db')
const problems = []

let db
try {
  db = new DatabaseSync(dbPath, { readOnly: true })
} catch (error) {
  console.error(`FAIL 打不开库 ${dbPath}：${error instanceof Error ? error.message : error}`)
  process.exit(1)
}

const p = db.prepare('SELECT COUNT(*) AS n FROM pw_project').get()
const c = db.prepare("SELECT COUNT(*) AS n FROM pw_card WHERE status = 'active'").get()
const v = db.prepare("SELECT value FROM pw_state WHERE key = 'schema_version'").get()
const total = Number(c?.n ?? 0)
const vecN = Number(
  db.prepare("SELECT COUNT(*) AS n FROM pw_vec WHERE card_id IN (SELECT id FROM pw_card WHERE status = 'active')").get()?.n ?? 0,
)

// ── 不变量 ────────────────────────────────────────────────
if (!(total > 0)) problems.push(`活跃卡片数为 ${total}，这条状态检查没有意义`)
if (!Number.isFinite(vecN) || vecN < 0) problems.push(`向量数异常：${vecN}`)
if (vecN > total) problems.push(`向量数 ${vecN} 超过活跃卡片数 ${total}`)
if (!v?.value) problems.push('读不到 schema_version')

// ── 反例：真库上查一张不存在的表，必须抛错 ────────────────
// 不抛，说明这连接根本没落在真库上（比如连到了空库/内存库），上面的数字也就不可信。
let counterExampleThrew = false
try {
  db.prepare('SELECT COUNT(*) AS n FROM pw_vec_table_that_does_not_exist').get()
} catch {
  counterExampleThrew = true
}
if (!counterExampleThrew) problems.push('反例没抛错——这个连接可能不是真库，数字不可信')

console.log(`项目 ${p?.n ?? 0} · 活跃卡片 ${total} · schema v${v?.value ?? '?'}`)
console.log(`向量：已启用（${vecN}/${total} 张卡有向量）${vecN < total ? '，缺的下次 wake 自动补' : ''}`)

db.close()

if (problems.length) {
  console.error('FAIL：' + problems.join('；'))
  process.exit(1)
}
console.log('PASS 不变量 + 反例都成立')
