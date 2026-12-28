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
}

export type ViewerProps = {
  data: ArrayBuffer
  fileName: string
  /** 처음 열 때 이동할 위치 (Progress.locator) */
  initialLocator?: string
  onToc: (items: TocItem[]) => void
  onProgress: (p: Progress) => void
  /** 화면 가운데를 눌렀을 때 (상단바/하단바 토글) */
  onToggleChrome: () => void
  onFixedLayout?: (fixed: boolean) => void
  onError: (message: string) => void
}
