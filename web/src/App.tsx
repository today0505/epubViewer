import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, type Book } from './api'

const MAX_BYTES = 50 * 1024 * 1024

const errorText: Record<string, string> = {
  invalid_password: '비밀번호가 맞지 않습니다.',
  too_large: '파일이 너무 큽니다. (최대 약 50MB)',
  unsupported_format: '지원하지 않는 파일입니다. epub, pdf, txt만 올릴 수 있어요.',
  empty_file: '비어 있는 파일입니다.',
}
const explain = (e: unknown) =>
  e instanceof ApiError ? (errorText[e.code] ?? `오류가 발생했습니다. (${e.code})`) : '네트워크 오류가 발생했습니다.'

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null)

  useEffect(() => {
    api
      .me()
      .then(() => setAuthed(true))
      .catch(() => setAuthed(false))
  }, [])

  if (authed === null) return null
  return authed ? <Library onLogout={() => setAuthed(false)} /> : <Login onDone={() => setAuthed(true)} />
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.login(password)
      onDone()
    } catch (err) {
      setError(explain(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <h1>SyncReader</h1>
      <form onSubmit={submit}>
        <input
          type="password"
          placeholder="비밀번호"
          value={password}
          autoFocus
          onChange={(e) => setPassword(e.target.value)}
        />
        <button disabled={busy || !password}>로그인</button>
        {error && <p className="error">{error}</p>}
      </form>
    </main>
  )
}

function Library({ onLogout }: { onLogout: () => void }) {
  const [books, setBooks] = useState<Book[]>([])
  const [message, setMessage] = useState('')
  const [uploading, setUploading] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    try {
      setBooks((await api.listBooks()).books)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onLogout()
    }
  }, [onLogout])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    const notes: string[] = []
    for (const file of Array.from(files)) {
      if (file.size > MAX_BYTES) {
        notes.push(`${file.name}: ${errorText.too_large}`)
        continue
      }
      try {
        const r = await api.uploadBook(file)
        if (r.duplicate) notes.push(`${file.name}: 이미 있는 책이에요.`)
      } catch (e) {
        notes.push(`${file.name}: ${explain(e)}`)
      }
    }
    setMessage(notes.join('\n'))
    setUploading(false)
    if (input.current) input.current.value = ''
    await refresh()
  }

  const open = async (book: Book) => {
    // 뷰어는 3단계에서 구현. 지금은 "열었음"만 기록해 레드닷이 사라지는 흐름을 확인한다.
    await api.markOpened(book.id).catch(() => undefined)
    setMessage(`"${book.title}" — 뷰어는 다음 단계에서 구현됩니다.`)
    await refresh()
  }

  const remove = async (book: Book) => {
    if (!confirm(`"${book.title}"을(를) 삭제할까요?`)) return
    await api.deleteBook(book.id)
    await refresh()
  }

  const unreadCount = books.filter((b) => b.unread).length

  return (
    <main className="library">
      <header>
        <h1>
          내 서재 {unreadCount > 0 && <span className="dot" title={`안 읽은 책 ${unreadCount}권`} />}
        </h1>
        <div className="actions">
          <button onClick={() => input.current?.click()} disabled={uploading}>
            {uploading ? '업로드 중…' : '책 추가'}
          </button>
          <button
            className="ghost"
            onClick={async () => {
              await api.logout()
              onLogout()
            }}
          >
            로그아웃
          </button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept=".epub,.pdf,.txt,application/epub+zip,application/pdf,text/plain"
          onChange={(e) => upload(e.target.files)}
        />
      </header>
      {message && <pre className="message">{message}</pre>}
      {books.length === 0 ? (
        <p className="empty">아직 책이 없어요. “책 추가”로 epub, pdf, txt 파일을 올려 보세요.</p>
      ) : (
        <ul className="grid">
          {books.map((b) => (
            <li key={b.id}>
              <button className="cover" onClick={() => open(b)}>
                <span className={`badge ${b.format}`}>{b.format.toUpperCase()}</span>
                <span className="cover-title">{b.title}</span>
                {b.unread && <span className="dot corner" aria-label="안 읽음" />}
              </button>
              <div className="meta">
                <span className="title">{b.title}</span>
                <button className="ghost small" onClick={() => remove(b)}>
                  삭제
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
