import { useSyncExternalStore } from 'react'
import { api, ApiError, isOffline, type AnnotationChange, type RemoteAnnotation } from './api'
import { offline, type Annotation } from './offline'

export type { Annotation }

const PUSH_DEBOUNCE_MS = 1500
const RETRY_MS = 20000
/**
 * 서버에서 변경분을 받을 때 "마지막으로 받은 시각"보다 조금 앞에서부터 다시 받는다.
 * 다른 기기의 저장이 이 요청과 거의 동시에 끝나는 경우를 놓치지 않기 위함이다. (같은 항목을 두 번 받아도 결과는 같다)
 */
const OVERLAP_MS = 5000

const cursorKey = (bookId: string) => `ann-since:${bookId}`

const toChange = (a: Annotation): AnnotationChange => ({
  id: a.id,
  kind: a.kind,
  locator: a.locator,
  fraction: a.fraction,
  label: a.label ?? null,
  text: a.text ?? null,
  note: a.note ?? null,
  color: a.color ?? null,
  createdAt: a.createdAt,
  deleted: a.deleted,
})

const fromRemote = (bookId: string, r: RemoteAnnotation): Annotation => ({
  id: r.id,
  bookId,
  kind: r.kind,
  locator: r.locator,
  fraction: r.fraction,
  label: r.label ?? undefined,
  text: r.text ?? undefined,
  note: r.note ?? undefined,
  color: r.color ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  deleted: false,
  dirty: false,
})

export type NewAnnotation = Pick<Annotation, 'kind' | 'locator' | 'fraction'> & Partial<Pick<Annotation, 'label' | 'text' | 'note' | 'color'>>

/**
 * 한 권의 북마크/하이라이트.
 * 바꾼 내용은 기기에 먼저 저장하고(오프라인에서도 안전), 잠시 뒤 서버와 맞춘다.
 * 지운 항목은 서버가 확인할 때까지 "삭제 표시"로 남겨 두었다가 다른 기기에도 전달한다.
 */
export class AnnotationStore {
  private map = new Map<string, Annotation>()
  /** 변경 횟수. 서버로 보내는 동안 같은 항목을 또 고쳤는지 알아보는 데 쓴다. */
  private rev = new Map<string, number>()
  private subs = new Set<() => void>()
  private snap: Annotation[] = []
  private timer = 0
  private retry = 0
  private syncing = false
  private again = false
  private disposed = false
  private onOnline = () => void this.sync()
  private onHide = () => document.visibilityState === 'hidden' && void this.sync()

  constructor(public readonly bookId: string) {
    window.addEventListener('online', this.onOnline)
    document.addEventListener('visibilitychange', this.onHide)
    this.retry = window.setInterval(() => void this.sync(), RETRY_MS)
  }

  /** 기기에 저장된 것을 불러오고 서버와 한 번 맞춘다. */
  async init() {
    const saved = await offline.annotationsOf(this.bookId).catch(() => [])
    if (this.disposed) return
    for (const a of saved) this.map.set(a.id, a)
    this.publish()
    await this.sync()
  }

  // ---- 화면에서 읽기 (useSyncExternalStore용)
  subscribe = (f: () => void) => {
    this.subs.add(f)
    return () => void this.subs.delete(f)
  }
  getSnapshot = () => this.snap
  private publish() {
    this.snap = [...this.map.values()].filter((a) => !a.deleted).sort((a, b) => a.fraction - b.fraction || a.createdAt - b.createdAt)
    this.subs.forEach((f) => f())
  }

  // ---- 바꾸기
  create(n: NewAnnotation): Annotation {
    const a: Annotation = {
      ...n,
      id: crypto.randomUUID(),
      bookId: this.bookId,
      createdAt: Date.now(),
      updatedAt: 0,
      deleted: false,
      dirty: true,
    }
    this.commit(a)
    return a
  }

  update(id: string, patch: Partial<Pick<Annotation, 'note' | 'color'>>) {
    const cur = this.map.get(id)
    if (!cur || cur.deleted) return
    this.commit({ ...cur, ...patch, dirty: true })
  }

