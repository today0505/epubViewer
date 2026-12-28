import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type Book, type RemoteProgress } from '../api'
import { AnnotationStore, useAnnotations, type Annotation } from '../annotations'
import { offline, requestPersistence, type LocalProgress } from '../offline'
import { Modal } from '../Modal'
import { settingsVars, syncSettings, useSettings } from '../settings'
import { ContentsPanel, type PanelTab } from './ContentsPanel'
import { SettingsPanel } from './SettingsPanel'
import { ProgressSync } from './sync'
import type { NewHighlight, Progress, SearchHit, SelectionInfo, TocItem, ViewerHandle, ViewerProps } from './types'

// 무거운 라이브러리(pdf.js, foliate)는 해당 형식 책을 열 때만 내려받는다.
const TxtView = lazy(() => import('./TxtView').then((m) => ({ default: m.TxtView })))
const PdfView = lazy(() => import('./PdfView').then((m) => ({ default: m.PdfView })))
const EpubView = lazy(() => import('./EpubView').then((m) => ({ default: m.EpubView })))

const pct = (f: number) => `${Math.round(f * 100)}%`

export const HIGHLIGHT_COLORS: { color: string; name: string }[] = [
  { color: '#ffeb3b', name: '노랑' },
  { color: '#a5d6a7', name: '초록' },
  { color: '#f48fb1', name: '분홍' },
  { color: '#90caf9', name: '파랑' },
]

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
/** 하이라이트 편집 창: 새로 만드는 중(draft)이거나 이미 있는 것(id)을 고치는 중 */
type Editor = { draft: NewHighlight; id?: undefined } | { id: string; draft?: undefined }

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
  const [panel, setPanel] = useState<PanelTab | null>(null)
  const [fixed, setFixed] = useState(false)
  const [settings] = useSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const handle = useRef<ViewerHandle>(null)
  const sync = useRef<ProgressSync | null>(null)
  const [seek, setSeek] = useState<number | null>(null) // 슬라이더를 끄는 동안의 값

  // ----- 북마크·하이라이트 -----
  const [store, setStore] = useState<AnnotationStore | null>(null)
  const all = useAnnotations(store)
  const bookmarks = useMemo(() => all.filter((a) => a.kind === 'bookmark'), [all])
  const highlights = useMemo(() => all.filter((a) => a.kind === 'highlight'), [all])
  const [hereId, setHereId] = useState<string | null>(null)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [toast, setToast] = useState('')

  // ----- 검색 -----
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState('') // 마지막으로 검색한 말 (결과 없음 안내에 쓴다)
  const searchAbort = useRef<AbortController | null>(null)

  useEffect(() => void syncSettings(), [])

  useEffect(() => {
    let cancelled = false
    const s = new ProgressSync(book.id, (remote) => setPrompt({ remote, during: true }))
    sync.current = s
    const st = new AnnotationStore(book.id)
    setStore(st)
    void st.init()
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
      searchAbort.current?.abort()
      s.dispose()
      sync.current = null
      void st.flush().finally(() => st.dispose())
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

  /** 닫기 전에 마지막 위치와 북마크를 서버까지 올려 두어, 서재의 진행률과 다른 기기에 바로 반영되게 한다. */
  const close = useCallback(async () => {
    await Promise.race([Promise.all([sync.current?.flush(), store?.flush()]), new Promise((r) => setTimeout(r, 2000))]).catch(() => undefined)
    onClose()
  }, [onClose, store])

  const onToc = useCallback((items: TocItem[]) => setToc(items), [])
  const onProgress = useCallback((p: Progress) => {
    setProgress(p)
    sync.current?.update(p)
  }, [])
  const onToggleChrome = useCallback(() => setChrome((c) => !c), [])
  const onError = useCallback((m: string) => setError(m), [])
  const onSelection = useCallback((s: SelectionInfo | null) => setSelection(s), [])
  const onHighlightTap = useCallback((id: string) => setEditor({ id }), [])

  // 지금 화면에 북마크가 있는지 (별 표시)
  useEffect(() => {
    setHereId(handle.current?.findBookmark(bookmarks)?.id ?? null)
  }, [progress, bookmarks])

  const flash = (m: string) => {
    setToast(m)
    window.setTimeout(() => setToast((t) => (t === m ? '' : t)), 1800)
  }

  const toggleBookmark = () => {
    const h = handle.current
    if (!store || !h) return
    const existing = h.findBookmark(bookmarks)
    if (existing) {
      store.remove(existing.id)
      return flash('북마크를 지웠어요')
    }
    const spot = h.bookmarkHere()
    if (!spot) return
    store.create({ kind: 'bookmark', ...spot })
    flash('북마크를 추가했어요')
  }

  // ----- 하이라이트 만들기/고치기 -----
  const makeHighlight = (color: string, withNote: boolean) => {
    const h = handle.current?.captureSelection?.()
    if (!h) return
    handle.current?.clearSelection?.()
    setSelection(null)
    if (withNote) return setEditor({ draft: { ...h } })
    store?.create({ kind: 'highlight', ...h, color })
  }
  const editing: Annotation | undefined = editor?.id ? all.find((a) => a.id === editor.id) : undefined

  // ----- 검색 -----
  const runSearch = async () => {
    const q = query.trim()
    if (!q || !handle.current?.search) return
    searchAbort.current?.abort()
    const ac = new AbortController()
    searchAbort.current = ac
    handle.current.clearSearch?.()
    setHits([])
    setSearched(q)
    setSearching(true)
    try {
      await handle.current.search(q, (batch) => !ac.signal.aborted && setHits((prev) => [...prev, ...batch]), ac.signal)
    } catch {
      /* 검색 중 책이 닫히는 등. 지금까지의 결과는 그대로 둔다. */
    } finally {
      if (searchAbort.current === ac) setSearching(false)
    }
  }
  const clearSearch = () => {
    searchAbort.current?.abort()
    handle.current?.clearSearch?.()
    setHits([])
    setSearched('')
    setSearching(false)
  }

  const goTo = (locator: string) => {
    setPanel(null)
    handle.current?.goToLocator(locator)
  }

  // PC 키보드: 좌우 방향키, PageUp/Down, 스페이스, ESC
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select')
      if (typing) return e.key === 'Escape' ? (typing as HTMLElement).blur() : undefined
      if (e.key === 'Escape') {
        if (editor) return setEditor(null)
        if (settingsOpen) return setSettingsOpen(false)
        if (panel) return setPanel(null)
        if (selection) return handle.current?.clearSelection?.()
        return void close()
      }
      if (settingsOpen || panel || editor) return
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') handle.current?.goLeft()
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault()
        handle.current?.goRight()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panel, settingsOpen, editor, selection, close])

  const props: Omit<ViewerProps, 'data' | 'settings' | 'highlights'> = {
    fileName: `${book.title}.${book.format}`,
    onToc,
    onProgress,
    onToggleChrome,
    onFixedLayout: setFixed,
    onSelection,
    onHighlightTap,
    onError,
  }
  const View = book.format === 'txt' ? TxtView : book.format === 'pdf' ? PdfView : EpubView
  const shown = seek ?? progress.fraction

  return (
    <div className="reader" data-format={book.format} data-theme={settings.theme} style={settingsVars(settings)}>
      <header className={`reader-bar top ${chrome ? '' : 'hidden'}`}>
        <button className="ghost" onClick={() => void close()} aria-label="서재로">
          ← 서재
        </button>
        <span className="reader-title">{book.title}</span>
        <span className="bar-actions">
          <button className={`ghost star ${hereId ? 'on' : ''}`} onClick={toggleBookmark} aria-label={hereId ? '북마크 지우기' : '북마크 추가'} aria-pressed={!!hereId} disabled={!ready}>
            {hereId ? '★' : '☆'}
          </button>
          <button className="ghost" onClick={() => setPanel('search')} aria-label="검색" disabled={!ready}>
            검색
          </button>
          <button className="ghost" onClick={() => setSettingsOpen(true)} aria-label="읽기 설정">
            Aa
          </button>
          <button className="ghost" onClick={() => setPanel('toc')} aria-label="목차와 북마크">
            목차
          </button>
        </span>
      </header>

      <div className="reader-body">
        {error ? (
          <p className="reader-msg error">{error}</p>
        ) : !data || !ready ? (
          <p className="reader-msg">{data ? '' : '불러오는 중…'}</p>
        ) : (
          <Suspense fallback={<p className="reader-msg">뷰어를 준비하는 중…</p>}>
            <View key={viewKey} ref={handle} data={data} settings={settings} highlights={highlights} initialLocator={startLocator} {...props} />
          </Suspense>
        )}
      </div>

      {selection && (
        <div className="selbar" role="toolbar" aria-label="선택한 글" onMouseDown={(e) => e.preventDefault()}>
          {HIGHLIGHT_COLORS.map((c) => (
            <button key={c.color} className="swatch" style={{ background: c.color }} aria-label={`${c.name} 하이라이트`} onClick={() => makeHighlight(c.color, false)} />
          ))}
          <button className="ghost" onClick={() => makeHighlight(HIGHLIGHT_COLORS[0].color, true)}>
            메모
          </button>
          <button className="ghost" onClick={() => handle.current?.clearSelection?.()}>
            취소
          </button>
        </div>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}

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

      {settingsOpen && <SettingsPanel settings={settings} format={book.format} fixedLayout={fixed} onClose={() => setSettingsOpen(false)} />}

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

      {editor && (editor.draft || editing) && (
        <HighlightEditor
          key={editor.id ?? 'new'}
          text={editor.draft?.text ?? editing?.text ?? ''}
          label={editor.draft?.label ?? editing?.label}
          initialNote={editing?.note ?? ''}
          initialColor={editing?.color ?? HIGHLIGHT_COLORS[0].color}
          isNew={!!editor.draft}
          onCancel={() => setEditor(null)}
          onDelete={editing ? () => (store?.remove(editing.id), setEditor(null)) : undefined}
          onSave={(note, color) => {
            if (editor.draft) store?.create({ kind: 'highlight', ...editor.draft, note: note || undefined, color })
            else if (editing) store?.update(editing.id, { note: note || undefined, color })
            setEditor(null)
          }}
        />
      )}

      {panel && (
        <ContentsPanel
          tab={panel}
          onTab={setPanel}
          onClose={() => setPanel(null)}
          toc={toc}
          onToc={(t) => {
            setPanel(null)
            handle.current?.goToToc(t)
          }}
          bookmarks={bookmarks}
          highlights={highlights}
          onGo={goTo}
          onRemove={(id) => store?.remove(id)}
          onEdit={(id) => (setPanel(null), setEditor({ id }))}
          query={query}
          onQuery={setQuery}
          hits={hits}
          searching={searching}
          searched={searched}
          canSearch={!!handle.current?.search}
          onSearch={() => void runSearch()}
          onClearSearch={clearSearch}
        />
      )}
    </div>
  )
}

