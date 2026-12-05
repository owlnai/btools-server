import { loadFixture } from './load'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { type Env } from '../src/index'
import { ID_PATTERN } from '../src/exports'
import { openApiSpec } from '../src/openapi'

// --- Minimal stand-ins for the Workers runtime -----------------------------

class MemoryR2 {
  objects = new Map<string, { body: string; customMetadata: Record<string, string>; uploaded: Date }>()
  async put(key: string, body: string, opts: { customMetadata: Record<string, string>; onlyIf?: HeadersInit }) {
    // Create-only writes (If-None-Match: *) return null when the key is taken, as R2 does
    if (opts.onlyIf && new Headers(opts.onlyIf).get('if-none-match') === '*' && this.objects.has(key)) return null
    this.objects.set(key, { body, customMetadata: opts.customMetadata, uploaded: new Date() })
    return {}
  }
  async get(key: string) {
    const o = this.objects.get(key)
    return o && { ...o, text: async () => o.body }
  }
}

const cache = new Map<string, Response>()
const stubCache = () =>
  vi.stubGlobal('caches', {
    default: {
      match: async (req: Request) => cache.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => void cache.set(req.url, res),
    },
  })

const ctx = { waitUntil: (p: Promise<unknown>) => p, passThroughOnException() {} } as unknown as ExecutionContext
let env: Env & { EXPORTS: MemoryR2 }
const call = (path: string, init?: RequestInit) =>
  worker.fetch!(new Request(`http://btools.test${path}`, init) as never, env, ctx) as Promise<Response>

beforeEach(() => {
  env = { EXPORTS: new MemoryR2() } as never
  cache.clear()
  stubCache()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// A build exactly as SerializationV3.SerializeModel encodes it: one red part in a model
const build = JSON.stringify({
  Version: 3,
  Items: [
    [15, 0, 'House', 2],
    [0, 1, '', 4, 1, 2, 0, 5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 256, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  ],
})

/** Makes each crypto.getRandomValues call fill its array with the next byte in `draws`. */
const fixRandomBytes = (draws: number[], fallback = 2) =>
  vi
    .spyOn(crypto, 'getRandomValues')
    .mockImplementation(((array: Uint8Array) => array.fill(draws.shift() ?? fallback)) as unknown as typeof crypto.getRandomValues)

/** HttpService:PostAsync(url, JSONEncode{...}, ApplicationJson, compress = true) */
const robloxExport = (body: unknown) =>
  call('/bt/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    body: gzipSync(JSON.stringify(body)),
  })

describe('POST /bt/export', () => {
  it('stores a gzipped build and returns the shape SyncAPI.lua expects', async () => {
    const res = await robloxExport({ data: build, version: 3, userId: 1234 })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { success: boolean; id: string }
    expect(body.success).toBe(true)
    expect(body.id).toMatch(ID_PATTERN)

    const stored = await call(`/bt/export/${body.id.toUpperCase()}`)
    expect(await stored.json()).toMatchObject({ success: true, id: body.id, version: 3, data: build })
  })

  it('accepts an uncompressed body and a missing userId (Studio plugin mode)', async () => {
    const res = await call('/bt/export', { method: 'POST', body: JSON.stringify({ data: build, version: 3 }) })
    expect(await res.json()).toMatchObject({ success: true })
  })

  it.each([
    ['not JSON', 'nope'],
    ['no data', JSON.stringify({ version: 3 })],
    ['data that is not a build', JSON.stringify({ data: '{"hello":1}', version: 3 })],
  ])('rejects %s', async (_, body) => {
    const res = await call('/bt/export', { method: 'POST', body })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ success: false })
    expect(env.EXPORTS.objects.size).toBe(0)
  })

  it('rejects gzip bombs', async () => {
    const huge = JSON.stringify({ data: JSON.stringify({ Items: [] }) + ' '.repeat(40 * 1024 * 1024), version: 3 })
    const res = await call('/bt/export', { method: 'POST', body: gzipSync(huge) })
    expect(res.status).toBe(413)
  })

  it('never overwrites an export when a new one draws a taken code', async () => {
    // Random bytes that make newId() draw 22222, 22222 again, then 33333
    fixRandomBytes([0, 0, 1])
    const first = (await (await robloxExport({ data: build, version: 3, userId: 1 })).json()) as { id: string }
    const other = JSON.stringify({ Version: 3, Items: [] })
    const second = (await (await robloxExport({ data: other, version: 3, userId: 2 })).json()) as { id: string }
    expect([first.id, second.id]).toEqual(['22222', '33333'])
    expect(await (await call('/bt/export/22222')).json()).toMatchObject({ data: build })
    expect(await (await call('/bt/export/33333')).json()).toMatchObject({ data: other })
  })

  it('gives up with a server error if it keeps drawing taken codes', async () => {
    fixRandomBytes([], 0)
    await robloxExport({ data: build, version: 3, userId: 1 })
    const res = await robloxExport({ data: build, version: 3, userId: 1 })
    expect(res.status).toBe(500)
    expect(env.EXPORTS.objects.size).toBe(1)
  })

  it('applies the per-user rate limit when configured', async () => {
    env.EXPORT_LIMITER = { limit: async () => ({ success: false }) } as never
    const res = await robloxExport({ data: build, version: 3, userId: 1 })
    expect(res.status).toBe(429)
  })
})

