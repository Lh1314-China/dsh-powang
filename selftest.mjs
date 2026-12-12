// P1 自检 v2：补三项数据侧验证（review P1 复核 §1 指出八项没验「数据能不能搜到」）
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(process.env.TEMP || '.', 'powang-selftest2')
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
const HERE = dirname(fileURLToPath(import.meta.url))
const mod = await import('file:///' + HERE.replace(/\\/g, '/') + '/index.js?t=' + Date.now())

const registered = new Map()
const sections = []
const disposers = []
const ctx = {
  logger: { info: (m) => console.log(`  [log] ${m}`), error: (m) => console.log(`  [ERR] ${m}`) },
  tools: { register(t) { registered.set(t.name, t); return () => registered.delete(t.name) } },
  systemPrompt: { section(s) { sections.push(s); return () => { const i = sections.indexOf(s); if (i >= 0) sections.splice(i, 1) } } },
  effect(fn) { disposers.push(fn()) },
  get() { return null },
}

console.log('=== ① 生命周期（原有八项的精简版）===')
mod.apply(ctx, { dataRoot: ROOT })
console.log(`  工具 ${registered.size} · prompt段 ${sections.length} · 沉睡空串 ${JSON.stringify(sections[0]?.text({}))}`)

console.log('\n=== ② 【新增】写进去能搜到（P1 核心交付，原八项没验这个）===')
const db = new DatabaseSync(join(ROOT, 'powang.db'))
const now = new Date().toISOString()
db.prepare('INSERT INTO pw_card(project_id, kind, title, problem, solution, evidence, tags, importance, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(null, 'bug', '超时握手挂起排查', '请求超时后不重试', '加了退避重试 3 秒 6 秒', 'retrieve.js:88', '["timeout"]', 0.95, now)
const hit4 = db.prepare("SELECT rowid,title FROM pw_card_fts WHERE pw_card_fts MATCH ?").all('\"握手挂起\"')
console.log(`  搜 4 字「握手挂起」→ ${hit4.length} 命中 ${hit4.map((r) => r.title).join(',') || '（无）'}  ${hit4.length === 1 ? '✅' : '❌'}`)
const hit2 = db.prepare("SELECT rowid FROM pw_card_fts WHERE pw_card_fts MATCH ?").all('"超时"')
console.log(`  搜 2 字「超时」→ ${hit2.length}（trigram 已知特性，0 是对的）`)
const hitEv = db.prepare("SELECT rowid FROM pw_card_fts WHERE pw_card_fts MATCH ?").all('"retrieve.js"')
console.log(`  搜 evidence「retrieve.js」→ ${hitEv.length} 命中  ${hitEv.length >= 1 ? '✅ evidence 进索引了' : '❌'}`)

console.log('\n=== ③ 【新增】改一条，旧值要消失 ===')
db.prepare("UPDATE pw_card SET solution = '换成 trigram 加 LIKE 兜底' WHERE title = '超时握手挂起排查'").run()
const oldGone = db.prepare("SELECT rowid FROM pw_card_fts WHERE pw_card_fts MATCH ?").all('"退避重试"')
const newIn = db.prepare("SELECT rowid FROM pw_card_fts WHERE pw_card_fts MATCH ?").all('trigram')
console.log(`  搜旧值「退避重试」→ ${oldGone.length}  ${oldGone.length === 0 ? '✅ 已消失' : '❌ 没清掉'}`)
console.log(`  搜新值「trigram」→ ${newIn.length}  ${newIn.length === 1 ? '✅ 命中' : '❌'}`)
const ic = db.prepare("INSERT INTO pw_card_fts(pw_card_fts) VALUES('integrity-check')").run()
console.log(`  integrity-check → ✅ 通过`)

console.log('\n=== ④ 【新增】schema_version 不被覆盖（P0 真 bug 回归测试）===')
db.prepare("UPDATE pw_state SET value = '99' WHERE key = 'schema_version'").run()
console.log(`  手动改成本 99，重开插件…`)
db.close()
for (const d of disposers) d()
mod.apply(ctx, { dataRoot: ROOT })
const db2 = new DatabaseSync(join(ROOT, 'powang.db'))
const after = db2.prepare("SELECT value FROM pw_state WHERE key = 'schema_version'").get()
console.log(`  读回 schema_version = ${after?.value}`)
console.log(`  期望：仍是 99（库比插件新，拒绝启动，不碰数据）`)
console.log(`  ${after?.value === '99' ? '✅ 没被覆盖' : '❌ 被改写了（旧 bug 还在）'}`)
db2.close()

console.log('\n=== ⑤ 【新增】沉睡时最终 prompt 里 grep「破妄」为 0 ===')
for (const d of disposers) d()
// ⚠️ 先把 ④ 改成 99 的库恢复成正确版本，否则这一步是「库打不开」而不是「沉睡」
try {
  const fix = new DatabaseSync(join(ROOT, 'powang.db'))
  fix.prepare("UPDATE pw_state SET value = '1' WHERE key = 'schema_version'").run()
  fix.close()
} catch (e) { console.log(`  恢复库版本失败：${e.message}`) }
mod.apply(ctx, { dataRoot: ROOT })

// ⚠️ 断言：库必须真的开着。否则「grep 破妄 = 0」可能是「库打不开」而不是「沉睡」。
const st5 = await registered.get('powang_status').execute({})
const dbAlive = !st5.text.includes('库：未打开')
console.log(`  前置断言「库已开着」：${dbAlive ? '✅' : '❌ 库没开，下面这行不算数'}`)
if (!dbAlive) {
  console.log(`  status 原文：${st5.text}`)
}

const finalPrompt = sections.map((s) => s.text({})).join('\n')
console.log(`  拼接后长度 ${finalPrompt.length}`)
const pass5 = dbAlive && (finalPrompt.match(/破妄/g) || []).length === 0
console.log(`  grep '破妄' → ${(finalPrompt.match(/破妄/g) || []).length} 处  ${pass5 ? '✅（库开着且零注入）' : '❌'}`)

// 先卸载再删：不 dispose 直接 rm，文件被句柄锁住会 EBUSY
for (const d of disposers) d()
rmSync(ROOT, { recursive: true, force: true })
console.log('\n自检 v2 结束。')



