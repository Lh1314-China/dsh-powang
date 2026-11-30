/**
 * dsh-powang — Client 半身（左侧栏面板）
 *
 * 挂载链路（2026-11-29 从 dsh-bili-pond/client.js 抄来，并用 cordis_inspect 核过）：
 *   slots.inject('sidebar.panellist', () => slots.register(
 *     { name: 'sidebar.panellist', id: POWANG_ID, order: 60, label: '破妄' },
 *     () => h(PowangIcon),
 *   ))
 *   slots.inject('main', () => slots.register(
 *     { name: 'main', key: POWANG_ID },
 *     () => h(PowangPage),
 *   ))
 *
 * ⚠️ client bundle 不是 ESM，是自注册脚本：window.__ModuleLoader__.load({ id, factory }).
 * ⚠️ id 必须等于 package.json 的 name。
 * ⚠️ sidebar.panellist 的 replaceRisk 是 none —— 只是往图标列表加一项，不盖内置 UI。
 */
window.__ModuleLoader__.load({
  id: 'dsh-powang',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const POWANG_ID = 'powang'
    const API_STATUS = '/__powang/status'
    const API_PROJECTS = '/__powang/projects'
    const API_CARDS = '/__powang/cards'

    const jget = async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-store' })
        const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }))
        if (!res.ok && !data.error) data.error = 'HTTP ' + res.status
        return data
      } catch (e) {
        return { ok: false, error: String(e?.message ?? e) }
      }
    }

    // 排序在客户端做：接口只按重要度排，这里可以让用户随时切
    const sortCards = (arr, by) => {
      const a = [...arr]
      if (by === 'id') {
        a.sort((x, y) => Number(y.id) - Number(x.id))           // 编号倒序：新写的在前
      } else if (by === 'recent') {
        a.sort((x, y) => (Number(y.id) - Number(x.id)))          // 近似"最近"（自增 id 即时间序）
      } else {
        // 与 host 的 `ORDER BY importance DESC, id DESC` 保持一致：
        // 同重要度时 id **降序**（后写的在前），不是升序
        a.sort((x, y) => (Number(y.importance) - Number(x.importance)) || (Number(y.id) - Number(x.id)))
      }
      return a
    }

    const S = {
      // ⚠️ 面板要能滚，但**不能只靠 height:100%**（砚儿 2026-11-29 指出：
      //    那是在赌父级高度，父级 auto 时它解析成 auto，overflowY 就没有约束对象）。
      //    这里用 maxHeight: calc(100vh - N) 兜底 —— 即使父级没高度，也有确定的滚动边界。
      //    height:100% 保留作为"父级给得准"时的加分项，两者取小的那个。
      wrap: {
        padding: '18px 20px 40px',
        maxWidth: '820px',
        margin: '0 auto',
        width: '100%',
        height: '100%',
        maxHeight: 'calc(100vh - 132px)', // 兜底：视口减去标题栏/工具栏的估算高度
        overflowY: 'auto',
        overflowX: 'hidden',
        boxSizing: 'border-box',
        scrollbarGutter: 'stable',
      },
      // 粘顶的工具条：滚的时候搜索框还在
      stickyBar: {
        position: 'sticky',
        top: 0,
        zIndex: 2,
        paddingTop: '4px',
        paddingBottom: '10px',
        background: 'var(--dsw-background, #fff)',
      },
      head: { display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '14px' },
      title: { fontSize: '17px', fontWeight: 700 },
      sub: { fontSize: '12px', color: 'var(--dsw-text-tertiary, #888)' },
      card: {
        border: '1px solid var(--dsw-border, #e2e2e2)', borderRadius: '10px',
        padding: '12px 14px', marginBottom: '10px',
        background: 'var(--dsw-surface-secondary, rgba(0,0,0,0.02))',
      },
      row: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' },
      input: {
        flex: 1, fontSize: '13px', padding: '6px 10px', borderRadius: '8px',
        border: '1px solid var(--dsw-border, #d0d0d0)',
        background: 'var(--dsw-background, #fff)', color: 'inherit',
      },
      btn: {
        fontSize: '12px', padding: '6px 12px', borderRadius: '8px', cursor: 'pointer',
        border: '1px solid var(--dsw-border, #d0d0d0)', background: 'transparent', color: 'inherit',
      },
      badge: (ok) => ({
        fontSize: '11px', padding: '1px 8px', borderRadius: '999px',
        background: ok ? 'rgba(47,158,95,0.12)' : 'rgba(120,120,120,0.12)',
        color: ok ? '#2f9e5f' : '#777',
      }),
      item: {
        padding: '8px 10px', borderRadius: '8px', marginBottom: '6px',
        border: '1px solid var(--dsw-border, #eaeaea)',
      },
      itemTitle: { fontSize: '13px', fontWeight: 600 },
      itemMeta: { fontSize: '11px', color: 'var(--dsw-text-tertiary, #888)', marginTop: '2px' },
      kw: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '11.5px', background: 'rgba(0,0,0,0.05)', padding: '1px 5px', borderRadius: '4px',
      },
    }

    // ── 左侧栏图标：一个"妄"字外框（不引 SVG 资源，纯 CSS 也能活） ──
    function PowangIcon() {
      return h('span', {
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: '20px', height: '20px', borderRadius: '6px',
          border: '1.5px solid currentColor', fontSize: '11px', fontWeight: 700,
          lineHeight: 1, opacity: 0.85,
        },
        title: '破妄 · 左脑',
      }, '妄')
    }

    // ── 主面板 ──
    function PowangPage() {
      const [status, setStatus] = useState(null)
      const [projects, setProjects] = useState([])
      const [cards, setCards] = useState([])
      const [q, setQ] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      // 词超上限时接口会带 truncated，要**显示出来**，不能只停在接口层（砚儿 2026-11-29）
      const [truncated, setTruncated] = useState(null)
      // 排序：默认按重要度（这是"先看哪张"的语义），但用户可以切成编号/最新
      const [sortBy, setSortBy] = useState('importance')

      const load = useCallback(async (query) => {
        setBusy(true); setErr(''); setTruncated(null)
        const s = await jget(API_STATUS)
        setStatus(s?.ok ? s : null)
        if (!s?.ok) setErr(s?.error || '破妄不可用')
        const p = await jget(API_PROJECTS)
        if (p?.ok) setProjects(p.projects || [])
        const c = await jget(API_CARDS + (query ? '?q=' + encodeURIComponent(query) : ''))
        if (c?.ok) {
          setCards(c.cards || [])
          setTruncated(c.truncated || null)
        } else if (c?.error) {
          setErr(c.error)
        }
        setBusy(false)
      }, [])

      useEffect(() => { load('') }, [load])

      const onSearch = () => load(q.trim())

      return h('div', { style: S.wrap },
        h('div', { style: S.head },
          h('span', { style: S.title }, '破妄 · 左脑'),
          status?.awake
            ? h('span', { style: S.badge(true) }, '醒着')
            : h('span', { style: S.badge(false) }, '睡着'),
          h('span', { style: S.sub },
            status ? `项目 ${status.projects} · 卡片 ${status.cards}` : '读取中…'),
        ),

        err ? h('div', { style: { ...S.card, borderColor: '#e0a0a0', color: '#a33' } }, '⚠️ ' + err) : null,

        h('div', { style: { ...S.stickyBar, ...S.row } },
          h('input', {
            style: S.input,
            placeholder: '搜工程经验（文件名 / 报错码 / 关键词）…',
            value: q,
            onChange: (e) => setQ(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') onSearch() },
          }),
          h('button', { style: S.btn, onClick: onSearch, disabled: busy }, busy ? '…' : '搜'),
          h('button', { style: S.btn, onClick: () => load(''), disabled: busy }, '刷新'),
        ),

        h('div', { style: { ...S.sub, margin: '14px 0 6px' } }, '项目'),
        projects.length
          ? projects.map((p) => h('div', { key: p.id, style: S.item },
              h('div', { style: S.itemTitle }, p.name),
              h('div', { style: S.itemMeta }, p.summary || p.last_active || ''),
            ))
          : h('div', { style: { ...S.sub, opacity: 0.7 } }, '还没有项目'),

        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '16px 0 6px' } },
          h('span', { style: S.sub }, '卡片'),
          h('span', { style: { display: 'flex', gap: '4px' } },
            [['importance', '重要度'], ['id', '编号']].map(([k, label]) => h('button', {
              key: k,
              style: {
                ...S.btn, fontSize: '10px', padding: '2px 7px', marginTop: 0, marginRight: 0,
                opacity: sortBy === k ? 1 : 0.5,
                fontWeight: sortBy === k ? 700 : 400,
              },
              onClick: () => setSortBy(k),
            }, label)),
          ),
        ),
        truncated
          ? h('div', { style: { fontSize: '11px', color: '#a80', marginBottom: '6px' } },
              `⚠️ 你给了 ${truncated.given} 个词，只用了前 ${truncated.used} 个`)
          : null,
        cards.length
          ? sortCards(cards, sortBy).map((c) => h('div', { key: c.id, style: S.item },
              h('div', { style: S.itemTitle }, `#${c.id} ${c.title}`),
              h('div', { style: S.itemMeta },
                h('span', { style: S.kw }, c.kind || 'lesson'),
                ' · 重要度 ' + (c.importance ?? '-'),
                c.solution ? ' · ' + String(c.solution).slice(0, 60) : '',
              ),
            ))
          : h('div', { style: { ...S.sub, opacity: 0.7 } }, q ? '没搜到' : '还没有卡片'),
      )
    }

    return {
      // ⚠️ P0（砚儿 2026-11-29）：必须声明 inject: ['slots']。
      // 四个在跑的同类插件（bridge / key-vault / memory-board / whale-ears）全都有，
      // 官方示例 return 第一行就是它。靠 ctx.get('slots') 拿不到就 return 的写法，
      // 配 immediately:true 最早加载——时序一旦不利，整个面板静默消失，没报错没日志。
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return

        // 左侧栏图标（replaceRisk: none，只是往列表加一项）
        slots.inject('sidebar.panellist', () => slots.register(
          { name: 'sidebar.panellist', id: POWANG_ID, order: 60, label: '破妄' },
          () => h(PowangIcon),
        ))
        // 主面板本体（key 必须和上面 id 一致，点击图标才会切过来）
        slots.inject('main', () => slots.register(
          { name: 'main', key: POWANG_ID },
          () => h(PowangPage),
        ))
      },
    }
  },
})
