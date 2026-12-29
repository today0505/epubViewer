import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  rectSortingStrategy,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { api, ApiError, isOffline, type Book, type Shelf } from './api'
import { offline } from './offline'
import { flushAllDirty } from './reader/sync'
import { flushAllDirtyAnnotations } from './annotations'
import { errorText, explain } from './text'
import { ShelfEditor, ShelfPicker } from './ShelfDialogs'
import { Reader } from './reader/Reader'

const MAX_BYTES = 50 * 1024 * 1024
/** 이 이상 읽으면 완독으로 본다 (마지막 쪽 바로 앞까지 와도 끝난 것으로 친다) */
const FINISHED_AT = 0.98
const isFinished = (b: Book) => (b.progress?.fraction ?? 0) >= FINISHED_AT
const isReading = (b: Book) => !b.unread && !isFinished(b)
const smartLabels: Record<string, string> = { unread: '안 읽음', reading: '읽는 중', finished: '완독' }
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)}MB`
/** 'all' | 'unread' | 'reading' | 'finished' | 책장 id */
type View = string

export function Library({ onLogout }: { onLogout: () => void }) {
  const [books, setBooks] = useState<Book[]>([])
  const [shelves, setShelves] = useState<Shelf[]>([])
  const [view, setView] = useState<View>('all')
  const [message, setMessage] = useState('')
  const [uploading, setUploading] = useState(false)
  const [editing, setEditing] = useState<Shelf | 'new' | null>(null)
  const [pickerFor, setPickerFor] = useState<string | null>(null)
  const [reading, setReading] = useState<Book | null>(null)
  const [offlineMode, setOfflineMode] = useState(false)
  // 모바일 전용 화면 상태: 책장 목록 서랍, 더보기 메뉴, 책 편집 모드
  const [drawer, setDrawer] = useState(false)
  const [menu, setMenu] = useState<'top' | 'sub' | null>(null)
  const [bookEdit, setBookEdit] = useState(false)
  const [cached, setCached] = useState<{ ids: Set<string>; bytes: number }>({ ids: new Set(), bytes: 0 })
  const input = useRef<HTMLInputElement>(null)

  // 마우스는 살짝 끌면, 터치는 길게 눌러야 드래그가 시작된다 (스크롤과 구분).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const loadCached = useCallback(async () => {
    const f = await offline.listFiles().catch(() => ({ ids: [] as string[], bytes: 0 }))
    setCached({ ids: new Set(f.ids), bytes: f.bytes })
  }, [])

  /** 서버에 아직 못 올린 내 기록(오프라인으로 읽은 것)을 목록에 반영한다. */
  const mergeLocal = async (list: Book[]): Promise<Book[]> => {
    const local = new Map((await offline.allProgress().catch(() => [])).map((p) => [p.bookId, p]))
    return list.map((b) => {
      const l = local.get(b.id)
      if (!l?.dirty) return b
      return { ...b, unread: false, progress: { fraction: l.fraction, updatedAt: l.localUpdatedAt } }
    })
  }

  const refresh = useCallback(async () => {
    try {
      // 오프라인으로 읽어 둔 기록부터 올린다 (오래 걸리면 기다리지 않는다)
      await Promise.race([Promise.all([flushAllDirty(), flushAllDirtyAnnotations()]), new Promise((r) => setTimeout(r, 2500))]).catch(() => undefined)
      const [b, s] = await Promise.all([api.listBooks(), api.listShelves()])
      setBooks(await mergeLocal(b.books))
      setShelves(s.shelves)
      setOfflineMode(false)
      void offline.putMeta('library', { books: b.books, shelves: s.shelves }).catch(() => undefined)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onLogout()
      if (isOffline(e)) {
        // 서버에 닿지 않으면 마지막으로 본 서재를 보여 준다.
        const saved = await offline.getMeta<{ books: Book[]; shelves: Shelf[] }>('library').catch(() => undefined)
        if (saved) {
          setBooks(await mergeLocal(saved.books))
          setShelves(saved.shelves)
        }
        setOfflineMode(true)
      }
    }
    void loadCached()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onLogout, loadCached])

  // 네트워크가 돌아오면 자동으로 다시 맞춘다
  useEffect(() => {
    const on = () => void refresh()
    window.addEventListener('online', on)
    return () => window.removeEventListener('online', on)
  }, [refresh])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const bookById = useMemo(() => new Map(books.map((b) => [b.id, b])), [books])
  const shelf = shelves.find((s) => s.id === view)
  // 존재하지 않는 책장이 선택되어 있으면(다른 기기에서 삭제 등) 전체로 돌아간다.
  useEffect(() => {
    if (view !== 'all' && !(view in smartLabels) && !shelf && shelves.length + books.length > 0) setView('all')
  }, [view, shelf, shelves.length, books.length])

  const visible: Book[] =
    view === 'all'
      ? books
      : view === 'unread'
        ? books.filter((b) => b.unread)
        : view === 'reading'
          ? books.filter(isReading)
          : view === 'finished'
            ? books.filter(isFinished)
            : (shelf?.bookIds.map((id) => bookById.get(id)).filter((b): b is Book => !!b) ?? [])

  const unreadTotal = books.filter((b) => b.unread).length
  const readingTotal = books.filter(isReading).length
  const finishedTotal = books.filter(isFinished).length
  const unreadIn = (s: Shelf) => s.bookIds.filter((id) => bookById.get(id)?.unread).length

  // ----- 책 -----
  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    const notes: string[] = []
    for (const file of Array.from(files)) {
      if (file.size > MAX_BYTES) {
        notes.push(`${file.name}: ${errorText.too_large}`)
        continue
      }
      try {
        const r = await api.uploadBook(file)
        if (r.duplicate) notes.push(`${file.name}: 이미 있는 책이에요.`)
        // 책장을 보고 있을 때 올린 책은 그 책장에도 바로 담는다.
        else if (shelf) await api.addToShelf(shelf.id, r.book.id)
      } catch (e) {
        notes.push(`${file.name}: ${explain(e)}`)
      }
    }
    setMessage(notes.join('\n'))
    setUploading(false)
    if (input.current) input.current.value = ''
    await refresh()
  }

  // 읽기 화면은 브라우저 기록에 한 칸을 쌓는다. 그래서 뒤로가기(Android 뒤로 버튼 포함)가 서재로 돌아오기가 된다.
  const open = (book: Book) => {
    if (offlineMode && !cached.ids.has(book.id)) {
      setMessage(`"${book.title}"은(는) 이 기기에 저장되어 있지 않아 오프라인에서는 열 수 없어요.`)
      return
    }
    history.pushState({ reading: book.id }, '')
    setReading(book)
  }
  const closeReader = useCallback(() => {
    if (history.state?.reading) history.back()
    else setReading(null)
  }, [])
  useEffect(() => {
    const onPop = () => {
      setReading(null)
      void refresh() // 읽는 동안 바뀐 "안 읽음" 상태를 반영
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [refresh])

  const remove = async (book: Book) => {
    if (!confirm(`"${book.title}"을(를) 삭제할까요? 모든 책장에서도 빠집니다.`)) return
    await api.deleteBook(book.id)
    await refresh()
  }

  // ----- 책장 -----
  const saveShelf = async (name: string, color: string) => {
    if (editing === 'new') {
      const { shelf: created } = await api.createShelf(name, color)
      setShelves((prev) => [...prev, created])
      setView(created.id)
    } else if (editing) {
      await api.updateShelf(editing.id, { name, color })
      setShelves((prev) => prev.map((s) => (s.id === editing.id ? { ...s, name, color } : s)))
    }
  }

  const deleteShelf = async () => {
    if (!editing || editing === 'new') return
    await api.deleteShelf(editing.id)
    setShelves((prev) => prev.filter((s) => s.id !== editing.id))
    setView('all')
  }

  const toggleMembership = (shelfId: string, bookId: string, on: boolean) => {
    setShelves((prev) =>
      prev.map((s) =>
        s.id !== shelfId
          ? s
          : { ...s, bookIds: on ? (s.bookIds.includes(bookId) ? s.bookIds : [...s.bookIds, bookId]) : s.bookIds.filter((id) => id !== bookId) },
      ),
    )
    const call = on ? api.addToShelf(shelfId, bookId) : api.removeFromShelf(shelfId, bookId)
    call.catch(() => void refresh())
  }

  const onTabsDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const from = shelves.findIndex((s) => s.id === active.id)
    const to = shelves.findIndex((s) => s.id === over.id)
    if (from < 0 || to < 0) return
    const next = arrayMove(shelves, from, to)
    setShelves(next)
    api.reorderShelves(next.map((s) => s.id)).catch(() => void refresh())
  }

  const onBooksDragEnd = ({ active, over }: DragEndEvent) => {
    if (!shelf || !over || active.id === over.id) return
    const ids = visible.map((b) => b.id)
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    const next = arrayMove(ids, from, to)
    setShelves((prev) => prev.map((s) => (s.id === shelf.id ? { ...s, bookIds: next } : s)))
    api.setShelfBooks(shelf.id, next).catch(() => void refresh())
  }

  const pickerBook = pickerFor ? bookById.get(pickerFor) : undefined
  const sortable = !!shelf

  if (reading) return <Reader book={reading} onClose={closeReader} />

  const viewName = shelf ? shelf.name : view === 'all' ? '기본 책장' : (smartLabels[view] ?? '기본 책장')
  const pick = (v: View) => {
    setView(v)
    setDrawer(false)
    setBookEdit(false)
  }
  const clearStorage = async () => {
    setMenu(null)
    if (!confirm(`이 기기에 저장된 책 ${cached.ids.size}권(${mb(cached.bytes)})을 지울까요?\n서버의 책과 읽은 위치는 그대로이고, 다시 열면 내려받습니다.`)) return
    await offline.clearFiles()
    await loadCached()
  }
  const logout = async () => {
    await api.logout().catch(() => undefined)
    localStorage.removeItem('sr_authed')
    onLogout()
  }

  const cards = visible.map((b) => (
    <BookCard key={b.id} book={b} sortable={sortable} saved={cached.ids.has(b.id)} dim={offlineMode && !cached.ids.has(b.id)} onOpen={open} onShelves={() => setPickerFor(b.id)} onDelete={remove} />
  ))

  return (
    <main className="library">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".epub,.pdf,.txt,application/epub+zip,application/pdf,text/plain"
        onChange={(e) => upload(e.target.files)}
      />
      <div className="m-only m-top">
        <h1>
          내 서재 {unreadTotal > 0 && <span className="dot" title={`안 읽은 책 ${unreadTotal}권`} />}
        </h1>
        <button className="icon" aria-label="책 추가" disabled={uploading} onClick={() => input.current?.click()}>
          <Icon k="plus" />
        </button>
        <button className="icon" aria-label="더보기" onClick={() => setMenu(menu === 'top' ? null : 'top')}>
          <Icon k="kebab" />
        </button>
        {menu === 'top' && (
          <>
            <div className="menu-scrim" onClick={() => setMenu(null)} />
            <ul className="popmenu" role="menu">
              {cached.ids.size > 0 && (
                <li>
                  <button role="menuitem" onClick={clearStorage}>
                    저장 공간 비우기 <span className="count">{mb(cached.bytes)}</span>
                  </button>
                </li>
              )}
              <li>
                <button role="menuitem" onClick={logout}>
                  로그아웃
                </button>
              </li>
            </ul>
          </>
        )}
      </div>
      <div className="m-only m-sub">
        <button className="icon" aria-label="책장 목록" onClick={() => setDrawer(true)}>
          <Icon k="menu" />
          {unreadTotal > 0 && <span className="dot corner-sm" />}
        </button>
        <strong className="m-name">{viewName}</strong>
        <span className="m-count">{visible.length}</span>
        <span className="spacer" />
        {visible.length > 0 && (
          <button className={`text-btn ${bookEdit ? 'on' : ''}`} onClick={() => setBookEdit(!bookEdit)}>
            {bookEdit ? '완료' : '편집'}
          </button>
        )}
        <button className="icon" aria-label="더보기" onClick={() => setMenu(menu === 'sub' ? null : 'sub')}>
          <Icon k="kebab" />
        </button>
        {menu === 'sub' && (
          <>
            <div className="menu-scrim" onClick={() => setMenu(null)} />
            <ul className="popmenu sub" role="menu">
              {shelf && (
                <li>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setMenu(null)
                      setEditing(shelf)
                    }}
                  >
                    책장 편집
                  </button>
                </li>
              )}
              <li>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    setEditing('new')
                  }}
                >
                  새 책장 추가
                </button>
              </li>
            </ul>
          </>
        )}
      </div>
      {shelf && shelf.bookIds.length > 1 && <p className="m-only m-hint">책을 길게 눌러 순서를 바꿀 수 있어요</p>}

      <header className="desk">
        <h1>
          내 서재 {unreadTotal > 0 && <span className="dot" title={`안 읽은 책 ${unreadTotal}권`} />}
        </h1>
        <div className="actions">
          <button onClick={() => input.current?.click()} disabled={uploading}>
            {uploading ? '업로드 중…' : '책 추가'}
          </button>
          {cached.ids.size > 0 && (
            <button
              className="ghost small"
              title="이 기기에 저장된 책 파일을 지웁니다. 서버의 책과 읽은 기록은 그대로 남습니다."
              onClick={async () => {
                if (!confirm(`이 기기에 저장된 책 ${cached.ids.size}권(${mb(cached.bytes)})을 지울까요?\n서버의 책과 읽은 위치는 그대로이고, 다시 열면 내려받습니다.`)) return
                await offline.clearFiles()
                await loadCached()
              }}
            >
              저장 공간 {mb(cached.bytes)}
            </button>
          )}
          <button
            className="ghost"
            onClick={async () => {
              await api.logout().catch(() => undefined)
              localStorage.removeItem('sr_authed')
              onLogout()
            }}
          >
            로그아웃
          </button>
        </div>
      </header>

      <nav className="tabs desk" aria-label="책장">
        <button className={`tab ${view === 'all' ? 'on' : ''}`} onClick={() => setView('all')}>
          전체 <span className="count">{books.length}</span>
        </button>
        <button className={`tab ${view === 'unread' ? 'on' : ''}`} onClick={() => setView('unread')}>
          안 읽음
          {unreadTotal > 0 && <span className="count red">{unreadTotal}</span>}
        </button>
        <button className={`tab ${view === 'reading' ? 'on' : ''}`} onClick={() => setView('reading')}>
          읽는 중 <span className="count">{readingTotal}</span>
        </button>
        <button className={`tab ${view === 'finished' ? 'on' : ''}`} onClick={() => setView('finished')}>
          완독 <span className="count">{finishedTotal}</span>
        </button>
        <span className="sep" />
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onTabsDragEnd}>
          <SortableContext items={shelves.map((s) => s.id)} strategy={horizontalListSortingStrategy}>
            {shelves.map((s) => (
              <ShelfTab key={s.id} shelf={s} active={view === s.id} unread={unreadIn(s)} onSelect={() => setView(s.id)} />
            ))}
          </SortableContext>
        </DndContext>
        <button className="tab add" onClick={() => setEditing('new')}>
          + 책장
        </button>
      </nav>

      {shelf && (
        <div className="shelf-head desk">
          <strong style={{ borderColor: shelf.color }}>{shelf.name}</strong>
          <span className="hint">
            {shelf.bookIds.length > 1 ? '책을 길게 눌러(PC는 끌어서) 순서를 바꿀 수 있어요' : ''}
          </span>
          <button className="ghost small" onClick={() => setEditing(shelf)}>
            책장 편집
          </button>
        </div>
      )}

      {offlineMode && <p className="offline-banner">서버에 연결할 수 없어 마지막으로 불러온 서재를 보여 주고 있어요. 이 기기에 저장된 책만 열 수 있습니다.</p>}
      {message && <pre className="message">{message}</pre>}

      {visible.length === 0 ? (
        <p className="empty">
          {view === 'all'
            ? '아직 책이 없어요. “책 추가”로 epub, pdf, txt 파일을 올려 보세요.'
            : view === 'unread'
              ? '안 읽은 책이 없어요.'
              : view === 'reading'
                ? '읽는 중인 책이 없어요.'
                : view === 'finished'
                  ? '아직 다 읽은 책이 없어요.'
                  : '이 책장은 비어 있어요. 책 카드의 “책장” 버튼으로 담거나, 이 책장에서 바로 책을 추가해 보세요.'}
        </p>
      ) : sortable ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onBooksDragEnd}>
          <SortableContext items={visible.map((b) => b.id)} strategy={rectSortingStrategy}>
            <ul className={`grid ${bookEdit ? 'book-edit' : ''}`}>{cards}</ul>
          </SortableContext>
        </DndContext>
      ) : (
        <ul className={`grid ${bookEdit ? 'book-edit' : ''}`}>{cards}</ul>
      )}

      {drawer && (
        <ShelfDrawer
          view={view}
          shelves={shelves}
          sensors={sensors}
          counts={{ all: books.length, unread: unreadTotal, reading: readingTotal, finished: finishedTotal }}
          unreadIn={unreadIn}
          onPick={pick}
          onClose={() => setDrawer(false)}
          onAdd={() => {
            setDrawer(false)
            setEditing('new')
          }}
          onEdit={(sh) => {
            setDrawer(false)
            setEditing(sh)
          }}
          onDragEnd={onTabsDragEnd}
        />
      )}
      {editing && (
        <ShelfEditor
          shelf={editing === 'new' ? undefined : editing}
          onSave={saveShelf}
          onDelete={editing === 'new' ? undefined : deleteShelf}
          onClose={() => setEditing(null)}
        />
      )}
      {pickerBook && (
        <ShelfPicker
          book={pickerBook}
          shelves={shelves}
          onToggle={(shelfId, on) => toggleMembership(shelfId, pickerBook.id, on)}
          onClose={() => setPickerFor(null)}
        />
      )}
    </main>
  )
}

function ShelfTab({
  shelf,
  active,
  unread,
  onSelect,
}: {
  shelf: Shelf
  active: boolean
  unread: number
  onSelect: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: shelf.id })
  return (
    <button
      ref={setNodeRef}
      className={`tab ${active ? 'on' : ''} ${isDragging ? 'dragging' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition, borderBottomColor: shelf.color }}
      onClick={onSelect}
      {...attributes}
      {...listeners}
    >
      {shelf.name}
      {unread > 0 && (
        <span className="count red" title={`안 읽은 책 ${unread}권`}>
          {unread}
        </span>
      )}
    </button>
  )
}

