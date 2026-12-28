import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
// foliate-js는 npm 패키지가 아니라 GitHub 커밋에 고정해서 설치한다. (package.json 참고)
import 'foliate-js/view.js'
import type { TocItem, ViewerHandle, ViewerProps } from './types'

/* eslint-disable @typescript-eslint/no-explicit-any */
type FoliateView = HTMLElement & Record<string, any>

type RawToc = { label: string; href: string; subitems?: RawToc[] }

export const EpubView = forwardRef<ViewerHandle, ViewerProps>(function EpubView(
  { data, fileName, initialLocator, onToc, onProgress, onToggleChrome, onFixedLayout, onError },
  ref,
) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<FoliateView | null>(null)
  // 콜백은 최신 값을 쓰되 뷰를 다시 만들지는 않는다.
  const cb = useRef({ onToc, onProgress, onToggleChrome, onFixedLayout, onError })
  cb.current = { onToc, onProgress, onToggleChrome, onFixedLayout, onError }

  useImperativeHandle(ref, () => ({
    goLeft: () => void view.current?.goLeft?.(),
    goRight: () => void view.current?.goRight?.(),
    goToToc: (item) => void view.current?.goTo(item.id),
    goToFraction: (f) => void view.current?.goToFraction(f),
    setZoom: (z) => view.current?.renderer?.setAttribute('zoom', z),
  }))

  useEffect(() => {
    const el = host.current
    if (!el) return
    let disposed = false
    const v = document.createElement('foliate-view') as FoliateView
    v.style.cssText = 'display:block;width:100%;height:100%'
    el.append(v)
    view.current = v

    // 책 본문(iframe) 안에서의 탭은 우리 문서로 올라오지 않으므로 직접 받아 처리한다.
    const onLoad = (e: Event) => {
      const doc: Document = (e as CustomEvent).detail.doc
      doc.addEventListener('click', (ev: MouseEvent) => {
        if ((ev.target as Element | null)?.closest('a[href]')) return // 링크는 라이브러리가 처리
        if (doc.getSelection()?.toString()) return
        const w = doc.defaultView?.innerWidth || 1
        // 가로 페이지 넘김 구조에서는 문서 좌표가 화면 폭과 다를 수 있어 화면 기준 비율로 판단한다.
        const frame = doc.defaultView?.frameElement as HTMLElement | null
        const rect = frame?.getBoundingClientRect()
        const x = rect ? (rect.left + ev.clientX - (el.getBoundingClientRect().left)) / el.clientWidth : ev.clientX / w
        if (x < 0.25) void v.goLeft?.()
        else if (x > 0.75) void v.goRight?.()
        else cb.current.onToggleChrome()
      })
      doc.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'ArrowLeft') void v.goLeft?.()
        else if (ev.key === 'ArrowRight') void v.goRight?.()
      })
    }
    v.addEventListener('load', onLoad)

    v.addEventListener('relocate', (e: Event) => {
      const d = (e as CustomEvent).detail
      cb.current.onProgress({
        fraction: typeof d.fraction === 'number' ? d.fraction : 0,
        label: d.tocItem?.label?.trim?.() || undefined,
        locator: d.cfi ?? '',
      })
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
        await v.init({ lastLocation: initialLocator || undefined, showTextStart: false })
      } catch (err) {
        if (!disposed) cb.current.onError(`EPUB을 열 수 없습니다. (${(err as Error)?.message ?? err})`)
      }
    })()

    return () => {
      disposed = true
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
