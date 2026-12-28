-- 북마크와 하이라이트. 삭제는 행을 지우지 않고 deleted=1로 남겨 다른 기기에도 전달한다(tombstone).
CREATE TABLE annotations (
  id TEXT PRIMARY KEY,            -- 기기에서 만든 UUID
  user_id TEXT NOT NULL REFERENCES users(id),
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bookmark', 'highlight')),
  locator TEXT NOT NULL,          -- 형식별 위치 (EPUB: CFI, PDF/TXT: JSON)
  fraction REAL NOT NULL,         -- 책 안에서의 대략적 위치 0~1 (정렬/표시용)
  label TEXT,                     -- 장 제목, "12쪽" 등
  text TEXT,                      -- 하이라이트한 글 / 북마크 위치의 문장
  note TEXT,
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,    -- 서버가 매긴 시각 (동기화 기준)
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_annotations_book ON annotations(user_id, book_id, updated_at);

-- 읽기 설정(글꼴 크기, 테마 등). 사용자당 한 줄, 모든 책에 공통.
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
