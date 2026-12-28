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
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { api, ApiError, type Book, type Shelf } from './api'
import { errorText, explain } from './text'
import { ShelfEditor, ShelfPicker } from './ShelfDialogs'
import { Reader } from './reader/Reader'

const MAX_BYTES = 50 * 1024 * 1024
/** 'all' | 'unread' | 책장 id */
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
  const input = useRef<HTMLInputElement>(null)

  // 마우스는 살짝 끌면, 터치는 길게 눌러야 드래그가 시작된다 (스크롤과 구분).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const refresh = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([api.listBooks(), api.listShelves()])
      setBooks(b.books)
      setShelves(s.shelves)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onLogout()
    }
  }, [onLogout])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const bookById = useMemo(() => new Map(books.map((b) => [b.id, b])), [books])
  const shelf = shelves.find((s) => s.id === view)
  // 존재하지 않는 책장이 선택되어 있으면(다른 기기에서 삭제 등) 전체로 돌아간다.
  useEffect(() => {
    if (view !== 'all' && view !== 'unread' && !shelf && shelves.length + books.length > 0) setView('all')
  }, [view, shelf, shelves.length, books.length])

  const visible: Book[] =
    view === 'all'
      ? books
      : view === 'unread'
        ? books.filter((b) => b.unread)
        : (shelf?.bookIds.map((id) => bookById.get(id)).filter((b): b is Book => !!b) ?? [])

  const unreadTotal = books.filter((b) => b.unread).length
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

  const cards = visible.map((b) => (
    <BookCard key={b.id} book={b} sortable={sortable} onOpen={open} onShelves={() => setPickerFor(b.id)} onDelete={remove} />
  ))

  return (
    <main className="library">
      <header>
        <h1>
          내 서재 {unreadTotal > 0 && <span className="dot" title={`안 읽은 책 ${unreadTotal}권`} />}
        </h1>
        <div className="actions">
          <button onClick={() => input.current?.click()} disabled={uploading}>
            {uploading ? '업로드 중…' : '책 추가'}
          </button>
          <button
            className="ghost"
            onClick={async () => {
              await api.logout()
              onLogout()
            }}
          >
            로그아웃
          </button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept=".epub,.pdf,.txt,application/epub+zip,application/pdf,text/plain"
          onChange={(e) => upload(e.target.files)}
        />
      </header>

      <nav className="tabs" aria-label="책장">
        <button className={`tab ${view === 'all' ? 'on' : ''}`} onClick={() => setView('all')}>
          전체 <span className="count">{books.length}</span>
        </button>
        <button className={`tab ${view === 'unread' ? 'on' : ''}`} onClick={() => setView('unread')}>
          안 읽음
          {unreadTotal > 0 && <span className="count red">{unreadTotal}</span>}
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
        <div className="shelf-head">
          <strong style={{ borderColor: shelf.color }}>{shelf.name}</strong>
          <span className="hint">
            {shelf.bookIds.length > 1 ? '책을 길게 눌러(PC는 끌어서) 순서를 바꿀 수 있어요' : ''}
          </span>
          <button className="ghost small" onClick={() => setEditing(shelf)}>
            책장 편집
          </button>
        </div>
      )}

      {message && <pre className="message">{message}</pre>}

      {visible.length === 0 ? (
        <p className="empty">
          {view === 'all'
            ? '아직 책이 없어요. “책 추가”로 epub, pdf, txt 파일을 올려 보세요.'
            : view === 'unread'
              ? '안 읽은 책이 없어요.'
              : '이 책장은 비어 있어요. 책 카드의 “책장” 버튼으로 담거나, 이 책장에서 바로 책을 추가해 보세요.'}
        </p>
      ) : sortable ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onBooksDragEnd}>
          <SortableContext items={visible.map((b) => b.id)} strategy={rectSortingStrategy}>
            <ul className="grid">{cards}</ul>
          </SortableContext>
        </DndContext>
      ) : (
        <ul className="grid">{cards}</ul>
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
  onOpen,
  onShelves,
  onDelete,
}: {
  book: Book
  sortable: boolean
  onOpen: (b: Book) => void
  onShelves: () => void
  onDelete: (b: Book) => void
}) {
  const body = (
    <>
      <button className="cover" onClick={() => onOpen(book)}>
        <span className={`badge ${book.format}`}>{book.format.toUpperCase()}</span>
        <span className="cover-title">{book.title}</span>
        {book.unread && <span className="dot corner" aria-label="안 읽음" />}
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
