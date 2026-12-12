import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const ROOT = join(process.env.TEMP || '.', 'powang-mig')
rmSync(ROOT, { recursive: true, force: true }); mkdirSync(ROOT, { recursive: true })

const mod = await import('file:///C:/Users/L1361/Documents/deepseek-harness/default-workspace/plugins/dsh-powang/index.js?t=' + Date.now())
function boot(tag) {
  const reg = new Map(); const dis = []
  const logs = []
  const ctx = { logger:{ info:(m)=>logs.push(m), error:(m)=>logs.push('ERR:'+m) }, tools:{register(t){reg.set(t.name,t);return()=>reg.delete(t.name)}}, systemPrompt:{section(){return()=>{}}}, effect(fn){dis.push(fn())}, get(){return null} }
  mod.apply(ctx, { dataRoot: ROOT })
  return { reg, dis, logs }
}

// 第一次：首建，应是 v2
const a = boot('1st')
console.log('首次启动日志：', a.logs.filter(l=>l.includes('schema')||l.includes('rebuild')||l.includes('迁移')).join(' | '))
let raw = new DatabaseSync(join(ROOT, 'powang.db'))
let v = raw.prepare("SELECT value FROM pw_state WHERE key='schema_version'").get()
console.log('库里 schema_version =', v?.value, v?.value === '2' ? '✅' : '❌ 应为 2')
raw.close()
for (const d of a.dis) d()

// 把版本手动降回 1，模拟 v1 老库
raw = new DatabaseSync(join(ROOT, 'powang.db'))
raw.prepare("UPDATE pw_state SET value='1' WHERE key='schema_version'").run()
raw.close()

// 第二次：应从 v1 迁到 v2，且**只 rebuild 一次**
const b = boot('2nd')
const migLogs = b.logs.filter(l=>l.includes('schema')||l.includes('rebuild'))
console.log('迁移启动日志：', migLogs.join(' | '))
raw = new DatabaseSync(join(ROOT, 'powang.db'))
v = raw.prepare("SELECT value FROM pw_state WHERE key='schema_version'").get()
console.log('迁移后 schema_version =', v?.value, v?.value === '2' ? '✅ 推进了' : '❌ 还是旧值')
raw.close()
for (const d of b.dis) d()

// 第三次：版本已是 2，**不该再 rebuild**
const c = boot('3rd')
const rebuild = c.logs.filter(l=>l.includes('rebuild'))
console.log('第三次启动 rebuild 次数：', rebuild.length, rebuild.length === 0 ? '✅ 没重建' : '❌ 又重建了')
for (const d of c.dis) d()

rmSync(ROOT, { recursive: true, force: true })
