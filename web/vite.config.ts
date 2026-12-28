import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 개발 중에는 /api 요청을 로컬 Worker(wrangler dev, 기본 8787)로 넘긴다.
    proxy: { '/api': 'http://localhost:8787' },
  },
})
