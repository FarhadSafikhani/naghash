import Fastify from 'fastify'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pickFolderRoute } from './routes/pickFolder.js'
import { saveRoute } from './routes/save.js'

const PORT = Number(process.env.PORT ?? 8788)
const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')
const defaultOutputDir = join(projectRoot, 'output')

await mkdir(defaultOutputDir, { recursive: true })

const app = Fastify({ logger: true, bodyLimit: 50 * 1024 * 1024 })

await app.register(cors, { origin: true })
await app.register(multipart, {
  limits: { fileSize: 50 * 1024 * 1024 },
})

app.get('/api/health', async () => ({ ok: true }))
app.get('/api/defaults', async () => ({ outputDir: defaultOutputDir }))

await pickFolderRoute(app)
await saveRoute(app)

await app.listen({ port: PORT, host: '127.0.0.1' })
console.log(`Naghash server on http://127.0.0.1:${PORT}`)
console.log(`Default output: ${defaultOutputDir}`)
