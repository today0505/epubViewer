import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api, type Book, type RemoteProgress } from '../api'
import { offline, requestPersistence, type LocalProgress } from '../offline'
import { Modal } from '../Modal'
import { ProgressSync } from './sync'
import type { Progress, TocItem, ViewerHandle, ViewerProps } from './types'

// 무거운 라이브러리(pdf.js, foliate)는 해당 형식 책을 열 때만 내려받는다.
const TxtView = lazy(() => import('./TxtView').then((m) => ({ default: m.TxtView })))
const PdfView = lazy(() => import('./PdfView').then((m) => ({ default: m.PdfView })))
const EpubView = lazy(() => import('./EpubView').then((m) => ({ default: m.EpubView })))

const pct = (f: number) => `${Math.round(f * 100)}%`

/** 기기에 저장된 파일이 있으면 그것을, 없으면 서버에서 받아 기기에 저장한다. */
async function loadBytes(book: Book): Promise<ArrayBuffer> {
  const cached = await offline.getFile(book.id).catch(() => undefined)
  if (cached) return cached.data
  const res = await fetch(api.fileUrl(book.id), { credentials: 'same-origin' })
  if (!res.ok) throw new Error(String(res.status))
  const data = await res.arrayBuffer()
  requestPersistence()
  // 저장 실패(용량 부족 등)는 읽기에 영향을 주지 않는다.
  void offline.putFile(book.id, data).catch(() => undefined)
  return data
}

type Prompt = { remote: RemoteProgress; local?: LocalProgress; during: boolean }

