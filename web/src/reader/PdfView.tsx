import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { elementAtTop } from './dom'
import type { TocItem, ViewerHandle, ViewerProps } from './types'

GlobalWorkerOptions.workerSrc = workerUrl

const MAX_PAGE_WIDTH = 900
const MAX_DPR = 2

type Outline = { title: string; dest: unknown; items?: Outline[] }

export const PdfView = forwardRef<ViewerHandle, ViewerProps>(function PdfView(
  { data, initialLocator, onToc, onProgress, onToggleChrome, onError },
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

  // ----- 쪽 렌더링 (화면 근처에 온 쪽만) -----
  const renderPage = useCallback(
    async (n: number, host: HTMLElement) => {
      const d = doc.current
      if (!d || rendered.current.has(n) || !pageWidth) return
      let cancelled = false
      let task: { cancel: () => void; promise: Promise<unknown> } | null = null
      const canvas = document.createElement('canvas')
      rendered.current.set(n, {
        cleanup: () => {
          cancelled = true
          task?.cancel()
          canvas.width = canvas.height = 0
          canvas.remove()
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
        // 크기가 달라지면 위쪽 쪽들의 높이가 변해 목표 위치가 어긋날 수 있으므로 한 번 더 맞춘다.
        if (pendingTarget.current === n) {
          host.scrollIntoView({ block: 'start' })
          pendingTarget.current = null
        }
      } catch (e) {
        if ((e as { name?: string })?.name !== 'RenderingCancelledException') rendered.current.get(n)?.cleanup()
      }
    },
    [pageWidth],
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

  useImperativeHandle(ref, () => ({
    goLeft: () => scrollBy(-1),
    goRight: () => scrollBy(1),
    goToToc: (item) => void resolveDest(tocDests.current.get(item.id)).then((p) => p && scrollToPage(p)),
    goToFraction: (f) => scrollToPage(Math.floor(f * (doc.current?.numPages ?? 1)) + 1),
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
