import type { Hono, MiddlewareHandler } from 'hono'
import type { AppEnv } from './env'

type ProgressRow = {
  locator: string
  fraction: number
  label: string | null
  device_id: string
  updated_at: number
}

const toDto = (r: ProgressRow) => ({
  locator: r.locator,
  fraction: r.fraction,
  label: r.label,
  deviceId: r.device_id,
  updatedAt: r.updated_at,
})

export function registerProgress(app: Hono<AppEnv>, auth: MiddlewareHandler<AppEnv>) {
  app.get('/api/books/:id/progress', auth, async (c) => {
    const row = await c.env.DB.prepare(
      'SELECT locator, fraction, label, device_id, updated_at FROM progress WHERE user_id = ? AND book_id = ?',
    )
      .bind(c.get('userId'), c.req.param('id'))
      .first<ProgressRow>()
    return c.json({ progress: row ? toDto(row) : null })
  })

  /**
   * 읽은 위치 저장.
   * baseUpdatedAt = 이 기기가 마지막으로 서버와 맞춘 시각. 다른 기기가 그 뒤에 이미 저장했다면 409로 알리고,
   * 사용자가 고른 뒤 force=true로 다시 보내면 덮어쓴다. 같은 기기의 연속 저장은 항상 받아들인다.
   */
  app.put('/api/books/:id/progress', auth, async (c) => {
    const userId = c.get('userId')
    const bookId = c.req.param('id')
    const b = await c.req
      .json<{
        locator?: unknown
        fraction?: unknown
        label?: unknown
        deviceId?: unknown
        baseUpdatedAt?: unknown
        force?: unknown
      }>()
      .catch(() => ({}) as Record<string, unknown>)

    if (typeof b.locator !== 'string' || b.locator.length === 0 || b.locator.length > 2000)
      return c.json({ error: 'invalid_locator' }, 400)
    if (typeof b.fraction !== 'number' || !Number.isFinite(b.fraction) || b.fraction < 0 || b.fraction > 1)
      return c.json({ error: 'invalid_fraction' }, 400)
    if (typeof b.deviceId !== 'string' || b.deviceId.length === 0 || b.deviceId.length > 64)
      return c.json({ error: 'invalid_device' }, 400)
    const label = typeof b.label === 'string' ? b.label.slice(0, 200) : null
    const base = typeof b.baseUpdatedAt === 'number' ? b.baseUpdatedAt : 0

    const book = await c.env.DB.prepare('SELECT 1 AS x FROM books WHERE id = ? AND user_id = ?').bind(bookId, userId).first()
    if (!book) return c.json({ error: 'not_found' }, 404)

    const current = await c.env.DB.prepare(
      'SELECT locator, fraction, label, device_id, updated_at FROM progress WHERE user_id = ? AND book_id = ?',
    )
      .bind(userId, bookId)
      .first<ProgressRow>()

    if (current && current.device_id !== b.deviceId && current.updated_at > base && b.force !== true) {
      return c.json({ error: 'conflict', progress: toDto(current) }, 409)
    }

    // 시계가 거꾸로 가도 같은 책의 저장 시각은 항상 증가한다.
    const now = Math.max(Date.now(), (current?.updated_at ?? 0) + 1)
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO progress (user_id, book_id, locator, fraction, label, device_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, book_id) DO UPDATE SET
           locator = excluded.locator, fraction = excluded.fraction, label = excluded.label,
           device_id = excluded.device_id, updated_at = excluded.updated_at`,
      ).bind(userId, bookId, b.locator, b.fraction, label, b.deviceId, now),
      // 읽은 기록이 있으면 "열었음"이기도 하다. (오프라인으로 읽다가 나중에 동기화된 경우에도 레드닷이 사라진다)
      c.env.DB.prepare('UPDATE books SET first_opened_at = COALESCE(first_opened_at, ?) WHERE id = ? AND user_id = ?').bind(
        now,
        bookId,
        userId,
      ),
    ])
    return c.json({ ok: true, updatedAt: now })
  })
}
