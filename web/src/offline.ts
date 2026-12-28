/**
 * 기기 안 저장소 (IndexedDB)
 * - files:    열어 본 책 파일. 책 id가 곧 내용(해시)에 묶여 있어 한 번 저장하면 바뀌지 않는다.
 * - progress: 읽은 위치. 서버에 아직 못 올린 것(dirty)도 여기에 둔다.
 * - meta:     서재/책장 목록 사본 (오프라인에서 서재를 띄우기 위함), 동기화 기준 시각
 * - annotations: 북마크/하이라이트. 서버에 아직 못 올린 것(dirty)과 삭제 표시도 여기에 둔다.
 */

export type Annotation = {
  id: string
  bookId: string
  kind: 'bookmark' | 'highlight'
  /** 형식별 위치. TXT 북마크: 글자 오프셋 / PDF 북마크: 쪽 번호 / EPUB: CFI / TXT·PDF 하이라이트: JSON */
  locator: string
  /** 책 안에서의 대략적 위치 0~1 (목록 정렬용) */
  fraction: number
  label?: string
  text?: string
  note?: string
  color?: string
  createdAt: number
  /** 서버가 매긴 마지막 변경 시각 (서버에 올린 적 없으면 0) */
  updatedAt: number
  /** 지워졌지만 서버에 아직 알리지 못한 것 */
  deleted: boolean
  /** 서버에 아직 올리지 못한 변경이 있는가 */
  dirty: boolean
}

export type LocalProgress = {
  bookId: string
  locator: string
  fraction: number
  label?: string
  /** 서버에 아직 올리지 못한 변경이 있는가 */
  dirty: boolean
  /** 이 기기가 마지막으로 서버와 맞춘 시각 (서버가 매긴 값, 한 번도 없으면 0) */
  syncedAt: number
  localUpdatedAt: number
}

export type CachedFile = { bookId: string; data: ArrayBuffer; size: number; cachedAt: number }

const DB_NAME = 'syncreader'
let dbPromise: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      const db = req.result
      // 버전 1에서 올라오는 기기에는 앞의 세 저장소가 이미 있다.
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'bookId' })
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'bookId' })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' })
      if (!db.objectStoreNames.contains('annotations')) db.createObjectStore('annotations', { keyPath: 'id' }).createIndex('bookId', 'bookId')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
  })
  return dbPromise
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode)
    const req = fn(tx.objectStore(store))
    // 쓰기는 트랜잭션이 끝나야(디스크에 반영돼야) 성공으로 본다.
    tx.oncomplete = () => resolve(req.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'))
  })
}

export const offline = {
  getFile: (bookId: string) => run<CachedFile | undefined>('files', 'readonly', (s) => s.get(bookId)),
  putFile: (bookId: string, data: ArrayBuffer) =>
    run('files', 'readwrite', (s) => s.put({ bookId, data, size: data.byteLength, cachedAt: Date.now() } satisfies CachedFile)),
  deleteFile: (bookId: string) => run('files', 'readwrite', (s) => s.delete(bookId)),
  clearFiles: () => run('files', 'readwrite', (s) => s.clear()),
  /** 저장된 책 id 목록과 용량 (파일 본문은 읽지 않는다) */
  async listFiles(): Promise<{ ids: string[]; bytes: number }> {
    const db = await open()
    return new Promise((resolve, reject) => {
      const ids: string[] = []
      let bytes = 0
      const req = db.transaction('files', 'readonly').objectStore('files').openCursor()
      req.onsuccess = () => {
        const c = req.result
        if (!c) return resolve({ ids, bytes })
        ids.push(c.key as string)
        bytes += (c.value as CachedFile).size
        c.continue()
      }
      req.onerror = () => reject(req.error)
    })
  },

  getProgress: (bookId: string) => run<LocalProgress | undefined>('progress', 'readonly', (s) => s.get(bookId)),
  putProgress: (p: LocalProgress) => run('progress', 'readwrite', (s) => s.put(p)),
  allProgress: () => run<LocalProgress[]>('progress', 'readonly', (s) => s.getAll()),
  deleteProgress: (bookId: string) => run('progress', 'readwrite', (s) => s.delete(bookId)),

  annotationsOf: (bookId: string) =>
    run<Annotation[]>('annotations', 'readonly', (s) => s.index('bookId').getAll(bookId)),
  putAnnotation: (a: Annotation) => run('annotations', 'readwrite', (s) => s.put(a)),
  deleteAnnotation: (id: string) => run('annotations', 'readwrite', (s) => s.delete(id)),
  /** 서버에 아직 못 올린 북마크/하이라이트가 있는 모든 책 */
  async dirtyBookIds(): Promise<string[]> {
    const all = await run<Annotation[]>('annotations', 'readonly', (s) => s.getAll())
    return [...new Set(all.filter((a) => a.dirty).map((a) => a.bookId))]
  },

  getMeta: <T>(key: string) => run<{ key: string; value: T } | undefined>('meta', 'readonly', (s) => s.get(key)).then((r) => r?.value),
  putMeta: (key: string, value: unknown) => run('meta', 'readwrite', (s) => s.put({ key, value })),
}

/** 브라우저가 저장소를 임의로 비우지 않도록 요청한다. (거부될 수 있고, 그래도 동작에는 문제없다) */
export function requestPersistence() {
  void navigator.storage?.persist?.().catch(() => undefined)
}
