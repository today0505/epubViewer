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
- [x] 3단계: 뷰어 — TXT(EUC-KR 자동 판별·장 목차), PDF(쪽 단위 지연 렌더링·목차), EPUB(원본 CSS 유지·고정 레이아웃·확대)
- [ ] 4단계: 진행도 동기화, 오프라인
- [ ] 5단계: 읽기 설정, 북마크, 하이라이트, 검색
- [ ] 6단계: Android(Capacitor) + 볼륨 키 + APK 빌드

## 보안 메모
- EPUB 안의 스크립트는 같은 출처(`blob:`)에서 실행될 수 있어 앱을 건드릴 수 있습니다.
  배포 빌드에는 CSP(`web/vite.config.ts`의 `cspPlugin`)가 들어가 `'self'` 외 스크립트를 막습니다.
  (개발 서버에는 CSP가 없으므로 모르는 EPUB은 배포 빌드에서 여세요.)
- `foliate-js`는 npm의 동명 패키지가 아니라 원작자 GitHub 저장소를 커밋으로 고정해 설치합니다.
