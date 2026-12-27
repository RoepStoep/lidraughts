import { h, thunk } from 'snabbdom'
import { VNode, VNodeData } from 'snabbdom/vnode'
import { Ctrl, Line } from './interfaces'
import * as spam from './spam'
import * as enhance from './enhance'
import { presetView } from './preset'
import { lineAction as modLineAction } from './moderation'
import { userLink } from './util'
import { flag } from './xhr'

const whisperRegex = /^\/w(?:hisper)?\s/
const MIN_LINES_FOR_AUTOSCROLL = 5
const AUTOSCROLL_THRESHOLD_PX = 100
const MOUSE_EVENTS = ['touchstart', 'mousedown'] as const

type LidraughtsVNodeData = VNodeData & { lidraughtsChat?: string }

export default function (ctrl: Ctrl): Array<VNode | undefined> {
  if (!ctrl.vm.enabled) return []

  const scrollCb = (vnode: VNode): void => {
    const el = vnode.elm as HTMLElement
    if (ctrl.data.lines.length <= MIN_LINES_FOR_AUTOSCROLL) return

    const autoScroll = el.scrollTop === 0 ||
      el.scrollTop > el.scrollHeight - el.clientHeight - AUTOSCROLL_THRESHOLD_PX
    if (autoScroll) {
      el.scrollTop = el.scrollHeight
      setTimeout(() => { el.scrollTop = el.scrollHeight }, 300)
    }
  }

  const mod = ctrl.moderation()
  const isMod = !!mod

  const vnodes: Array<VNode | undefined> = [
    h('ol.mchat__messages.chat-v-' + ctrl.data.domVersion, {
      attrs: {
        role: 'log',
        'aria-live': 'polite',
        'aria-atomic': 'false'
      },
      hook: {
        insert(vnode: VNode) {
          const $el = $(vnode.elm as HTMLElement)
            .on('click', 'a.jump', (e: Event) => {
              const target = e.currentTarget as HTMLElement
              window.lidraughts.pubsub.emit('jump', target.getAttribute('data-ply'))
            })
          if (mod) {
            $el.on('click', '.mod', (e: Event) => {
              const target = e.currentTarget as HTMLElement
              const username = (target.getAttribute('data-username') || '').split(' ')[0]
              if (username) mod.open(username)
            })
          } else {
            $el.on('click', '.flag', (e: Event) => {
              const target = e.currentTarget as HTMLElement
              if (target.parentNode) report(ctrl, target.parentNode as HTMLElement)
            })
          }
          scrollCb(vnode)
        },
        postpatch: (_, vnode) => scrollCb(vnode)
      }
    }, selectLines(ctrl).map(line => renderLine(ctrl, line, isMod))),
    renderInput(ctrl)
  ]
  const presets = presetView(ctrl.preset)
  if (presets) vnodes.push(presets)
  return vnodes
}

function renderInput(ctrl: Ctrl): VNode | undefined {
  if (!ctrl.vm.writeable) return undefined

  if ((ctrl.data.loginRequired && !ctrl.data.userId) || ctrl.data.restricted) {
    return h('input.mchat__say', {
      attrs: {
        placeholder: ctrl.trans('loginToChat'),
        disabled: true
      }
    })
  }

  const placeholder = ctrl.vm.timeout
    ? ctrl.trans('youHaveBeenTimedOut')
    : ctrl.opts.blind
      ? 'Chat'
      : ctrl.trans.noarg(ctrl.vm.placeholderKey)

  return h('input.mchat__say', {
    attrs: {
      placeholder,
      autocomplete: 'off',
      maxlength: 140,
      disabled: !!ctrl.vm.timeout
    },
    hook: {
      insert(vnode: VNode) {
        setupHooks(ctrl, vnode.elm as HTMLElement)
      }
    }
  })
}

let mouchListener: EventListener | undefined

