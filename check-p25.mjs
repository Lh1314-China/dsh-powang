import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = join(process.env.TEMP || '.', 'powang-p25')
rmSync(ROOT, { recursive: true, force: true }); mkdirSync(ROOT, { recursive: true })
const mod = await import('file:///C:/Users/L1361/Documents/deepseek-harness/default-workspace/plugins/dsh-powang/index.js?t=' + Date.now())
const reg = new Map(); const dis = []
const ctx = { logger:{info(){},error(){}}, tools:{register(t){reg.set(t.name,t);return()=>reg.delete(t.name)}}, systemPrompt:{section(){return()=>{}}}, effect(fn){dis.push(fn())}, get(){return null} }
mod.apply(ctx, { dataRoot: ROOT })
const R = (n)=>reg.get(n)

// 写两张卡，看向量算没算上
const w1 = await R('powang_remember').execute({ title: 'FTS5 的 MATCH 不能给表起别名', project: 'p', solution: '写表名', evidence: 'no such column: f', importance: 0.9 })
const w2 = await R('powang_remember').execute({ title: '恒真的断言等于没在测', project: 'p', solution: '要能失败', importance: 0.9 })
console.log('写卡1:', w1.text.split('\n')[1])
console.log('写卡2:', w2.text.split('\n')[1])

// 等 backfill 之外的：直接查
const { DatabaseSync } = await import('node:sqlite')
const raw = new DatabaseSync(join(ROOT, 'powang.db'))
const n = raw.prepare('SELECT COUNT(*) AS n FROM pw_vec').get()
console.log('pw_vec 行数:', n.n)
raw.close()

console.log('')
console.log('=== 语义查询（FTS/LIKE 必挂的那种）===')
for (const q of ['为什么会搜不到', '检查永远通过', '字面量转义']) {
  const r = await R('powang_recall').execute({ query: q })
  const head = r.text.split('\n')[0]
  const first = (r.text.split('\n')[1] || '').slice(0, 60)
  console.log(`  「${q}」→ ${head}`)
  console.log(`     ${first}`)
}

for (const d of dis) d()
rmSync(ROOT, { recursive: true, force: true })
