import { createReadStream, readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OCR_LANGUAGES, OCR_LANG_PATH } from './src/pdf-editor/ocrConfig'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

/**
 * Phát dữ liệu ngôn ngữ OCR từ máy chủ của app. Tesseract tự ghép `<thư mục>/<mã>.traineddata.gz`
 * nên tên tệp không thể mang mã băm như các asset khác; phiên bản nằm trong tên thư mục.
 */
function ocrLanguageData(): Plugin {
  const files = OCR_LANGUAGES.map((code) => ({
    url: `/${OCR_LANG_PATH}/${code}.traineddata.gz`,
    source: resolve(rootDir, `node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`),
  }))
  return {
    name: 'ocr-language-data',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.find((f) => f.url === req.url)
        if (!file) return next()
        res.setHeader('Content-Type', 'application/gzip')
        createReadStream(file.source).pipe(res)
      })
    },
    generateBundle() {
      for (const { url, source } of files) {
        this.emitFile({ type: 'asset', fileName: url.slice(1), source: readFileSync(source) })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), ocrLanguageData()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, 'index.html'),
        redirect: resolve(rootDir, 'redirect.html'),
      },
    },
  },
})
