/** 한국어 TXT는 UTF-8이 아닌 EUC-KR(CP949)인 경우가 많아 인코딩을 판별해서 읽는다. */
export function decodeText(buf: ArrayBuffer): { text: string; encoding: string } {
  const u8 = new Uint8Array(buf)
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'utf-8' }
  if (u8[0] === 0xff && u8[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'utf-16le' }
  if (u8[0] === 0xfe && u8[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'utf-16be' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' }
  } catch {
    // UTF-8로 해석되지 않으면 한국어 레거시 인코딩으로 본다. (WHATWG의 euc-kr은 CP949 확장 포함)
    return { text: new TextDecoder('euc-kr').decode(u8), encoding: 'euc-kr' }
  }
}

export type Paragraph = { text: string; offset: number }
export type Chapter = { label: string; offset: number }

// "제1장", "1화", "Chapter 3", "프롤로그" 같은 짧은 제목 줄을 장 구분으로 본다.
const CHAPTER_RE =
  /^\s*(제\s*[0-9０-９一二三四五六七八九十百]+\s*[장화편부회권절]|第\s*[0-9０-９一二三四五六七八九十百]+\s*[章話回節]|chapter\s+[0-9ivxl]+|[0-9]{1,4}\s*[화장편]\s*[.:)\-]?|프롤로그|에필로그|서장|종장|prologue|epilogue)/i

export function parseText(text: string): { paragraphs: Paragraph[]; chapters: Chapter[]; length: number } {
  const normalized = text.replace(/\r\n?/g, '\n')
  const paragraphs: Paragraph[] = []
  const chapters: Chapter[] = []
  let offset = 0
  for (const line of normalized.split('\n')) {
    const t = line.trim()
    if (t) {
      paragraphs.push({ text: t, offset })
      if (t.length <= 40 && CHAPTER_RE.test(t)) chapters.push({ label: t, offset })
    }
    offset += line.length + 1
  }
  return { paragraphs, chapters, length: Math.max(1, normalized.length) }
}

/** offsets(오름차순)에서 target 이하인 마지막 인덱스 */
export function lastIndexAtOrBefore(offsets: number[], target: number): number {
  let lo = 0
  let hi = offsets.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] <= target) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}
