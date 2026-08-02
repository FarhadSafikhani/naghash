/** Browser-side image ops (no sharp / Node rembg). */

export type CropRect = { left: number; top: number; width: number; height: number }

/** Bump when the rembg model/package changes so the FTUE download runs again. */
export const REMBG_READY_KEY = 'naghash.rembgReady'
const REMBG_READY_VALUE = '1.7.0-medium'

let rembgPreload: Promise<void> | null = null

export function isRembgReady(): boolean {
  try {
    return localStorage.getItem(REMBG_READY_KEY) === REMBG_READY_VALUE
  } catch {
    return false
  }
}

function markRembgReady() {
  try {
    localStorage.setItem(REMBG_READY_KEY, REMBG_READY_VALUE)
  } catch {
    // ignore quota / private mode
  }
}

/** One-time download of ONNX/wasm assets (cached by the browser afterwards). */
export function preloadBackgroundRemoval(): Promise<void> {
  if (!rembgPreload) {
    rembgPreload = (async () => {
      const { preload } = await import('@imgly/background-removal')
      await preload()
      markRembgReady()
    })().catch((err) => {
      rembgPreload = null
      throw err
    })
  }
  return rembgPreload
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Failed to decode image'))
    }
    img.src = url
  })
}

/** Formats we can round-trip through canvas. Anything else falls back to PNG. */
export type EncodeMime = 'image/png' | 'image/jpeg' | 'image/webp'

export function encodeMimeFromBlob(blob: Blob): EncodeMime {
  if (blob.type === 'image/jpeg') return 'image/jpeg'
  if (blob.type === 'image/webp') return 'image/webp'
  return 'image/png'
}

function canvasToBlob(canvas: HTMLCanvasElement, type: EncodeMime): Promise<Blob> {
  const quality = type === 'image/jpeg' || type === 'image/webp' ? 0.92 : undefined
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error(`Failed to encode ${type}`))
        else resolve(blob)
      },
      type,
      quality,
    )
  })
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return canvasToBlob(canvas, 'image/png')
}

/** Re-encode canvas in the source blob’s format (does not convert). */
function canvasToSameFormat(canvas: HTMLCanvasElement, source: Blob): Promise<Blob> {
  return canvasToBlob(canvas, encodeMimeFromBlob(source))
}

export async function removeBackground(blob: Blob): Promise<Blob> {
  await preloadBackgroundRemoval()
  const { removeBackground: rembg } = await import('@imgly/background-removal')
  return rembg(blob)
}

export type Rgb = [r: number, g: number, b: number]

export type ChromaKeyOptions = {
  /** Key color to knock out (0–255 per channel). */
  key: Rgb
  /** 0–1 color distance from key that becomes fully transparent. */
  tolerance: number
  /** 0–1 soft-edge band beyond tolerance. */
  smoothness: number
  /** 0–1 key-color fringe cleanup on kept edge pixels. */
  spill: number
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)))
}

