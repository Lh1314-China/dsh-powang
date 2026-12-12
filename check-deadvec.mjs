import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const ROOT = join(process.env.TEMP || '.', 'powang-dead')
rmSync(ROOT, { recursive: true, force: true }); mkdirSync(ROOT, { recursive: true })
const mod = await import('file:///C:/Users/L1361/Documents/deepseek-harness/default-workspace/plugins/dsh-powang/index.js?t=' + Date.now())
const reg = new Map(); const dis = []
const ctx = { logger:{info(){},error(){}}, tools:{register(t){reg.set(t.name,t);return()=>reg.delete(t.name)}}, systemPrompt:{section(){return()=>{}}}, effect(fn){dis.push(fn())}, get(){return null} }
mod.apply(ctx, { dataRoot: ROOT })
const R = (n)=>reg.get(n)
await R('powang_remember').execute({ title: '有向量的卡', project: 'p', solution: 'x', importance: 0.9 })
// 手动删掉向量，模拟"没向量"
const raw = new DatabaseSync(join(ROOT, 'powang.db'))
raw.prepare('DELETE FROM pw_vec').run()
raw.close()
// FTS 命中的查询（reranks>0，走成功出口）
const r = await R('powang_recall').execute({ query: '有向量的卡' })
console.log('成功出口输出：')
console.log(r.text.split('\n').map(l=>'  '+l).join('\n'))
const said = r.text.includes('还没有向量')
console.log(said ? '\n✅ 成功出口现在会说「没向量」' : '\n❌ 成功出口仍然不提')
for (const d of dis) d()
rmSync(ROOT, { recursive: true, force: true })
