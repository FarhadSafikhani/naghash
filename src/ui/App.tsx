import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { BlockingOverlay } from './BlockingOverlay'
import {
  cropImage,
  getImageSize,
  hexToRgb,
  isRembgReady,
  knockOutChromaBackground,
  preloadBackgroundRemoval,
  reencodePng,
  removeBackground,
  resizeImage,
  rgbToHex,
  sampleChromaKeyColor,
  setCanvasSize,
  trimTransparent,
  type CanvasAnchor,
  type CropRect,
  type ImageSize,
  type Rgb,
} from './imageOps'

const OUTPUT_DIR_KEY = 'naghash.outputDir'
const BG_METHOD_KEY = 'naghash.bgMethod'
const CHROMA_TOLERANCE_KEY = 'naghash.chromaTolerance.v2'
const CHROMA_SMOOTHNESS_KEY = 'naghash.chromaSmoothness.v2'
const CHROMA_SPILL_KEY = 'naghash.chromaSpill.v2'
const DEFAULT_KEY_HEX = '#00ff00'

type EditView = 'main' | 'removeBg'
type BgMethod = 'chroma' | 'ai'

function readStoredUnit(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key)
    if (raw == null) return fallback
    const n = Number(raw)
    if (!Number.isFinite(n)) return fallback
    return Math.min(1, Math.max(0, n))
  } catch {
    return fallback
  }
}

function readStoredMethod(): BgMethod {
  try {
    return localStorage.getItem(BG_METHOD_KEY) === 'ai' ? 'ai' : 'chroma'
  } catch {
    return 'chroma'
  }
}

function normalizeHexInput(raw: string): string {
  const t = raw.trim()
  if (!t) return ''
  return t.startsWith('#') ? t : `#${t}`
}

type Crop = CropRect

function extFromMime(type: string): string {
  if (type === 'image/jpeg') return 'jpg'
  if (type === 'image/png') return 'png'
  if (type === 'image/webp') return 'webp'
  if (type === 'image/gif') return 'gif'
  return 'png'
}

function lockedPairFromWidth(src: ImageSize, width: number): ImageSize {
  const w = Math.max(1, Math.round(width))
  return { width: w, height: Math.max(1, Math.round((w * src.height) / src.width)) }
}

function lockedPairFromHeight(src: ImageSize, height: number): ImageSize {
  const h = Math.max(1, Math.round(height))
  return { width: Math.max(1, Math.round((h * src.width) / src.height)), height: h }
}

function ChainButton({
  locked,
  disabled,
  onClick,
}: {
  locked: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`icon-btn chain-btn${locked ? ' active' : ''}`}
      disabled={disabled}
      onClick={onClick}
      title={locked ? 'Aspect ratio locked' : 'Aspect ratio unlocked'}
      aria-label={locked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
      aria-pressed={locked}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M6.2 9.8 4.8 11.2a2.2 2.2 0 1 1-3.1-3.1l1.8-1.8a2.2 2.2 0 0 1 3.1 0"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity={locked ? 1 : 0.45}
        />
        <path
          d="M9.8 6.2 11.2 4.8a2.2 2.2 0 1 1 3.1 3.1l-1.8 1.8a2.2 2.2 0 0 1-3.1 0"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity={locked ? 1 : 0.45}
        />
        <path
          d="m6.5 9.5 3-3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity={locked ? 1 : 0.25}
        />
      </svg>
    </button>
  )
}

const CANVAS_ANCHORS: { id: CanvasAnchor; label: string }[] = [
  { id: 'top-left', label: 'Top left' },
  { id: 'top', label: 'Top' },
  { id: 'top-right', label: 'Top right' },
  { id: 'left', label: 'Left' },
  { id: 'center', label: 'Center' },
  { id: 'right', label: 'Right' },
  { id: 'bottom-left', label: 'Bottom left' },
  { id: 'bottom', label: 'Bottom' },
  { id: 'bottom-right', label: 'Bottom right' },
]