  remove(id: string) {
    const cur = this.map.get(id)
    if (!cur) return
    this.commit({ ...cur, deleted: true, dirty: true })
  }

  private commit(a: Annotation) {
    this.map.set(a.id, a)
    this.rev.set(a.id, (this.rev.get(a.id) ?? 0) + 1)
    void offline.putAnnotation(a).catch(() => undefined)
    this.publish()
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.sync(), PUSH_DEBOUNCE_MS)
  }

  // ---- 서버와 맞추기
  async sync(): Promise<void> {
    if (this.disposed && !this.syncing) return
    if (this.syncing) {
      this.again = true
      return
    }
    this.syncing = true
    let rounds = 0
    try {
      do {
        this.again = false
        const dirty = [...this.map.values()].filter((a) => a.dirty)
        const sentRev = new Map(dirty.map((a) => [a.id, this.rev.get(a.id) ?? 0]))
        const since = (await offline.getMeta<number>(cursorKey(this.bookId)).catch(() => undefined)) ?? 0
        const res = await api.syncAnnotations(this.bookId, { since, changes: dirty.map(toChange) })

        for (const item of res.items) {
          const local = this.map.get(item.id)
          // 보내는 사이 같은 항목을 또 고쳤다면 서버 값으로 덮지 않고 다음 회차에 다시 올린다.
          if (local?.dirty && (this.rev.get(local.id) ?? 0) !== (sentRev.get(local.id) ?? 0)) continue
          if (item.deleted) {
            this.map.delete(item.id)
            this.rev.delete(item.id)
            void offline.deleteAnnotation(item.id).catch(() => undefined)
          } else {
            const a = fromRemote(this.bookId, item)
            this.map.set(a.id, a)
            void offline.putAnnotation(a).catch(() => undefined)
          }
        }
        // 이번 응답에 포함되지 않은 채 남은 변경이 있으면 한 번 더
        if ([...this.map.values()].some((a) => a.dirty)) this.again = true
        await offline.putMeta(cursorKey(this.bookId), Math.max(0, res.serverTime - OVERLAP_MS)).catch(() => undefined)
        this.publish()
      } while (this.again && !this.disposed && ++rounds < 3) // 서버가 받아 주지 않는 항목이 있어도 무한히 돌지 않게
    } catch (e) {
      // 오프라인이면 그대로 두었다가 20초마다/연결되면 다시 시도한다. 서버가 거부한 경우(401 등)도 기기에는 남아 있다.
      if (!isOffline(e) && !(e instanceof ApiError && e.status === 401)) console.warn('annotation sync failed', e)
    } finally {
      this.syncing = false
    }
  }

  /** 닫기 전에 마지막으로 올린다 (오래 걸리면 기다리지 않는다). */
  async flush() {
    window.clearTimeout(this.timer)
    await Promise.race([this.sync(), new Promise((r) => setTimeout(r, 2000))])
  }

  dispose() {
    this.disposed = true
    window.clearTimeout(this.timer)
    window.clearInterval(this.retry)
    window.removeEventListener('online', this.onOnline)
    document.removeEventListener('visibilitychange', this.onHide)
  }
}

export function useAnnotations(store: AnnotationStore | null): Annotation[] {
  return useSyncExternalStore(store ? store.subscribe : noopSubscribe, store ? store.getSnapshot : emptySnapshot)
}
const EMPTY: Annotation[] = []
const noopSubscribe = () => () => undefined
const emptySnapshot = () => EMPTY

/** 서재를 열 때: 오프라인으로 만든 북마크/하이라이트가 있는 책을 서버에 올린다. */
export async function flushAllDirtyAnnotations() {
  const ids = await offline.dirtyBookIds().catch(() => [])
  for (const id of ids) {
    const s = new AnnotationStore(id)
    try {
      await s.init()
    } finally {
      s.dispose()
    }
  }
}
