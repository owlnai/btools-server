// Drop-in replacement for the Building Tools by F3X server (f3xteam.com/bt).
//
//   POST /bt/export                 upload a build, returns { success, id }
//   GET  /bt/export/:code           download a build (Studio import plugin)
//   GET  /bt/getFirstMeshData/:id   mesh, texture, tint and scale inside a model asset
//   GET  /bt/getDecalImageID/:id    image ID behind a decal asset, as plain text
//   GET  /                          API reference (Scalar), from GET /openapi.json
//
// The first, third and fourth routes match what BTools' SyncAPI.lua sends and
// reads byte for byte; only the host changes.

import { fetchAsset, parseModel, type AssetEnv } from './assets'
import { createExport, getExport, type ExportEnv } from './exports'
import { decalImageId, firstMeshData } from './lookup'
import { docsPage, openApiSpec } from './openapi'

export type Env = ExportEnv & AssetEnv

const ASSET_ID = /^\d{1,20}$/
const FOUND_TTL = 60 * 60 * 24 * 7
const MISSING_TTL = 60 * 60

type Lookup = (assetId: string, env: Env) => Promise<{ body: string; status: number; type: string }>

async function readModel(assetId: string, env: Env) {
  const bytes = await fetchAsset(assetId, env)
  if (!bytes) return null
  try {
    return parseModel(bytes)
  } catch {
    return null
  }
}

const meshLookup: Lookup = async (assetId, env) => {
  const roots = await readModel(assetId, env)
  const data = roots ? firstMeshData(roots) : { success: false }
  // Always 200 JSON: Mesh.lua decodes it and checks `success` itself
  return { body: JSON.stringify(data), status: 200, type: 'application/json' }
}

const decalLookup: Lookup = async (assetId, env) => {
  const roots = await readModel(assetId, env)
  const imageId = roots ? decalImageId(roots) : undefined
  // Plain text on success. Anything else must be an HTTP error, so GetAsync
  // throws and the tool falls back to using the typed ID as the image itself.
  return imageId
    ? { body: imageId, status: 200, type: 'text/plain' }
    : { body: 'Not a decal', status: 404, type: 'text/plain' }
}

/** Runs a lookup through the edge cache: asset contents rarely change. */
async function cachedLookup(request: Request, ctx: ExecutionContext, assetId: string, env: Env, lookup: Lookup) {
  if (!ASSET_ID.test(assetId)) return new Response('Invalid asset ID', { status: 400 })
  const cache = caches.default
  const cacheKey = new Request(new URL(request.url).toString(), { method: 'GET' })
  const hit = await cache.match(cacheKey)
  if (hit) return hit

  const { body, status, type } = await lookup(assetId, env)
  const found = status === 200 && !body.startsWith('{"success":false')
  const response = new Response(body, {
    status,
    headers: { 'content-type': type, 'cache-control': `public, max-age=${found ? FOUND_TTL : MISSING_TTL}` },
  })
  ctx.waitUntil(cache.put(cacheKey, response.clone()))
  return response
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean)
    const method = request.method === 'HEAD' ? 'GET' : request.method

    if (method === 'GET' && url.pathname === '/') {
      return new Response(docsPage, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
      })
    }
    if (method === 'GET' && url.pathname === '/openapi.json') {
      return Response.json(openApiSpec, {
        headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' },
      })
    }
    if (parts[0] !== 'bt') return new Response('Not found', { status: 404 })

    const [, route, arg, ...rest] = parts
    if (rest.length > 0) return new Response('Not found', { status: 404 })

    try {
      if (route === 'export' && !arg && method === 'POST') return await createExport(request, env)
      if (route === 'export' && arg && method === 'GET') return await getExport(arg, env)
      if (route === 'getFirstMeshData' && arg && method === 'GET') {
        return await cachedLookup(request, ctx, arg, env, meshLookup)
      }
      if (route === 'getDecalImageID' && arg && method === 'GET') {
        return await cachedLookup(request, ctx, arg, env, decalLookup)
      }
    } catch (error) {
      console.error(error)
      return Response.json({ success: false, error: 'Server error' }, { status: 500 })
    }
    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