function HighlightEditor(props: {
  text: string
  label?: string
  initialNote: string
  initialColor: string
  isNew: boolean
  onSave: (note: string, color: string) => void
  onCancel: () => void
  onDelete?: () => void
}) {
  const [note, setNote] = useState(props.initialNote)
  const [color, setColor] = useState(props.initialColor)
  return (
    <Modal title={props.isNew ? '메모 남기기' : '하이라이트'} onClose={props.onCancel}>
      {props.label && <p className="hint">{props.label}</p>}
      <blockquote className="hl-quote" style={{ borderLeftColor: color }}>
        {props.text}
      </blockquote>
      <textarea className="text" rows={4} placeholder="메모 (선택)" value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} aria-label="메모" autoFocus={props.isNew} />
      <div className="swatches" role="group" aria-label="색">
        {HIGHLIGHT_COLORS.map((c) => (
          <button key={c.color} className={`swatch ${color === c.color ? 'on' : ''}`} style={{ background: c.color }} aria-label={c.name} onClick={() => setColor(c.color)} />
        ))}
      </div>
      <div className="modal-actions">
        {props.onDelete && (
          <button className="danger" onClick={props.onDelete}>
            삭제
          </button>
        )}
        <span className="spacer" />
        <button className="ghost" onClick={props.onCancel}>
          취소
        </button>
        <button onClick={() => props.onSave(note.trim(), color)}>저장</button>
      </div>
    </Modal>
  )
}
