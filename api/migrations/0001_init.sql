CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- 같은 파일(해시)은 사용자당 한 번만 저장한다.
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  file_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('epub','pdf','txt')),
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  -- NULL이면 한 번도 열지 않은 책 (레드닷 표시 기준)
  first_opened_at INTEGER,
  UNIQUE (user_id, file_hash)
);
CREATE INDEX idx_books_user_created ON books(user_id, created_at DESC);
