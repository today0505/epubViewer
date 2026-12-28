import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import type { AppEnv } from './env'
import { registerShelves } from './shelves'
import { registerProgress } from './progress'
import { registerAnnotations } from './annotations'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { sign, verify } from 'hono/jwt'

type AppContext = Context<AppEnv>

type Format = 'epub' | 'pdf' | 'txt'

const MAX_FILE_BYTES = 50 * 1024 * 1024 // 요구사항은 ~40MB, 여유를 둔다
const SESSION_DAYS = 90
const COOKIE_NAME = 'sr_session'
// 지금은 단일 사용자. 다수 확장 시 로그인 단계에서 사용자별 id를 발급하면 된다.
const OWNER_ID = 'owner'

const CONTENT_TYPES: Record<Format, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
}

const app = new Hono<AppEnv>()

// ---------- 유틸 ----------

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data)
  return toHex(await crypto.subtle.digest('SHA-256', view))
}

/** 길이/타이밍 차이로 비밀번호가 새지 않도록 해시끼리 비교한다. */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  const va = new Uint8Array(ha)
  const vb = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i]
  return diff === 0
}

function detectFormat(fileName: string, bytes: Uint8Array): Format | null {
  const ext = fileName.toLowerCase().split('.').pop()
  if (ext === 'pdf') {
    // "%PDF"
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
      ? 'pdf'
      : null
  }
  if (ext === 'epub') {
    // zip 시그니처 "PK\x03\x04"
    return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
      ? 'epub'
      : null
  }
  if (ext === 'txt') {
    // 앞부분에 NUL 바이트가 있으면 바이너리로 본다 (UTF-16 TXT는 이후 단계에서 지원)
    const head = bytes.subarray(0, 8192)
    const isUtf16Bom = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)
    if (isUtf16Bom) return 'txt'
    return head.includes(0) ? null : 'txt'
  }
  return null
}

function titleFromFileName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || '제목 없음'
}

function r2Key(hash: string) {
  return `files/${hash}`
}

// ---------- 인증 ----------

async function requireAuth(c: AppContext, next: Next) {
  const token = getCookie(c, COOKIE_NAME)
  if (!token) return c.json({ error: 'unauthorized' }, 401)
  try {
    const payload = await verify(token, c.env.JWT_SECRET, 'HS256')
    if (typeof payload.sub !== 'string') throw new Error('bad sub')
    c.set('userId', payload.sub)
  } catch {
    return c.json({ error: 'unauthorized' }, 401)
  }
  await next()
}

app.post('/api/login', async (c) => {
  const body = await c.req.json<{ password?: string }>().catch(() => ({}) as { password?: string })
  if (!body.password || !(await safeEqual(body.password, c.env.ADMIN_PASSWORD))) {
    return c.json({ error: 'invalid_password' }, 401)
  }
  await c.env.DB.prepare('INSERT OR IGNORE INTO users (id, created_at) VALUES (?, ?)')
    .bind(OWNER_ID, Date.now())
    .run()

  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 24 * 3600
  const token = await sign({ sub: OWNER_ID, exp }, c.env.JWT_SECRET, 'HS256')
  const secure = new URL(c.req.url).protocol === 'https:'
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 3600,
  })
  return c.json({ ok: true })
})

app.post('/api/logout', (c) => {
  deleteCookie(c, COOKIE_NAME, { path: '/' })
  return c.json({ ok: true })
})

app.get('/api/me', requireAuth, (c) => c.json({ userId: c.get('userId') }))

// ---------- 책 ----------

type BookRow = {
  id: string
  title: string
  format: Format
  size: number
  created_at: number
  first_opened_at: number | null
  // 목록 조회 때만 채워진다 (progress 테이블과 조인)
  fraction?: number | null
  progress_updated_at?: number | null
}

const toBookDto = (r: BookRow) => ({
  id: r.id,
  title: r.title,
  format: r.format,
  size: r.size,
  createdAt: r.created_at,
  // true면 레드닷 표시 대상 (업로드 후 한 번도 열지 않음)
  unread: r.first_opened_at === null,
  progress: r.fraction == null ? null : { fraction: r.fraction, updatedAt: r.progress_updated_at ?? 0 },
})

