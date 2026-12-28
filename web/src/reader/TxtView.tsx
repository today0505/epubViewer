import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { elementAtTop } from './dom'
import { decodeText, lastIndexAtOrBefore, parseText } from './txt'
import type { ViewerHandle, ViewerProps } from './types'

const SCROLL_MARGIN = 56 // styles.css의 .txt-body p { scroll-margin-top }와 같은 값
const BLOCK_SIZE = 40 // 문단 40개씩 묶어 content-visibility로 화면 밖 렌더링 비용을 줄인다

export const TxtView = forwardRef<ViewerHandle, ViewerProps>(function TxtView(
  { data, initialLocator, onToc, onProgress, onToggleChrome },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null)
  const parsed = useMemo(() => parseText(decodeText(data).text), [data])
  const offsets = useMemo(() => parsed.paragraphs.map((p) => p.offset), [parsed])

  const blocks = useMemo(() => {
    const out: { start: number; items: typeof parsed.paragraphs }[] = []
    for (let i = 0; i < parsed.paragraphs.length; i += BLOCK_SIZE) {
      out.push({ start: i, items: parsed.paragraphs.slice(i, i + BLOCK_SIZE) })
    }
    return out
  }, [parsed])

  // 화면 밖 블록은 높이를 추정값으로 두므로, 이동한 뒤 근처 블록이 실제로 그려지면서 목표가 밀린다.
  // 그래서 이동 후 몇 프레임 동안 목표 문단이 제자리에 오도록 보정한다. 사용자가 직접 스크롤하면 즉시 멈춘다.
  const jumpToken = useRef(0)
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

  useImperativeHandle(ref, () => ({
    goLeft: () => scroller.current?.scrollBy({ top: -scroller.current.clientHeight * 0.9, behavior: 'smooth' }),
    goRight: () => scroller.current?.scrollBy({ top: scroller.current.clientHeight * 0.9, behavior: 'smooth' }),
    goToToc: (item) => scrollToOffset(Number(item.id)),
    goToFraction: (f) => scrollToOffset(Math.floor(f * parsed.length)),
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
    const hit = elementAtTop(el, '[data-i]')
    const idx = atEnd ? offsets.length - 1 : hit ? Number(hit.dataset.i) : 0
    const offset = offsets[idx] ?? 0
    const fraction = atEnd ? 1 : offset / parsed.length
    const chapter = [...parsed.chapters].reverse().find((c) => c.offset <= offset)
    onProgress({ fraction, label: chapter?.label, locator: String(offset) })
  }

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
        const r = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - r.left) / r.width
        if (x < 0.25) scroller.current?.scrollBy({ top: -scroller.current.clientHeight * 0.9, behavior: 'smooth' })
        else if (x > 0.75) scroller.current?.scrollBy({ top: scroller.current.clientHeight * 0.9, behavior: 'smooth' })
        else onToggleChrome()
      }}
    >
      <article className="txt-body">
        {blocks.map((b) => (
          <div className="txt-block" key={b.start}>
            {b.items.map((p, j) => (
              <p key={p.offset} data-i={b.start + j}>
                {p.text}
              </p>
            ))}
          </div>
        ))}
      </article>
    </div>
  )
})
