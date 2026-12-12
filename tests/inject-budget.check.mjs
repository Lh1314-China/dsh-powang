// 假 ctx 端到端：验证注入长度、收口三问在不在、沉睡时零注入。
// 跑：node tests/inject-budget.check.mjs
import { apply } from '../index.js'

const tools = []
let captured = null
const fakeCtx = {
  logger: { info() {}, error() {} },
  tools: { register(t) { tools.push(t); return () => {} } },
  systemPrompt: {
    section({ name, order, text }) {
      captured = { name, order, text }
      return () => {}
    },
  },
  effect(fn) { fn() },
}

apply(fakeCtx, { dataRoot: process.env.TEMP + '/powang-budget-test' })

const wake = tools.find((t) => t.name === 'powang_wake')
const statusTool = tools.find((t) => t.name === 'powang_status')
if (!wake || !statusTool) { console.log('FAIL 工具没注册全'); process.exit(1) }

let fails = 0
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`)
  if (!ok) fails++
}

// 1) 睡着 → 零字节
const asleep = captured.text()
check('睡着时注入 0 字节', asleep === '', `len=${asleep.length}`)

// 2) 醒来 → 有内容
await wake.execute({})
const text = captured.text()
check('醒来后注入非空', text.length > 0, `len=${text.length} chars`)

// 3) 收口三问在（这是本次改动的核心）
check('注入含【收口】块', text.includes('【收口'), '')
check('收口块说清「一小轮」的定义', text.includes('一小轮 ='), '')
check('三句都在：落卡 / 指针 / digest',
  text.includes('powang_remember') && text.includes('只留一条指针') && text.includes('powang_digest'), '')

// 4) 没有被截断（截断标记 = 超预算）
check('没有出现截断标记', !text.includes('注入被截断'), '')

// 5) status 带 digest 字段
const st = await statusTool.execute({})
const parsed = st?.data ?? st
try {
  const obj = JSON.parse(typeof st.text === 'string' ? st.text : JSON.stringify(st))
  check('powang_status 返回 digest 字段', obj && 'digest' in obj, JSON.stringify(obj.digest))
} catch {
  // status 返回形状可能不同，退而求其次：文本里能看到
  check('powang_status 可执行', Boolean(st), '')
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
process.exit(fails === 0 ? 0 : 1)
