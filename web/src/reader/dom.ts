/**
 * 스크롤 영역(container) 맨 위쪽에 보이는 요소(selector)를 찾는다.
 * 상단바 같은 오버레이가 그 위를 덮고 있어도 그 아래 쌓인 본문을 찾도록 elementsFromPoint를 쓴다.
 */
export function elementAtTop(container: HTMLElement, selector: string, offsetY = 64): HTMLElement | null {
  const r = container.getBoundingClientRect()
  // 문단 사이 빈틈에 걸리면 요소가 없으므로, 조금씩 아래로 내려가며 처음 만나는 요소를 쓴다.
  // (빈틈에서 "없음"으로 처리하면 호출한 쪽이 맨 앞으로 착각해 읽은 위치가 0%로 저장될 수 있다)
  for (const dy of [0, 6, 12, 20, 30, 44, 64]) {
    for (const el of document.elementsFromPoint(r.left + r.width / 2, r.top + offsetY + dy)) {
      const hit = (el as HTMLElement).closest?.(selector) as HTMLElement | null
      if (hit && container.contains(hit)) return hit
    }
  }
  return null
}
