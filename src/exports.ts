// Build exports: BTools uploads a serialized selection and shows the player a
// short code; the Studio plugin downloads it again with that code.

const ID_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz' // no 0/o, 1/l/i
const ID_LENGTH = 5 // what F3X's server handed out in-game, so games that check code length keep working
export const ID_PATTERN = new RegExp(`^[${ID_ALPHABET}]{${ID_LENGTH}}$`)

// With ~28.6 million codes, needing more than a couple of draws means something is wrong
const MAX_CODE_ATTEMPTS = 10

const MAX_BODY_BYTES = 8 * 1024 * 1024 // as sent (usually gzipped)
const MAX_JSON_BYTES = 32 * 1024 * 1024 // once inflated

export interface ExportEnv {
  EXPORTS: R2Bucket
  EXPORT_LIMITER?: RateLimit
}

/** Body BTools posts to /bt/export (SyncAPI.lua, `Export`). */
interface ExportRequest {
  data: string // JSON-encoded build, see Libraries/SerializationV3.lua
  version: number
  userId?: number
}

export interface StoredExport {
  success: true
  id: string
  version: number
  data: string
  createdAt: string
}

const json = (body: unknown, status = 200) => Response.json(body, { status })
const failure = (error: string, status: number) => json({ success: false, error }, status)

function newId(): string {
  // Rejection sampling keeps every character equally likely
  const limit = 256 - (256 % ID_ALPHABET.length)
  let id = ''
  while (id.length < ID_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < limit && id.length < ID_LENGTH) id += ID_ALPHABET[byte % ID_ALPHABET.length]
    }
  }
  return id
}

const keyFor = (id: string) => `exports/${id}.json`

async function readLimited(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

/** Reads the request body, inflating it when Roblox compressed it (PostAsync's `compress` flag). */
async function readBody(request: Request): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array()
  const raw = await readLimited(request.body, MAX_BODY_BYTES)
  if (!raw) return null
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw
  const inflated = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))
  return readLimited(inflated, MAX_JSON_BYTES)
}

function parseExportRequest(text: string): ExportRequest | string {
  let body: Partial<ExportRequest>
  try {
    body = JSON.parse(text)
  } catch {
    return 'Body is not JSON'
  }
  if (typeof body?.data !== 'string') return 'Missing build data'
  if (typeof body.version !== 'number') return 'Missing build version'
  let build: { Items?: unknown }
  try {
    build = JSON.parse(body.data)
  } catch {
    return 'Build data is not JSON'
  }
  // Only accept things that look like BTools builds, so this can't become a free file host
  if (!Array.isArray(build?.Items)) return 'Build data has no items'
  return { data: body.data, version: body.version, userId: typeof body.userId === 'number' ? body.userId : undefined }
}

export async function createExport(request: Request, env: ExportEnv): Promise<Response> {
  const bytes = await readBody(request)
  if (!bytes) return failure('Build is too large', 413)

  const parsed = parseExportRequest(new TextDecoder().decode(bytes))
  if (typeof parsed === 'string') return failure(parsed, 400)

  if (env.EXPORT_LIMITER) {
    const key = parsed.userId ? `user:${parsed.userId}` : `ip:${request.headers.get('cf-connecting-ip')}`
    const { success } = await env.EXPORT_LIMITER.limit({ key })
    if (!success) return failure('Too many exports, try again in a minute', 429)
  }

  const metadata = {
    version: String(parsed.version),
    createdAt: new Date().toISOString(),
    ...(parsed.userId ? { userId: String(parsed.userId) } : {}),
  }
  // Claim a fresh code with a create-only write: R2 checks the code is free at
  // the moment it commits, so two exports drawing the same code at once can't
  // overwrite each other. The loser gets null and draws again.
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const id = newId()
    const stored = await env.EXPORTS.put(keyFor(id), parsed.data, {
      onlyIf: new Headers({ 'if-none-match': '*' }),
      httpMetadata: { contentType: 'application/json' },
      customMetadata: metadata,
    })
    // BTools reads `success` and shows `id` to the player
    if (stored) return json({ success: true, id })
  }
  throw new Error(`No free export code after ${MAX_CODE_ATTEMPTS} attempts`)
}

export async function getExport(rawId: string, env: ExportEnv): Promise<Response> {
  const id = rawId.toLowerCase()
  if (!ID_PATTERN.test(id)) return failure('Invalid export code', 400)
  const object = await env.EXPORTS.get(keyFor(id))
  if (!object) return failure('No export with that code', 404)
  const body: StoredExport = {
    success: true,
    id,
    version: Number(object.customMetadata?.version ?? 3),
    data: await object.text(),
    createdAt: object.customMetadata?.createdAt ?? object.uploaded.toISOString(),
  }
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=31536000, immutable' },
  })
}
