// The EFFORT.md reader and writer over the shared front matter codec (app/shared/records/frontmatter.ts). Anything the codec reads
// as a flat key but the effort does not know is kept in `extra` and written back.
import { parseFrontmatter, stringifyFrontmatter, type Meta, type Parsed } from '../../app/shared/records/frontmatter.ts'
import { decodeCode, encodeCode } from './code-rules.ts'
import { isStatus, STATUSES, STATUS_LABEL, type Effort, type Scalar, type Status } from './rules.ts'

export { parseFrontmatter, stringifyFrontmatter }
export type { Meta, Parsed }

// ---------------------------------------------------------------------------------------------------------------------
// the effort

const KNOWN = ['id', 'title', 'status', 'owner', 'owner_name', 'desk', 'labels', 'now', 'next', 'link', 'channel', 'code', 'request', 'request_from', 'created', 'created_by', 'created_by_name', 'updated', 'updated_by', 'updated_by_name', 'closed_at'] as const
const KNOWN_SET = new Set<string>(KNOWN)

const asText = (v: Scalar | undefined): string => (v === undefined ? '' : Array.isArray(v) ? v.join(', ') : v)
const asList = (v: Scalar | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v.filter((x) => x !== '') : v.split(',').map((x) => x.trim()).filter((x) => x !== '')

function statusOf(v: string): Status {
  const s = v.trim().toLowerCase()
  if (isStatus(s)) return s
  const byLabel = STATUSES.find((k) => STATUS_LABEL[k].toLowerCase() === s)
  return byLabel ?? 'queued'
}

export interface ReadDefaults {
  /** The folder's id: used when the file has none. */
  id: string
  /** Used for a date the file does not carry. */
  now: string
}

/** The effort and the body from an EFFORT.md; lenient with what people wrote by hand (the status falls back to `queued`). */
export function readEffort(text: string, d: ReadDefaults): { effort: Effort; body: string } {
  const { meta, body } = parseFrontmatter(text)
  const t = (k: string): string => asText(meta[k]).trim()
  const created = t('created') || d.now
  const effort: Effort = {
    id: t('id') || d.id,
    title: t('title'),
    status: statusOf(t('status')),
    owner: t('owner'),
    ownerName: t('owner_name'),
    labels: asList(meta.labels),
    created,
    createdBy: t('created_by'),
    createdByName: t('created_by_name'),
    updated: t('updated') || created,
    updatedBy: t('updated_by'),
    updatedByName: t('updated_by_name'),
  }
  const opt = (k: string, field: 'desk' | 'now' | 'next' | 'link' | 'channel'): void => { const v = t(k); if (v) effort[field] = v }
  opt('desk', 'desk'); opt('now', 'now'); opt('next', 'next'); opt('link', 'link'); opt('channel', 'channel')
  const request = asText(meta.request)
  if (request.trim() !== '') effort.request = request
  const from = t('request_from')
  if (from) effort.requestFrom = from
  // Only a done effort has it: a status changed by hand out of `done` drops it.
  const closedAt = t('closed_at')
  if (closedAt && effort.status === 'done') effort.closedAt = closedAt
  const code = decodeCode(meta.code)
  if (code.length > 0) effort.code = code
  const extra: Record<string, Scalar> = {}
  for (const [k, v] of Object.entries(meta)) if (!KNOWN_SET.has(k)) extra[k] = v
  if (Object.keys(extra).length > 0) effort.extra = extra
  return { effort, body }
}

/** The EFFORT.md text; keys in the fixed order, the empty ones omitted, unknown keys last. */
export function writeEffort(e: Effort, body: string): string {
  const meta: Meta = {
    id: e.id, title: e.title, status: e.status, owner: e.owner, owner_name: e.ownerName,
    desk: e.desk ?? '', labels: e.labels, now: e.now ?? '', next: e.next ?? '', link: e.link ?? '', channel: e.channel ?? '',
    code: encodeCode(e.code ?? []),
    request: e.request ?? '', request_from: e.requestFrom ?? '',
    created: e.created, created_by: e.createdBy, created_by_name: e.createdByName,
    updated: e.updated, updated_by: e.updatedBy, updated_by_name: e.updatedByName,
    closed_at: e.closedAt ?? '',
  }
  for (const [k, v] of Object.entries(e.extra ?? {})) if (!KNOWN_SET.has(k)) meta[k] = v
  return stringifyFrontmatter(meta, body, ['id', 'title', 'status'])
}
