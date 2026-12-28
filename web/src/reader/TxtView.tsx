import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react'
import { elementAtTop } from './dom'
import { decodeText, lastIndexAtOrBefore, parseText, type Paragraph } from './txt'
import type { BookmarkSpot, NewHighlight, SearchHit, ViewerHandle, ViewerProps } from './types'

const SCROLL_MARGIN = 56 // styles.css의 .txt-body p { scroll-margin-top }와 같은 값
const BLOCK_SIZE = 40 // 문단 40개씩 묶어 content-visibility로 화면 밖 렌더링 비용을 줄인다
const MAX_SPAN_PARAGRAPHS = 200 // 하이라이트 하나가 덮을 수 있는 문단 수의 상한 (비정상적으로 큰 선택 방지)
const SEARCH_MAX_HITS = 300
const EXCERPT = 28

/** 문단 안에서 칠할 구간 */
type Mark = { from: number; to: number; id?: string; color?: string; hit?: boolean }

/** TXT 하이라이트의 위치: [문단 시작 오프셋, 문단 안 글자 번호] 두 쌍 */
type TxtSpan = { s: [number, number]; e: [number, number] }

function parseSpan(locator: string): TxtSpan | null {
  try {
    const v = JSON.parse(locator)
    if (Array.isArray(v?.s) && Array.isArray(v?.e) && [...v.s, ...v.e].every((n: unknown) => typeof n === 'number')) return v as TxtSpan
  } catch {
    /* 형식이 다르면 무시 */
  }
  return null
}

/** 문단 글을 칠한 구간대로 나눠 그린다. 겹치면 나중 것이 위에 온다. */
function renderText(text: string, marks: Mark[] | undefined): ReactNode {
  if (!marks?.length) return text
  const cuts = new Set<number>([0, text.length])
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(text.length, m.from)))
    cuts.add(Math.max(0, Math.min(text.length, m.to)))
  }
  const points = [...cuts].sort((a, b) => a - b)
  const out: ReactNode[] = []
  for (let k = 0; k < points.length - 1; k++) {
    const a = points[k]
    const b = points[k + 1]
    if (a === b) continue
    const piece = text.slice(a, b)
    const covering = marks.filter((m) => m.from <= a && m.to >= b)
    const top = covering[covering.length - 1]
    if (!top) out.push(piece)
    else if (top.hit) out.push(<mark key={a} className="hit">{piece}</mark>)
    else out.push(<mark key={a} className="hl" data-aid={top.id} style={{ ['--hl' as string]: top.color }}>{piece}</mark>)
  }
  return out
}

const Block = memo(function Block({ start, items, marks }: { start: number; items: Paragraph[]; marks: Map<number, Mark[]> | undefined }) {
  return (
    <div className="txt-block">
      {items.map((p, j) => (
        <p key={p.offset} data-i={start + j}>
          {renderText(p.text, marks?.get(start + j))}
        </p>
      ))}
    </div>
  )
})

/** 선택 경계(노드, 위치)를 (문단 번호, 문단 안 글자 번호)로 바꾼다. */
function boundary(root: HTMLElement, node: Node, off: number, edge: 'start' | 'end'): { i: number; ch: number } | null {
  const elOf = (n: Node) => (n.nodeType === Node.TEXT_NODE ? n.parentElement : (n as Element))?.closest<HTMLElement>('p[data-i]') ?? null
  const inside = elOf(node)
  if (inside) {
    const pre = document.createRange()
    pre.setStart(inside, 0)
    pre.setEnd(node, off)
    return { i: Number(inside.dataset.i), ch: pre.toString().length }
  }
  // 문단 바깥(여백 등)을 눌러 시작/끝난 선택: 가까운 문단 가장자리로 맞춘다.
  if (node.nodeType !== Node.ELEMENT_NODE || !root.contains(node)) return null
  const kids = node.childNodes
  const pick = (n: Node | undefined, last: boolean): HTMLElement | null => {
    if (!n || n.nodeType !== Node.ELEMENT_NODE) return null
    const e = n as HTMLElement
    if (e.matches('p[data-i]')) return e
    const all = e.querySelectorAll<HTMLElement>('p[data-i]')
    return all.length ? all[last ? all.length - 1 : 0] : null
  }
  if (edge === 'start') {
    const p = pick(kids[Math.min(off, kids.length - 1)], false)
    return p ? { i: Number(p.dataset.i), ch: 0 } : null
  }
  const p = pick(kids[Math.max(0, off - 1)], true)
  return p ? { i: Number(p.dataset.i), ch: p.textContent?.length ?? 0 } : null
}

