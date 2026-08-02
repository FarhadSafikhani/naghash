# Naghash

Local drag-drop helper for game assets.

Generate art elsewhere (ChatGPT, Grok, Cursor, …), drop it here, strip the background, crop / resize / trim, then save a real transparent PNG into whatever folder you point at (e.g. Delver’s `src/assets/characters`).

## Stack

- **UI:** Vite + React + TypeScript
- **Background removal:** browser
  - **Chroma Key** — canvas knock-out against a picked key color (lime, pink, etc.)
  - **AI remove** — `@imgly/background-removal` (ONNX ISNet; better for black / busy BGs)
- **Crop / resize / trim:** canvas
- **Server:** Fastify — Windows folder picker + write PNG to disk

## Setup

```bash
pnpm install
pnpm dev
```

- UI: http://127.0.0.1:5188
- API: http://127.0.0.1:8788

## Usage

1. Drop or paste an image
2. **Remove background** opens the bg-removal panel:
   - **Chroma Key** — key color (auto-sampled from corners, editable swatch + hex) + tolerance / smoothness / spill
   - **AI remove** — neural cutout (model downloads on first visit)
3. **Trim** / **Crop** / **Resize** / **Convert to PNG** as needed
4. Set **Output directory** (Browse… or type a path) and **Name**
5. **Save PNG** → `{outputDir}/{name}.png`

Output directory, name, and chroma slider settings are remembered in `localStorage`.

## API

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/pick-folder` | Windows folder dialog → `{ path }` |
| `POST` | `/api/save` | Multipart `image`, `outputDir`, `name`, `overwrite` |

## Notes

- Folder picker is Windows-only in v1; you can always type the path.
- No in-app AI generation yet (optional v2 with your own API keys).
