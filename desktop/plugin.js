// Hermes status rail — desktop half (disk plugin: no build step, jsx()/jsxs() only).
//
// Data: ctx.rest('/state') every 2 s as a fallback, plus
// host.onEvent('plugin.hermes-status-rail.state') for instant pushes.
// Task card: prefers tasks_by_session[focused session], else the global plan —
// never reads the URL hash.
//
// Generic by design: name, language, avatar and media come from the agent half's
// `ui` block (plugin settings). With avatar = "builtin" the avatar is drawn in
// code, so the plugin ships no personal media at all.
import * as sdk from '@hermes/plugin-sdk'
import { useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

// Namespace import + runtime lookup: an older Hermes shell without
// ctx.storage still loads the rail (generic tab title until /config answers).
const { host, useValue, haptic, atom } = sdk

const PLUGIN_ID = 'hermes-status-rail'

// One snapshot shared by the rail and the status-bar chip: polled once.
const $rail = atom(null)

const COLORS = {
  idle: '#4a9eff',
  thinking: '#a06bff',
  working: '#ffa33d',
  creating: '#35d0c0',
  milestone: '#ffd24a',
  done: '#3ddc84',
  error: '#ff5d5d'
}

const PREVIEW_STATES = ['idle', 'thinking', 'working', 'creating', 'milestone']

const DEFAULT_UI = { name: 'Hermes', tagline: 'Hermes', avatar: 'builtin', media: {} }

// Locale bundles. Resolution: active app locale → English → the key itself.
const MESSAGES = {
  en: {
    'pane.title': 'Assistant',
    'state.idle': 'Idle',
    'state.thinking': 'Thinking',
    'state.working': 'Working',
    'state.creating': 'Creating',
    'state.milestone': 'Milestone',
    'state.done': 'Done',
    'state.error': 'Error',
    'plan.title': 'Current plan',
    'plan.empty': 'No plan yet',
    'plan.allDone': 'all done',
    'history.title': 'Recent actions',
    'history.empty': 'Nothing yet',
    'updated': when => `Updated ${when}`,
    'preview.title': 'Preview state (this card only)',
    'preview.on': 'preview'
  },
  zh: {
    'pane.title': '助手',
    'state.idle': '待机',
    'state.thinking': '思考中',
    'state.working': '干活中',
    'state.creating': '创作中',
    'state.milestone': '达成里程碑',
    'state.done': '完成',
    'state.error': '出错了',
    'plan.title': '本轮任务',
    'plan.empty': '还没有任务计划',
    'plan.allDone': '已完成',
    'history.title': '最近动作',
    'history.empty': '还没动手',
    'updated': when => `更新于 ${when}`,
    'preview.title': '预览状态（只影响这块卡片）',
    'preview.on': '预览中'
  }
}

// Language: the agent half resolves the setting (auto → app/OS language) and
// puts it in state.ui.language. Never depends on ctx.i18n, which older shells
// do not expose to disk plugins.
const detectLang = () => {
  const nav = typeof navigator !== 'undefined' ? String(navigator.language || '') : ''
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}
const tr = (lang, key, ...args) => {
  const bundle = MESSAGES[lang] || MESSAGES.en
  const value = bundle[key] !== undefined ? bundle[key] : MESSAGES.en[key]
  return typeof value === 'function' ? value(...args) : typeof value === 'string' ? value : key
}

const STALE_MS = 15 * 60 * 1000
const WORK_STALE_MS = 5 * 60 * 1000 // working/thinking older than this reads as idle
const BG_TTL_MS = 90 * 1000 // state written by a background turn: flash, then back
const DONE_TTL_MS = 25 * 1000
const MILESTONE_TTL_MS = 30 * 1000
const PLAN_TTL_MS = 10 * 60 * 1000
const PLAN_DONE_TTL_MS = 60 * 1000
// This session's own plan is the session's record: it stays on the card after the
// last item is ticked, so a finished round still reads "6/6 已完成" instead of
// "还没有任务计划". Only a day-old plan is dropped.
const OWN_PLAN_TTL_MS = 24 * 60 * 60 * 1000

const BASE = '/api/plugins/hermes-status-rail/assets/'
const asset = p => BASE + p

const ts = v => {
  const t = Date.parse(v || '')
  return Number.isFinite(t) ? t : 0
}

const hhmmss = v => {
  const t = ts(v)
  if (!t) return '—'
  const d = new Date(t)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Frontend clock correction: each kind of timestamp has its own TTL. */
function effectiveState(data, now) {
  const raw = String(data.state || 'idle')
  const age = now - ts(data.updated)
  if (raw === 'done' && age > DONE_TTL_MS) return 'idle'
  if (raw === 'milestone' && age > MILESTONE_TTL_MS) return 'idle'
  if (data.bg && (raw === 'working' || raw === 'creating' || raw === 'thinking') && age > BG_TTL_MS) return 'idle'
  if ((raw === 'working' || raw === 'thinking') && age > WORK_STALE_MS) return 'idle'
  if (raw === 'creating' && age > STALE_MS) return 'idle'
  return raw
}

/** Which task card this session should show. */
function planFor(data, sid) {
  const bySess = data.tasks_by_session && typeof data.tasks_by_session === 'object' ? data.tasks_by_session : {}
  if (sid && bySess[sid] && Array.isArray(bySess[sid].tasks)) {
    return { tasks: bySess[sid].tasks, at: bySess[sid].ts || data.tasks_ts, own: true }
  }
  return {
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    at: data.tasks_ts,
    own: !data.tasks_owner || !sid || data.tasks_owner === sid
  }
}

function planVisible(plan, state, now, stateAge) {
  const tasks = plan.tasks || []
  if (!tasks.length) return []
  const age = now - ts(plan.at)
  const allDone = tasks.every(t => t.done || t.s === 'cancelled')
  // A plan borrowed from another session (global fallback) is the only one that
  // ages out quickly: the user is looking at a session that never had a plan.
  if (!plan.own) {
    if (allDone && age > PLAN_DONE_TTL_MS) return []
    if (stateAge > PLAN_TTL_MS) return []
    return tasks
  }
  // This session's own plan: keep it after completion (the header then shows the
  // "all done" chip) — "no plan yet" is reserved for a session that has none.
  if (age > OWN_PLAN_TTL_MS) return []
  return tasks
}

const mark = t => (t.done ? '✓' : t.s === 'cancelled' ? '✕' : t.s === 'in_progress' ? '●' : '○')

function Dot({ color, pulse }) {
  return jsx('span', {
    style: {
      width: 8,
      height: 8,
      borderRadius: 999,
      background: color,
      boxShadow: `0 0 8px ${color}`,
      display: 'inline-block',
      flex: '0 0 auto',
      animation: pulse ? 'railPulse 1.4s ease-in-out infinite' : 'none'
    }
  })
}

/** Code-drawn avatar: works with zero media files, follows the theme. */
function BuiltinAvatar({ color, name, busy }) {
  const initial = Array.from(String(name || 'H').trim())[0] || 'H'
  return jsxs('div', {
    style: {
      position: 'relative',
      width: '100%',
      aspectRatio: '1 / 1',
      borderRadius: 12,
      overflow: 'hidden',
      border: `1px solid ${color}55`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: `radial-gradient(circle at 30% 25%, ${color}55 0%, transparent 62%), var(--ui-surface-2, rgba(127,127,127,0.12))`,
      // Decorative: no pointer target, so Chrome's "download video" strip never shows.
      pointerEvents: 'none'
    },
    children: [
      jsx('div', {
        style: {
          position: 'absolute',
          inset: '-40%',
          background: `conic-gradient(from 0deg, transparent 0deg, ${color}77 90deg, transparent 180deg)`,
          opacity: 0.55,
          animation: busy ? 'railSpin 3.6s linear infinite' : 'none'
        }
      }),
      jsx('span', {
        style: {
          position: 'relative',
          fontSize: 34,
          fontWeight: 700,
          letterSpacing: 1,
          color,
          textShadow: `0 0 22px ${color}aa`,
          animation: busy ? 'railPulse 2s ease-in-out infinite' : 'none'
        },
        children: initial
      })
    ]
  })
}

/** media avatar with a fallback chain: video → poster → builtin. */
function Avatar({ ui, state, color, name, busy }) {
  const media = (ui.media && ui.media[state]) || {}
  const key = `${media.video || ''}|${media.poster || ''}`
  const [videoFailed, setVideoFailed] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  const [videoOk, setVideoOk] = useState(true)

  useEffect(() => {
    setVideoFailed(false)
    setPosterFailed(false)
    setVideoOk(true)
  }, [key])

  if (ui.avatar !== 'media') {
    return jsx(BuiltinAvatar, { color, name, busy })
  }

  const mediaStyle = {
    width: '100%',
    aspectRatio: '1 / 1',
    objectFit: 'cover',
    borderRadius: 12,
    display: 'block',
    background: 'var(--ui-surface-2, rgba(127,127,127,0.12))',
    border: `1px solid ${color}55`,
    pointerEvents: 'none'
  }

  if (media.video && !videoFailed) {
    return jsx('video', {
      key: media.video,
      src: asset(media.video),
      poster: media.poster ? asset(media.poster) : undefined,
      autoPlay: true,
      muted: true,
      loop: true,
      playsInline: true,
      preload: 'auto',
      disablePictureInPicture: true,
      ref: el => {
        if (!el) return
        // React only sets the muted prop object; some autoplay policies still
        // read it as "audible" and block playback, leaving the poster frozen.
        el.muted = true
        const p = el.play && el.play()
        if (p && p.catch) p.catch(() => {})
      },
      onError: () => setVideoFailed(true),
      style: mediaStyle
    })
  }

  if (media.poster && !posterFailed) {
    return jsx('img', {
      src: asset(media.poster),
      alt: '',
      onError: () => setPosterFailed(true),
      style: mediaStyle
    })
  }

  return jsx(BuiltinAvatar, { color, name, busy })
}

function EmmaRail() {
  const data = useValue($rail)
  const [, setTick] = useState(0)
  const focused = useValue(host.state.focusedSessionId)
  const gateway = useValue(host.state.gateway)
  const sid = focused || ''

  // Re-render every second so the TTL rules follow the clock.
  useEffect(() => {
    const beat = setInterval(() => setTick(x => x + 1), 1000)
    return () => clearInterval(beat)
  }, [])

  const [preview, setPreview] = useState(null)
  const now = Date.now()
  const liveState = data ? effectiveState(data, now) : 'idle'
  const state = preview || liveState
  const ui = (data && data.ui) || DEFAULT_UI
  const lang = ui.language || detectLang()
  const color = COLORS[state] || COLORS.idle
  const label = tr(lang, `state.${state}`)
  const busy = state === 'thinking' || state === 'working' || state === 'creating'
  const live = Boolean(data && data.live) && liveState !== 'idle'

  const plan = data ? planFor(data, sid) : { tasks: [], at: '', own: true }
  const stateAge = data ? now - ts(data.updated) : 0
  const tasks = planVisible(plan, state, now, stateAge)
  const total = tasks.length
  const done = tasks.filter(x => x.done).length
  const allDone = total > 0 && done === total
  const pct = total ? Math.round((done / total) * 100) : 0
  const history = (data && Array.isArray(data.history) ? data.history : []).slice(0, 4)
  const name = ui.name || (data && data.display_name) || DEFAULT_UI.name
  const tagline = ui.tagline === undefined ? DEFAULT_UI.tagline : ui.tagline
  const action = (data && data.task) || ''

  return jsxs('div', {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
      height: '100%',
      padding: 12,
      boxSizing: 'border-box',
      overflow: 'hidden',
      color: 'var(--ui-text-primary, inherit)',
      fontSize: 12
    },
    children: [
      jsx('style', {
        children:
          '@keyframes railPulse{0%,100%{opacity:1}50%{opacity:.35}}' +
          '@keyframes railSpin{to{transform:rotate(360deg)}}'
      }),

      // Name row
      jsxs('div', {
        style: { display: 'flex', alignItems: 'baseline', gap: 6, flex: '0 0 auto' },
        children: [
          jsx('span', { style: { fontWeight: 600, fontSize: 13 }, children: name }),
          tagline
            ? jsx('span', {
                style: { color: 'var(--ui-text-tertiary, #888)', fontSize: 11 },
                children: `· ${tagline}`
              })
            : null
        ]
      }),

      // Avatar
      jsx('div', {
        style: { position: 'relative', flex: '0 0 auto' },
        children: jsx(Avatar, { ui, state, color, name, busy })
      }),

      // State row
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto' },
        children: [
          jsx(Dot, { color, pulse: busy }),
          jsx('span', { style: { fontWeight: 600, color }, children: label }),
          preview
            ? jsx('span', {
                style: { marginLeft: 'auto', fontSize: 10, color: 'var(--ui-text-tertiary, #888)' },
                children: tr(lang, 'preview.on')
              })
            : live
              ? jsx('span', {
                  style: {
                    marginLeft: 'auto',
                    fontSize: 10,
                    color: 'var(--ui-text-tertiary, #888)',
                    border: '1px solid var(--ui-border, rgba(127,127,127,.3))',
                    borderRadius: 999,
                    padding: '0 6px',
                    lineHeight: '14px'
                  },
                  children: 'live'
                })
              : null
        ]
      }),

      jsx('div', {
        style: { flex: '0 0 auto', color: 'var(--ui-text-secondary, #aaa)', lineHeight: 1.45, minHeight: 17 },
        children: action || '—'
      }),

      // Updated: one glance tells frozen page from working agent.
      jsxs('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          flex: '0 0 auto',
          fontSize: 11,
          color: 'var(--ui-text-tertiary, #888)'
        },
        children: [
          jsx(Dot, { color, pulse: false }),
          jsx('span', { children: tr(lang, 'updated', data ? hhmmss(data.updated) : '—') })
        ]
      }),

      // Preview: card-local only, never writes the state file.
      jsxs('div', {
        style: { flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 4 },
        children: [
          jsx('div', {
            style: { fontSize: 10, color: 'var(--ui-text-tertiary, #888)' },
            children: tr(lang, 'preview.title')
          }),
          jsx('div', {
            style: { display: 'flex', flexWrap: 'wrap', gap: 4 },
            children: PREVIEW_STATES.map(k =>
              jsx(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    try {
                      if (typeof haptic === 'function') haptic('tap')
                    } catch (e) {}
                    setPreview(p => (p === k ? null : k))
                  },
                  style: {
                    fontSize: 11,
                    padding: '2px 8px',
                    borderRadius: 999,
                    cursor: 'pointer',
                    border: `1px solid ${(preview || liveState) === k ? COLORS[k] : 'var(--ui-border, rgba(127,127,127,.3))'}`,
                    background: 'transparent',
                    color: (preview || liveState) === k ? COLORS[k] : 'var(--ui-text-secondary, #aaa)'
                  },
                  children: tr(lang, `state.${k}`)
                },
                k
              )
            )
          })
        ]
      }),

      // Task card
      jsxs('div', {
        style: {
          flex: '1 1 auto',
          minHeight: 90,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: 10,
          borderRadius: 10,
          border: '1px solid var(--ui-border, rgba(127,127,127,0.25))',
          background: 'var(--ui-surface-1, rgba(127,127,127,0.06))',
          overflow: 'hidden'
        },
        children: [
          jsxs('div', {
            style: { display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto' },
            children: [
              jsx('span', { style: { fontWeight: 600 }, children: tr(lang, 'plan.title') }),
              allDone
                ? jsx('span', {
                    style: {
                      padding: '1px 6px',
                      borderRadius: 999,
                      fontSize: 10,
                      lineHeight: '14px',
                      color: '#3ddc84',
                      border: '1px solid #3ddc8455',
                      background: '#3ddc8414'
                    },
                    children: tr(lang, 'plan.allDone')
                  })
                : null,
              jsx('span', {
                style: { marginLeft: 'auto', color: 'var(--ui-text-tertiary, #888)', fontSize: 11 },
                children: total ? `${done}/${total}` : '—'
              })
            ]
          }),
          jsx('div', {
            style: {
              height: 3,
              borderRadius: 999,
              background: 'var(--ui-border, rgba(127,127,127,0.25))',
              overflow: 'hidden',
              flex: '0 0 auto'
            },
            children: jsx('div', {
              style: { width: `${pct}%`, height: '100%', background: allDone ? '#3ddc84' : color, transition: 'width .3s ease' }
            })
          }),
          jsx('div', {
            style: { overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 auto' },
            children: total
              ? tasks.map((task, i) =>
                  jsxs(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        gap: 6,
                        alignItems: 'flex-start',
                        paddingLeft: task.lvl ? 12 : 0,
                        color: task.done
                          ? 'var(--ui-text-tertiary, #888)'
                          : task.s === 'in_progress'
                            ? 'var(--ui-text-primary, inherit)'
                            : 'var(--ui-text-secondary, #aaa)',
                        textDecoration: task.s === 'cancelled' ? 'line-through' : 'none'
                      },
                      children: [
                        jsx('span', {
                          style: { flex: '0 0 auto', color: task.done ? '#3ddc84' : color, lineHeight: '16px' },
                          children: mark(task)
                        }),
                        jsx('span', {
                          style: {
                            lineHeight: '16px',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden'
                          },
                          children: task.t
                        })
                      ]
                    },
                    `${task.id || i}`
                  )
                )
              : jsx('div', {
                  style: { color: 'var(--ui-text-tertiary, #888)', padding: '4px 0' },
                  children: tr(lang, 'plan.empty')
                })
          })
        ]
      }),

      // Recent actions
      jsxs('div', {
        style: { flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 3 },
        children: [
          jsx('div', { style: { fontWeight: 600, marginBottom: 1 }, children: tr(lang, 'history.title') }),
          history.length
            ? history.map((h, i) =>
                jsxs(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      gap: 6,
                      color: 'var(--ui-text-tertiary, #888)',
                      fontSize: 11,
                      lineHeight: '15px'
                    },
                    children: [
                      jsx('span', { style: { flex: '0 0 auto' }, children: hhmmss(h.at).slice(0, 5) }),
                      jsx('span', {
                        style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                        children: h.t
                      })
                    ]
                  },
                  `h${i}`
                )
              )
            : jsx('div', { style: { color: 'var(--ui-text-tertiary, #888)', fontSize: 11 }, children: tr(lang, 'history.empty') })
        ]
      }),

      jsx('div', {
        style: { flex: '0 0 auto', fontSize: 10, color: 'var(--ui-text-tertiary, #888)', textAlign: 'right' },
        children: gateway === 'open' ? name : `gateway: ${gateway}`
      })
    ]
  })
}

