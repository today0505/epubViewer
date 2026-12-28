import type { Hono, MiddlewareHandler } from 'hono'
import type { AppEnv } from './env'

const MAX_NAME = 40
const COLOR_RE = /^#[0-9a-fA-F]{6}$/
const DEFAULT_COLOR = '#1f8ce6'

type ShelfRow = { id: string; name: string; color: string; position: number }

function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = v.trim()
  return name.length >= 1 && name.length <= MAX_NAME ? name : null
}

const uniq = (ids: unknown): string[] | null =>
  Array.isArray(ids) && ids.every((x) => typeof x === 'string') ? [...new Set(ids as string[])] : null

export function registerShelves(app: Hono<AppEnv>, auth: MiddlewareHandler<AppEnv>) {
  const ownsShelf = async (db: D1Database, shelfId: string, userId: string) =>
    !!(await db.prepare('SELECT 1 AS x FROM shelves WHERE id = ? AND user_id = ?').bind(shelfId, userId).first())

  // 책장 목록 + 각 책장에 들어 있는 책 id(정렬된 순서)
  app.get('/api/shelves', auth, async (c) => {
    const userId = c.get('userId')
    const [shelves, links] = await Promise.all([
      c.env.DB.prepare('SELECT id, name, color, position FROM shelves WHERE user_id = ? ORDER BY position, created_at')
        .bind(userId)
        .all<ShelfRow>(),
      c.env.DB.prepare(
        'SELECT sb.shelf_id, sb.book_id FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id WHERE s.user_id = ? ORDER BY sb.position',
      )
        .bind(userId)
        .all<{ shelf_id: string; book_id: string }>(),
    ])
    const byShelf = new Map<string, string[]>()
    for (const l of links.results) {
      const list = byShelf.get(l.shelf_id) ?? []
      list.push(l.book_id)
      byShelf.set(l.shelf_id, list)
    }
    return c.json({
      shelves: shelves.results.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        bookIds: byShelf.get(s.id) ?? [],
      })),
    })
  })

  app.post('/api/shelves', auth, async (c) => {
    const body = await c.req.json<{ name?: unknown; color?: unknown }>().catch(() => ({}) as { name?: unknown; color?: unknown })
    const name = cleanName(body.name)
    if (!name) return c.json({ error: 'invalid_name' }, 400)
    const color = typeof body.color === 'string' && COLOR_RE.test(body.color) ? body.color : DEFAULT_COLOR
    const userId = c.get('userId')

    const last = await c.env.DB.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM shelves WHERE user_id = ?')
      .bind(userId)
      .first<{ p: number }>()
    const shelf = { id: crypto.randomUUID(), name, color, bookIds: [] as string[] }
    await c.env.DB.prepare(
      'INSERT INTO shelves (id, user_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(shelf.id, userId, name, color, (last?.p ?? -1) + 1, Date.now())
      .run()
    return c.json({ shelf }, 201)
  })

  app.patch('/api/shelves/:id', auth, async (c) => {
    const body = await c.req.json<{ name?: unknown; color?: unknown }>().catch(() => ({}) as { name?: unknown; color?: unknown })
    const sets: string[] = []
    const vals: unknown[] = []
    if (body.name !== undefined) {
      const name = cleanName(body.name)
      if (!name) return c.json({ error: 'invalid_name' }, 400)
      sets.push('name = ?')
      vals.push(name)
    }
    if (body.color !== undefined) {
      if (typeof body.color !== 'string' || !COLOR_RE.test(body.color)) return c.json({ error: 'invalid_color' }, 400)
      sets.push('color = ?')
      vals.push(body.color)
    }
    if (!sets.length) return c.json({ error: 'nothing_to_update' }, 400)
    const res = await c.env.DB.prepare(`UPDATE shelves SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`)
      .bind(...vals, c.req.param('id'), c.get('userId'))
      .run()
    if (!res.meta.changes) return c.json({ error: 'not_found' }, 404)
    return c.json({ ok: true })
  })

  app.delete('/api/shelves/:id', auth, async (c) => {
    const id = c.req.param('id')
    const userId = c.get('userId')
    if (!(await ownsShelf(c.env.DB, id, userId))) return c.json({ error: 'not_found' }, 404)
    // 책장만 지우고 책 자체는 남는다.
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM shelf_books WHERE shelf_id = ?').bind(id),
      c.env.DB.prepare('DELETE FROM shelves WHERE id = ? AND user_id = ?').bind(id, userId),
    ])
    return c.json({ ok: true })
  })

  // 책장 순서 바꾸기: 앞에서부터의 id 배열
  app.put('/api/shelves/order', auth, async (c) => {
    const body = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown })
    const ids = uniq(body.ids)
    if (!ids) return c.json({ error: 'invalid_ids' }, 400)
    const userId = c.get('userId')
    await c.env.DB.batch(
      ids.map((id, i) =>
        c.env.DB.prepare('UPDATE shelves SET position = ? WHERE id = ? AND user_id = ?').bind(i, id, userId),
      ),
    )
    return c.json({ ok: true })
  })

  // 책장 안의 책 목록과 순서를 통째로 교체 (드래그 정렬에서 사용)
  app.put('/api/shelves/:id/books', auth, async (c) => {
    const shelfId = c.req.param('id')
    const userId = c.get('userId')
    if (!(await ownsShelf(c.env.DB, shelfId, userId))) return c.json({ error: 'not_found' }, 404)
    const body = await c.req.json<{ bookIds?: unknown }>().catch(() => ({}) as { bookIds?: unknown })
    const bookIds = uniq(body.bookIds)
    if (!bookIds) return c.json({ error: 'invalid_ids' }, 400)

    if (bookIds.length) {
      const marks = bookIds.map(() => '?').join(',')
      const owned = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM books WHERE user_id = ? AND id IN (${marks})`)
        .bind(userId, ...bookIds)
        .first<{ n: number }>()
      if (owned?.n !== bookIds.length) return c.json({ error: 'invalid_ids' }, 400)
    }
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM shelf_books WHERE shelf_id = ?').bind(shelfId),
      ...bookIds.map((bookId, i) =>
        c.env.DB.prepare('INSERT INTO shelf_books (shelf_id, book_id, position) VALUES (?, ?, ?)').bind(shelfId, bookId, i),
      ),
    ])
    return c.json({ ok: true })
  })

  // 한 권을 책장 맨 뒤에 추가 (여러 기기에서 동시에 써도 서로 덮어쓰지 않도록 따로 둔다)
  app.post('/api/shelves/:id/books', auth, async (c) => {
    const shelfId = c.req.param('id')
    const userId = c.get('userId')
    const body = await c.req.json<{ bookId?: unknown }>().catch(() => ({}) as { bookId?: unknown })
    if (typeof body.bookId !== 'string') return c.json({ error: 'invalid_ids' }, 400)
    if (!(await ownsShelf(c.env.DB, shelfId, userId))) return c.json({ error: 'not_found' }, 404)
    const book = await c.env.DB.prepare('SELECT 1 AS x FROM books WHERE id = ? AND user_id = ?')
      .bind(body.bookId, userId)
      .first()
    if (!book) return c.json({ error: 'not_found' }, 404)

    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, position)
       VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM shelf_books WHERE shelf_id = ?))`,
    )
      .bind(shelfId, body.bookId, shelfId)
      .run()
    return c.json({ ok: true })
  })

  app.delete('/api/shelves/:id/books/:bookId', auth, async (c) => {
    const shelfId = c.req.param('id')
    if (!(await ownsShelf(c.env.DB, shelfId, c.get('userId')))) return c.json({ error: 'not_found' }, 404)
    await c.env.DB.prepare('DELETE FROM shelf_books WHERE shelf_id = ? AND book_id = ?')
      .bind(shelfId, c.req.param('bookId'))
      .run()
    return c.json({ ok: true })
  })
}