function BookCard({
  book,
  sortable,
  saved,
  dim,
  onOpen,
  onShelves,
  onDelete,
}: {
  book: Book
  sortable: boolean
  /** 이 기기에 파일이 저장되어 있는가 */
  saved: boolean
  /** 오프라인이라 지금은 열 수 없는 책 */
  dim: boolean
  onOpen: (b: Book) => void
  onShelves: () => void
  onDelete: (b: Book) => void
}) {
  const fraction = book.progress?.fraction ?? 0
  const body = (
    <>
      <button className={`cover ${dim ? 'dim' : ''}`} onClick={() => onOpen(book)}>
        <span className={`badge ${book.format}`}>{book.format.toUpperCase()}</span>
        {saved && <span className="saved" title="이 기기에 저장됨">●</span>}
        <span className="cover-title">{book.title}</span>
        {book.unread && <span className="dot corner" aria-label="안 읽음" />}
        {fraction >= FINISHED_AT ? (
          <span className="done-badge">완독</span>
        ) : (
          fraction > 0 && (
            <span className="pbar" role="progressbar" aria-valuenow={Math.round(fraction * 100)}>
              <span style={{ width: `${Math.round(fraction * 100)}%` }} />
            </span>
          )
        )}
      </button>
      <div className="meta">
        <span className="title">{book.title}</span>
        <span className="row">
          <button className="ghost small" onClick={onShelves}>
            책장
          </button>
          <button className="ghost small" onClick={() => onDelete(book)}>
            삭제
          </button>
        </span>
      </div>
    </>
  )
  return sortable ? <SortableItem id={book.id}>{body}</SortableItem> : <li>{body}</li>
}

