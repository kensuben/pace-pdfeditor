import workerUrl from 'tesseract.js/dist/worker.min.js?url'
import coreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'
import { OCR_LANGUAGES, OCR_LANG_PATH } from './ocrConfig'

/**
 * Nhận dạng chữ trên ảnh trang, trả về TSV của Tesseract.
 * Mọi tệp đều lấy từ máy chủ của app, không tải mã từ CDN, để CSP không phải mở cho tên miền ngoài.
 */
export async function recognizePage(
  canvas: HTMLCanvasElement,
  onProgress: (percent: number) => void,
): Promise<string> {
  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker(OCR_LANGUAGES, undefined, {
    workerPath: workerUrl,
    corePath: coreUrl,
    langPath: `${window.location.origin}/${OCR_LANG_PATH}`,
    workerBlobURL: false,
    logger: (m) => {
      if (m.status === 'recognizing text') onProgress(Math.round(m.progress * 100))
    },
  })
  try {
    const result = await worker.recognize(canvas, {}, { tsv: true })
    return result.data.tsv || ''
  } finally {
    await worker.terminate()
  }
}