app.get('/api/books', requireAuth, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.title, b.format, b.size, b.created_at, b.first_opened_at,
            p.fraction AS fraction, p.updated_at AS progress_updated_at
     FROM books b LEFT JOIN progress p ON p.book_id = b.id AND p.user_id = b.user_id
     WHERE b.user_id = ? ORDER BY b.created_at DESC`,
  )
    .bind(c.get('userId'))
    .all<BookRow>()
  return c.json({ books: results.map(toBookDto) })
})

/**
 * 파일 업로드: 요청 본문이 곧 파일 바이트.
 * 파일명은 X-File-Name 헤더(encodeURIComponent)로 전달한다.
 * 같은 해시의 책이 이미 있으면 새로 저장하지 않고 기존 책을 돌려준다.
 */
app.post('/api/books', requireAuth, async (c) => {
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_FILE_BYTES) return c.json({ error: 'too_large' }, 413)

  const rawName = c.req.header('x-file-name')
  if (!rawName) return c.json({ error: 'missing_file_name' }, 400)
  let fileName: string
  try {
    fileName = decodeURIComponent(rawName)
  } catch {
    return c.json({ error: 'bad_file_name' }, 400)
  }

  const buf = await c.req.arrayBuffer()
  if (buf.byteLength === 0) return c.json({ error: 'empty_file' }, 400)
  if (buf.byteLength > MAX_FILE_BYTES) return c.json({ error: 'too_large' }, 413)

  const bytes = new Uint8Array(buf)
  const format = detectFormat(fileName, bytes)
  if (!format) return c.json({ error: 'unsupported_format' }, 415)

  const userId = c.get('userId')
  const hash = await sha256Hex(bytes)

  const existing = await c.env.DB.prepare(
    'SELECT id, title, format, size, created_at, first_opened_at FROM books WHERE user_id = ? AND file_hash = ?',
  )
    .bind(userId, hash)
    .first<BookRow>()
  if (existing) return c.json({ duplicate: true, book: toBookDto(existing) })

  // 같은 내용이 R2에 이미 있으면(다른 사용자 등) 다시 쓰지 않는다.
  if (!(await c.env.FILES.head(r2Key(hash)))) {
    await c.env.FILES.put(r2Key(hash), buf, { httpMetadata: { contentType: CONTENT_TYPES[format] } })
  }

  const row: BookRow = {
    id: crypto.randomUUID(),
    title: titleFromFileName(fileName),
    format,
    size: buf.byteLength,
    created_at: Date.now(),
    first_opened_at: null,
  }
  await c.env.DB.prepare(
    'INSERT INTO books (id, user_id, file_hash, title, format, size, created_at, first_opened_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
  )
    .bind(row.id, userId, hash, row.title, row.format, row.size, row.created_at)
    .run()

  return c.json({ duplicate: false, book: toBookDto(row) }, 201)
})

/** 파일 내려받기. PDF 뷰어가 필요한 부분만 가져올 수 있도록 Range 요청을 지원한다. */
app.get('/api/books/:id/file', requireAuth, async (c) => {
  const book = await c.env.DB.prepare(
    'SELECT file_hash, format, size FROM books WHERE id = ? AND user_id = ?',
  )
    .bind(c.req.param('id'), c.get('userId'))
    .first<{ file_hash: string; format: Format; size: number }>()
  if (!book) return c.json({ error: 'not_found' }, 404)

  const rangeHeader = c.req.header('range')
  const obj = await c.env.FILES.get(r2Key(book.file_hash), rangeHeader ? { range: c.req.raw.headers } : undefined)
  if (!obj) return c.json({ error: 'file_missing' }, 404)

  const headers = new Headers({
    'content-type': CONTENT_TYPES[book.format],
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=0, must-revalidate',
    etag: obj.httpEtag,
  })

  if (rangeHeader && 'body' in obj && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number }
    const offset = r.offset ?? Math.max(0, book.size - (r.suffix ?? 0))
    const length = r.length ?? book.size - offset
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${book.size}`)
    headers.set('content-length', String(length))
    return new Response(obj.body, { status: 206, headers })
  }
  headers.set('content-length', String(book.size))
  return new Response(obj.body, { status: 200, headers })
})

/** 처음 열 때 호출. 이미 열었던 책이면 시각을 바꾸지 않는다. (레드닷 제거) */
app.post('/api/books/:id/opened', requireAuth, async (c) => {
  const res = await c.env.DB.prepare(
    'UPDATE books SET first_opened_at = COALESCE(first_opened_at, ?) WHERE id = ? AND user_id = ?',
  )
    .bind(Date.now(), c.req.param('id'), c.get('userId'))
    .run()
  if (!res.meta.changes) return c.json({ error: 'not_found' }, 404)
  return c.json({ ok: true })
})

app.delete('/api/books/:id', requireAuth, async (c) => {
  const userId = c.get('userId')
  const book = await c.env.DB.prepare('SELECT file_hash FROM books WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), userId)
    .first<{ file_hash: string }>()
  if (!book) return c.json({ error: 'not_found' }, 404)

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM shelf_books WHERE book_id = ?').bind(c.req.param('id')),
    c.env.DB.prepare('DELETE FROM progress WHERE book_id = ?').bind(c.req.param('id')),
    c.env.DB.prepare('DELETE FROM annotations WHERE book_id = ?').bind(c.req.param('id')),
    c.env.DB.prepare('DELETE FROM books WHERE id = ? AND user_id = ?').bind(c.req.param('id'), userId),
  ])

  // 다른 책이 같은 파일을 쓰고 있지 않을 때만 R2 객체를 지운다.
  const still = await c.env.DB.prepare('SELECT 1 AS x FROM books WHERE file_hash = ? LIMIT 1')
    .bind(book.file_hash)
    .first()
  if (!still) await c.env.FILES.delete(r2Key(book.file_hash))
  return c.json({ ok: true })
})

registerShelves(app, requireAuth)
registerProgress(app, requireAuth)
registerAnnotations(app, requireAuth)

app.notFound((c) => c.json({ error: 'not_found' }, 404))

export default app
