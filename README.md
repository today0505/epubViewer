# SyncReader

EPUB / PDF / TXT 전용 뷰어. PC는 웹, 모바일은 Android 앱(APK)으로 쓰고,
읽던 위치와 책 파일이 기기 간에 동기화됩니다.

## 구성
- `api/` — Cloudflare Workers + Hono. 파일은 R2, 메타데이터는 D1에 저장.
- `web/` — Vite + React + TypeScript. (이후 Capacitor로 Android 래핑)

## 로컬 개발
```bash
npm install
cp api/.dev.vars.example api/.dev.vars     # 비밀번호/시크릿을 바꿔서 사용
npm run db:migrate:local -w api
npm run dev:api     # http://localhost:8787
npm run dev:web     # http://localhost:5173  (/api 는 8787로 프록시)
```

## 진행 상황
- [x] 1단계: 프로젝트 세팅, 로그인, 업로드(SHA-256 중복 제거), 서재 목록, 안 읽음(레드닷) 기록
- [x] 2단계: 책장 생성·편집·삭제, 여러 책장에 담기, 드래그 정렬(책·책장), 안 읽음 책장, 레드닷
- [ ] 3단계: 뷰어 (EPUB 리플로우 / 고정 레이아웃, PDF, TXT)
- [ ] 4단계: 진행도 동기화, 오프라인
- [ ] 5단계: 읽기 설정, 북마크, 하이라이트, 검색
- [ ] 6단계: Android(Capacitor) + 볼륨 키 + APK 빌드
