import type { FastifyInstance, FastifyRequest } from 'fastify'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, join, normalize, resolve, sep } from 'node:path'

const ALLOWED_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

function sanitizeExt(raw: string): string {
  const ext = raw.trim().toLowerCase().replace(/^\./, '')
  if (!ALLOWED_EXT.has(ext)) {
    throw Object.assign(new Error('Invalid file extension'), { statusCode: 400 })
  }
  return ext === 'jpeg' ? 'jpg' : ext
}

function sanitizeName(raw: string, ext: string): string {
  const base = basename(raw.trim()).replace(/\.(png|jpe?g|webp|gif)$/i, '')
  if (!base || /[<>:"/\\|?*\x00-\x1f]/.test(base)) {
    throw Object.assign(new Error('Invalid file name'), { statusCode: 400 })
  }
  return `${base}.${ext}`
}

function assertInsideDir(dir: string, filePath: string) {
  const root = resolve(dir) + sep
  const target = resolve(filePath)
  if (!target.startsWith(root) && target !== resolve(dir)) {
    throw Object.assign(new Error('Refusing to write outside output directory'), { statusCode: 400 })
  }
}

async function readSaveParts(request: FastifyRequest): Promise<{
  image: Buffer
  outputDir: string
  name: string
  ext: string
  overwrite: boolean
}> {
  let image: Buffer | null = null
  let outputDir = ''
  let name = ''
  let ext = 'png'
  let overwrite = false

  for await (const part of request.parts()) {
    if (part.type === 'file' && part.fieldname === 'image') {
      image = await part.toBuffer()
    } else if (part.type === 'field') {
      if (part.fieldname === 'outputDir') outputDir = String(part.value)
      if (part.fieldname === 'name') name = String(part.value)
      if (part.fieldname === 'ext') ext = String(part.value)
      if (part.fieldname === 'overwrite') overwrite = String(part.value) === 'true'
    }
  }

  if (!image) throw Object.assign(new Error('No image uploaded'), { statusCode: 400 })
  if (!outputDir.trim()) throw Object.assign(new Error('outputDir required'), { statusCode: 400 })
  if (!name.trim()) throw Object.assign(new Error('name required'), { statusCode: 400 })

  return {
    image,
    outputDir: normalize(outputDir.trim()),
    name,
    ext: sanitizeExt(ext),
    overwrite,
  }
}

export async function saveRoute(app: FastifyInstance) {
  app.post('/api/save', async (request, reply) => {
    const { image, outputDir, name, ext, overwrite } = await readSaveParts(request)
    const fileName = sanitizeName(name, ext)
    const dir = resolve(outputDir)
    const filePath = join(dir, fileName)
    assertInsideDir(dir, filePath)

    await mkdir(dir, { recursive: true })

    try {
      await access(filePath, constants.F_OK)
      if (!overwrite) {
        return reply.code(409).send({ error: 'File exists', path: filePath })
      }
    } catch {
      // does not exist
    }

    await writeFile(filePath, image)
    return { ok: true, path: filePath }
  })
}
