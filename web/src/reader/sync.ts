import { api, ApiError, type RemoteProgress } from '../api'
import { offline, type LocalProgress } from '../offline'
import type { Progress } from './types'

const LOCAL_SAVE_MS = 400
const PUSH_DEBOUNCE_MS = 4000
const RETRY_MS = 20000
/** 이 값 이하의 차이는 같은 위치로 본다 (0.5%) */
const SAME_POSITION = 0.005

export function deviceId(): string {
  let id = localStorage.getItem('sr_device')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('sr_device', id)
  }
  return id
}

export type StartDecision = {
  locator?: string
  /** 다른 기기에서 더 최근에 읽은 기록이 있어 사용자에게 물어야 할 때 */
  conflict?: { remote: RemoteProgress; local: LocalProgress }
}

/**
 * 한 권을 읽는 동안의 위치 저장을 맡는다.
 *  - 위치가 바뀔 때마다 기기에 먼저 저장하고(오프라인에서도 안전), 잠시 뒤 서버로 올린다.
 *  - 서버는 "내가 마지막으로 본 시각(syncedAt)" 이후 다른 기기가 저장했다면 409로 알려 준다.
 */
export class ProgressSync {
  private latest: Progress | null = null
  private lastLocator: string | null = null
  private localTimer = 0
  private pushTimer = 0
  private retryTimer = 0
  private blocked = false
  private disposed = false
  private startedAt = Date.now()
  private restoredFrom?: string
  private onVisibility = () => document.visibilityState === 'hidden' && void this.flush({ keepalive: true })
  private onPageHide = () => void this.flush({ keepalive: true })
  private onOnline = () => void this.flush()

  constructor(
    private bookId: string,
    private onConflict: (remote: RemoteProgress) => void,
  ) {
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('online', this.onOnline)
    this.retryTimer = window.setInterval(() => void this.flush(), RETRY_MS)
  }

  /** 책을 열 때: 기기 기록과 서버 기록을 비교해 어디서 시작할지 정한다. */
  async resolveStart(): Promise<StartDecision> {
    const local = await offline.getProgress(this.bookId).catch(() => undefined)
    let remote: RemoteProgress | null
    try {
      remote = (await api.getProgress(this.bookId)).progress
    } catch {
      this.restoredFrom = local?.locator
      return { locator: local?.locator } // 서버에 못 닿으면 기기 기록으로 이어 읽는다
    }
    if (!remote) {
      this.restoredFrom = local?.locator
      return { locator: local?.locator }
    }
    if (!local) {
      await this.adoptRemote(remote)
      return { locator: remote.locator }
    }
    // 내가 마지막으로 맞춘 뒤로 서버가 바뀌지 않았다 → 내 기록이 최신
    if (remote.updatedAt <= local.syncedAt) {
      this.restoredFrom = local.locator
      return { locator: local.locator }
    }
    const samePlace = Math.abs(remote.fraction - local.fraction) <= SAME_POSITION
    if (remote.deviceId === deviceId() || (!local.dirty && samePlace)) {
      // 같은 기기가 쓴 것이거나, 사실상 같은 위치 → 묻지 않고 서버 기록을 받아들인다.
      if (local.dirty && remote.deviceId === deviceId()) {
        this.restoredFrom = local.locator
        return { locator: local.locator }
      }
      await this.adoptRemote(remote)
      return { locator: remote.locator }
    }
    this.restoredFrom = local.locator
    return { locator: local.locator, conflict: { remote, local } }
  }

  /** 서버 기록을 내 위치로 받아들인다. */
  async adoptRemote(remote: RemoteProgress) {
    this.blocked = false
    this.latest = null
    this.restoredFrom = remote.locator
    this.lastLocator = remote.locator
    await offline.putProgress({
      bookId: this.bookId,
      locator: remote.locator,
      fraction: remote.fraction,
      label: remote.label ?? undefined,
      dirty: false,
      syncedAt: remote.updatedAt,
      localUpdatedAt: Date.now(),
    })
  }

