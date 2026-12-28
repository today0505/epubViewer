/**
 * 기기 안 저장소 (IndexedDB)
 * - files:    열어 본 책 파일. 책 id가 곧 내용(해시)에 묶여 있어 한 번 저장하면 바뀌지 않는다.
 * - progress: 읽은 위치. 서버에 아직 못 올린 것(dirty)도 여기에 둔다.
 * - meta:     서재/책장 목록 사본 (오프라인에서 서재를 띄우기 위함)
 */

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
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('files', { keyPath: 'bookId' })
      db.createObjectStore('progress', { keyPath: 'bookId' })
      db.createObjectStore('meta', { keyPath: 'key' })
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

  getMeta: <T>(key: string) => run<{ key: string; value: T } | undefined>('meta', 'readonly', (s) => s.get(key)).then((r) => r?.value),
  putMeta: (key: string, value: unknown) => run('meta', 'readwrite', (s) => s.put({ key, value })),
}

/** 브라우저가 저장소를 임의로 비우지 않도록 요청한다. (거부될 수 있고, 그래도 동작에는 문제없다) */
export function requestPersistence() {
  void navigator.storage?.persist?.().catch(() => undefined)
}
