// The device's half of the family `items` (src/remote/afar/items.ts): the issues, the boards and the efforts. The renderer keeps
// what it reads and moves it by the events, so nothing is held here but which boards are in sight. A long answer comes by parts
// and is put together before the renderer gets it.
import { issueUrl } from '../../../../app/shared/tether-url.ts'
import type { OpName } from '../../../../src/remote/index.ts'
import type { IssueRow } from '../../../../src/remote/afar/items-shapes.ts'
import { pages, Refused, type AfarWire, type AskBody, type DeviceFamily } from './kinds.ts'

type Row = Record<string, unknown>

/** Why the house refused, by its code; the extension's own words stay in the house, since they may name its folders. */
const WHY: Readonly<Record<string, string>> = {
  'no-issue': 'essa issue não existe mais.', 'no-item': 'esse item não está mais na issue.', 'no-board': 'esse quadro não existe mais.', 'no-effort': 'essa frente não existe mais.',
  'no-decision': 'essa decisão não está mais na frente.', 'bad-state': 'o estado dela mudou e isso não cabe mais. Veja como está e repita, se ainda fizer sentido.', 'settled': 'isso já foi resolvido.',
  'already-answered': 'essa decisão já foi respondida.', 'not-answered': 'essa decisão ainda não tem resposta.', 'decision-changed': 'a pergunta mudou enquanto você respondia. Leia de novo e responda.',
  'bad-answer': 'essa resposta não serve para a pergunta.', 'empty-text': 'o texto está vazio.', 'long-text': 'o texto é longo demais.', 'too-large': 'é grande demais para vir de longe. Abra no computador.',
  'extension-off': 'essa parte está desligada no tether do computador.', 'busy': 'a casa está ocupada. Repita em instantes.', 'timeout': 'a casa demorou a responder. Confira se valeu antes de repetir.',
  'vision-changed-again': 'a visão mudou de novo enquanto você olhava. Leia como está agora.', 'other-file': 'esse anexo não é mais o mesmo arquivo.', 'no-attachment': 'esse anexo não está mais na issue.',
  'unknown-agent': 'esse agente não está rodando.', 'broken-file': 'o arquivo dela no computador não está legível. Conserte por lá.', 'no-channel': 'esse canal não existe mais.', 'too-many': 'passa do limite.',
  'bad-request': 'a casa não aceitou esse valor.', 'no-scope': 'este aparelho não tem permissão para isso. Quem dá é a tela Aparelhos, no computador.',
}

/** The parts of a document are read again from the first when it was written meanwhile, this many times. */
const TRIES = 4
const RENEW_MS = 2 * 60_000