export function Reader({ book, onClose }: { book: Book; onClose: () => void }) {
  const [data, setData] = useState<ArrayBuffer | null>(null)
  const [startLocator, setStartLocator] = useState<string | undefined>()
  const [ready, setReady] = useState(false) // 시작 위치가 정해져 뷰어를 띄울 수 있는가
  const [viewKey, setViewKey] = useState(0) // 바꾸면 뷰어를 새 위치로 다시 띄운다
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [error, setError] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [progress, setProgress] = useState<Progress>({ fraction: 0, locator: '' })
  const [chrome, setChrome] = useState(true)
  const [tocOpen, setTocOpen] = useState(false)
  const [fixed, setFixed] = useState(false)
  const handle = useRef<ViewerHandle>(null)
  const sync = useRef<ProgressSync | null>(null)
  const [seek, setSeek] = useState<number | null>(null) // 슬라이더를 끄는 동안의 값

  useEffect(() => {
    let cancelled = false
    const s = new ProgressSync(book.id, (remote) => setPrompt({ remote, during: true }))
    sync.current = s
    ;(async () => {
      try {
        const [bytes, start] = await Promise.all([loadBytes(book), s.resolveStart()])
        if (cancelled) return
        setData(bytes)
        setStartLocator(start.locator)
        if (start.conflict) setPrompt({ ...start.conflict, during: false })
        else setReady(true)
        // 파일을 실제로 열 수 있게 된 시점에 "열었음"을 기록한다. (레드닷 제거. 오프라인이면 나중에 위치와 함께 반영)
        void api.markOpened(book.id).catch(() => undefined)
      } catch {
        if (!cancelled) setError(navigator.onLine ? '책 파일을 불러오지 못했습니다.' : '오프라인이라 아직 저장하지 않은 책은 열 수 없어요.')
      }
    })()
    return () => {
      cancelled = true
      s.dispose()
      sync.current = null
    }
  }, [book.id]) // eslint-disable-line react-hooks/exhaustive-deps

  /** "다른 기기에서 읽은 위치" 질문에 대한 답 */
  const answer = async (useRemote: boolean) => {
    const p = prompt
    const s = sync.current
    if (!p || !s) return
    setPrompt(null)
    if (useRemote) {
      await s.adoptRemote(p.remote)
      setStartLocator(p.remote.locator)
      setViewKey((k) => k + 1)
    } else {
      await s.keepMine(p.remote)
    }
    setReady(true)
  }

  /** 닫기 전에 마지막 위치를 서버까지 올려 두어, 서재의 진행률과 다른 기기에 바로 반영되게 한다. */
  const close = useCallback(async () => {
    await Promise.race([sync.current?.flush(), new Promise((r) => setTimeout(r, 2000))]).catch(() => undefined)
    onClose()
  }, [onClose])

  const onToc = useCallback((items: TocItem[]) => setToc(items), [])
  const onProgress = useCallback((p: Progress) => {
    setProgress(p)
    sync.current?.update(p)
  }, [])
  const onToggleChrome = useCallback(() => setChrome((c) => !c), [])
  const onError = useCallback((m: string) => setError(m), [])

  // PC 키보드: 좌우 방향키, PageUp/Down, 스페이스, ESC
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tocOpen) return e.key === 'Escape' ? setTocOpen(false) : undefined
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') handle.current?.goLeft()
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault()
        handle.current?.goRight()
      } else if (e.key === 'Escape') void close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tocOpen, close])

  const props: Omit<ViewerProps, 'data'> = {
    fileName: `${book.title}.${book.format}`,
    onToc,
    onProgress,
    onToggleChrome,
    onFixedLayout: setFixed,
    onError,
  }
  const View = book.format === 'txt' ? TxtView : book.format === 'pdf' ? PdfView : EpubView
  const shown = seek ?? progress.fraction

  return (
    <div className="reader" data-format={book.format}>
      <header className={`reader-bar top ${chrome ? '' : 'hidden'}`}>
        <button className="ghost" onClick={() => void close()} aria-label="서재로">
          ← 서재
        </button>
        <span className="reader-title">{book.title}</span>
        <button className="ghost" onClick={() => setTocOpen(true)} disabled={toc.length === 0}>
          목차
        </button>
      </header>

      <div className="reader-body">
        {error ? (
          <p className="reader-msg error">{error}</p>
        ) : !data || !ready ? (
          <p className="reader-msg">{data ? '' : '불러오는 중…'}</p>
        ) : (
          <Suspense fallback={<p className="reader-msg">뷰어를 준비하는 중…</p>}>
            <View key={viewKey} ref={handle} data={data} initialLocator={startLocator} {...props} />
          </Suspense>
        )}
      </div>

      <footer className={`reader-bar bottom ${chrome ? '' : 'hidden'}`}>
        <div className="reader-label">{progress.label ?? ''}</div>
        <div className="seek">
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(shown * 1000)}
            aria-label="읽은 위치"
            onChange={(e) => setSeek(Number(e.target.value) / 1000)}
            onPointerUp={() => {
              if (seek !== null) handle.current?.goToFraction(seek)
              setSeek(null)
            }}
            onKeyUp={() => {
              if (seek !== null) handle.current?.goToFraction(seek)
              setSeek(null)
            }}
          />
          <span className="pct">{Math.round(shown * 100)}%</span>
        </div>
        {fixed && (
          <div className="zoom">
            {[
              ['fit-page', '화면 맞춤'],
              ['fit-width', '폭 맞춤'],
              ['1.5', '150%'],
              ['2', '200%'],
            ].map(([z, l]) => (
              <button key={z} className="ghost small" onClick={() => handle.current?.setZoom?.(z)}>
                {l}
              </button>
            ))}
          </div>
        )}
      </footer>

      {prompt && (
        <Modal title="다른 기기에서 읽은 기록이 있어요" onClose={() => void answer(false)}>
          <p className="hint" style={{ fontSize: 14 }}>
            다른 기기에서 <strong>{pct(prompt.remote.fraction)}</strong>
            {prompt.remote.label ? ` (${prompt.remote.label})` : ''}까지 읽으셨어요.
            {prompt.local ? ` 이 기기의 기록은 ${pct(prompt.local.fraction)}입니다.` : ''}
          </p>
          <div className="modal-actions">
            <button className="ghost" onClick={() => void answer(false)}>
              {prompt.during ? '여기서 계속' : `내 위치(${pct(prompt.local?.fraction ?? progress.fraction)})에서 계속`}
            </button>
            <span className="spacer" />
            <button onClick={() => void answer(true)}>{pct(prompt.remote.fraction)}로 이동</button>
          </div>
        </Modal>
      )}

      {tocOpen && (
        <div className="overlay" onMouseDown={() => setTocOpen(false)}>
          <nav className="toc" onMouseDown={(e) => e.stopPropagation()} aria-label="목차">
            <h2>목차</h2>
            <ul>
              {toc.map((t, i) => (
                <li key={`${t.id}-${i}`} style={{ paddingLeft: 8 + t.depth * 16 }}>
                  <button
                    className="ghost"
                    onClick={() => {
                      setTocOpen(false)
                      handle.current?.goToToc(t)
                    }}
                  >
                    {t.label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      )}
    </div>
  )
}