  /** 내 위치를 유지한다. 서버 기록을 "봤다"고 표시한 뒤 내 위치를 올린다. */
  async keepMine(remote: RemoteProgress) {
    this.blocked = false
    const cur = await offline.getProgress(this.bookId)
    if (cur) await offline.putProgress({ ...cur, syncedAt: remote.updatedAt, dirty: true })
    await this.flush()
  }

  /** 뷰어가 위치를 알려 올 때마다 호출 */
  update(p: Progress) {
    if (this.disposed || !p.locator) return
    // 이어 읽기 위치를 복원하는 도중에 뷰어가 "맨 앞"을 먼저 보고하는 경우가 있어, 그 값으로 덮어쓰지 않는다.
    if (this.restoredFrom && p.locator !== this.restoredFrom && p.fraction < 0.001 && Date.now() - this.startedAt < 2500) return
    if (p.locator === this.lastLocator) return
    this.lastLocator = p.locator
    this.latest = p
    window.clearTimeout(this.localTimer)
    this.localTimer = window.setTimeout(() => void this.persistLocal(), LOCAL_SAVE_MS)
    window.clearTimeout(this.pushTimer)
    this.pushTimer = window.setTimeout(() => void this.flush(), PUSH_DEBOUNCE_MS)
  }

  private async persistLocal() {
    const p = this.latest
    if (!p) return
    const cur = await offline.getProgress(this.bookId).catch(() => undefined)
    await offline
      .putProgress({
        bookId: this.bookId,
        locator: p.locator,
        fraction: p.fraction,
        label: p.label,
        dirty: true,
        syncedAt: cur?.syncedAt ?? 0,
        localUpdatedAt: Date.now(),
      })
      .catch(() => undefined)
  }

  /** 지금까지의 위치를 기기에 확정하고 서버로 올린다. (닫기 직전, 앱이 가려질 때 등) */
  async flush(opts: { keepalive?: boolean } = {}) {
    window.clearTimeout(this.localTimer)
    window.clearTimeout(this.pushTimer)
    await this.persistLocal()
    this.latest = null
    if (this.blocked) return
    const rec = await offline.getProgress(this.bookId).catch(() => undefined)
    if (rec?.dirty) await pushRecord(rec, this.onConflictInternal, opts.keepalive)
  }

  private onConflictInternal = (remote: RemoteProgress) => {
    this.blocked = true
    this.onConflict(remote)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    window.clearInterval(this.retryTimer)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('pagehide', this.onPageHide)
    window.removeEventListener('online', this.onOnline)
    void this.flush({ keepalive: true })
  }
}

/** 기기에 저장된 한 건을 서버로 올린다. */
async function pushRecord(rec: LocalProgress, onConflict?: (r: RemoteProgress) => void, keepalive = false) {
  const body = {
    locator: rec.locator,
    fraction: rec.fraction,
    label: rec.label,
    deviceId: deviceId(),
    baseUpdatedAt: rec.syncedAt,
  }
  if (keepalive) {
    // 페이지가 닫히는 중에도 요청이 끝까지 가도록 한다. 결과는 못 받으므로 dirty는 그대로 두고 다음에 다시 맞춘다.
    void fetch(`/api/books/${rec.bookId}/progress`, {
      method: 'PUT',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined)
    return
  }
  try {
    const r = await api.putProgress(rec.bookId, body)
    const cur = await offline.getProgress(rec.bookId)
    // 보내는 사이 위치가 또 바뀌었으면 dirty를 유지한다.
    await offline.putProgress({ ...(cur ?? rec), syncedAt: r.updatedAt, dirty: !!cur && cur.locator !== rec.locator })
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      const remote = (e.data as { progress?: RemoteProgress } | undefined)?.progress
      if (remote) onConflict?.(remote)
    }
    // 오프라인/서버 오류는 dirty로 남겨 두었다가 다음 기회에 다시 올린다.
  }
}

/** 서재를 열 때: 오프라인으로 읽어 둔 기록이 있으면 서버에 올린다. 충돌하는 책은 건드리지 않는다. */
export async function flushAllDirty() {
  const all = await offline.allProgress().catch(() => [])
  await Promise.all(all.filter((r) => r.dirty).map((r) => pushRecord(r)))
}