export function itemsFamily(wire: AfarWire): DeviceFamily {
  const { emit } = wire
  const call = async (op: OpName, body?: AskBody): Promise<Row> => {
    try { return await wire.call(op, body) } catch (e) { throw e instanceof Refused && WHY[e.code] ? new Refused(e.code, WHY[e.code]) : e }
  }
  const tell = (ext: string, name: string, payload: unknown): void => { emit({ t: 'ext-event', ext, name, payload }) }

  /** Pages of a list until there are as many as asked. */
  async function upTo(op: OpName, key: string, args: AskBody): Promise<Row> {
    const want = typeof args.limit === 'number' ? args.limit : undefined
    let cursor = args.cursor
    let out: Row | undefined
    for (;;) {
      const page = await call(op, { ...args, ...(want !== undefined ? { limit: want - ((out?.[key] as Row[] | undefined)?.length ?? 0) } : {}), ...(cursor !== undefined ? { cursor } : {}) })
      const got = page[key] as Row[]
      out = out ? { ...out, [key]: [...out[key] as Row[], ...got], next: page.next } : page
      if (page.next === undefined) delete out.next
      if (want === undefined || (out[key] as Row[]).length >= want || page.next === undefined || got.length === 0) return out
      cursor = page.next
    }
  }

  /** A document, its parts put together. */
  async function issue(ref: unknown, item?: unknown): Promise<Row> {
    for (let i = 0; ; i++) {
      let doc: Row | undefined, stamp: unknown, moved = false
      await pages({ ...wire, call }, 'items.issue', { issue: ref, ...(item !== undefined ? { item } : {}) }, (p) => {
        const rows = p.rows as IssueRow[] | undefined
        if (p.doc) {
          const { lists, ...head } = p.doc as Row & { lists: string[] }
          doc = { ...head, ...Object.fromEntries(lists.map((l) => [l, []])) }
          stamp = p.stamp
        }
        moved = p.stamp !== stamp
        if (!doc || !rows || moved) return undefined
        for (const r of rows) (doc[r.list] as unknown[]).push(r.item)
        const last = rows[rows.length - 1]
        return last && `${last.list}/${last.item.id}`
      })
      if (!doc) throw new Refused('failed')
      if (!moved || i >= TRIES) return doc
    }
  }

  // ---- acts: the renderer changes what it shows by the event, and asks of the answer only whether it was done
  const ONLY_PC = 'isso só dá para fazer no computador.'
  const acted = async (op: OpName, body: AskBody): Promise<Row> => { const r = await call(op, body); return { acted: true, removed: [], ...r, items: r.items ?? [] } }
  const act = (op: OpName) => (a: AskBody): Promise<Row> => acted(op, a)
  /** The fields of `a` a line takes; any other asked for is of the person at the computer. */
  const only = (a: AskBody, ...keys: string[]): AskBody => { if (Object.keys(a).some((k) => a[k] !== undefined && !keys.includes(k))) throw new Refused('afar', ONLY_PC); return a }
  const cardAct = async (a: AskBody): Promise<Row> => {
    const { issue, item, text } = a
    const now = (r: Row): Row => { const s = (r.summary ?? r) as Row; return { stage: s.moment ?? s.stage, withYou: s.withYou } }
    switch (a.do) {
      case 'owner': throw new Refused('afar', ONLY_PC)
      case 'unanswer': return now(await call('issues.resolve', { issue, item, reopen: true }))
      case 'desk': return now(await call('items.issue.desk', { issue, desk: a.desk }))
      case 'suspend': return now(await call('items.issue.suspend', { issue, ...(typeof text === 'string' && text.trim() ? { reason: text } : {}) }))
      case 'resume': return now(await call('items.issue.resume', { issue }))
      default: return now(await call('boards.act', { issue, do: a.do, ...(item !== undefined ? { item } : {}), ...(typeof text === 'string' && text.trim() ? { text } : {}), ...(a.tags !== undefined ? { tags: a.tags } : {}) }))
    }
  }

  // ---- the boards in sight: the house tells of their cards while this says they are
  const watched = new Set<string>()
  let renew: ReturnType<typeof setInterval> | undefined
  const rest = (): void => { if (watched.size === 0) { clearInterval(renew); renew = undefined } }

  return {
    ext: {
      'issues/list': (a) => upTo('items.issues', 'issues', a),
      'issues/read': (a) => issue(a.issue, a.item),
      'issues/link': async (a) => ({ id: a.issue, ...(a.item !== undefined ? { item: a.item } : {}), url: issueUrl(String(a.issue), a.item as string | undefined) }),
      'issues/activity': async (a) => (await call('items.issue.activity', a)).entries,
      'issues/desk-owners': async () => (await call('items.desk-owners')).owners,
      'issues/set': async (a) => acted('issues.set', only(a, 'issue', 'title', 'vision', 'description', 'tags')),
      // Said with no words, a question is resolved without an answer: from afar it asks for one.
      'issues/resolve': act('issues.resolve'),
      'issues/approve': act('issues.approve'),
      'issues/return': act('issues.return'),
      'issues/close': async (a) => {
        const r = await acted('issues.close', a)
        // What stays open, by its count alone: that is what the screen says of it.
        const s = (r.summary ?? {}) as Row, left = (s.counts ?? {}) as Record<string, number>
        const of = (n: unknown): undefined[] => Array.from({ length: Math.max(0, Number(n) || 0) })
        return { ...r, open: { questions: of(s.questions), plan: of((left.planned ?? 0) + (left.doing ?? 0) + (left.blocked ?? 0)), deliverables: of(Number(s.deliverables ?? 0) - Number(s.approved ?? 0)) } }
      },
      'issues/reopen': act('issues.reopen'),
      'issues/channel': act('items.issue.channel'),
      'issues/desk': act('items.issue.desk'),
      'issues/item': async (a) => {
        const { issue, ids, add, hold, ...rest } = only(a, 'issue', 'ids', 'add', 'hold', 'text', 'done', 'remove') as { issue: unknown; ids?: unknown[]; add?: Row; hold?: Row }
        if ((add && add.section !== 'yours') || (ids && ids.length !== 1)) throw new Refused('afar', ONLY_PC)
        return acted('items.issue.mine', { issue, ...rest, ...(ids ? { item: ids[0] } : {}), ...(add ? { text: add.text } : {}), ...(hold ? { review: hold.review } : {}) })
      },
      'issues/ask': act('items.issue.ask'),
      'issues/block': act('items.issue.block'),
      'issues/discuss': act('items.issue.discuss'),
      'issues/seen': act('items.issue.seen'),
      'issues/vision-seen': act('items.issue.vision-seen'),
      'issues/vision-restore': act('items.issue.vision-restore'),
      'issues/suspend': act('items.issue.suspend'),
      'issues/hibernate': act('items.issue.hibernate'),
      'issues/resume': act('items.issue.resume'),
      'issues/create': async (a) => acted('items.issue.create', only(a, 'title', 'vision', 'owner', 'to', 'tags', 'channel', 'desk')),
      'boards/set': (a) => call('items.board.set', a),
      'boards/act': cardAct,
      'boards/choice': (a) => call('items.board.choice', a),
      'boards/list': async () => {
        const boards: Row[] = []
        let broken = 0
        await pages({ ...wire, call }, 'items.boards', {}, (p) => { const rows = p.boards as Row[]; boards.push(...rows); broken = p.broken as number; return rows.at(-1)?.id as string | undefined })
        return { boards, broken: Array.from({ length: broken }, () => ({})) }
      },
      'boards/read': async (a) => {
        const r = await call('items.board', a)
        if (!r.board) throw new Refused('no-board', WHY['no-board'])
        return r
      },
      'boards/issues': (a) => call('items.board.issues', a),
      'boards/more': (a) => call('items.board.more', a),
      'boards/peek': async (a) => ({ doc: await issue(a.issue) }),
      'boards/folders': () => call('items.board.folders'),
      'boards/handstate': (a) => call('items.board.handstate', a),
      'boards/watch': async (a) => {
        const id = String(a.id)
        watched.add(id)
        try { await call('items.board.watch', { id }) } catch (e) { watched.delete(id); rest(); throw e }
        renew ??= setInterval(() => { for (const b of watched) call('items.board.watch', { id: b }).catch(() => {}) }, RENEW_MS)
        rest()
        return {}
      },
      // The house lets go by itself of a board nobody says again: another device may be looking at it.
      'boards/unwatch': async (a) => { watched.delete(String(a.id)); rest(); return {} },
      'efforts/list': (a) => upTo('items.efforts', 'efforts', a),
      'efforts/read': async (a) => {
        const { effort } = await call('items.effort', a)
        if (!effort) throw new Refused('no-effort', WHY['no-effort'])
        return effort
      },
      'efforts/activity': async (a) => (await call('items.effort.activity', a)).entries,
      'efforts/answer': (a) => call('efforts.answer', a),
      'efforts/create': (a) => call('items.effort.create', a),
      'efforts/ask': (a) => call('items.effort.ask', a),
      'efforts/note': (a) => call('items.effort.note', a),
      'efforts/set': async (a) => call('items.effort.set', only(a, 'effort', 'title', 'status', 'now', 'next', 'link', 'desk', 'labels', 'request')),
      'efforts/close': (a) => call('items.effort.close', a),
      'efforts/reopen': (a) => call('items.effort.reopen', a),
      'efforts/write': (a) => call('items.effort.write', a),
      'efforts/tag': (a) => call('items.effort.tag', a),
      'efforts/check': async (a) => { const { op, ...rest } = a; if (op !== 'set') throw new Refused('afar', ONLY_PC); return call('items.effort.check', rest) },
      'efforts/unanswer': (a) => call('items.effort.unanswer', a),
      'efforts/edit_decision': (a) => call('items.effort.edit-decision', a),
      'efforts/labels': () => call('items.labels'),
      'efforts/code_many': (a) => call('items.efforts.code', a),
      'efforts/code': async (a) => {
        const { efforts } = await call('items.efforts.code', { efforts: [a.effort], ...(a.fresh === true ? { fresh: true } : {}) })
        return { effort: a.effort, code: (efforts as { code: unknown[] }[])[0]?.code ?? [] }
      },
    },
    events: {
      'items.issues.changed': (b) => { for (const e of b.issues as Row[]) tell('issues', 'issue', e) },
      'items.desk-owners.changed': (b) => { for (const e of b.owners as Row[]) tell('issues', 'desk-owners', e) },
      'items.boards.changed': (b) => { for (const e of b.boards as Row[]) tell('boards', 'board', e) },
      'items.cards.changed': (b) => { for (const e of b.cards as Row[]) if (watched.has(e.board as string)) tell('boards', 'board-issue', e) },
      'items.efforts.changed': (b) => { for (const e of b.efforts as Row[]) tell('efforts', 'effort', e) },
      'items.labels.changed': (b) => { tell('efforts', 'labels', { labels: b.labels }) },
    },
    // The renderer says its boards again when the connection is back.
    lost: () => { watched.clear(); rest() },
  }
}