function SortableItem({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <li
      ref={setNodeRef}
      className={isDragging ? 'dragging' : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      {children}
    </li>
  )
}

function Icon({ k }: { k: 'menu' | 'kebab' | 'plus' | 'check' | 'chevron' }) {
  const common = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (k === 'menu') return <svg {...common}><path d="M4 7h16M4 12h16M4 17h16" /></svg>
  if (k === 'plus') return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>
  if (k === 'check') return <svg {...common}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  if (k === 'chevron') return <svg {...common}><path d="M6 15l6-6 6 6" /></svg>
  return (
    <svg {...common} fill="currentColor" stroke="none">
      <circle cx="12" cy="5" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="12" cy="19" r="1.8" />
    </svg>
  )
}

/** 모바일 책장 목록: 전체 화면 서랍. 기본 책장, 자동 책장, 내 책장(접었다 펼침)이 있다. */
function ShelfDrawer({
  view,
  shelves,
  sensors,
  counts,
  unreadIn,
  onPick,
  onClose,
  onAdd,
  onEdit,
  onDragEnd,
}: {
  view: View
  shelves: Shelf[]
  sensors: ReturnType<typeof useSensors>
  counts: { all: number; unread: number; reading: number; finished: number }
  unreadIn: (s: Shelf) => number
  onPick: (v: View) => void
  onClose: () => void
  onAdd: () => void
  onEdit: (s: Shelf) => void
  onDragEnd: (e: DragEndEvent) => void
}) {
  const [edit, setEdit] = useState(false)
  const [open, setOpen] = useState(true)
  useEffect(() => {
    // 서랍이 열린 동안 뒤로가기는 서랍만 닫는다.
    history.pushState({ drawer: true }, '')
    const onPop = () => onClose()
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (history.state?.drawer) history.back()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const row = (id: View, label: string, count: number, red = false) => (
    <li key={id}>
      <button className={`d-row ${view === id ? 'on' : ''}`} onClick={() => onPick(id)}>
        <span className="d-check">{view === id && <Icon k="check" />}</span>
        <span className="d-name">{label}</span>
        <span className={`count ${red && count > 0 ? 'red' : ''}`}>{count}</span>
      </button>
    </li>
  )
  return (
    <div className="drawer" role="dialog" aria-label="책장 목록">
      <div className="d-head">
        <button className="icon" aria-label="닫기" onClick={onClose}>
          <Icon k="menu" />
        </button>
        <strong>책장 목록</strong>
        <span className="spacer" />
        <button className={`text-btn ${edit ? 'on' : ''}`} onClick={() => setEdit(!edit)}>
          {edit ? '완료' : '편집'}
        </button>
      </div>
      <div className="d-body">
        <ul className="d-list">{row('all', '기본 책장', counts.all)}</ul>
        <div className="d-section">자동 책장</div>
        <ul className="d-list">
          {row('unread', '안 읽음', counts.unread, true)}
          {row('reading', '읽는 중', counts.reading)}
          {row('finished', '완독', counts.finished)}
        </ul>
        <button className="d-section toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>내 책장</span>
          <span className={`chev ${open ? '' : 'closed'}`}>
            <Icon k="chevron" />
          </span>
        </button>
        {open && (
          <ul className="d-list">
            <li>
              <button className="d-row add" onClick={onAdd}>
                <span className="d-check">
                  <Icon k="plus" />
                </span>
                <span className="d-name">새 책장 추가</span>
              </button>
            </li>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={shelves.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                {shelves.map((s) => (
                  <DrawerShelf key={s.id} shelf={s} active={view === s.id} unread={unreadIn(s)} edit={edit} onPick={() => onPick(s.id)} onEdit={() => onEdit(s)} />
                ))}
              </SortableContext>
            </DndContext>
          </ul>
        )}
        {shelves.length > 1 && open && <p className="d-hint">책장을 길게 눌러 순서를 바꿀 수 있어요</p>}
      </div>
    </div>
  )
}

function DrawerShelf({ shelf, active, unread, edit, onPick, onEdit }: { shelf: Shelf; active: boolean; unread: number; edit: boolean; onPick: () => void; onEdit: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: shelf.id })
  return (
    <li ref={setNodeRef} className={isDragging ? 'dragging' : undefined} style={{ transform: CSS.Translate.toString(transform), transition }} {...attributes} {...listeners}>
      <div className={`d-row ${active ? 'on' : ''}`}>
        <button className="d-main" onClick={onPick}>
          <span className="d-check">{active && <Icon k="check" />}</span>
          <span className="d-bar" style={{ background: shelf.color }} />
          <span className="d-name">{shelf.name}</span>
          <span className="count">{shelf.bookIds.length}</span>
          {unread > 0 && <span className="count red">{unread}</span>}
        </button>
        {edit && (
          <button className="text-btn" onClick={onEdit}>
            수정
          </button>
        )}
      </div>
    </li>
  )
}
