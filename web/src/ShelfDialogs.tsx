import { useState } from 'react'
import type { Book, Shelf } from './api'
import { Modal } from './Modal'

export const SHELF_COLORS = ['#1f8ce6', '#e91e63', '#ff9800', '#4caf50', '#9c27b0', '#00bcd4', '#795548', '#607d8b']

/** 책장 만들기 / 이름·색상 수정 / 삭제 */
export function ShelfEditor({
  shelf,
  onSave,
  onDelete,
  onClose,
}: {
  shelf?: Shelf
  onSave: (name: string, color: string) => Promise<void>
  onDelete?: () => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(shelf?.name ?? '')
  const [color, setColor] = useState(shelf?.color ?? SHELF_COLORS[0])
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={shelf ? '책장 편집' : '새 책장'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) void run(() => onSave(name.trim(), color))
        }}
      >
        <input
          className="text"
          value={name}
          maxLength={40}
          placeholder="책장 이름"
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div className="swatches">
          {SHELF_COLORS.map((c) => (
            <button
              type="button"
              key={c}
              className={`swatch ${c === color ? 'on' : ''}`}
              style={{ background: c }}
              aria-label={`색상 ${c}`}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <div className="modal-actions">
          {onDelete && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => {
                if (confirm(`"${shelf?.name}" 책장을 삭제할까요? 책은 삭제되지 않습니다.`)) void run(onDelete)
              }}
            >
              책장 삭제
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="ghost" onClick={onClose}>
            취소
          </button>
          <button disabled={busy || !name.trim()}>저장</button>
        </div>
      </form>
    </Modal>
  )
}

/** 한 책이 들어갈 책장을 여러 개 고른다. 체크하는 즉시 반영된다. */
export function ShelfPicker({
  book,
  shelves,
  onToggle,
  onClose,
}: {
  book: Book
  shelves: Shelf[]
  onToggle: (shelfId: string, on: boolean) => void
  onClose: () => void
}) {
  return (
    <Modal title="책장에 담기" onClose={onClose}>
      <p className="hint">“{book.title}”</p>
      {shelves.length === 0 ? (
        <p className="hint">책장이 없어요. 위쪽 “+ 책장”으로 먼저 만들어 주세요.</p>
      ) : (
        <ul className="picker">
          {shelves.map((s) => (
            <li key={s.id}>
              <label>
                <input
                  type="checkbox"
                  checked={s.bookIds.includes(book.id)}
                  onChange={(e) => onToggle(s.id, e.target.checked)}
                />
                <span className="bar" style={{ background: s.color }} />
                {s.name}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="modal-actions">
        <span className="spacer" />
        <button onClick={onClose}>닫기</button>
      </div>
    </Modal>
  )
}
