import type { Annotation } from '../offline'

export type TocItem = {
  /** 뷰어 내부에서 이동에 쓰는 값 (href, 오프셋, 페이지 번호 등) */
  id: string
  label: string
  depth: number
}

export type Progress = {
  /** 0~1 */
  fraction: number
  /** 화면에 보여줄 위치 설명 (예: "12 / 340쪽", "3장") */
  label?: string
  /** 형식별 저장용 위치. 4단계(진행도 동기화)에서 서버에 저장한다. */
  locator: string
}

/** 모든 뷰어가 노출하는 조작 함수. 껍데기(Reader)가 탭/키보드/목차에서 호출한다. */
export type ViewerHandle = {
  /** 화면 왼쪽을 눌렀을 때 (세로쓰기/우철 책에서는 다음 쪽일 수 있다) */
  goLeft: () => void
  goRight: () => void
  goToToc: (item: TocItem) => void
  goToFraction: (fraction: number) => void
  /** 고정 레이아웃 전용: 'fit-page' | 'fit-width' | 배율 */
  setZoom?: (zoom: string) => void
  /** 북마크/하이라이트/검색 결과의 위치(locator)로 이동 */
  goToLocator: (locator: string) => void
  /** 지금 화면을 북마크할 때 저장할 정보. 책이 아직 열리는 중이면 null */
  bookmarkHere: () => BookmarkSpot | null
  /** 지금 화면 안에 들어 있는 북마크 */
  findBookmark: (bookmarks: Annotation[]) => Annotation | undefined
  /** 선택한 글을 하이라이트로 만들 때 필요한 정보 (선택이 없으면 null) */
  captureSelection?: () => NewHighlight | null
  /** 선택 해제 */
  clearSelection?: () => void
  /** 본문 검색. 결과가 나오는 대로 onHits로 넘기고, signal이 중단되면 멈춘다. */
  search?: (query: string, onHits: (hits: SearchHit[]) => void, signal: AbortSignal) => Promise<void>
  /** 검색 표시 지우기 */
  clearSearch?: () => void
}

export type BookmarkSpot = { locator: string; fraction: number; label?: string; text?: string }
export type NewHighlight = { locator: string; fraction: number; label?: string; text: string }
export type SearchHit = {
  /** 이동에 쓰는 위치 (goToLocator에 넘긴다) */
  locator: string
  /** 목록에 보여 줄 위치 설명 (장 제목, "12쪽") */
  label: string
  pre: string
  match: string
  post: string
}

/** 화면에서 글을 선택했을 때 위로 알리는 정보 */
export type SelectionInfo = { text: string }

import type { ReaderSettings } from '../settings'

export type ViewerProps = {
  data: ArrayBuffer
  settings: ReaderSettings
  fileName: string
  /** 처음 열 때 이동할 위치 (Progress.locator) */
  initialLocator?: string
  onToc: (items: TocItem[]) => void
  onProgress: (p: Progress) => void
  /** 화면 가운데를 눌렀을 때 (상단바/하단바 토글) */
  onToggleChrome: () => void
  onFixedLayout?: (fixed: boolean) => void
  /** 이 책의 하이라이트들. 뷰어가 본문 위에 그린다. */
  highlights: Annotation[]
  /** 글을 선택/해제했을 때 */
  onSelection: (s: SelectionInfo | null) => void
  /** 그려진 하이라이트를 눌렀을 때 */
  onHighlightTap: (id: string) => void
  onError: (message: string) => void
}