const setupHooks = (ctrl: Ctrl, chatEl: HTMLElement): void => {
  chatEl.addEventListener('keypress', (e: KeyboardEvent) => {
    setTimeout(() => {
      const txt = chatEl.value
      const pub = ctrl.opts.public
      const isEnter = e.key === 'Enter' || e.which === 13 || e.which === 10

      if (isEnter) {
        if (txt === '') {
          const moveInput = document.querySelector('.keyboard-move input') as HTMLInputElement | null
          moveInput?.focus()
        } else {
          spam.report(txt)
          if (pub && spam.hasTeamUrl(txt)) {
            alert("Please don't advertise teams in the chat.")
          } else {
            ctrl.post(txt)
            chatEl.value = ''
            if (!pub) chatEl.classList.remove('whisper')
          }
        }
      } else {
        chatEl.removeAttribute('placeholder')
        if (!pub) chatEl.classList.toggle('whisper', whisperRegex.test(txt))
      }
    }, 0)
  })

  window.Mousetrap.bind('c', () => {
    chatEl.focus()
    return false
  })

  window.Mousetrap(chatEl).bind('esc', () => chatEl.blur())

  // Ensure clicks outside the chat remove focus.
  // See ornicar/chessground#109
  const listener: EventListener = (e: Event) => {
    const me = e as MouseEvent
    if (!me.shiftKey && me.buttons !== 2 && me.button !== 2) chatEl.blur()
  }

  if (mouchListener) {
    const prev = mouchListener
    MOUSE_EVENTS.forEach(event =>
      document.body.removeEventListener(event, prev, { capture: true })
    )
  }
  mouchListener = listener

  chatEl.onfocus = () =>
    MOUSE_EVENTS.forEach(event =>
      document.body.addEventListener(event, listener, { passive: true, capture: true })
    )

  chatEl.onblur = () =>
    MOUSE_EVENTS.forEach(event =>
      document.body.removeEventListener(event, listener, { capture: true })
    )
}

// NOTE: with the `!line.d` filter in selectLines, sameLines(prev, line) always
// returns false (line.d is falsy), so this check is effectively dead. Likely a
// pre-existing bug (intent was probably deduping consecutive messages from the
// same user). Left untouched to preserve behavior.
function sameLines(l1: Line, l2: Line): boolean {
  return !!(l1.d && l2.d && l1.u === l2.u)
}

function selectLines(ctrl: Ctrl): Array<Line> {
  let prev: Line | undefined
  const ls: Array<Line> = []
  for (const line of ctrl.data.lines) {
    if (
      !line.d &&
      (!prev || !sameLines(prev, line)) &&
      (!line.r || ctrl.opts.kobold) &&
      !spam.skip(line.t)
    ) {
      ls.push(line)
    }
    prev = line
  }
  return ls
}

function updateText(parseMoves: boolean) {
  return (oldVnode: VNode, vnode: VNode): void => {
    const oldChat = (oldVnode.data as LidraughtsVNodeData | undefined)?.lidraughtsChat
    const newChat = (vnode.data as LidraughtsVNodeData).lidraughtsChat
    if (newChat !== undefined && newChat !== oldChat) {
      (vnode.elm as HTMLElement).innerHTML = enhance.enhance(newChat, parseMoves)
    }
  }
}

function renderText(t: string, parseMoves: boolean): VNode {
  if (enhance.isMoreThanText(t)) {
    const hook = updateText(parseMoves)
    return h('t', {
      lidraughtsChat: t,
      hook: {
        create: hook,
        update: hook
      }
    } as LidraughtsVNodeData)
  }
  return h('t', t)
}

function report(ctrl: Ctrl, line: HTMLElement): void {
  const userA = line.querySelector('a.user-link') as HTMLLinkElement | null
  const textEl = line.querySelector('t') as HTMLElement | null
  if (!userA || !textEl) return

  const text = textEl.innerText
  if (!confirm(`Report "${text}" to moderators?`)) return

  // NOTE: split('/')[4] relies on the exact href format produced by userLink().
  // Fragile if that format ever changes.
  flag(ctrl.data.resourceId, userA.href.split('/')[4], text)
}

function renderLine(ctrl: Ctrl, line: Line, isMod: boolean): VNode {
  const textNode = renderText(line.t, ctrl.opts.parseMoves)

  if (line.u === 'lidraughts') return h('li.system', textNode)

  if (line.c) return h('li', [
    h('span.color', '[' + line.c + ']'),
    textNode
  ])

  const displayName = line.n || line.u
  const userNode = thunk('a', displayName, userLink, [displayName, line.title, line.u])

  if (isMod) {
    return h('li', [
      line.u ? modLineAction(line.u) : null,
      userNode,
      textNode
    ])
  }

  return h('li', [
    ctrl.data.userId && line.u && ctrl.data.userId !== line.u ? h('i.flag', {
      attrs: { 'data-icon': '!', title: 'Report' }
    }) : null,
    userNode,
    textNode
  ])
}
