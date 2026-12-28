import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * EPUB 안의 스크립트는 같은 출처(blob:)에서 실행되어 앱을 건드릴 수 있다.
 * 그래서 앱 문서에 CSP를 걸어 'self' 외 스크립트를 막는다. blob: iframe은 이 정책을 상속한다.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "media-src 'self' blob:",
  "frame-src blob:",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')

/**
 * foliate-js의 자체 PDF 어댑터는 쓰지 않는다. (PDF는 reader/PdfView.tsx에서 pdf.js로 직접 처리)
 * 이 파일이 import.meta.url 기반 경로를 써서 프로덕션 빌드를 깨뜨리므로 빈 모듈로 바꾼다.
 */
const stubFoliatePdf = (): Plugin => ({
  name: 'syncreader-stub-foliate-pdf',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === './pdf.js' && importer?.includes('/foliate-js/')) return '\0foliate-pdf-stub'
  },
  load(id) {
    if (id === '\0foliate-pdf-stub') return 'export const makePDF = async () => { throw new Error("PDF is handled outside foliate") }'
  },
})

const cspPlugin = (): Plugin => ({
  name: 'syncreader-csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
})

export default defineConfig({
  plugins: [react(), stubFoliatePdf(), cspPlugin()],
  // foliate-js 일부 파일이 최상위 await를 쓴다. (Android WebView 최신 버전, 최신 브라우저에서 지원)
  build: { target: 'es2022' },
  optimizeDeps: {
    esbuildOptions: { target: 'es2022' },
    // foliate-js는 상대 경로 동적 import로 부품을 불러오는 순수 ESM이라 미리 묶지 않는다.
    exclude: ['foliate-js'],
  },
  server: {
    port: 5173,
    // 개발 중에는 /api 요청을 로컬 Worker(wrangler dev, 기본 8787)로 넘긴다.
    proxy: { '/api': 'http://localhost:8787' },
  },
})
