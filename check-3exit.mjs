// 三出口一致性检查 v2
// ⚠️ v1 的洞（review 2026-11-28 指出）：断言 `!(mode=like-only && 两路都跑过)` 在两路都健康时恒真
//    —— 空结果必然是 no-vec，like-only 永远不出现，条件永远不会失败。
//    v2 必须**真的制造出降级态**（DROP TABLE）才验得到。
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(process.env.TEMP || '.', 'powang-3exit')
rmSync(ROOT, { recursive: true, force: true }); mkdirSync(ROOT, { recursive: true })
const mod = await import('file:///C:/Users/L1361/Documents/deepseek-harness/default-workspace/plugins/dsh-powang/index.js?t=' + Date.now())
const reg = new Map(); const dis = []
const ctx = { logger:{info(){},error(){}}, tools:{register(t){reg.set(t.name,t);return()=>reg.delete(t.name)}}, systemPrompt:{section(){return()=>{}}}, effect(fn){dis.push(fn())}, get(){return null} }
mod.apply(ctx, { dataRoot: ROOT })
const R = (n)=>reg.get(n)

await R('powang_remember').execute({ title: '三出口检查用卡片标题', project: 'p', solution: 'x' })

let fail = 0
const chk = (name, ok, extra='') => { console.log(`  ${ok?'✅':'❌'} ${name}${extra?'  → '+extra:''}`); if(!ok) fail++ }

// ── 出口 A/B：正常态 ──
const cHit  = await R('powang_recall').execute({ query: '三出口 a b c d e f g h' })
const cMiss = await R('powang_recall').execute({ query: '甲 乙 丙 丁 戊 己 庚 辛 壬' })
chk('成功路径带截断告知', cHit.text.includes('只用了前 8 个'))
chk('空路径带截断告知',   cMiss.text.includes('只用了前 8 个'))

// 正常态必须 no-vec 且 laneNote 是「两路都跑过」（这条本身也要验，不能只验"不打架"）
// ⚠️ P2.5 之后：另两路命中时向量**不参与**（vecSkipped），所以 mode 会是 fts+like，
//    只有在另两路都空、向量兜底命中时才出现 tri。这里断言的是"不含 like-only 那种单路残缺态"。
const missLine = cMiss.text.split('\n')[0]
chk('正常态 mode 不是残缺单路', !missLine.includes('mode=like-only') && !missLine.includes('mode=fts-only'), missLine.slice(0,70))
chk('正常态 laneNote 与 mode 不打架', !(missLine.includes('mode=like-only') && missLine.includes('两路都跑过')))

// ── 出口 C：降级态（真的制造出来）──
// DROP 掉 FTS 表，FTS 路必挂 → mode 里不能出现 fts，且要有 degradedNote
const raw = new DatabaseSync(join(ROOT, 'powang.db'))
raw.exec('DROP TABLE pw_card_fts')
raw.close()

const cDeg = await R('powang_recall').execute({ query: '三出口 甲 乙 丙 丁 戊 己 庚 辛' })
const degLine = cDeg.text.split('\n')[0]
chk('降级态确实丢了 FTS 路', !degLine.includes('fts'), degLine.slice(0,80))
chk('降级态 laneNote 跟着变（不说"两路都跑过"）', !degLine.includes('两路都跑过'))
chk('降级态带 degradedNote', cDeg.text.includes('FTS 路挂了'))
chk('降级态仍带截断告知', cDeg.text.includes('只用了前 8 个'))

for (const d of dis) d()
rmSync(ROOT, { recursive: true, force: true })
console.log(fail === 0 ? '\n三出口一致性 v2：✅ 通过（降级态真的造出来了）' : `\n三出口一致性 v2：❌ ${fail} 项失败`)
process.exit(fail === 0 ? 0 : 1)
