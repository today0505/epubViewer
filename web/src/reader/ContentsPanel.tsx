import type { Annotation } from '../annotations'
import type { SearchHit, TocItem } from './types'

export type PanelTab = 'toc' | 'marks' | 'notes' | 'search'

type Props = {
  tab: PanelTab
  onTab: (t: PanelTab) => void
  onClose: () => void
  toc: TocItem[]
  onToc: (t: TocItem) => void
  bookmarks: Annotation[]
  highlights: Annotation[]
  onGo: (locator: string) => void
  onRemove: (id: string) => void
  onEdit: (id: string) => void
  query: string
  onQuery: (q: string) => void
  hits: SearchHit[]
  searching: boolean
  /** 마지막으로 검색한 말 */
  searched: string
  canSearch: boolean
  onSearch: () => void
  onClearSearch: () => void
}

const when = (t: number) => new Date(t).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })

/** 목차 · 북마크 · 메모(하이라이트) · 검색을 한 패널에 모은 것 */
export function ContentsPanel(p: Props) {
  const tabs: [PanelTab, string][] = [
    ['toc', '목차'],
    ['marks', `북마크 ${p.bookmarks.length}`],
    ['notes', `메모 ${p.highlights.length}`],
    ['search', '검색'],
  ]
  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <nav className="toc panel" onMouseDown={(e) => e.stopPropagation()} aria-label="목차와 북마크">
        <div className="panel-tabs" role="tablist">
          {tabs.map(([t, label]) => (
            <button key={t} role="tab" aria-selected={p.tab === t} className={`ptab ${p.tab === t ? 'on' : ''}`} onClick={() => p.onTab(t)}>
              {label}
            </button>
          ))}
          <button className="ghost" onClick={p.onClose} aria-label="닫기">
            ✕
          </button>
        </div>

        {p.tab === 'toc' &&
          (p.toc.length ? (
            <ul>
              {p.toc.map((t, i) => (
                <li key={`${t.id}-${i}`} style={{ paddingLeft: 8 + t.depth * 16 }}>
                  <button className="ghost row-btn" onClick={() => p.onToc(t)}>
                    {t.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="panel-empty">이 책에는 목차가 없어요.</p>
          ))}

        {p.tab === 'marks' &&
          (p.bookmarks.length ? (
            <ul>
              {p.bookmarks.map((a) => (
                <li key={a.id} className="item">
                  <button className="ghost row-btn" onClick={() => p.onGo(a.locator)}>
                    <span className="item-label">{a.label || `${Math.round(a.fraction * 100)}%`}</span>
                    {a.text && <span className="item-text">{a.text}</span>}
                    <span className="item-meta">{when(a.createdAt)}</span>
                  </button>
                  <button className="ghost danger-x" aria-label="북마크 지우기" onClick={() => p.onRemove(a.id)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="panel-empty">북마크가 없어요. 위쪽 ☆를 누르면 지금 보는 곳을 북마크해요.</p>
          ))}

        {p.tab === 'notes' &&
          (p.highlights.length ? (
            <ul>
              {p.highlights.map((a) => (
                <li key={a.id} className="item">
                  <button className="ghost row-btn" onClick={() => p.onGo(a.locator)}>
                    <span className="item-label">{a.label || `${Math.round(a.fraction * 100)}%`}</span>
                    <span className="item-text quote" style={{ borderLeftColor: a.color }}>
                      {a.text}
                    </span>
                    {a.note && <span className="item-note">{a.note}</span>}
                    <span className="item-meta">{when(a.createdAt)}</span>
                  </button>
                  <button className="ghost" aria-label="편집" onClick={() => p.onEdit(a.id)}>
                    편집
                  </button>
                  <button className="ghost danger-x" aria-label="하이라이트 지우기" onClick={() => p.onRemove(a.id)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="panel-empty">하이라이트가 없어요. 글을 길게 눌러(PC는 드래그) 선택한 뒤 색을 고르세요.</p>
          ))}

        {p.tab === 'search' && (
          <div className="search">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                p.onSearch()
              }}
            >
              <input className="text" type="search" placeholder="책 안에서 찾기" value={p.query} onChange={(e) => p.onQuery(e.target.value)} aria-label="검색어" autoFocus enterKeyHint="search" />
              <button type="submit" disabled={!p.query.trim() || !p.canSearch}>
                찾기
              </button>
            </form>
            {p.searched && (
              <p className="panel-status" role="status">
                {p.searching ? `‘${p.searched}’ 찾는 중… ` : ''}
                {p.hits.length ? `${p.hits.length}${p.hits.length >= 300 ? '개 이상' : '개'}` : p.searching ? '' : `‘${p.searched}’에 대한 결과가 없어요.`}
                {(p.hits.length > 0 || p.searching) && (
                  <button className="ghost small" onClick={p.onClearSearch}>
                    지우기
                  </button>
                )}
              </p>
            )}
            <ul>
              {p.hits.map((h, i) => (
                <li key={`${h.locator}-${i}`}>
                  <button className="ghost row-btn" onClick={() => p.onGo(h.locator)}>
                    <span className="item-label">{h.label}</span>
                    <span className="item-text">
                      {h.pre}
                      <mark className="hit">{h.match}</mark>
                      {h.post}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </nav>
    </div>
  )
}