describe('GET /bt/export/:code', () => {
  it('404s unknown codes and 400s malformed ones', async () => {
    expect((await call('/bt/export/abcde')).status).toBe(404)
    expect((await call('/bt/export/../x')).status).toBe(404)
    expect((await call('/bt/export/00000')).status).toBe(400)
  })
})

describe('asset lookups', () => {
  const serve = (files: Record<string, string | null>) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const id = url.match(/id=(\d+)|assetId\/(\d+)/)!.slice(1).find(Boolean)!
      const name = files[id]
      if (!name) return new Response('{"errors":[]}', { status: 401 })
      return new Response(loadFixture(name))
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('getFirstMeshData returns mesh, texture, tint and scale', async () => {
    serve({ 1028606: 'hat.rbxm' })
    const res = await call('/bt/getFirstMeshData/1028606')
    expect(await res.json()).toEqual({
      success: true,
      meshID: '1028604',
      textureID: '1028605',
      tint: { x: 0.25, y: 0.5, z: 1 },
      scale: { x: 1.25, y: -0.5, z: 3 },
    })
  })

  it('getFirstMeshData answers success:false (still 200 JSON) for raw meshes and missing assets', async () => {
    serve({ 1: 'mesh-raw.mesh' })
    for (const id of ['1', '2']) {
      const res = await call(`/bt/getFirstMeshData/${id}`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: false })
    }
  })

  it('getDecalImageID returns the image ID as plain text', async () => {
    serve({ 5: 'decal.rbxm' })
    const res = await call('/bt/getDecalImageID/5')
    expect(res.headers.get('content-type')).toBe('text/plain')
    expect(await res.text()).toBe('987654')
  })

  it('getDecalImageID fails with an HTTP error so the tool keeps the typed ID', async () => {
    serve({ 6: 'mesh-raw.mesh' })
    expect((await call('/bt/getDecalImageID/6')).status).toBe(404)
  })

  it('uses the Open Cloud key when set, and caches results', async () => {
    env.ROBLOX_API_KEY = 'test-key'
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('https://apis.roblox.com/')) {
        expect(new Headers(init?.headers).get('x-api-key')).toBe('test-key')
        return Response.json({ location: 'https://cdn.test/decal' })
      }
      expect(url).toBe('https://cdn.test/decal')
      return new Response(loadFixture('decal.rbxm'))
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await (await call('/bt/getDecalImageID/7')).text()).toBe('987654')
    expect(await (await call('/bt/getDecalImageID/7')).text()).toBe('987654')
    expect(fetchMock).toHaveBeenCalledTimes(2) // second answer came from cache
  })

  it('rejects non-numeric IDs', async () => {
    expect((await call('/bt/getFirstMeshData/abc')).status).toBe(400)
  })
})

