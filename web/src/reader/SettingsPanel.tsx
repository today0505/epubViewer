import { LIMITS, THEMES, updateSettings, type FontFamily, type ReaderSettings, type Theme } from '../settings'

type Props = {
  settings: ReaderSettings
  format: 'epub' | 'pdf' | 'txt'
  fixedLayout: boolean
  onClose: () => void
}

const FONTS: [FontFamily, string][] = [
  ['system', '기본'],
  ['serif', '명조'],
  ['sans', '고딕'],
]

/** 읽기 설정 시트. 바꾸는 즉시 적용되고 기기 간에 동기화된다. */
export function SettingsPanel({ settings: s, format, fixedLayout, onClose }: Props) {
  // PDF와 고정 레이아웃 EPUB은 쪽 모양이 정해져 있어 글꼴 설정을 적용할 수 없다.
  const fixedShape = format === 'pdf' || fixedLayout
  const publisher = format === 'epub' && !fixedLayout && s.publisherStyle
  const noFont = fixedShape || publisher
  const num = (v: number, digits = 0) => v.toFixed(digits)

  return (
    <div className="sheet-wrap" onMouseDown={onClose}>
      <section className="sheet" role="dialog" aria-label="읽기 설정" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>읽기 설정</h2>
          <button className="ghost" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="set-row">
          <span className="set-name">테마</span>
          <div className="seg" role="group" aria-label="테마">
            {(Object.keys(THEMES) as Theme[]).map((t) => (
              <button key={t} className={`seg-btn theme-${t} ${s.theme === t ? 'on' : ''}`} onClick={() => updateSettings({ theme: t })}>
                {THEMES[t].label}
              </button>
            ))}
          </div>
        </div>

        {format === 'epub' && !fixedLayout && (
          <label className="set-row check">
            <input type="checkbox" checked={s.publisherStyle} onChange={(e) => updateSettings({ publisherStyle: e.target.checked })} />
            <span>
              책 원본 글꼴·줄간격 유지
              <small>{s.publisherStyle ? '켜져 있어 책에 들어 있는 스타일을 그대로 보여 줘요.' : '꺼져 있어 아래 글꼴 설정이 책에 적용돼요.'}</small>
            </span>
          </label>
        )}

        {fixedShape ? (
          <p className="set-note">{format === 'pdf' ? 'PDF' : '고정 레이아웃 책'}는 쪽 모양이 정해져 있어 테마(밝기)만 적용돼요.</p>
        ) : (
          <>
            <div className={`set-row ${noFont ? 'off' : ''}`}>
              <span className="set-name">글자 크기</span>
              <div className="stepper">
                <button className="ghost" disabled={noFont || s.fontSize <= LIMITS.fontSize.min} onClick={() => updateSettings({ fontSize: s.fontSize - 1 })} aria-label="글자 작게">
                  A−
                </button>
                <output>{num(s.fontSize)}</output>
                <button className="ghost" disabled={noFont || s.fontSize >= LIMITS.fontSize.max} onClick={() => updateSettings({ fontSize: s.fontSize + 1 })} aria-label="글자 크게">
                  A+
                </button>
              </div>
            </div>
            <div className={`set-row ${noFont ? 'off' : ''}`}>
              <span className="set-name">줄간격</span>
              <input
                type="range"
                disabled={noFont}
                min={LIMITS.lineHeight.min}
                max={LIMITS.lineHeight.max}
                step={LIMITS.lineHeight.step}
                value={s.lineHeight}
                aria-label="줄간격"
                onChange={(e) => updateSettings({ lineHeight: Number(e.target.value) })}
              />
              <output>{num(s.lineHeight, 2)}</output>
            </div>
            <div className="set-row">
              <span className="set-name">좌우 여백</span>
              <input
                type="range"
                min={LIMITS.margin.min}
                max={LIMITS.margin.max}
                step={LIMITS.margin.step}
                value={s.margin}
                aria-label="좌우 여백"
                onChange={(e) => updateSettings({ margin: Number(e.target.value) })}
              />
              <output>{num(s.margin)}</output>
            </div>
            <div className={`set-row ${noFont ? 'off' : ''}`}>
              <span className="set-name">글꼴</span>
              <div className="seg" role="group" aria-label="글꼴">
                {FONTS.map(([f, label]) => (
                  <button key={f} disabled={noFont} className={`seg-btn ${s.fontFamily === f ? 'on' : ''}`} onClick={() => updateSettings({ fontFamily: f })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        <button className="ghost small" style={{ marginTop: 8 }} onClick={() => updateSettings({ theme: 'light', fontSize: 18, lineHeight: 1.85, margin: 20, fontFamily: 'system', publisherStyle: true })}>
          기본값으로
        </button>
      </section>
    </div>
  )
}
