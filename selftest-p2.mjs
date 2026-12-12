// P2 自检：remember / recall / card + 三个边界
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(process.env.TEMP || '.', 'powang-p2test')
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

const mod = await import('file:///C:/Users/L1361/Documents/deepseek-harness/default-workspace/plugins/dsh-powang/index.js?t=' + Date.now())

const registered = new Map()
const sections = []
const disposers = []
const ctx = {
  logger: { info: (m) => console.log('  ' + m), error: (m) => console.log('  [ERR] ' + m) },
  tools: { register(t) { registered.set(t.name, t); return () => registered.delete(t.name) } },
  systemPrompt: { section(s) { sections.push(s); return () => {} } },
  effect(fn) { disposers.push(fn()) },
  get() { return null },
}

mod.apply(ctx, { dataRoot: ROOT })
console.log(`工具：${[...registered.keys()].join(', ')}\n`)

const T = (n) => registered.get(n)
let pass = 0, fail = 0
const chk = (name, ok, extra = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`)
  ok ? pass++ : fail++
}

console.log('=== ① remember 写卡片 ===')
const r1 = await T('powang_remember').execute({
  title: 'FTS5 的 MATCH 不能起别名',
  project: 'dsh-powang',
  kind: 'bug',
  problem: 'JOIN 时给 FTS 表起别名 f，WHERE f MATCH ? 直接报错',
  solution: 'MATCH 和 bm25() 左侧一律写表名 pw_card_fts',
  evidence: 'index.js:512',
  tags: ['fts5', 'sqlite'],
  importance: 0.9,
})
console.log(`  ${r1.text.split('\n')[0]}`)
chk('写入成功且 FTS 可搜', r1.text.includes('可搜到'))

const r2 = await T('powang_remember').execute({
  title: 'trigram 不切中文两字词',
  project: 'dsh-powang',
  kind: 'lesson',
  problem: '搜超时/回滚这类两字词全部 0 命中',
  solution: 'LIKE 兜底，不要靠 trigram 覆盖短词',
  evidence: 'yan-token3.mjs',
  tags: ['fts5', '中文'],
  importance: 0.8,
})
console.log(`  ${r2.text.split('\n')[0]}`)

const r3 = await T('powang_remember').execute({
  title: '小写 id 会撞关键字',
  project: 'other-proj',
  kind: 'snippet',
  problem: '测试归档过滤用的卡片',
  solution: '这条稍后会被归档',
  importance: 0.3,
})
console.log(`  ${r3.text.split('\n')[0]}`)

console.log('\n=== ② recall：多词查询（核心：FTS 路也要命中）===')
const q1 = await T('powang_recall').execute({ query: 'MATCH 别名' })
console.log('  ' + q1.text.split('\n').slice(0, 3).join('\n  '))
// ⚠️ 验收标准必须看「路」：只看"有命中"会把 FTS 哑掉的情况放过去（review P2 复核 P0-1 的原话）
chk('多词查询：FTS 路也命中（不只 LIKE）', q1.text.includes('路：fts+like'), '必须 fts+like，只 like 算不合格')

console.log('\n=== ③ 边界：特殊字符（点号）===')
const q2 = await T('powang_recall').execute({ query: 'index.js' })
console.log('  ' + q2.text.split('\n').slice(0, 2).join('\n  '))
chk('搜 index.js 不报语法错', !q2.text.includes('syntax error'))
chk('搜 index.js 能命中', q2.text.includes('搜到 1 条'))

console.log('\n=== ④ 边界：2 字词（trigram 覆盖不到，必须靠 LIKE）===')
const q3 = await T('powang_recall').execute({ query: '超时' })
console.log('  ' + q3.text.split('\n').slice(0, 2).join('\n  '))
// 这条反过来验：2 字词应该是 like-only（FTS 必然哑），不是 fts+like
chk('搜「超时」走 LIKE 兜底（路：like）', q3.text.includes('路：like') && !q3.text.includes('路：fts'))
chk('搜「超时」有命中', q3.text.includes('搜到 1 条'))

console.log('\n=== ⑤ 边界：归档的卡片不出现在结果里 ===')
const { DatabaseSync } = await import('node:sqlite')
const raw = new DatabaseSync(join(ROOT, 'powang.db'))
raw.prepare("UPDATE pw_card SET status = 'archived' WHERE title = ?").run('小写 id 会撞关键字')
const q4 = await T('powang_recall').execute({ query: '归档过滤' })
console.log('  ' + q4.text.split('\n').slice(0, 2).join('\n  '))
chk('归档卡片不再命中', !q4.text.includes('小写 id 会撞关键字'))
raw.close()

console.log('\n=== ⑥ powang_card 读全文 ===')
const c1 = await T('powang_card').execute({ id: 1 })
console.log('  ' + c1.text.split('\n').slice(0, 4).join('\n  '))
chk('能读全文', c1.text.includes('【现象】') && c1.text.includes('【处理】'))

console.log('\n=== ⑦ 空查询 / 无命中 的提示 ===')
const q5 = await T('powang_recall').execute({ query: '完全不存在的东西xyz123' })
chk('无命中给 hint', q5.text.includes('三路均未命中') && q5.text.includes('换英文原词'))
console.log('  ' + q5.text.split('\n')[0])

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`)
for (const d of disposers) d()
rmSync(ROOT, { recursive: true, force: true })
process.exit(fail > 0 ? 1 : 0)