// --- The OpenAPI document matches what the server really answers ------------

type Schema = Record<string, any>
const spec = openApiSpec as unknown as Schema

/** Just enough JSON Schema for this spec; undocumented properties fail. */
function matches(value: unknown, schema: Schema): boolean {
  if (schema.$ref) return matches(value, spec.components.schemas[schema.$ref.split('/').pop()])
  if (schema.oneOf) return schema.oneOf.filter((s: Schema) => matches(value, s)).length === 1
  if ('const' in schema) return value === schema.const
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null) return false
      const v = value as Record<string, unknown>
      return (
        (schema.required ?? []).every((k: string) => k in v) &&
        Object.entries(v).every(([k, x]) => schema.properties?.[k] !== undefined && matches(x, schema.properties[k]))
      )
    }
    case 'string':
      return typeof value === 'string' && (!schema.pattern || new RegExp(schema.pattern).test(value))
    case 'integer':
      return Number.isInteger(value)
    case 'number':
      return typeof value === 'number'
    default:
      return true
  }
}

async function expectDocumented(method: string, path: string, res: Response) {
  const documented = spec.paths[path]?.[method]?.responses?.[res.status]
  expect(documented, `${method.toUpperCase()} ${path} ${res.status} is documented`).toBeDefined()
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!
  const media = documented.content?.[type]
  expect(media, `${method.toUpperCase()} ${path} ${res.status} documents ${type}`).toBeDefined()
  const body = type === 'application/json' ? await res.json() : await res.text()
  expect(matches(body, media.schema), JSON.stringify(body)).toBe(true)
}

describe('API reference', () => {
  it('serves the Scalar page at / and the spec at /openapi.json', async () => {
    const page = await call('/')
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(await page.text()).toContain("url: '/openapi.json'")
    const res = await call('/openapi.json')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(openApiSpec)))
  })

  it('documents exactly the routes the server has', () => {
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/bt/export',
      '/bt/export/{code}',
      '/bt/getDecalImageID/{assetId}',
      '/bt/getFirstMeshData/{assetId}',
    ])
  })

  it('matches every response the exports routes give', async () => {
    const created = await robloxExport({ data: build, version: 3, userId: 1 })
    const { id } = (await created.clone().json()) as { id: string }
    await expectDocumented('post', '/bt/export', created)
    await expectDocumented('post', '/bt/export', await robloxExport({ data: 'nope', version: 3 }))
    env.EXPORT_LIMITER = { limit: async () => ({ success: false }) }
    await expectDocumented('post', '/bt/export', await robloxExport({ data: build, version: 3, userId: 1 }))
    await expectDocumented('get', '/bt/export/{code}', await call(`/bt/export/${id.toUpperCase()}`))
    await expectDocumented('get', '/bt/export/{code}', await call('/bt/export/abcde'))
    await expectDocumented('get', '/bt/export/{code}', await call('/bt/export/00000'))
  })

  it('matches every response the asset lookups give', async () => {
    const files: Record<string, string> = { 1: 'hat.rbxm', 2: 'meshpart.rbxm', 3: 'decal.rbxm' }
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const name = files[String(input).match(/id=(\d+)/)![1]!]
      return name ? new Response(loadFixture(name)) : new Response('', { status: 401 })
    })
    for (const id of ['1', '2', '4', 'abc']) {
      await expectDocumented('get', '/bt/getFirstMeshData/{assetId}', await call(`/bt/getFirstMeshData/${id}`))
    }
    for (const id of ['3', '4', 'abc']) {
      await expectDocumented('get', '/bt/getDecalImageID/{assetId}', await call(`/bt/getDecalImageID/${id}`))
    }
  })
})
