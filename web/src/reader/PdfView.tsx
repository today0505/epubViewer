import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import { elementAtTop } from './dom'
import type { TocItem, ViewerHandle, ViewerProps, SearchHit } from './types'

GlobalWorkerOptions.workerSrc = workerUrl

const MAX_PAGE_WIDTH = 900
const MAX_DPR = 2
const SEARCH_MAX_HITS = 300
const EXCERPT = 28

type Outline = { title: string; dest: unknown; items?: Outline[] }
type Rect = [number, number, number, number] // 쪽 크기에 대한 비율 (x, y, 너비, 높이)
/** PDF 하이라이트 위치: 쪽 번호와 칠할 사각형들 */
type PdfSpan = { p: number; r: Rect[] }

function parseSpan(locator: string): PdfSpan | null {
  try {
    const v = JSON.parse(locator)
    if (typeof v?.p === 'number' && Array.isArray(v.r)) return v as PdfSpan
  } catch {
    /* 형식이 다르면 무시 */
  }
  return null
}

export const PdfView = forwardRef<ViewerHandle, ViewerProps>(function PdfView(
  { data, highlights, initialLocator, onToc, onProgress, onToggleChrome, onSelection, onHighlightTap, onError },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null)
  const doc = useRef<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [baseRatio, setBaseRatio] = useState(1.414) // 높이/너비. 첫 쪽 기준으로 자리표시자 크기를 잡는다.
  const [pageWidth, setPageWidth] = useState(0)
  const currentPage = useRef(1)
  const rendered = useRef(new Map<number, { cleanup: () => void }>())
  const tocDests = useRef(new Map<string, unknown>())
  const pendingTarget = useRef<number | null>(null)
  const highlightsRef = useRef(highlights)
  highlightsRef.current = highlights
  const searchTerm = useRef('')

  // ----- 문서 열기 -----
  useEffect(() => {
    let cancelled = false
    // pdf.js는 넘겨준 버퍼를 워커로 넘기며 비워 버리므로 복사본을 준다.
    const task = getDocument({ data: new Uint8Array(data.slice(0)) })
    task.promise
      .then(async (d) => {
        if (cancelled) return
        doc.current = d
        const first = await d.getPage(1)
        const vp = first.getViewport({ scale: 1 })
        if (cancelled) return
        setBaseRatio(vp.height / vp.width)
        setNumPages(d.numPages)
        const outline = (await d.getOutline().catch(() => null)) as Outline[] | null
        if (cancelled) return
        const items: TocItem[] = []
        const walk = (list: Outline[], depth: number) => {
          for (const o of list) {
            const id = String(items.length)
            tocDests.current.set(id, o.dest)
            items.push({ id, label: o.title || '(제목 없음)', depth })
            if (o.items?.length) walk(o.items, depth + 1)
          }
        }
        if (outline) walk(outline, 0)
        onToc(items)
      })
      .catch((e) => !cancelled && onError(`PDF를 열 수 없습니다. (${e?.message ?? e})`))
    return () => {
      cancelled = true
      rendered.current.forEach((r) => r.cleanup())
      rendered.current.clear()
      void task.destroy()
      doc.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  // ----- 폭 추적 (회전/창 크기 변경 시 다시 맞춤) -----
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => {
      const w = Math.min(MAX_PAGE_WIDTH, Math.max(120, el.clientWidth - 16))
      setPageWidth((prev) => (Math.abs(prev - w) > 1 ? w : prev))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pageEl = (n: number) => scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`) ?? null

  const scrollToPage = useCallback((n: number) => {
    const target = Math.min(Math.max(1, n), doc.current?.numPages ?? 1)
    pendingTarget.current = target
    pageEl(target)?.scrollIntoView({ block: 'start' })
  }, [])

  // ----- 하이라이트 그리기 (쪽 위에 얹는 반투명 사각형) -----
  const drawHighlights = useCallback((n: number, layer: HTMLElement) => {
    layer.replaceChildren()
    for (const a of highlightsRef.current) {
      const span = parseSpan(a.locator)
      if (!span || span.p !== n) continue
      for (const [x, y, w, h] of span.r) {
        const d = document.createElement('div')
        d.className = 'hl-rect'
        d.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%;background:${a.color ?? '#ffeb3b'}`
        layer.append(d)
      }
    }
  }, [])

  useEffect(() => {
    rendered.current.forEach((_, n) => {
      const layer = pageEl(n)?.querySelector<HTMLElement>('.hl-layer')
      if (layer) drawHighlights(n, layer)
    })
  }, [highlights, drawHighlights])

  // ----- 검색어 표시: 글자 층에서 검색어를 포함한 조각을 칠한다. (한 단어가 여러 조각에 걸치면 표시하지 못한다) -----
  const markSearch = useCallback((layer: Element) => {
    const q = searchTerm.current.toLowerCase()
    layer.querySelectorAll('span.search-hit').forEach((s) => s.classList.remove('search-hit'))
    if (!q) return
    layer.querySelectorAll('span').forEach((s) => {
      if ((s.textContent ?? '').toLowerCase().includes(q)) s.classList.add('search-hit')
    })
  }, [])

  // ----- 쪽 렌더링 (화면 근처에 온 쪽만) -----
  const renderPage = useCallback(
    async (n: number, host: HTMLElement) => {
      const d = doc.current
      if (!d || rendered.current.has(n) || !pageWidth) return
      let cancelled = false
      let task: { cancel: () => void; promise: Promise<unknown> } | null = null
      let textTask: { cancel: () => void } | null = null
      const canvas = document.createElement('canvas')
      const hlLayer = document.createElement('div')
      hlLayer.className = 'hl-layer'
      const textDiv = document.createElement('div')
      textDiv.className = 'textLayer'
      rendered.current.set(n, {
        cleanup: () => {
          cancelled = true
          task?.cancel()
          textTask?.cancel()
          canvas.width = canvas.height = 0
          canvas.remove()
          hlLayer.remove()
          textDiv.remove()
          rendered.current.delete(n)
        },
      })
      try {
        const page = await d.getPage(n)
        if (cancelled) return
        const scale = pageWidth / page.getViewport({ scale: 1 }).width
        const vp = page.getViewport({ scale })
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
        canvas.width = Math.floor(vp.width * dpr)
        canvas.height = Math.floor(vp.height * dpr)
        canvas.style.width = `${Math.floor(vp.width)}px`
        canvas.style.height = `${Math.floor(vp.height)}px`
        host.style.width = canvas.style.width
        host.style.height = canvas.style.height
        const ctx = canvas.getContext('2d')!
        task = page.render({ canvasContext: ctx, canvas, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
        await task.promise
        if (cancelled) return
        host.append(canvas)
        host.append(hlLayer)
        drawHighlights(n, hlLayer)
        // 글자 층: 눈에는 안 보이지만 글자를 선택·검색할 수 있게 한다.
        host.style.setProperty('--total-scale-factor', String(scale))
        host.style.setProperty('--scale-factor', String(scale))
        host.append(textDiv)
        try {
          const tl = new TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport: vp })
          textTask = tl
          await tl.render()
          if (!cancelled) markSearch(textDiv)
        } catch {
          /* 글자 층을 못 만들어도 쪽은 그대로 보인다 */
        }
        // 크기가 달라지면 위쪽 쪽들의 높이가 변해 목표 위치가 어긋날 수 있으므로 한 번 더 맞춘다.
        if (pendingTarget.current === n) {
          host.scrollIntoView({ block: 'start' })
          pendingTarget.current = null
        }
      } catch (e) {
        if ((e as { name?: string })?.name !== 'RenderingCancelledException') rendered.current.get(n)?.cleanup()
      }
    },
    [pageWidth, drawHighlights, markSearch],
  )

  useEffect(() => {
    const root = scroller.current
    if (!root || !numPages || !pageWidth) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const host = e.target as HTMLElement
          const n = Number(host.dataset.page)
          if (e.isIntersecting) void renderPage(n, host)
          else rendered.current.get(n)?.cleanup()
        }
      },
      { root, rootMargin: '1200px 0px' },
    )
    root.querySelectorAll<HTMLElement>('[data-page]').forEach((el) => io.observe(el))
    return () => {
      io.disconnect()
      rendered.current.forEach((r) => r.cleanup())
      rendered.current.clear()
    }
  }, [numPages, pageWidth, baseRatio, renderPage])

  // ----- 위치 보고 -----
  const report = useCallback(() => {
    const el = scroller.current
    const total = doc.current?.numPages
    if (!el || !total) return
    const rect = el.getBoundingClientRect()
    const hit = elementAtTop(el, '[data-page]')
    if (!hit) return
    const n = Number(hit.dataset.page)
    currentPage.current = n
    const pr = hit.getBoundingClientRect()
    const within = Math.min(1, Math.max(0, (rect.top - pr.top) / Math.max(1, pr.height)))
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    onProgress({
      fraction: atEnd ? 1 : (n - 1 + within) / total,
      label: `${n} / ${total}쪽`,
      locator: String(n),
    })
  }, [onProgress])

  const raf = useRef(0)
  const onScroll = () => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(report)
  }

  // 처음 위치 복원
  const restored = useRef(false)
  useEffect(() => {
    if (!numPages || !pageWidth || restored.current) return
    restored.current = true
    if (initialLocator) scrollToPage(Number(initialLocator) || 1)
    requestAnimationFrame(report)
  }, [numPages, pageWidth, initialLocator, scrollToPage, report])

  // 폭이 바뀌면(회전 등) 보던 쪽을 유지한다.
  const lastWidth = useRef(0)
  useEffect(() => {
    if (lastWidth.current && lastWidth.current !== pageWidth) requestAnimationFrame(() => scrollToPage(currentPage.current))
    lastWidth.current = pageWidth
  }, [pageWidth, scrollToPage])

  const resolveDest = async (dest: unknown): Promise<number | null> => {
    const d = doc.current
    if (!d || dest == null) return null
    const explicit = typeof dest === 'string' ? await d.getDestination(dest) : (dest as unknown[])
    const target = explicit?.[0]
    if (typeof target === 'number') return target + 1
    if (target && typeof target === 'object') return (await d.getPageIndex(target as never)) + 1
    return null
  }

  const scrollBy = (dir: 1 | -1) => {
    const el = scroller.current
    el?.scrollBy({ top: dir * el.clientHeight * 0.9, behavior: 'smooth' })
  }

  // ----- 글 선택 알림 -----
  useEffect(() => {
    let t = 0
    const onChange = () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => {
        const root = scroller.current
        const sel = window.getSelection()
        if (root && sel && !sel.isCollapsed && sel.rangeCount && root.contains(sel.getRangeAt(0).commonAncestorContainer) && sel.toString().trim()) {
          onSelection({ text: sel.toString().trim().slice(0, 200) })
        } else onSelection(null)
      }, 150)
    }
    document.addEventListener('selectionchange', onChange)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('selectionchange', onChange)
    }
  }, [onSelection])

  useImperativeHandle(ref, () => ({
    goLeft: () => scrollBy(-1),
    goRight: () => scrollBy(1),
    goToToc: (item) => void resolveDest(tocDests.current.get(item.id)).then((p) => p && scrollToPage(p)),
    goToFraction: (f) => scrollToPage(Math.floor(f * (doc.current?.numPages ?? 1)) + 1),

    goToLocator: (locator) => {
      let page = Number(locator)
      if (locator.startsWith('{')) {
        try {
          const v = JSON.parse(locator)
          page = Number(v.p)
          // 검색 결과로 이동할 때는 그 검색어를 글자 층에 표시한다.
          if (typeof v.q === 'string') {
            searchTerm.current = v.q
            const layer = pageEl(page)?.querySelector('.textLayer')
            if (layer) markSearch(layer)
          }
        } catch {
          return
        }
      }
      if (Number.isFinite(page)) scrollToPage(page)
    },

    bookmarkHere: () => {
      const total = doc.current?.numPages
      if (!total) return null
      const n = currentPage.current
      return { locator: String(n), fraction: (n - 1) / total, label: `${n}쪽` }
    },
    findBookmark: (list) => list.find((a) => a.kind === 'bookmark' && Number(a.locator) === currentPage.current),

    captureSelection: () => {
      const root = scroller.current
      const sel = window.getSelection()
      const total = doc.current?.numPages
      if (!root || !sel || sel.isCollapsed || !sel.rangeCount || !total) return null
      const range = sel.getRangeAt(0)
      const startNode = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : (range.startContainer as Element)
      const host = startNode?.closest<HTMLElement>('[data-page]')
      if (!host || !root.contains(host)) return null
      const n = Number(host.dataset.page)
      const box = host.getBoundingClientRect()
      // 선택이 여러 쪽에 걸쳐도 시작한 쪽의 부분만 하이라이트로 만든다.
      const raw = [...range.getClientRects()]
        .map((r) => ({ l: Math.max(r.left, box.left), t: Math.max(r.top, box.top), r: Math.min(r.right, box.right), b: Math.min(r.bottom, box.bottom) }))
        .filter((r) => r.r - r.l > 1 && r.b - r.t > 1)
      // 다른 사각형 안에 완전히 들어가는 것(겹쳐 잡힌 상위 요소 등)은 뺀다.
      const rects = raw.filter((a, i) => !raw.some((b, j) => j !== i && b.l <= a.l + 0.5 && b.t <= a.t + 0.5 && b.r >= a.r - 0.5 && b.b >= a.b - 0.5 && (b.r - b.l) * (b.b - b.t) > (a.r - a.l) * (a.b - a.t)))
      if (!rects.length) return null
      const r: Rect[] = rects.map((q) => [(q.l - box.left) / box.width, (q.t - box.top) / box.height, (q.r - q.l) / box.width, (q.b - q.t) / box.height])
      const text = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 1000)
      if (!text) return null
      const span: PdfSpan = { p: n, r: r.map((x) => x.map((v) => Math.round(v * 10000) / 10000) as Rect) }
      return { locator: JSON.stringify(span), fraction: (n - 1 + r[0][1]) / total, label: `${n}쪽`, text }
    },
    clearSelection: () => window.getSelection()?.removeAllRanges(),

    search: async (query, onHits, signal) => {
      const d = doc.current
      const q = query.trim().toLowerCase()
      if (!d || !q) return
      let found = 0
      for (let n = 1; n <= d.numPages; n++) {
        if (signal.aborted) return
        const page = await d.getPage(n)
        const tc = await page.getTextContent()
        if (signal.aborted) return
        // 조각들을 이어 붙이되 줄바꿈 표시가 있는 곳은 공백으로 바꿔 읽기 좋게 한다.
        const text = tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join('').replace(/\s+/g, ' ')
        const lower = text.toLowerCase()
        const hay = lower.length === text.length ? lower : text
        const hits: SearchHit[] = []
        for (let from = hay.indexOf(q); from >= 0 && hits.length < 20; from = hay.indexOf(q, from + q.length)) {
          hits.push({
            locator: JSON.stringify({ p: n, q: query.trim() }),
            label: `${n}쪽`,
            pre: (from > EXCERPT ? '…' : '') + text.slice(Math.max(0, from - EXCERPT), from),
            match: text.slice(from, from + q.length),
            post: text.slice(from + q.length, from + q.length + EXCERPT) + (from + q.length + EXCERPT < text.length ? '…' : ''),
          })
        }
        if (hits.length) {
          found += hits.length
          onHits(hits)
          if (found >= SEARCH_MAX_HITS) return
        }
      }
    },
    clearSearch: () => {
      searchTerm.current = ''
      scroller.current?.querySelectorAll('.textLayer').forEach((l) => markSearch(l))
    },
  }))

  const height = pageWidth * baseRatio
  return (
    <div
      className="pdf-scroller"
      ref={scroller}
      onScroll={onScroll}
      onClick={(e) => {
        if (window.getSelection()?.toString()) return
        const r = e.currentTarget.getBoundingClientRect()
        // 칠해 둔 곳을 누르면 그 하이라이트를 연다.
        const host = (e.target as HTMLElement).closest<HTMLElement>('[data-page]')
        if (host) {
          const box = host.getBoundingClientRect()
          const px = (e.clientX - box.left) / box.width
          const py = (e.clientY - box.top) / box.height
          const n = Number(host.dataset.page)
          for (const a of highlightsRef.current) {
            const span = parseSpan(a.locator)
            if (span?.p === n && span.r.some(([x, y, w, h]) => px >= x && px <= x + w && py >= y && py <= y + h)) return onHighlightTap(a.id)
          }
        }
        const x = (e.clientX - r.left) / r.width
        if (x < 0.2) scrollBy(-1)
        else if (x > 0.8) scrollBy(1)
        else onToggleChrome()
      }}
    >
      {pageWidth > 0 &&
        Array.from({ length: numPages }, (_, i) => (
          <div className="pdf-page" key={`${pageWidth}-${i}`} data-page={i + 1} style={{ width: pageWidth, height }} />
        ))}
    </div>
  )
})
