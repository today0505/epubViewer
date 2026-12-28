import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
// foliate-js는 npm 패키지가 아니라 GitHub 커밋에 고정해서 설치한다. (package.json 참고)
import 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import { epubCss, type ReaderSettings } from '../settings'
import type { TocItem, ViewerHandle, ViewerProps } from './types'

/* eslint-disable @typescript-eslint/no-explicit-any */
type FoliateView = HTMLElement & Record<string, any>

type RawToc = { label: string; href: string; subitems?: RawToc[] }

const SEARCH_MAX_HITS = 300
const DEFAULT_HL = '#ffeb3b'

/** 지금 보이는 쪽 */
type Spot = { cfi: string; range: Range | null; index: number; fraction: number; label?: string }

export const EpubView = forwardRef<ViewerHandle, ViewerProps>(function EpubView(
  { data, settings, highlights, fileName, initialLocator, onToc, onProgress, onToggleChrome, onFixedLayout, onSelection, onHighlightTap, onError },
  ref,
) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<FoliateView | null>(null)
  // 콜백은 최신 값을 쓰되 뷰를 다시 만들지는 않는다.
  const cb = useRef({ onToc, onProgress, onToggleChrome, onFixedLayout, onSelection, onHighlightTap, onError })
  cb.current = { onToc, onProgress, onToggleChrome, onFixedLayout, onSelection, onHighlightTap, onError }
  const settingsRef = useRef<ReaderSettings>(settings)
  settingsRef.current = settings
  const hlRef = useRef(highlights)
  hlRef.current = highlights
  /** 본문 위에 그려 둔 하이라이트 */
  const shown = useRef(new Map<string, { locator: string; color?: string }>())
  const last = useRef<Spot>({ cfi: '', range: null, index: -1, fraction: 0 })
  const selected = useRef<{ index: number; range: Range } | null>(null)
  const lastTap = useRef(0)

  // 테마·글꼴·여백을 본문에 입힌다. (고정 레이아웃은 쪽 모양이 정해져 있어 해당 없음)
  const applySettings = () => {
    const r = view.current?.renderer
    if (!r || view.current?.isFixedLayout) return
    const st = settingsRef.current
    r.setStyles?.(epubCss(st))
    // 여백(px) → 라이브러리가 쓰는 퍼센트. 기본값 20px이 라이브러리 기본 7%와 같아지게 맞췄다.
    r.setAttribute('gap', `${(st.margin * 0.35).toFixed(2)}%`)
  }
  useEffect(applySettings, [settings.theme, settings.fontSize, settings.lineHeight, settings.margin, settings.fontFamily, settings.publisherStyle]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 하이라이트 목록과 본문에 그려진 것을 맞춘다. 아직 불러오지 않은 장은 그 장이 열릴 때 그려진다. (create-overlay) */
  const syncHighlights = () => {
    const v = view.current
    if (!v?.book || v.isFixedLayout) return
    const want = new Map(hlRef.current.map((a) => [a.id, a]))
    for (const [id, s] of shown.current) {
      const w = want.get(id)
      if (!w || w.locator !== s.locator || w.color !== s.color) {
        void Promise.resolve(v.deleteAnnotation({ value: s.locator })).catch(() => undefined)
        shown.current.delete(id)
      }
    }
    for (const a of want.values()) {
      if (shown.current.has(a.id)) continue
      shown.current.set(a.id, { locator: a.locator, color: a.color })
      void Promise.resolve(v.addAnnotation({ value: a.locator, color: a.color, id: a.id })).catch(() => undefined)
    }
  }
  useEffect(syncHighlights, [highlights]) // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    goLeft: () => void view.current?.goLeft?.(),
    goRight: () => void view.current?.goRight?.(),
    goToToc: (item) => void view.current?.goTo(item.id),
    goToFraction: (f) => void view.current?.goToFraction(f),
    setZoom: (z) => view.current?.renderer?.setAttribute('zoom', z),

    goToLocator: (locator) => void view.current?.goTo(locator),

    bookmarkHere: () => {
      const l = last.current
      if (!l.cfi) return null
      const text = (l.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
      return { locator: l.cfi, fraction: l.fraction, label: l.label, text: text || undefined }
    },
    findBookmark: (list) => {
      const v = view.current
      const l = last.current
      if (!v || !l.cfi) return undefined
      if (v.isFixedLayout) return list.find((a) => a.kind === 'bookmark' && a.locator === l.cfi)
      if (!l.range) return undefined
      const contents: any[] = v.renderer?.getContents?.() ?? []
      for (const a of list) {
        if (a.kind !== 'bookmark') continue
        try {
          const { index, anchor } = v.resolveCFI(a.locator)
          if (index !== l.index) continue
          const doc = contents.find((c) => c.index === index)?.doc as Document | undefined
          if (!doc) continue
          const got = anchor(doc)
          // anchor는 Range나 요소를 돌려준다. (iframe 안 객체라 instanceof로는 구분되지 않는다)
          const r: Range = got.startContainer ? got : (() => { const q = doc.createRange(); q.selectNodeContents(got); return q })()
          if (l.range.isPointInRange(r.startContainer, r.startOffset)) return a
        } catch {
          /* 풀 수 없는 위치는 건너뛴다 */
        }
      }
      return undefined
    },

    captureSelection: () => {
      const v = view.current
      const s = selected.current
      if (!v || !s || v.isFixedLayout) return null
      const text = s.range.toString().replace(/\s+/g, ' ').trim().slice(0, 1000)
      if (!text) return null
      return { locator: v.getCFI(s.index, s.range), fraction: last.current.fraction, label: last.current.label, text }
    },
    clearSelection: () => {
      for (const c of view.current?.renderer?.getContents?.() ?? []) c.doc?.getSelection?.()?.removeAllRanges()
      selected.current = null
    },

    search: async (query, onHits, signal) => {
      const v = view.current
      const q = query.trim()
      if (!v || !q) return
      let found = 0
      for await (const r of v.search({ query: q })) {
        if (signal.aborted || r === 'done') break
        if (!r.subitems) continue
        onHits(
          r.subitems.map((s: any) => ({ locator: s.cfi, label: r.label || '', pre: s.excerpt.pre, match: s.excerpt.match, post: s.excerpt.post })),
        )
        found += r.subitems.length
        if (found >= SEARCH_MAX_HITS) break
      }
    },
    clearSearch: () => void view.current?.clearSearch?.(),
  }))

  useEffect(() => {
    const el = host.current
    if (!el) return
    let disposed = false
    const v = document.createElement('foliate-view') as FoliateView
    // 라이브러리 기본 불투명도(0.3)는 연한 색에서 잘 안 보여 조금 올린다.
    v.style.cssText = 'display:block;width:100%;height:100%;--overlayer-highlight-opacity:.5'
    el.append(v)
    view.current = v

    // 책 본문(iframe) 안에서의 탭은 우리 문서로 올라오지 않으므로 직접 받아 처리한다.
    const onLoad = (e: Event) => {
      const { doc, index } = (e as CustomEvent).detail as { doc: Document; index: number }
      doc.addEventListener('click', (ev: MouseEvent) => {
        if ((ev.target as Element | null)?.closest('a[href]')) return // 링크는 라이브러리가 처리
        if (doc.getSelection()?.toString()) return
        const w = doc.defaultView?.innerWidth || 1
        // 가로 페이지 넘김 구조에서는 문서 좌표가 화면 폭과 다를 수 있어 화면 기준 비율로 판단한다.
        const frame = doc.defaultView?.frameElement as HTMLElement | null
        const rect = frame?.getBoundingClientRect()
        const x = rect ? (rect.left + ev.clientX - el.getBoundingClientRect().left) / el.clientWidth : ev.clientX / w
        // 칠해 둔 글을 누른 경우는 라이브러리가 show-annotation으로 알려 주므로(거의 동시에) 그때는 쪽을 넘기지 않는다.
        window.setTimeout(() => {
          if (Date.now() - lastTap.current < 300) return
          if (x < 0.25) void v.goLeft?.()
          else if (x > 0.75) void v.goRight?.()
          else cb.current.onToggleChrome()
        }, 0)
      })
      doc.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'ArrowLeft') void v.goLeft?.()
        else if (ev.key === 'ArrowRight') void v.goRight?.()
      })
      // 글 선택 알림
      let t = 0
      doc.addEventListener('selectionchange', () => {
        window.clearTimeout(t)
        t = window.setTimeout(() => {
          if (v.isFixedLayout) return
          const s = doc.getSelection()
          if (s && !s.isCollapsed && s.rangeCount && s.toString().trim()) {
            selected.current = { index, range: s.getRangeAt(0).cloneRange() }
            cb.current.onSelection({ text: s.toString().trim().slice(0, 200) })
          } else if (selected.current?.index === index) {
            selected.current = null
            cb.current.onSelection(null)
          }
        }, 150)
      })
    }
    v.addEventListener('load', onLoad)

    v.addEventListener('relocate', (e: Event) => {
      const d = (e as CustomEvent).detail
      const fraction = typeof d.fraction === 'number' ? d.fraction : 0
      const label = d.tocItem?.label?.trim?.() || undefined
      let index = -1
      try {
        index = v.resolveCFI(d.cfi).index
      } catch {
        /* 위치를 풀 수 없으면 -1 */
      }
      last.current = { cfi: d.cfi ?? '', range: d.range ?? null, index, fraction, label }
      cb.current.onProgress({ fraction, label, locator: d.cfi ?? '' })
    })

    // 하이라이트 그리기: 장이 열릴 때마다 그 장의 하이라이트를 그리고, 그릴 때 색을 입힌다.
    v.addEventListener('draw-annotation', (e: Event) => {
      const { draw, annotation } = (e as CustomEvent).detail
      draw(Overlayer.highlight, { color: annotation.color ?? DEFAULT_HL })
    })
    v.addEventListener('create-overlay', (e: Event) => {
      const { index } = (e as CustomEvent).detail
      for (const a of hlRef.current) {
        try {
          if (v.resolveCFI(a.locator).index === index) void Promise.resolve(v.addAnnotation({ value: a.locator, color: a.color, id: a.id })).catch(() => undefined)
        } catch {
          /* 풀 수 없는 위치는 건너뛴다 */
        }
      }
    })
    v.addEventListener('show-annotation', (e: Event) => {
      const value = (e as CustomEvent).detail.value as string
      for (const [id, s] of shown.current) {
        if (s.locator === value) {
          lastTap.current = Date.now()
          cb.current.onHighlightTap(id)
          return
        }
      }
    })

    ;(async () => {
      try {
        const file = new File([data.slice(0)], fileName || 'book.epub', { type: 'application/epub+zip' })
        await v.open(file)
        if (disposed) return
        const toTocItems = (list: RawToc[] | undefined, depth: number): TocItem[] =>
          (list ?? []).flatMap((t) => [
            { id: t.href, label: (t.label ?? '').trim() || '(제목 없음)', depth },
            ...toTocItems(t.subitems, depth + 1),
          ])
        cb.current.onToc(toTocItems(v.book?.toc, 0))
        cb.current.onFixedLayout?.(!!v.isFixedLayout)
        if (v.isFixedLayout) {
          // 라이브러리는 확대한 내용을 가운데 정렬해서, 화면보다 커지면 왼쪽/위쪽이 스크롤로도 닿지 않게 잘린다.
          // 'safe center'는 넘칠 때 자동으로 시작점 정렬이 되어 전체를 스크롤할 수 있다. (호스트 인라인 스타일이 :host 규칙보다 우선한다)
          v.renderer.style.justifyContent = 'safe center'
          v.renderer.style.alignItems = 'safe center'
        }
        applySettings()
        await v.init({ lastLocation: initialLocator || undefined, showTextStart: false })
        syncHighlights()
      } catch (err) {
        if (!disposed) cb.current.onError(`EPUB을 열 수 없습니다. (${(err as Error)?.message ?? err})`)
      }
    })()

    return () => {
      disposed = true
      shown.current.clear()
      try {
        v.close?.()
      } catch {
        /* 이미 닫힘 */
      }
      v.remove()
      view.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, fileName])

  return <div className="epub-host" ref={host} />
})
