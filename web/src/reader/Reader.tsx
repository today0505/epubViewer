import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api, type Book } from '../api'
import type { Progress, TocItem, ViewerHandle, ViewerProps } from './types'

// 무거운 라이브러리(pdf.js, foliate)는 해당 형식 책을 열 때만 내려받는다.
const TxtView = lazy(() => import('./TxtView').then((m) => ({ default: m.TxtView })))
const PdfView = lazy(() => import('./PdfView').then((m) => ({ default: m.PdfView })))
const EpubView = lazy(() => import('./EpubView').then((m) => ({ default: m.EpubView })))

type Loaded = { data: ArrayBuffer }

export function Reader({ book, onClose }: { book: Book; onClose: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [progress, setProgress] = useState<Progress>({ fraction: 0, locator: '' })
  const [chrome, setChrome] = useState(true)
  const [tocOpen, setTocOpen] = useState(false)
  const [fixed, setFixed] = useState(false)
  const handle = useRef<ViewerHandle>(null)
  const [seek, setSeek] = useState<number | null>(null) // 슬라이더를 끄는 동안의 값

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(api.fileUrl(book.id), { credentials: 'same-origin' })
        if (!res.ok) throw new Error(String(res.status))
        const data = await res.arrayBuffer()
        if (cancelled) return
        setLoaded({ data })
        // 파일을 실제로 내려받아 열 수 있게 된 시점에 "열었음"을 기록한다. (레드닷 제거)
        void api.markOpened(book.id).catch(() => undefined)
      } catch {
        if (!cancelled) setError('책 파일을 불러오지 못했습니다.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [book.id])

  const onToc = useCallback((items: TocItem[]) => setToc(items), [])
  const onProgress = useCallback((p: Progress) => setProgress(p), [])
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
      } else if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tocOpen, onClose])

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
        <button className="ghost" onClick={onClose} aria-label="서재로">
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
        ) : !loaded ? (
          <p className="reader-msg">불러오는 중…</p>
        ) : (
          <Suspense fallback={<p className="reader-msg">뷰어를 준비하는 중…</p>}>
            <View ref={handle} data={loaded.data} {...props} />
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
