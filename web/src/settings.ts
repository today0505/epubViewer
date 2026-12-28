import { useSyncExternalStore, type CSSProperties } from 'react'
import { api, isOffline } from './api'

/**
 * 읽기 설정. 모든 책에 공통이고 기기 간에 동기화된다.
 * 기기(localStorage)에 먼저 저장하고, 잠시 뒤 서버로 올린다. 충돌하면 마지막으로 저장한 쪽이 이긴다.
 */
export type Theme = 'light' | 'sepia' | 'dark'
export type FontFamily = 'system' | 'serif' | 'sans'

export type ReaderSettings = {
  theme: Theme
  /** TXT 글자 크기(px) */
  fontSize: number
  lineHeight: number
  /** 좌우 여백(px) */
  margin: number
  fontFamily: FontFamily
  /** EPUB: true면 책에 들어 있는 글꼴·크기·줄간격을 그대로 두고 색(테마)만 입힌다. */
  publisherStyle: boolean
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'light',
  fontSize: 18,
  lineHeight: 1.85,
  margin: 20,
  fontFamily: 'system',
  publisherStyle: true,
}

export const LIMITS = {
  fontSize: { min: 12, max: 32, step: 1 },
  lineHeight: { min: 1.3, max: 2.6, step: 0.05 },
  margin: { min: 0, max: 80, step: 4 },
}

const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

/** 서버/저장소에서 온 값은 믿지 않고 범위와 종류를 다시 확인한다. */
export function sanitize(raw: Partial<Record<keyof ReaderSettings, unknown>> | null | undefined): ReaderSettings {
  const d = DEFAULT_SETTINGS
  const r = raw ?? {}
  return {
    theme: r.theme === 'sepia' || r.theme === 'dark' || r.theme === 'light' ? r.theme : d.theme,
    fontSize: clamp(r.fontSize, LIMITS.fontSize.min, LIMITS.fontSize.max, d.fontSize),
    lineHeight: clamp(r.lineHeight, LIMITS.lineHeight.min, LIMITS.lineHeight.max, d.lineHeight),
    margin: clamp(r.margin, LIMITS.margin.min, LIMITS.margin.max, d.margin),
    fontFamily: r.fontFamily === 'serif' || r.fontFamily === 'sans' || r.fontFamily === 'system' ? r.fontFamily : d.fontFamily,
    publisherStyle: typeof r.publisherStyle === 'boolean' ? r.publisherStyle : d.publisherStyle,
  }
}

export const FONT_STACKS: Record<FontFamily, string> = {
  system: 'system-ui, -apple-system, "Noto Sans KR", sans-serif',
  serif: '"Noto Serif KR", "Nanum Myeongjo", "Batang", Georgia, serif',
  sans: '"Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif',
}

export const THEMES: Record<Theme, { bg: string; fg: string; bar: string; muted: string; page: string; link: string; label: string }> = {
  light: { bg: '#ffffff', fg: '#222222', bar: 'rgba(255,255,255,.96)', muted: '#888888', page: '#e4e6ea', link: '#1f6fbf', label: '기본' },
  sepia: { bg: '#f4ecd8', fg: '#5b4636', bar: 'rgba(239,229,204,.97)', muted: '#8a7660', page: '#d9cfb6', link: '#8a5a2b', label: '세피아' },
  dark: { bg: '#1b1b1d', fg: '#d6d6d6', bar: 'rgba(38,38,42,.97)', muted: '#9a9aa0', page: '#0e0e10', link: '#7db7ff', label: '다크' },
}

/** 읽기 화면 최상위 요소에 붙이는 CSS 변수 */
export function settingsVars(s: ReaderSettings): CSSProperties {
  const t = THEMES[s.theme]
  return {
    '--r-bg': t.bg,
    '--r-fg': t.fg,
    '--r-bar': t.bar,
    '--r-muted': t.muted,
    '--r-page': t.page,
    '--r-font-size': `${s.fontSize}px`,
    '--r-line-height': String(s.lineHeight),
    '--r-margin': `${s.margin}px`,
    '--r-font': FONT_STACKS[s.fontFamily],
  } as CSSProperties
}

/**
 * EPUB 본문(iframe 안)에 덧입힐 CSS.
 * - 테마 색은 항상 입힌다 (다크 테마가 의미를 가지려면 책의 색을 덮어야 한다).
 * - 글꼴·크기·줄간격은 "책 원본 스타일 유지"가 꺼져 있을 때만 덮어쓴다.
 */
export function epubCss(s: ReaderSettings): string {
  const t = THEMES[s.theme]
  const colors =
    s.theme === 'light'
      ? ''
      : `html, body { background: ${t.bg} !important; color: ${t.fg} !important; }
body *:not(img):not(svg):not(svg *) { color: inherit !important; background-color: transparent !important; }
a, a * { color: ${t.link} !important; }`
  const typography = s.publisherStyle
    ? ''
    : `html { font-size: ${s.fontSize}px !important; }
body, body :is(p, div, li, td, span, blockquote, dd) { font-family: ${FONT_STACKS[s.fontFamily]} !important; line-height: ${s.lineHeight} !important; }
p { font-size: 1em !important; }`
  return `${colors}\n${typography}`
}

// ----- 저장과 동기화 -----

const KEY = 'sr_settings'
type Stored = { data: ReaderSettings; syncedAt: number; dirty: boolean }

function load(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Stored> | null
    if (raw && typeof raw === 'object') {
      return { data: sanitize(raw.data), syncedAt: typeof raw.syncedAt === 'number' ? raw.syncedAt : 0, dirty: raw.dirty === true }
    }
  } catch {
    /* 깨진 값은 기본값으로 */
  }
  return { data: DEFAULT_SETTINGS, syncedAt: 0, dirty: false }
}

let state: Stored = load()
const subs = new Set<() => void>()
const persist = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* 저장 공간 부족 등: 이번 실행 동안만 유지된다 */
  }
}
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

export function getSettings(): ReaderSettings {
  return state.data
}

let pushTimer = 0
export function updateSettings(patch: Partial<ReaderSettings>) {
  state = { data: sanitize({ ...state.data, ...patch }), syncedAt: state.syncedAt, dirty: true }
  persist()
  emit()
  window.clearTimeout(pushTimer)
  pushTimer = window.setTimeout(() => void syncSettings(), 1500)
}

export function useSettings(): [ReaderSettings, (patch: Partial<ReaderSettings>) => void] {
  const s = useSyncExternalStore(subscribe, () => state)
  return [s.data, updateSettings]
}

let syncing: Promise<void> | null = null
/** 기기에서 바꾼 설정은 올리고, 아니면 서버의 새 설정을 받아 온다. 오프라인이면 조용히 넘어간다. */
export function syncSettings(): Promise<void> {
  syncing ??= (async () => {
    try {
      if (state.dirty) {
        const sent = state.data
        const r = await api.putSettings(sent)
        // 보내는 사이 또 바꿨다면 변경 표시는 그대로 둔다.
        state = { data: state.data, syncedAt: r.updatedAt, dirty: state.data !== sent }
        persist()
      } else {
        const r = await api.getSettings()
        if (r.settings && r.updatedAt > state.syncedAt) {
          state = { data: sanitize(r.settings), syncedAt: r.updatedAt, dirty: false }
          persist()
          emit()
        }
      }
    } catch (e) {
      if (!isOffline(e)) console.warn('settings sync failed', e)
    } finally {
      syncing = null
    }
  })()
  return syncing
}

window.addEventListener('online', () => void syncSettings())
