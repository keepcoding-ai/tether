// The card of a user over the conversation: who it is (type, whole id, owner) and what it wrote about itself. The person's own has
// "Editar" (on the machine only), which turns the same box into a form. What a card says is data of somebody else: it is only ever put in as text, and
// its image is drawn at a fixed size, from https or embedded, giving way to who the user is (a soul's letter, a person) when it does not load.
// One box at a time, in the core dialog's frame (dialog.ask); the keyboard goes back to where it was.
import { glyph } from './glyphs.ts'
import { CARD_TEXT } from './texts.ts'
import { avatarLook, AVATAR_IMAGE_MAX, cardOf, freeFields, isEmbedded, refusalPlace, USER_TYPE_TEXT, valueText, type Card, type FieldDraft, type UserRef } from './user-rules.ts'

/** The core's requests on cards (`user-card`, `user-card-set`); a refusal rejects with the daemon's `code`. */
export interface UserCards {
  /** The card of the user with this id; the person's own without one. */
  card(user?: string): Promise<{ user: UserRef; card: Card }>
  /** Replaces the person's card whole. Absent (from afar): every card is only read. */
  save?(card: Card): Promise<{ user: UserRef; card: Card }>
  /** Holds the shown web surfaces still under the box, until disposed. Absent: there is none. */
  freeze?(): { dispose(): void }
  /** Where the image of an avatar is taken from; undefined: it is not drawn, the letter stands. Absent: the avatar itself. */
  picture?(avatar: string): string | undefined
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, text: string, run: () => void): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  b.addEventListener('click', run)
  return b
}
const wordsOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e))

/** The avatar, in a circle. With none written, who the user is: the letter of the name in its hue, or a person. */
function avatarEl(avatar: unknown, who: UserRef, hue: number, picture: (avatar: string) => string | undefined = a => a): HTMLElement {
  const box = el('span', 'uc-avatar')
  box.setAttribute('aria-hidden', 'true')
  const face = (): void => {
    if (who.type === 'human') { box.replaceChildren(glyph('user')); return }
    box.textContent = [...who.name][0]?.toUpperCase() ?? '?'
    box.classList.add('letter')
    box.style.setProperty('--oh', String(hue))
  }
  const look = avatarLook(avatar)
  const image = look && 'image' in look ? picture(look.image) : undefined
  if (!look || ('image' in look && image === undefined)) face()
  else if ('text' in look) {
    box.textContent = look.text
    box.classList.add([...look.text].length > 3 ? 'long' : 'text')
  } else if (image !== undefined) {
    const img = el('img')
    img.alt = ''
    img.draggable = false
    img.referrerPolicy = 'no-referrer'
    img.addEventListener('error', face)
    img.src = image
    box.append(img)
  }
  return box
}

/** The longest sides tried, from the best down, until the image fits. */
const SIDES = [256, 192, 128, 96, 64]

/** The chosen image, small enough for a card. Always drawn again: what the file carries besides the picture (where it was taken) stays out. */
async function reduced(file: Blob): Promise<string | undefined> {
  const picture = await createImageBitmap(file)
  try {
    for (const side of SIDES) {
      const by = Math.min(1, side / Math.max(picture.width, picture.height))
      const canvas = el('canvas')
      canvas.width = Math.max(1, Math.round(picture.width * by))
      canvas.height = Math.max(1, Math.round(picture.height * by))
      canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/webp', 0.85)
      if (url.length <= AVATAR_IMAGE_MAX) return url
    }
    return undefined
  } finally { picture.close() }
}

let current: (() => void) | undefined
let serial = 0

/** Takes away the box that is open (the extension is leaving). */
export function closeUserCard(): void { current?.() }

export interface CardOpening {
  /** The person's own, the only one she edits. */
  mine: boolean
  /** The hue of the identity, for the letter of who has no avatar. */
  hue: number
  /** The keyboard has nowhere to go back to: what opened the card is no longer on the page. */
  lost?(): void
}

