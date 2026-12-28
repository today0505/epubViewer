/**
 * 스크롤 영역(container) 맨 위쪽에 보이는 요소(selector)를 찾는다.
 * 상단바 같은 오버레이가 그 위를 덮고 있어도 그 아래 쌓인 본문을 찾도록 elementsFromPoint를 쓴다.
 */
export function elementAtTop(container: HTMLElement, selector: string, offsetY = 64): HTMLElement | null {
  const r = container.getBoundingClientRect()
  for (const el of document.elementsFromPoint(r.left + r.width / 2, r.top + offsetY)) {
    const hit = (el as HTMLElement).closest?.(selector) as HTMLElement | null
    if (hit && container.contains(hit)) return hit
  }
  return null
}
