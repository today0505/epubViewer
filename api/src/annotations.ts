import type { Hono, MiddlewareHandler } from 'hono'
import type { AppEnv } from './env'

type Row = {
  id: string
  kind: 'bookmark' | 'highlight'
  locator: string
  fraction: number
  label: string | null
  text: string | null
  note: string | null
  color: string | null
  created_at: number
  updated_at: number
  deleted: number
}

const toDto = (r: Row) => ({
  id: r.id,
  kind: r.kind,
  locator: r.locator,
  fraction: r.fraction,
  label: r.label,
  text: r.text,
  note: r.note,
  color: r.color,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deleted: r.deleted === 1,
})

const MAX_CHANGES = 200
const str = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null)

type Change = {
  id?: unknown
  kind?: unknown
  locator?: unknown
  fraction?: unknown
  label?: unknown
  text?: unknown
  note?: unknown
  color?: unknown
  createdAt?: unknown
  deleted?: unknown
}

export function registerAnnotations(app: Hono<AppEnv>, auth: MiddlewareHandler<AppEnv>) {
  /**
   * 한 권의 북마크/하이라이트 동기화.
   * 요청: 이 기기에서 바뀐 것(changes)과 마지막으로 받은 시각(since)
   * 응답: since 이후 서버에서 바뀐 모든 것(삭제 표시 포함)과 서버 시각
   * 같은 항목을 두 기기가 고치면 나중에 도착한 쪽이 이긴다.
   */
  app.post('/api/books/:id/annotations/sync', auth, async (c) => {
    const userId = c.get('userId')
    const bookId = c.req.param('id')
    const body = await c.req.json<{ since?: unknown; changes?: unknown }>().catch(() => ({}) as { since?: unknown; changes?: unknown })
    const since = typeof body.since === 'number' ? body.since : 0
    const changes = Array.isArray(body.changes) ? (body.changes as Change[]) : []
    if (changes.length > MAX_CHANGES) return c.json({ error: 'too_many_changes' }, 413)

    const book = await c.env.DB.prepare('SELECT 1 AS x FROM books WHERE id = ? AND user_id = ?').bind(bookId, userId).first()
    if (!book) return c.json({ error: 'not_found' }, 404)

    const now = Date.now()
    const stmts: D1PreparedStatement[] = []
    for (const ch of changes) {
      const id = str(ch.id, 64)
      const locator = str(ch.locator, 4000)
      const kind = ch.kind === 'bookmark' || ch.kind === 'highlight' ? ch.kind : null
      if (!id || !locator || !kind || typeof ch.fraction !== 'number' || !Number.isFinite(ch.fraction)) {
        return c.json({ error: 'invalid_change' }, 400)
      }
      const fraction = Math.min(1, Math.max(0, ch.fraction))
      const created = typeof ch.createdAt === 'number' ? ch.createdAt : now
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO annotations (id, user_id, book_id, kind, locator, fraction, label, text, note, color, created_at, updated_at, deleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             locator = excluded.locator, fraction = excluded.fraction, label = excluded.label, text = excluded.text,
             note = excluded.note, color = excluded.color, updated_at = excluded.updated_at, deleted = excluded.deleted
           WHERE annotations.user_id = excluded.user_id AND annotations.book_id = excluded.book_id`,
        ).bind(
          id, userId, bookId, kind, locator, fraction,
          str(ch.label, 200), str(ch.text, 1000), str(ch.note, 4000), str(ch.color, 16),
          created, now, ch.deleted === true ? 1 : 0,
        ),
      )
    }
    if (stmts.length) await c.env.DB.batch(stmts)

    const { results } = await c.env.DB.prepare(
      `SELECT id, kind, locator, fraction, label, text, note, color, created_at, updated_at, deleted
       FROM annotations WHERE user_id = ? AND book_id = ? AND updated_at > ? ORDER BY created_at`,
    )
      .bind(userId, bookId, since)
      .all<Row>()
    return c.json({ serverTime: now, items: results.map(toDto) })
  })

  // 설정
  app.get('/api/settings', auth, async (c) => {
    const row = await c.env.DB.prepare('SELECT data, updated_at FROM user_settings WHERE user_id = ?')
      .bind(c.get('userId'))
      .first<{ data: string; updated_at: number }>()
    if (!row) return c.json({ settings: null, updatedAt: 0 })
    let settings: unknown = null
    try {
      settings = JSON.parse(row.data)
    } catch {
      /* 깨진 값은 없는 것으로 본다 */
    }
    return c.json({ settings, updatedAt: row.updated_at })
  })

  app.put('/api/settings', auth, async (c) => {
    const body = await c.req.json<{ settings?: unknown }>().catch(() => ({}) as { settings?: unknown })
    if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) return c.json({ error: 'invalid_settings' }, 400)
    const data = JSON.stringify(body.settings)
    if (data.length > 4000) return c.json({ error: 'too_large' }, 413)
    const now = Date.now()
    await c.env.DB.prepare(
      `INSERT INTO user_settings (user_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    )
      .bind(c.get('userId'), data, now)
      .run()
    return c.json({ ok: true, updatedAt: now })
  })
}