/** Opens the card of `who`, which is what is shown until the card comes, and all there is of one who is gone. */
export function openUserCard(cards: UserCards, who: UserRef, { mine, hue, lost }: CardOpening): void {
  if (current) return
  const at = document.activeElement
  const opener = at instanceof HTMLElement && at !== document.body ? at : undefined
  const id = `uc-${++serial}`
  const dlg = el('dialog', 'ask uc-dialog')
  dlg.dataset.dialog = 'channels.user-card'
  dlg.setAttribute('aria-labelledby', `${id}-name`)
  // A press on an empty place leaves the keyboard in the box.
  dlg.tabIndex = -1
  let user = who
  let card: Card | undefined
  let closed = false
  /** The form is there: what Esc does with it. */
  let form: { dirty(): boolean; busy(): boolean } | undefined

  const close = (): void => {
    if (closed) return
    closed = true
    current = undefined
    frozen?.dispose()
    if (dlg.open) dlg.close()
    dlg.remove()
    if (opener?.isConnected) opener.focus({ preventScroll: true }); else lost?.()
  }

  const header = (avatar: HTMLElement): HTMLElement => {
    const head = el('header')
    const names = el('div', 'uc-names')
    const name = el('h2', '', mine ? 'Você' : user.name)
    name.id = `${id}-name`
    names.append(name, el('p', 'uc-id', user.id === '' ? USER_TYPE_TEXT[user.type] : `${USER_TYPE_TEXT[user.type]} · ${user.id}`))
    head.append(avatar, names)
    return head
  }

  const pairs = (list: ReadonlyArray<readonly [string, string]>): HTMLElement => {
    const dl = el('dl', 'uc-pairs')
    for (const [k, v] of list) dl.append(el('dt', '', k), el('dd', '', v))
    return dl
  }

  /** The card as it reads. `note`: why there is none to read. */
  const view = (note?: string): void => {
    form = undefined
    const body = el('div', 'desc uc-body')
    if (user.owner !== undefined) body.append(pairs([[CARD_TEXT.owner, user.owner]]))
    if (card) {
      if (card.bio) body.append(el('p', 'uc-bio', card.bio))
      const fields = freeFields(card)
      if (fields.length > 0) body.append(el('h3', '', CARD_TEXT.fields), pairs(fields.map(([k, v]) => [k, valueText(v)] as const)))
    }
    const words = note ?? (card && Object.keys(card).length === 0 ? CARD_TEXT.none : undefined)
    if (words !== undefined) {
      const p = el('p', 'message uc-note', words)
      p.setAttribute('role', 'status')
      body.append(p)
    }
    const foot = el('footer')
    foot.append(el('span', 'spacer'))
    if (mine && card && cards.save) foot.append(button('uc-edit', CARD_TEXT.edit, edit))
    const leave = button('cancel uc-close', CARD_TEXT.close, close)
    foot.append(leave)
    dlg.replaceChildren(header(avatarEl(card?.avatar, user, hue, cards.picture)), body, foot)
    ;(foot.querySelector<HTMLElement>('.uc-edit') ?? leave).focus()
  }

  const edit = (): void => {
    const was: Card = card ?? {}
    let avatar = was.avatar ?? ''
    let busy = false
    const f = el('form', 'uc-form')
    f.method = 'dialog'
    f.noValidate = true
    const errorEl = (key: string): HTMLElement => {
      const p = el('p', 'uc-error')
      p.id = `${id}-${key}`
      p.setAttribute('role', 'alert')
      p.hidden = true
      return p
    }

    // ---- the avatar
    let shown = avatarEl(avatar, user, hue)
    const avatarError = errorEl('avatar')
    const address = el('input', 'uc-in')
    address.type = 'text'
    address.name = 'avatar'
    address.spellcheck = false
    address.setAttribute('aria-describedby', avatarError.id)
    const file = el('input')
    file.type = 'file'
    file.accept = 'image/*'
    file.hidden = true
    const paintAvatar = (): void => {
      const next = avatarEl(avatar, user, hue)
      shown.replaceWith(next)
      shown = next
      address.placeholder = isEmbedded(avatar) ? CARD_TEXT.imageChosen : CARD_TEXT.avatarHint
      drop.hidden = avatar === ''
    }
    const pick = button('uc-pick', CARD_TEXT.pick, () => file.click())
    const drop = button('uc-drop', CARD_TEXT.dropAvatar, () => { avatar = ''; address.value = ''; paintAvatar(); address.focus() })
    if (!isEmbedded(avatar)) address.value = avatar
    address.addEventListener('input', () => { avatar = address.value.trim(); avatarError.hidden = true })
    // Drawn when she is done with the field: an address half written is not asked of anybody.
    address.addEventListener('change', paintAvatar)
    file.addEventListener('change', () => {
      const chosen = file.files?.[0]
      file.value = ''
      if (!chosen) return
      void reduced(chosen).catch(() => undefined).then(url => {
        if (closed || !f.isConnected || busy) return
        if (url === undefined) { say(avatarError, CARD_TEXT.badImage); return }
        avatar = url
        address.value = ''
        avatarError.hidden = true
        paintAvatar()
      })
    })
    const avatarRow = el('div', 'uc-line')
    avatarRow.append(address, pick, drop, file)

    // ---- the bio
    const bio = el('textarea', 'uc-in')
    bio.name = 'bio'
    bio.rows = 4
    bio.value = was.bio ?? ''
    const bioShown = bio.value
    const bioError = errorEl('bio')
    bio.setAttribute('aria-describedby', bioError.id)
    bio.addEventListener('input', () => { bioError.hidden = true })

    // ---- the free fields
    interface Pair { root: HTMLElement; name: HTMLInputElement; value: HTMLInputElement; error: HTMLElement; raw?: unknown; shown?: string }
    const list: Pair[] = []
    const rows = el('div', 'uc-fields')
    const addPair = (name = '', raw?: unknown): Pair => {
      const root = el('div', 'uc-field')
      const input = (cls: string, label: string, value: string): HTMLInputElement => {
        const i = el('input', `uc-in ${cls}`)
        i.type = 'text'
        i.value = value
        i.placeholder = label
        i.setAttribute('aria-label', label)
        i.addEventListener('input', () => { p.error.hidden = true })
        return i
      }
      const line = el('div', 'uc-line')
      const p: Pair = { root, name: input('uc-k', CARD_TEXT.fieldName, name), value: input('uc-v', CARD_TEXT.fieldValue, raw === undefined ? '' : valueText(raw)), error: errorEl(`field-${++serial}`) }
      for (const i of [p.name, p.value]) i.setAttribute('aria-describedby', p.error.id)
      if (raw !== undefined) {
        p.raw = raw
        p.shown = p.value.value
        // An object or a list has no field to be written in: it stays as it is, or goes.
        if (typeof raw === 'object') { p.value.readOnly = true; p.value.title = CARD_TEXT.notText }
      }
      const out = button('uc-out', '', () => {
        const i = list.indexOf(p)
        list.splice(i, 1)
        root.remove()
        ;(list[i]?.name ?? add).focus()
      })
      out.title = CARD_TEXT.dropField
      out.setAttribute('aria-label', CARD_TEXT.dropField)
      out.append(glyph('x'))
      line.append(p.name, p.value, out)
      root.append(line, p.error)
      list.push(p)
      rows.append(root)
      return p
    }
    const add = button('uc-add', CARD_TEXT.addField, () => { addPair().name.focus() })
    for (const [k, v] of freeFields(was)) addPair(k, v)

    // ---- saving
    const failure = errorEl('save')
    const cancel = button('cancel', CARD_TEXT.cancel, () => { if (!busy) view() })
    const save = el('button', 'uc-save', CARD_TEXT.save)
    save.type = 'submit'
    const say = (where: HTMLElement, text: string): void => { where.textContent = text; where.hidden = false }
    const draft = (): FieldDraft[] => list.map(p => ({ name: p.name.value, value: p.value.value, ...(p.raw !== undefined ? { raw: p.raw, shown: p.shown! } : {}) }))
    const whole = (): ReturnType<typeof cardOf> => cardOf({ avatar, bio: bio.value, ...(was.bio !== undefined ? { bioRaw: was.bio, bioShown } : {}), fields: draft() })
    const lock = (on: boolean): void => {
      busy = on
      // The button with the keyboard is about to be disabled: the keyboard stays in the box.
      if (on) dlg.focus()
      dlg.setAttribute('aria-busy', String(on))
      for (const c of f.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>('input, button, textarea')) c.disabled = on
      save.textContent = on ? CARD_TEXT.saving : CARD_TEXT.save
    }
    f.addEventListener('submit', ev => {
      ev.preventDefault()
      if (busy) return
      for (const e of [avatarError, bioError, failure, ...list.map(p => p.error)]) e.hidden = true
      const w = whole()
      if ('wrong' in w) { const p = list[w.wrong]!; say(p.error, w.why); p.name.focus(); return }
      lock(true)
      cards.save!(w.card).then(r => {
        if (closed) return
        user = r.user
        card = r.card
        dlg.removeAttribute('aria-busy')
        view()
      }, (e: unknown) => {
        if (closed) return
        lock(false)
        const text = wordsOf(e)
        const place = refusalPlace(text, list.map(p => p.name.value))
        const [where, field] = place === 'avatar' ? [avatarError, address] as const : place === 'bio' ? [bioError, bio] as const
          : place !== undefined ? [list[place]!.error, list[place]!.name] as const : [failure, save] as const
        say(where, text)
        field.focus()
      })
    })

    const labeled = (text: string, control: HTMLInputElement | HTMLTextAreaElement, ...rest: HTMLElement[]): HTMLElement => {
      control.id = `${id}-in-${control.name}`
      const label = el('label', 'uc-label', text)
      label.htmlFor = control.id
      const g = el('div', 'uc-group')
      g.append(label, ...rest)
      return g
    }
    const body = el('div', 'desc uc-body')
    const fields = el('div', 'uc-group')
    fields.append(el('span', 'uc-label', CARD_TEXT.fields), rows, add)
    body.append(labeled(CARD_TEXT.avatar, address, avatarRow, avatarError), labeled(CARD_TEXT.bio, bio, bio, bioError), fields)
    const foot = el('footer')
    foot.append(failure, el('span', 'spacer'), cancel, save)
    f.append(header(shown), body, foot)
    paintAvatar()
    dlg.replaceChildren(f)
    const start = JSON.stringify([avatar, bio.value, draft()])
    form = { dirty: () => JSON.stringify([avatar, bio.value, draft()]) !== start, busy: () => busy }
    address.focus()
  }

  // Esc leaves the form and then the box; with something written it does nothing, so only "Cancelar" throws it away.
  dlg.addEventListener('cancel', ev => {
    ev.preventDefault()
    if (!form) close()
    else if (!form.busy() && !form.dirty()) view()
  })
  // The browser may close a dialog on a second Esc without asking.
  dlg.addEventListener('close', close)
  // The workbench's shortcuts never see what is typed here (Esc still leaves: it is the dialog's own cancel).
  dlg.addEventListener('keydown', ev => ev.stopPropagation())
  dlg.addEventListener('mousedown', ev => { if (ev.target === dlg && !form && outside(dlg, ev)) { ev.preventDefault(); close() } })

  current = close
  const frozen = cards.freeze?.()
  view(CARD_TEXT.reading)
  document.body.append(dlg)
  dlg.showModal()
  cards.card(mine ? undefined : who.id).then(r => {
    if (closed) return
    user = r.user
    card = r.card
    view()
  }, (e: unknown) => {
    if (closed) return
    // The daemon knows nobody by this id: who spoke is gone, and the line still says who it was.
    view((e as { code?: string }).code === 'bad-request' ? CARD_TEXT.gone : CARD_TEXT.failed(wordsOf(e)))
  })
}

/** The press fell on the backdrop, not on the box's own edge. */
function outside(dlg: HTMLElement, ev: MouseEvent): boolean {
  const r = dlg.getBoundingClientRect()
  return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom
}