// Status-bar chip: shows busy/idle without stealing a pane slot.
function EmmaChip() {
  const data = useValue($rail)
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(x => x + 1), 2000)
    return () => clearInterval(timer)
  }, [])
  const state = data ? effectiveState(data, Date.now()) : 'idle'
  const ui = (data && data.ui) || DEFAULT_UI
  const lang = ui.language || detectLang()
  const color = COLORS[state] || COLORS.idle
  const busy = state === 'thinking' || state === 'working' || state === 'creating'
  const name = ui.name || DEFAULT_UI.name
  const action = (data && data.task) || ''
  const label = tr(lang, `state.${state}`)

  return jsx('div', {
    title: `${name} · ${label}${action ? ` · ${action}` : ''}`,
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      padding: '0 4px',
      color: 'var(--ui-text-secondary, #aaa)',
      fontSize: 11,
      cursor: 'default',
      userSelect: 'none'
    },
    children: [
      jsx('style', {
        children: '@keyframes railPulse{0%,100%{opacity:1}50%{opacity:.35}}'
      }),
      jsx(Dot, { color, pulse: busy }),
      jsx('span', { children: label })
    ]
  })
}

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms))])

export default {
  id: PLUGIN_ID,
  name: 'Hermes Status Rail',
  async register(ctx) {
    // Local cache helpers: ctx.storage is absent on older shells.
    const cacheName = value => {
      try {
        ctx.storage.set('display_name', value)
      } catch (e) {}
    }
    const cachedName = (() => {
      try {
        return ctx.storage.get('display_name', '')
      } catch (e) {
        return ''
      }
    })()

    // Pane tab shows the configured display name. The cached name paints right
    // on the first frame; /state (or /config, where it exists) then refreshes it.
    let paneTitle = ''
    const setTitle = raw => {
      const next = String(raw || '').trim()
      if (!next || next === paneTitle) return
      paneTitle = next
      cacheName(next)
      // Same-id re-register replaces in place — the supported title refresh.
      ctx.register({
        id: 'pane',
        area: 'panes',
        title: next,
        data: { placement: 'right', dock: { pane: 'workspace', pos: 'right' }, width: '280px' },
        render: () => jsx(EmmaRail, {})
      })
    }
    setTitle((typeof cachedName === 'string' && cachedName.trim()) || tr(detectLang(), 'pane.title'))

    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 90,
      render: () => jsx(EmmaChip, {})
    })

    // One data source: poll fallback + instant broadcast, shared by rail and chip.
    const apply = next => {
      if (!next || typeof next !== 'object') return
      $rail.set(next)
      if (next.ui && next.ui.name) setTitle(next.ui.name)
    }
    const pull = () => {
      Promise.resolve(ctx.rest('/state'))
        .then(apply)
        .catch(() => {})
    }
    pull()
    ctx.setInterval(pull, 2000)
    ctx.onEvent('plugin.hermes-status-rail.state', ev => apply(ev && (ev.payload || ev)))

    try {
      const cfg = await withTimeout(Promise.resolve(ctx.rest('/config')), 2000)
      if (cfg && cfg.ui) setTitle(cfg.ui.name)
    } catch (e) {}
  }
}