/** Normalized RGB distance in 0–1 (√3-scaled). */
function rgbDistance(
  r: number,
  g: number,
  b: number,
  kr: number,
  kg: number,
  kb: number,
): number {
  const dr = (r - kr) / 255
  const dg = (g - kg) / 255
  const db = (b - kb) / 255
  return Math.sqrt(dr * dr + dg * dg + db * db) / Math.sqrt(3)
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => clampByte(c).toString(16).padStart(2, '0')).join('')}`
}

export function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function sampleCornerKey(data: Uint8ClampedArray, w: number, h: number): Rgb {
  const at = (x: number, y: number): Rgb => {
    const i = (y * w + x) * 4
    return [data[i], data[i + 1], data[i + 2]]
  }
  const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)]
  let best = 1e9
  let a = corners[0]
  let b = corners[1]
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const d = rgbDistance(
        corners[i][0],
        corners[i][1],
        corners[i][2],
        corners[j][0],
        corners[j][1],
        corners[j][2],
      )
      if (d < best) {
        best = d
        a = corners[i]
        b = corners[j]
      }
    }
  }
  return [
    Math.round((a[0] + b[0]) / 2),
    Math.round((a[1] + b[1]) / 2),
    Math.round((a[2] + b[2]) / 2),
  ]
}

/** Sample a solid-background key color from image corners. */
export async function sampleChromaKeyColor(blob: Blob): Promise<Rgb> {
  const img = await loadImage(blob)
  const w = Math.max(1, img.naturalWidth || img.width)
  const h = Math.max(1, img.naturalHeight || img.height)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D is required to sample key color')
  ctx.drawImage(img, 0, 0)
  return sampleCornerKey(ctx.getImageData(0, 0, w, h).data, w, h)
}

/** Pull the key’s dominant channel toward the other two (generic despill). */
function despillChannels(
  r: number,
  g: number,
  b: number,
  kr: number,
  kg: number,
  kb: number,
  amount: number,
): Rgb {
  if (amount <= 0) return [r, g, b]
  const sum = kr + kg + kb
  if (sum < 1) return [r, g, b]
  const wr = kr / sum
  const wg = kg / sum
  const wb = kb / sum
  let nr = r
  let ng = g
  let nb = b
  if (wr >= wg && wr >= wb && wr > 0.38) {
    const avg = (g + b) / 2
    nr = Math.round(r - amount * wr * (r - avg))
  } else if (wg >= wr && wg >= wb && wg > 0.38) {
    const avg = (r + b) / 2
    ng = Math.round(g - amount * wg * (g - avg))
  } else if (wb > 0.38) {
    const avg = (r + g) / 2
    nb = Math.round(b - amount * wb * (b - avg))
  }
  return [clampByte(nr), clampByte(ng), clampByte(nb)]
}

/**
 * Hard chroma knock-out against a chosen key color (lime, pink, etc.).
 * Matching pixels become fully transparent (RGB zeroed), including enclosed holes.
 */
export async function knockOutChromaBackground(
  blob: Blob,
  options: ChromaKeyOptions,
): Promise<Blob> {
  const img = await loadImage(blob)
  const w = Math.max(1, img.naturalWidth || img.width)
  const h = Math.max(1, img.naturalHeight || img.height)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D is required for chroma key')
  ctx.drawImage(img, 0, 0)
  const imageData = ctx.getImageData(0, 0, w, h)
  const { data } = imageData

  const [kr, kg, kb] = options.key
  const tol = clamp01(options.tolerance)
  const soft = Math.max(0.001, clamp01(options.smoothness))
  const spill = clamp01(options.spill)

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const srcA = data[i + 3] / 255
    if (srcA <= 0) continue

    const dist = rgbDistance(r, g, b, kr, kg, kb)
    const match = 1 - clamp01((dist - tol) / soft)

    if (match >= 0.999) {
      data[i] = 0
      data[i + 1] = 0
      data[i + 2] = 0
      data[i + 3] = 0
      continue
    }

    let [nr, ng, nb] = [r, g, b]
    if (spill > 0 && match > 0) {
      ;[nr, ng, nb] = despillChannels(r, g, b, kr, kg, kb, spill * (0.35 + 0.65 * match))
    }

    const alpha = srcA * (1 - match)
    if (alpha <= 0.004) {
      data[i] = 0
      data[i + 1] = 0
      data[i + 2] = 0
      data[i + 3] = 0
      continue
    }

    if (match > 0) {
      const keep = 1 - match
      nr = Math.round(nr * keep)
      ng = Math.round(ng * keep)
      nb = Math.round(nb * keep)
    }

    data[i] = nr
    data[i + 1] = ng
    data[i + 2] = nb
    data[i + 3] = Math.round(alpha * 255)
  }

  ctx.putImageData(imageData, 0, 0)
  return canvasToPngBlob(canvas)
}

export async function cropImage(blob: Blob, crop: CropRect): Promise<Blob> {
  const img = await loadImage(blob)
  const canvas = document.createElement('canvas')
  const w = Math.max(1, Math.round(crop.width))
  const h = Math.max(1, Math.round(crop.height))
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(
    img,
    Math.round(crop.left),
    Math.round(crop.top),
    w,
    h,
    0,
    0,
    w,
    h,
  )
  return canvasToSameFormat(canvas, blob)
}

export type ImageSize = { width: number; height: number }

export type CanvasAnchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'

function anchorOffset(
  canvasSize: number,
  imageSize: number,
  align: 'start' | 'center' | 'end',
): number {
  if (align === 'start') return 0
  if (align === 'end') return canvasSize - imageSize
  return Math.round((canvasSize - imageSize) / 2)
}

function anchorXY(
  anchor: CanvasAnchor,
  canvasW: number,
  canvasH: number,
  imageW: number,
  imageH: number,
): { x: number; y: number } {
  const xAlign =
    anchor === 'top-left' || anchor === 'left' || anchor === 'bottom-left'
      ? 'start'
      : anchor === 'top-right' || anchor === 'right' || anchor === 'bottom-right'
        ? 'end'
        : 'center'
  const yAlign =
    anchor === 'top-left' || anchor === 'top' || anchor === 'top-right'
      ? 'start'
      : anchor === 'bottom-left' || anchor === 'bottom' || anchor === 'bottom-right'
        ? 'end'
        : 'center'
  return {
    x: anchorOffset(canvasW, imageW, xAlign),
    y: anchorOffset(canvasH, imageH, yAlign),
  }
}

export async function getImageSize(blob: Blob): Promise<ImageSize> {
  const img = await loadImage(blob)
  return { width: img.naturalWidth, height: img.naturalHeight }
}

/** Scale to width×height. Uniform by default; pass stretch to allow non-uniform (squish). */
export async function resizeImage(
  blob: Blob,
  width: number,
  height: number,
  opts?: { stretch?: boolean },
): Promise<Blob> {
  const img = await loadImage(blob)
  const targetW = Math.max(1, Math.round(width))
  const targetH = Math.max(1, Math.round(height))

  let w: number
  let h: number
  if (opts?.stretch) {
    w = targetW
    h = targetH
  } else {
    // Prefer the scale that lands closest to both targets when rounding drifted slightly.
    const scaleW = targetW / img.naturalWidth
    const scaleH = targetH / img.naturalHeight
    const scale =
      Math.abs(scaleW * img.naturalHeight - targetH) <= Math.abs(scaleH * img.naturalWidth - targetW)
        ? scaleW
        : scaleH
    w = Math.max(1, Math.round(img.naturalWidth * scale))
    h = Math.max(1, Math.round(img.naturalHeight * scale))
  }

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  return canvasToSameFormat(canvas, blob)
}

/** Set exact canvas size at 1:1 — pad if larger, crop if smaller (no rescale). */
export async function setCanvasSize(
  blob: Blob,
  canvasW: number,
  canvasH: number,
  anchor: CanvasAnchor = 'center',
): Promise<Blob> {
  const img = await loadImage(blob)
  const cw = Math.max(1, Math.round(canvasW))
  const ch = Math.max(1, Math.round(canvasH))
  const { x, y } = anchorXY(anchor, cw, ch, img.naturalWidth, img.naturalHeight)

  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d')!
  // Opaque fill so JPEG/WebP don’t bake transparency as black.
  if (encodeMimeFromBlob(blob) !== 'image/png') {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, cw, ch)
  } else {
    ctx.clearRect(0, 0, cw, ch)
  }
  ctx.drawImage(img, x, y)
  return canvasToSameFormat(canvas, blob)
}

/** Trim near-transparent edges. */
export async function trimTransparent(blob: Blob, alphaThreshold = 8): Promise<Blob> {
  const img = await loadImage(blob)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0)
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)

  let top = height
  let left = width
  let right = 0
  let bottom = 0

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3]!
      if (a > alphaThreshold) {
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }

  if (right < left || bottom < top) return blob

  return cropImage(blob, {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1,
  })
}

/** Re-encode as PNG (browser “optimize” = clean re-export). */
export async function reencodePng(blob: Blob): Promise<Blob> {
  const img = await loadImage(blob)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0)
  return canvasToPngBlob(canvas)
}