export const TxtView = forwardRef<ViewerHandle, ViewerProps>(function TxtView(
  { data, settings, highlights, initialLocator, onToc, onProgress, onToggleChrome, onSelection, onHighlightTap },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null)
  const parsed = useMemo(() => parseText(decodeText(data).text), [data])
  const offsets = useMemo(() => parsed.paragraphs.map((p) => p.offset), [parsed])
  const indexOfOffset = useMemo(() => new Map(offsets.map((o, i) => [o, i])), [offsets])
  const [hit, setHit] = useState<{ i: number; from: number; to: number } | null>(null)

  const blocks = useMemo(() => {
    const out: { start: number; items: Paragraph[] }[] = []
    for (let i = 0; i < parsed.paragraphs.length; i += BLOCK_SIZE) {
      out.push({ start: i, items: parsed.paragraphs.slice(i, i + BLOCK_SIZE) })
    }
    return out
  }, [parsed])

  // 하이라이트(와 검색 표시)를 문단별 칠할 구간으로 풀어 두고, 바뀐 블록만 다시 그리도록 블록별로 묶는다.
  const marksByBlock = useMemo(() => {
    const perPara = new Map<number, Mark[]>()
    const add = (i: number, m: Mark) => {
      if (m.to <= m.from) return
      const list = perPara.get(i)
      if (list) list.push(m)
      else perPara.set(i, [m])
    }
    for (const a of highlights) {
      const span = parseSpan(a.locator)
      if (!span) continue
      const i0 = indexOfOffset.get(span.s[0])
      const i1 = indexOfOffset.get(span.e[0])
      if (i0 === undefined || i1 === undefined || i1 < i0) continue
      for (let i = i0; i <= Math.min(i1, i0 + MAX_SPAN_PARAGRAPHS); i++) {
        const len = parsed.paragraphs[i].text.length
        add(i, { from: i === i0 ? span.s[1] : 0, to: i === i1 ? span.e[1] : len, id: a.id, color: a.color })
      }
    }
    if (hit) add(hit.i, { from: hit.from, to: hit.to, hit: true })
    const byBlock = new Map<number, Map<number, Mark[]>>()
    for (const [i, list] of perPara) {
      const start = Math.floor(i / BLOCK_SIZE) * BLOCK_SIZE
      let m = byBlock.get(start)
      if (!m) byBlock.set(start, (m = new Map()))
      m.set(i, list)
    }
    return byBlock
  }, [highlights, hit, indexOfOffset, parsed])

  // 화면 밖 블록은 높이를 추정값으로 두므로, 이동한 뒤 근처 블록이 실제로 그려지면서 목표가 밀린다.
  // 그래서 이동 후 몇 프레임 동안 목표 문단이 제자리에 오도록 보정한다. 사용자가 직접 스크롤하면 즉시 멈춘다.
  const jumpToken = useRef(0)
  const lastOffset = useRef(0)
  const scrollToOffset = (offset: number) => {
    const el = scroller.current
    if (!el || !offsets.length) return
    const target = el.querySelector<HTMLElement>(`[data-i="${lastIndexAtOrBefore(offsets, offset)}"]`)
    if (!target) return
    const token = ++jumpToken.current
    target.scrollIntoView({ block: 'start' })
    let stable = 0
    const step = (frame: number) => {
      if (jumpToken.current !== token) return
      if (frame > 60) return report()
      const wanted = el.getBoundingClientRect().top + SCROLL_MARGIN
      const delta = target.getBoundingClientRect().top - wanted
      if (Math.abs(delta) < 1.5) {
        if (++stable >= 4) return report()
      } else {
        stable = 0
        el.scrollTop += delta
      }
      requestAnimationFrame(() => step(frame + 1))
    }
    requestAnimationFrame(() => step(0))
  }
  const cancelJump = () => void jumpToken.current++

  const chapterAt = (offset: number) => [...parsed.chapters].reverse().find((c) => c.offset <= offset)?.label

  /**
   * 지금 화면에 걸쳐 있는 문단의 범위.
   * top: 맨 위 막대 아래에서 보이기 시작하는 문단(북마크를 새로 만들 때의 기준), first: 윗부분이 막대에 살짝 가려져도 아직 보이는 첫 문단
   */
  const visibleRange = (): { top: number; first: number; bottom: number } | null => {
    const el = scroller.current
    if (!el || !offsets.length) return null
    const hit0 = elementAtTop(el, '[data-i]')
    if (!hit0) return null
    const top = Number(hit0.dataset.i)
    const rect = el.getBoundingClientRect()
    const barBottom = rect.top + 54 // 상단 막대 높이 정도
    const paragraph = (i: number) => el.querySelector<HTMLElement>(`[data-i="${i}"]`)
    // content-visibility로 건너뛴 블록의 문단은 위치값이 엉뚱하게 나오므로, 위아래 순서가 맞고 높이가 있는 것만 믿는다.
    const topRect = hit0.getBoundingClientRect()
    let first = top
    for (let edge = topRect.top; first > 0; ) {
      const p = paragraph(first - 1)
      const pr = p?.getBoundingClientRect()
      if (!pr || pr.height === 0 || pr.bottom > edge + 1 || pr.bottom <= barBottom) break
      first--
      edge = pr.top
    }
    let bottom = top
    for (let i = top + 1, edge = topRect.bottom; i < offsets.length; i++) {
      const pr = paragraph(i)?.getBoundingClientRect()
      if (!pr || pr.height === 0 || pr.top < edge - 1 || pr.top >= rect.bottom) break
      bottom = i
      edge = pr.bottom
    }
    return { top, first, bottom }
  }

  useImperativeHandle(ref, () => ({
    goLeft: () => scroller.current?.scrollBy({ top: -scroller.current.clientHeight * 0.9, behavior: 'smooth' }),
    goRight: () => scroller.current?.scrollBy({ top: scroller.current.clientHeight * 0.9, behavior: 'smooth' }),
    goToToc: (item) => scrollToOffset(Number(item.id)),
    goToFraction: (f) => scrollToOffset(Math.floor(f * parsed.length)),

    goToLocator: (locator) => {
      if (locator.startsWith('{')) {
        try {
          const v = JSON.parse(locator)
          if (typeof v.o === 'number') {
            // 검색 결과: 찾은 글자를 표시하고 그 문단으로 이동
            const i = indexOfOffset.get(v.o)
            if (i !== undefined) setHit({ i, from: v.c, to: v.c + v.l })
            return scrollToOffset(v.o)
          }
          if (Array.isArray(v.s)) return scrollToOffset(v.s[0])
        } catch {
          /* 아래에서 무시 */
        }
        return
      }
      scrollToOffset(Number(locator) || 0)
    },

    bookmarkHere: (): BookmarkSpot | null => {
      const r = visibleRange()
      if (!r) return null
      const p = parsed.paragraphs[r.top]
      return { locator: String(p.offset), fraction: p.offset / parsed.length, label: chapterAt(p.offset), text: p.text.slice(0, 80) }
    },
    findBookmark: (list) => {
      const r = visibleRange()
      if (!r) return undefined
      const lo = offsets[r.first]
      const hi = offsets[r.bottom + 1] ?? Infinity
      return list.find((a) => {
        if (a.kind !== 'bookmark') return false
        const n = Number(a.locator)
        return n >= lo && n < hi
      })
    },

    captureSelection: (): NewHighlight | null => {
      const root = scroller.current
      const sel = window.getSelection()
      if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
      const range = sel.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return null
      let s = boundary(root, range.startContainer, range.startOffset, 'start')
      let e = boundary(root, range.endContainer, range.endOffset, 'end')
      if (!s || !e) return null
      // 문단 맨 앞(0)에서 끝나는 선택은 앞 문단 끝까지로 본다. (세 번 클릭해 문단 전체를 고른 경우)
      if (e.ch === 0 && e.i > s.i) e = { i: e.i - 1, ch: parsed.paragraphs[e.i - 1].text.length }
      if (e.i < s.i || (e.i === s.i && e.ch <= s.ch)) return null
      s = { i: s.i, ch: Math.min(s.ch, parsed.paragraphs[s.i].text.length) }
      const span: TxtSpan = { s: [offsets[s.i], s.ch], e: [offsets[e.i], e.ch] }
      const text = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 1000)
      if (!text) return null
      return { locator: JSON.stringify(span), fraction: offsets[s.i] / parsed.length, label: chapterAt(offsets[s.i]), text }
    },
    clearSelection: () => window.getSelection()?.removeAllRanges(),

    search: async (query, onHits, signal) => {
      const q = query.trim().toLowerCase()
      if (!q) return
      let found = 0
      let batch: SearchHit[] = []
      const flush = () => {
        if (batch.length) onHits(batch)
        batch = []
      }
      for (let i = 0; i < parsed.paragraphs.length; i++) {
        if (signal.aborted) return
        const text = parsed.paragraphs[i].text
        const lower = text.toLowerCase()
        // 일부 문자는 소문자로 바꾸면 길이가 달라져 위치가 어긋나므로 그때는 원문에서 찾는다.
        const hay = lower.length === text.length ? lower : text
        for (let from = hay.indexOf(q); from >= 0; from = hay.indexOf(q, from + q.length)) {
          const offset = parsed.paragraphs[i].offset
          batch.push({
            locator: JSON.stringify({ o: offset, c: from, l: q.length }),
            label: chapterAt(offset) ?? `${Math.round((offset / parsed.length) * 100)}%`,
            pre: (from > EXCERPT ? '…' : '') + text.slice(Math.max(0, from - EXCERPT), from),
            match: text.slice(from, from + q.length),
            post: text.slice(from + q.length, from + q.length + EXCERPT) + (from + q.length + EXCERPT < text.length ? '…' : ''),
          })
          if (++found >= SEARCH_MAX_HITS) return flush()
        }
        // 큰 책에서도 화면이 멈추지 않도록 주기적으로 쉬면서 지금까지의 결과를 보낸다.
        if (i % 3000 === 2999) {
          flush()
          await new Promise((r) => setTimeout(r))
        }
      }
      flush()
    },
    clearSearch: () => setHit(null),
  }))

  useEffect(() => {
    onToc(parsed.chapters.map((c) => ({ id: String(c.offset), label: c.label, depth: 0 })))
  }, [parsed, onToc])

  // 처음 위치로 이동
  useEffect(() => {
    if (initialLocator) scrollToOffset(Number(initialLocator) || 0)
    else report()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed])

  // 화면 맨 위에 보이는 문단의 글자 오프셋을 현재 위치로 본다.
  const report = () => {
    const el = scroller.current
    if (!el || !offsets.length) return
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    const hit0 = elementAtTop(el, '[data-i]')
    // 위치를 못 찾았을 때 맨 앞(0%)으로 보고하면 읽은 위치가 지워진다. 직전 값을 그대로 둔다.
    if (!atEnd && !hit0) return
    const idx = atEnd ? offsets.length - 1 : Number(hit0!.dataset.i)
    const offset = offsets[idx] ?? 0
    lastOffset.current = offset
    const fraction = atEnd ? 1 : offset / parsed.length
    onProgress({ fraction, label: chapterAt(offset), locator: String(offset) })
  }

  // 글자 크기·줄간격·여백·글꼴이 바뀌면 문단 높이가 달라지므로, 보던 문단이 그대로 맨 위에 오게 다시 맞춘다.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    scrollToOffset(lastOffset.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.fontSize, settings.lineHeight, settings.margin, settings.fontFamily])

  // 글 선택 알림 (선택이 바뀔 때마다 너무 자주 알리지 않도록 잠깐 모아서)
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

  const raf = useRef(0)
  const onScroll = () => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(report)
  }

  return (
    <div
      className="txt-scroller"
      ref={scroller}
      onScroll={onScroll}
      onWheel={cancelJump}
      onTouchStart={cancelJump}
      onPointerDown={cancelJump}
      onClick={(e) => {
        if (window.getSelection()?.toString()) return
        const mark = (e.target as HTMLElement).closest<HTMLElement>('mark.hl')
        if (mark?.dataset.aid) return onHighlightTap(mark.dataset.aid)
        const r = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - r.left) / r.width
        if (x < 0.25) scroller.current?.scrollBy({ top: -scroller.current.clientHeight * 0.9, behavior: 'smooth' })
        else if (x > 0.75) scroller.current?.scrollBy({ top: scroller.current.clientHeight * 0.9, behavior: 'smooth' })
        else onToggleChrome()
      }}
    >
      <article className="txt-body">
        {blocks.map((b) => (
          <Block key={b.start} start={b.start} items={b.items} marks={marksByBlock.get(b.start)} />
        ))}
      </article>
    </div>
  )
})
