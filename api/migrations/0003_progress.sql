-- 읽던 위치. 책마다 사용자당 한 줄.
-- updated_at은 서버가 매기는 시각이다. (기기 시계는 서로 어긋날 수 있어 신뢰하지 않는다)
CREATE TABLE progress (
  user_id TEXT NOT NULL REFERENCES users(id),
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  locator TEXT NOT NULL,          -- 형식별 위치 (EPUB: CFI, PDF: 쪽 번호, TXT: 글자 오프셋)
  fraction REAL NOT NULL,         -- 0~1
  label TEXT,                     -- 화면 표시용 (장 제목, "12 / 340쪽" 등)
  device_id TEXT NOT NULL,        -- 마지막으로 쓴 기기
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id)
);
