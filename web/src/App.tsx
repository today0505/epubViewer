import { useEffect, useState } from 'react'
import { api, isOffline } from './api'
import { Library } from './Library'
import { explain } from './text'

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null)

  useEffect(() => {
    api
      .me()
      .then(() => {
        localStorage.setItem('sr_authed', '1')
        setAuthed(true)
      })
      .catch((e) => {
        // 서버에 닿지 못했을 뿐(오프라인)이고 전에 로그인한 적이 있으면 로그인 상태로 둔다. 저장된 책을 읽을 수 있어야 한다.
        if (isOffline(e) && localStorage.getItem('sr_authed')) return setAuthed(true)
        localStorage.removeItem('sr_authed')
        setAuthed(false)
      })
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
      localStorage.setItem('sr_authed', '1')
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