function AnchorPicker({
  value,
  disabled,
  onChange,
}: {
  value: CanvasAnchor
  disabled?: boolean
  onChange: (anchor: CanvasAnchor) => void
}) {
  return (
    <div className="field field-anchor">
      <span className="field-label" id="canvas-anchor-label">
        Anchor
      </span>
      <div
        className="anchor-grid"
        role="radiogroup"
        aria-labelledby="canvas-anchor-label"
      >
        {CANVAS_ANCHORS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            aria-label={label}
            title={label}
            className={value === id ? 'active' : undefined}
            disabled={disabled}
            onClick={() => onChange(id)}
          />
        ))}
      </div>
    </div>
  )
}

export function App() {
  const [image, setImage] = useState<Blob | null>(null)
  const [original, setOriginal] = useState<Blob | null>(null)
  const [previous, setPrevious] = useState<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [outputDir, setOutputDir] = useState(
    () => localStorage.getItem(OUTPUT_DIR_KEY)?.trim() ?? '',
  )
  const [name, setName] = useState('')
  const [fileExt, setFileExt] = useState('')
  const [imageSize, setImageSize] = useState<ImageSize | null>(null)
  const [sizeWidth, setSizeWidth] = useState(1024)
  const [sizeHeight, setSizeHeight] = useState(1024)
  const [aspectLocked, setAspectLocked] = useState(true)
  const [canvasWidth, setCanvasWidth] = useState(1024)
  const [canvasHeight, setCanvasHeight] = useState(1024)
  const [canvasAspectLocked, setCanvasAspectLocked] = useState(false)
  const [canvasAnchor, setCanvasAnchor] = useState<CanvasAnchor>('center')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | ''; text: string }>({
    kind: '',
    text: '',
  })
  const [dragOver, setDragOver] = useState(false)
  const [cropMode, setCropMode] = useState(false)
  const [crop, setCrop] = useState<Crop | null>(null)
  const [editView, setEditView] = useState<EditView>('main')
  const [bgMethod, setBgMethod] = useState<BgMethod>(readStoredMethod)
  const [chromaKeyRgb, setChromaKeyRgb] = useState<Rgb>([0, 255, 0])
  const [chromaHexDraft, setChromaHexDraft] = useState(DEFAULT_KEY_HEX)
  const [chromaTolerance, setChromaTolerance] = useState(() =>
    readStoredUnit(CHROMA_TOLERANCE_KEY, 0.32),
  )
  const [chromaSmoothness, setChromaSmoothness] = useState(() =>
    readStoredUnit(CHROMA_SMOOTHNESS_KEY, 0.06),
  )
  const [chromaSpill, setChromaSpill] = useState(() => readStoredUnit(CHROMA_SPILL_KEY, 0.45))
  const [bootOverlay, setBootOverlay] = useState<string | null>(() =>
    isRembgReady() ? null : 'Downloading background removal model',
  )
  const dragStart = useRef<{ x: number; y: number } | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const colorInputRef = useRef<HTMLInputElement | null>(null)
  const previousRef = useRef<Blob | null>(null)
  const busyRef = useRef(false)
  previousRef.current = previous
  busyRef.current = busy

  useEffect(() => {
    if (isRembgReady()) {
      setBootOverlay(null)
      return
    }
    let cancelled = false
    setBootOverlay('Downloading background removal model')
    void preloadBackgroundRemoval()
      .then(() => {
        if (!cancelled) setBootOverlay(null)
      })
      .catch((err) => {
        if (cancelled) return
        setBootOverlay(null)
        setStatus({
          kind: 'error',
          text: err instanceof Error ? err.message : String(err),
        })
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (outputDir.trim()) {
      localStorage.setItem(OUTPUT_DIR_KEY, outputDir)
      return
    }
    let cancelled = false
    void fetch('/api/defaults')
      .then((res) => res.json())
      .then((data: { outputDir?: string }) => {
        if (cancelled || !data.outputDir?.trim()) return
        setOutputDir(data.outputDir)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [outputDir])

  useEffect(() => {
    if (!image) {
      setPreviewUrl(null)
      setImageSize(null)
      return
    }
    const url = URL.createObjectURL(image)
    setPreviewUrl(url)
    let cancelled = false
    void getImageSize(image).then((size) => {
      if (cancelled) return
      setImageSize(size)
      setSizeWidth(size.width)
      setSizeHeight(size.height)
      setCanvasWidth(size.width)
      setCanvasHeight(size.height)
    })
    return () => {
      cancelled = true
      URL.revokeObjectURL(url)
    }
  }, [image])

  const loadFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) {
        setStatus({ kind: 'error', text: 'Drop an image file.' })
        return
      }
      setImage(file)
      setOriginal(file)
      setPrevious(null)
      setCrop(null)
      setCropMode(false)
      const match = file.name.match(/\.([^.]+)$/)
      setFileExt(match ? match[1].toLowerCase() : extFromMime(file.type))
      setName(file.name.replace(/\.[^.]+$/, '') || '')
      setStatus({ kind: 'ok', text: `Loaded ${file.name}` })
    },
    [],
  )

  const commitImage = (next: Blob, from: Blob) => {
    setPrevious(from)
    setImage(next)
    setCrop(null)
  }

  const undo = useCallback(() => {
    if (!previous || busy) return
    setImage(previous)
    setFileExt(extFromMime(previous.type))
    setPrevious(null)
    setCrop(null)
    setCropMode(false)
    setStatus({ kind: 'ok', text: 'Undid last edit' })
  }, [previous, busy])

  const reset = useCallback(() => {
    if (!original || busy || image === original) return
    setImage(original)
    setFileExt(
      original instanceof File
        ? original.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() || extFromMime(original.type)
        : extFromMime(original.type),
    )
    setPrevious(null)
    setCrop(null)
    setCropMode(false)
    setStatus({ kind: 'ok', text: 'Reset to original' })
  }, [original, image, busy])

  const clearImage = () => {
    setImage(null)
    setOriginal(null)
    setPrevious(null)
    setImageSize(null)
    setFileExt('')
    setName('')
    setCrop(null)
    setCropMode(false)
    setEditView('main')
    setStatus({ kind: '', text: '' })
  }

  const onSizeWidthChange = (raw: number) => {
    const next = Math.max(0, Math.round(raw) || 0)
    if (aspectLocked && imageSize && next > 0) {
      const pair = lockedPairFromWidth(imageSize, next)
      setSizeWidth(pair.width)
      setSizeHeight(pair.height)
      return
    }
    setSizeWidth(next)
  }

  const onSizeHeightChange = (raw: number) => {
    const next = Math.max(0, Math.round(raw) || 0)
    if (aspectLocked && imageSize && next > 0) {
      const pair = lockedPairFromHeight(imageSize, next)
      setSizeWidth(pair.width)
      setSizeHeight(pair.height)
      return
    }
    setSizeHeight(next)
  }

  const toggleAspectLock = () => {
    setAspectLocked((locked) => {
      const next = !locked
      if (next && imageSize && sizeWidth > 0) {
        const pair = lockedPairFromWidth(imageSize, sizeWidth)
        setSizeWidth(pair.width)
        setSizeHeight(pair.height)
      }
      return next
    })
  }

  const canvasAspectSrc = useMemo(
    (): ImageSize => ({
      width: Math.max(1, canvasWidth || 1),
      height: Math.max(1, canvasHeight || 1),
    }),
    [canvasWidth, canvasHeight],
  )

  const onCanvasWidthChange = (raw: number) => {
    const next = Math.max(0, Math.round(raw) || 0)
    if (canvasAspectLocked && next > 0) {
      const pair = lockedPairFromWidth(canvasAspectSrc, next)
      setCanvasWidth(pair.width)
      setCanvasHeight(pair.height)
      return
    }
    setCanvasWidth(next)
  }

  const onCanvasHeightChange = (raw: number) => {
    const next = Math.max(0, Math.round(raw) || 0)
    if (canvasAspectLocked && next > 0) {
      const pair = lockedPairFromHeight(canvasAspectSrc, next)
      setCanvasWidth(pair.width)
      setCanvasHeight(pair.height)
      return
    }
    setCanvasHeight(next)
  }

  const toggleCanvasAspectLock = () => {
    setCanvasAspectLocked((locked) => {
      const next = !locked
      if (next && canvasWidth > 0) {
        const pair = lockedPairFromWidth(canvasAspectSrc, canvasWidth)
        setCanvasWidth(pair.width)
        setCanvasHeight(pair.height)
      }
      return next
    })
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))
      if (!item) return
      const file = item.getAsFile()
      if (file) void loadFile(file)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [loadFile])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cropMode) {
        e.preventDefault()
        setCropMode(false)
        setCrop(null)
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!previousRef.current || busyRef.current) return
      e.preventDefault()
      undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undo, cropMode])

  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(true)
    setStatus({ kind: '', text: `${label}…` })
    try {
      await fn()
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }, [])

  const setKeyColor = useCallback((rgb: Rgb) => {
    setChromaKeyRgb(rgb)
    setChromaHexDraft(rgbToHex(rgb))
  }, [])

  const applyRemoveBg = () => {
    if (!image) return
    if (bgMethod === 'chroma') {
      const opts = {
        key: chromaKeyRgb,
        tolerance: chromaTolerance,
        smoothness: chromaSmoothness,
        spill: chromaSpill,
      }
      void run('Applying chroma key', async () => {
        commitImage(await knockOutChromaBackground(image, opts), image)
        setFileExt('png')
        setStatus({ kind: 'ok', text: 'Chroma key → PNG' })
      })
      return
    }
    void run('Removing background', async () => {
      commitImage(await removeBackground(image), image)
      setFileExt('png')
      setStatus({ kind: 'ok', text: 'AI remove → PNG' })
    })
  }

  useEffect(() => {
    try {
      localStorage.setItem(BG_METHOD_KEY, bgMethod)
    } catch {
      // ignore
    }
  }, [bgMethod])

  useEffect(() => {
    try {
      localStorage.setItem(CHROMA_TOLERANCE_KEY, String(chromaTolerance))
      localStorage.setItem(CHROMA_SMOOTHNESS_KEY, String(chromaSmoothness))
      localStorage.setItem(CHROMA_SPILL_KEY, String(chromaSpill))
    } catch {
      // ignore
    }
  }, [chromaTolerance, chromaSmoothness, chromaSpill])

  // Sample key from the loaded original (not after Apply edits)
  useEffect(() => {
    if (!original || editView !== 'removeBg') return
    let cancelled = false
    void sampleChromaKeyColor(original)
      .then((rgb) => {
        if (!cancelled) setKeyColor(rgb)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [original, editView, setKeyColor])

  const trim = () => {
    if (!image) return
    void run('Trimming', async () => {
      commitImage(await trimTransparent(image), image)
      setStatus({ kind: 'ok', text: 'Trimmed transparent edges' })
    })
  }

  const resize = () => {
    if (!image || busy || sizeWidth < 1 || sizeHeight < 1) return
    const w = sizeWidth
    const h = sizeHeight
    const stretch = !aspectLocked
    void run('Resizing', async () => {
      const next = await resizeImage(image, w, h, { stretch })
      const size = await getImageSize(next)
      commitImage(next, image)
      setStatus({
        kind: 'ok',
        text: stretch
          ? `Stretched to ${size.width} × ${size.height}`
          : `Resized to ${size.width} × ${size.height}`,
      })
    })
  }

  const applyCanvas = () => {
    if (!image || busy || canvasWidth < 1 || canvasHeight < 1) return
    const w = canvasWidth
    const h = canvasHeight
    void run('Setting canvas', async () => {
      const next = await setCanvasSize(image, w, h, canvasAnchor)
      const size = await getImageSize(next)
      commitImage(next, image)
      setStatus({
        kind: 'ok',
        text: `Canvas ${size.width} × ${size.height} (${canvasAnchor})`,
      })
    })
  }

  const optimize = () => {
    if (!image) return
    void run('Converting to PNG', async () => {
      commitImage(await reencodePng(image), image)
      setFileExt('png')
      setStatus({ kind: 'ok', text: 'Converted to PNG' })
    })
  }

  const applyCrop = () => {
    if (!image || !crop || !imgRef.current) return
    const el = imgRef.current
    const scaleX = el.naturalWidth / el.clientWidth
    const scaleY = el.naturalHeight / el.clientHeight
    const mapped: Crop = {
      left: crop.left * scaleX,
      top: crop.top * scaleY,
      width: crop.width * scaleX,
      height: crop.height * scaleY,
    }
    void run('Cropping', async () => {
      commitImage(await cropImage(image, mapped), image)
      setCropMode(false)
      setStatus({ kind: 'ok', text: 'Cropped' })
    })
  }

  const pickFolder = () => {
    void run('Picking folder', async () => {
      const res = await fetch('/api/pick-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initialPath: outputDir.trim() || undefined }),
      })
      const data = (await res.json()) as { path?: string | null; cancelled?: boolean; error?: string }
      if (!res.ok) throw new Error(data.error || res.statusText)
      if (data.cancelled || !data.path) {
        setStatus({ kind: '', text: 'Folder pick cancelled' })
        return
      }
      setOutputDir(data.path)
      setStatus({ kind: 'ok', text: `Output: ${data.path}` })
    })
  }

  const save = () => {
    if (!image) return
    const ext = fileExt || extFromMime(image.type)
    void run('Saving', async () => {
      const trySave = async (overwrite: boolean) => {
        const form = new FormData()
        form.append('image', image, `image.${ext}`)
        form.append('outputDir', outputDir)
        form.append('name', name)
        form.append('ext', ext)
        form.append('overwrite', String(overwrite))
        return fetch('/api/save', { method: 'POST', body: form })
      }

      let res = await trySave(false)
      if (res.status === 409) {
        const ok = window.confirm('File already exists. Overwrite?')
        if (!ok) {
          setStatus({ kind: '', text: 'Save cancelled' })
          return
        }
        res = await trySave(true)
      }
      const data = (await res.json()) as { path?: string; error?: string }
      if (!res.ok) throw new Error(data.error || res.statusText)
      setStatus({ kind: 'ok', text: `Saved ${data.path}` })
    })
  }

  const onCropPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropMode || !imgRef.current) return
    const rect = imgRef.current.getBoundingClientRect()
    const x = Math.min(Math.max(e.clientX - rect.left, 0), rect.width)
    const y = Math.min(Math.max(e.clientY - rect.top, 0), rect.height)

    if (e.type === 'pointerdown') {
      dragStart.current = { x, y }
      setCrop({ left: x, top: y, width: 0, height: 0 })
      e.currentTarget.setPointerCapture(e.pointerId)
    } else if (e.type === 'pointermove' && dragStart.current) {
      const sx = dragStart.current.x
      const sy = dragStart.current.y
      setCrop({
        left: Math.min(sx, x),
        top: Math.min(sy, y),
        width: Math.abs(x - sx),
        height: Math.abs(y - sy),
      })
    } else if (e.type === 'pointerup') {
      dragStart.current = null
    }
  }

  const canSave = Boolean(image && outputDir.trim() && name.trim()) && !busy
  const fileSizeLabel = useMemo(
    () => (image ? `${(image.size / 1024).toFixed(1)} KB` : ''),
    [image],
  )

  return (
    <div className="app">
      <BlockingOverlay open={bootOverlay !== null} message={bootOverlay ?? undefined} />
      <header className="header" aria-label="Naghash">
        <svg className="brand-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="1.75" />
          <path
            d="M7 15.5c2.2-4.5 4.2-7 6.5-7 1.6 0 2.4 1.2 3.5 4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <circle cx="9.2" cy="9.2" r="1.2" fill="currentColor" />
        </svg>
      </header>

      <div className="grid">
        <section className="panel" aria-label="Image">
          <div className="name-row">
            <input
              id="name"
              type="text"
              placeholder={image ? undefined : 'file-name'}
              aria-label="File name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {image && fileExt ? (
              <button
                type="button"
                className="name-ext"
                disabled={busy || fileExt === 'png' || image.type === 'image/png'}
                onClick={optimize}
                title={
                  fileExt === 'png' || image.type === 'image/png'
                    ? 'Already PNG'
                    : 'Convert to PNG'
                }
                aria-label={
                  fileExt === 'png' || image.type === 'image/png'
                    ? `Extension .${fileExt} (already PNG)`
                    : `Convert .${fileExt} to PNG`
                }
              >
                .{fileExt}
              </button>
            ) : null}
            {fileSizeLabel ? <span className="name-size">{fileSizeLabel}</span> : null}
            {image ? (
              <div className="name-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => document.getElementById('file-input')?.click()}
                >
                  New
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy}
                  onClick={clearImage}
                  title="Clear"
                  aria-label="Clear"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 4.5h9M6.5 4.5V3.25A.75.75 0 0 1 7.25 2.5h1.5a.75.75 0 0 1 .75.75V4.5M5 4.5l.5 8.25A1 1 0 0 0 6.5 13.5h3a1 1 0 0 0 1-.75L11 4.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            ) : null}
          </div>
          <input
            id="file-input"
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void loadFile(file)
            }}
          />
          {!image ? (
            <div
              className={`dropzone${dragOver ? ' active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                const file = e.dataTransfer.files[0]
                if (file) void loadFile(file)
              }}
            >
              <div>
                <strong>Drop an image</strong>
                <div className="hint">or paste from clipboard · PNG / JPG / WebP</div>
                <div style={{ marginTop: '0.75rem' }}>
                  <button type="button" onClick={() => document.getElementById('file-input')?.click()}>
                    Browse file
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div
                className={`preview-wrap${dragOver ? ' drop-active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOver(false)
                  const file = e.dataTransfer.files[0]
                  if (file) void loadFile(file)
                }}
              >
                {previewUrl && (
                  <div
                    className="preview-asset"
                    style={
                      imageSize
                        ? ({
                            '--asset-w': imageSize.width,
                            '--asset-h': imageSize.height,
                          } as CSSProperties)
                        : undefined
                    }
                  >
                    <img ref={imgRef} src={previewUrl} alt="Preview" draggable={false} />
                    {cropMode && (
                      <div
                        className="crop-overlay"
                        onPointerDown={onCropPointer}
                        onPointerMove={onCropPointer}
                        onPointerUp={onCropPointer}
                      >
                        {crop && crop.width > 2 && crop.height > 2 && (
                          <div
                            className="crop-rect"
                            style={{
                              left: crop.left,
                              top: crop.top,
                              width: crop.width,
                              height: crop.height,
                            }}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        <section className="panel" aria-label="Edit">
          <div className="row">
            <button
              type="button"
              className="icon-btn"
              disabled={!previous || busy}
              onClick={undo}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M4.5 6.5H10a3.5 3.5 0 1 1 0 7H8.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path
                  d="M6.5 3.5 3.5 6.5l3 3"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              disabled={!original || busy || image === original}
              onClick={reset}
            >
              Reset
            </button>
            <div className="segmented edit-tabs" role="tablist" aria-label="Edit mode">
              <button
                type="button"
                role="tab"
                aria-selected={editView === 'main'}
                className={editView === 'main' ? 'active' : undefined}
                disabled={busy}
                onClick={() => setEditView('main')}
              >
                Edit
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editView === 'removeBg'}
                className={editView === 'removeBg' ? 'active' : undefined}
                disabled={!image || busy}
                onClick={() => {
                  setEditView('removeBg')
                  setStatus({ kind: '', text: '' })
                }}
              >
                Remove Background
              </button>
            </div>
          </div>

          {editView === 'removeBg' ? (
            <>
              <div className="field">
                <span className="field-label" id="bg-method-label">
                  Method
                </span>
                <div className="segmented" role="group" aria-labelledby="bg-method-label">
                  <button
                    type="button"
                    className={bgMethod === 'chroma' ? 'active' : undefined}
                    disabled={busy}
                    onClick={() => setBgMethod('chroma')}
                  >
                    Chroma Key
                  </button>
                  <button
                    type="button"
                    className={bgMethod === 'ai' ? 'active' : undefined}
                    disabled={busy}
                    onClick={() => setBgMethod('ai')}
                  >
                    AI remove
                  </button>
                </div>
              </div>

              {bgMethod === 'chroma' ? (
                <div className="bg-controls">
                  <div className="field">
                    <span className="field-label" id="chroma-key-label">
                      Key color
                    </span>
                    <div className="key-color-row" aria-labelledby="chroma-key-label">
                      <button
                        type="button"
                        className="key-swatch"
                        disabled={busy}
                        title="Pick key color"
                        aria-label="Pick key color"
                        style={{ background: rgbToHex(chromaKeyRgb) }}
                        onClick={() => colorInputRef.current?.click()}
                      />
                      <input
                        ref={colorInputRef}
                        type="color"
                        className="key-color-native"
                        value={rgbToHex(chromaKeyRgb)}
                        disabled={busy}
                        onChange={(e) => {
                          const rgb = hexToRgb(e.target.value)
                          if (rgb) setKeyColor(rgb)
                        }}
                        tabIndex={-1}
                        aria-hidden="true"
                      />
                      <input
                        id="chroma-hex"
                        type="text"
                        className="key-hex"
                        spellCheck={false}
                        value={chromaHexDraft}
                        disabled={busy}
                        placeholder="#00ff00"
                        aria-label="Key color hex"
                        onChange={(e) => {
                          const next = normalizeHexInput(e.target.value)
                          setChromaHexDraft(next)
                          const rgb = hexToRgb(next)
                          if (rgb) setChromaKeyRgb(rgb)
                        }}
                        onBlur={() => {
                          const rgb = hexToRgb(chromaHexDraft)
                          if (rgb) setKeyColor(rgb)
                          else setChromaHexDraft(rgbToHex(chromaKeyRgb))
                        }}
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor="chroma-tolerance">
                      Tolerance <span className="field-value">{chromaTolerance.toFixed(2)}</span>
                    </label>
                    <input
                      id="chroma-tolerance"
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={chromaTolerance}
                      disabled={busy}
                      onChange={(e) => setChromaTolerance(Number(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="chroma-smoothness">
                      Smoothness <span className="field-value">{chromaSmoothness.toFixed(2)}</span>
                    </label>
                    <input
                      id="chroma-smoothness"
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={chromaSmoothness}
                      disabled={busy}
                      onChange={(e) => setChromaSmoothness(Number(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="chroma-spill">
                      Spill <span className="field-value">{chromaSpill.toFixed(2)}</span>
                    </label>
                    <input
                      id="chroma-spill"
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={chromaSpill}
                      disabled={busy}
                      onChange={(e) => setChromaSpill(Number(e.target.value))}
                    />
                  </div>
                </div>
              ) : (
                <p className="hint">
                  Neural cutout (ISNet). Downloads a model on first use. Better for black or busy
                  backgrounds, weaker on flat chroma colors.
                </p>
              )}

              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={!image || busy}
                  onClick={applyRemoveBg}
                >
                  Apply
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="size-controls">
                <form
                  className="size-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    resize()
                  }}
                >
                  <div className="field">
                    <label htmlFor="size-w">Width</label>
                    <input
                      id="size-w"
                      type="number"
                      min={1}
                      value={sizeWidth || ''}
                      disabled={!image || busy}
                      onChange={(e) => onSizeWidthChange(Number(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        resize()
                      }}
                    />
                  </div>
                  <ChainButton
                    locked={aspectLocked}
                    disabled={!image || busy || !imageSize}
                    onClick={toggleAspectLock}
                  />
                  <div className="field">
                    <label htmlFor="size-h">Height</label>
                    <input
                      id="size-h"
                      type="number"
                      min={1}
                      value={sizeHeight || ''}
                      disabled={!image || busy}
                      onChange={(e) => onSizeHeightChange(Number(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        resize()
                      }}
                    />
                  </div>
                  <button type="button" disabled={!image || busy} onClick={trim}>
                    Trim
                  </button>
                  <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
                </form>

                <form
                  className="size-row size-row-canvas"
                  onSubmit={(e) => {
                    e.preventDefault()
                    applyCanvas()
                  }}
                >
                  <div className="field">
                    <label htmlFor="canvas-w">Canvas width</label>
                    <input
                      id="canvas-w"
                      type="number"
                      min={1}
                      value={canvasWidth || ''}
                      disabled={!image || busy}
                      onChange={(e) => onCanvasWidthChange(Number(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        applyCanvas()
                      }}
                    />
                  </div>
                  <ChainButton
                    locked={canvasAspectLocked}
                    disabled={!image || busy}
                    onClick={toggleCanvasAspectLock}
                  />
                  <div className="field">
                    <label htmlFor="canvas-h">Canvas height</label>
                    <input
                      id="canvas-h"
                      type="number"
                      min={1}
                      value={canvasHeight || ''}
                      disabled={!image || busy}
                      onChange={(e) => onCanvasHeightChange(Number(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        applyCanvas()
                      }}
                    />
                  </div>
                  <AnchorPicker
                    value={canvasAnchor}
                    disabled={!image || busy}
                    onChange={setCanvasAnchor}
                  />
                  <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
                </form>
              </div>

              <div className="row">
                <button
                  type="button"
                  disabled={!image || busy}
                  onClick={() => {
                    setCropMode((v) => !v)
                    setCrop(null)
                  }}
                >
                  {cropMode ? 'Cancel crop' : 'Crop'}
                </button>
                <button
                  type="button"
                  disabled={!image || busy || !crop || crop.width < 2 || crop.height < 2}
                  onClick={applyCrop}
                >
                  Apply crop
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      <footer className="app-footer" aria-label="Save">
        <div className="field">
          <label htmlFor="outdir">Output directory</label>
          <div className="path-row">
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={pickFolder}
              title="Browse for folder"
              aria-label="Browse for folder"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3.1c.3 0 .58.14.76.38L8 4.5h4.5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5v-7Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <input
              id="outdir"
              type="text"
              placeholder="…\naghash\output"
              value={outputDir}
              onChange={(e) => setOutputDir(e.target.value)}
            />
            <button
              type="button"
              className="icon-btn primary"
              disabled={!canSave}
              onClick={save}
              title={`Save .${fileExt || 'png'}`}
              aria-label={`Save .${fileExt || 'png'}`}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M3.5 2.5h7.2L13.5 5.3v8.2a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
                <path
                  d="M5.5 2.5v3.5h5V2.5M5.5 13.5v-4h5v4"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </div>
        {status.kind === 'error' && status.text ? (
          <div className="status error">{status.text}</div>
        ) : null}
      </footer>
    </div>
  )
}
