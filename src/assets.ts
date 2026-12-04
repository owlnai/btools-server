// Downloads Roblox assets and reads them as models.

import { isBinaryModel, parseBinaryModel } from './rbx/binary'
import type { RbxInstance } from './rbx/model'
import { parseXmlModel } from './rbx/xml'

const MAX_ASSET_BYTES = 20 * 1024 * 1024
const OPEN_CLOUD_URL = 'https://apis.roblox.com/asset-delivery-api/v1/assetId/'
const LEGACY_URL = 'https://assetdelivery.roblox.com/v1/asset/?id='

export interface AssetEnv {
  /** User-owned Open Cloud key with the legacy-asset:manage scope. */
  ROBLOX_API_KEY?: string
}

async function readBody(res: Response): Promise<Uint8Array | null> {
  if (!res.ok || !res.body) return null
  const length = Number(res.headers.get('content-length') ?? 0)
  if (length > MAX_ASSET_BYTES) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > MAX_ASSET_BYTES) return null
  // The CDN sometimes hands back gzip without a Content-Encoding header
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  }
  return bytes
}

/** Returns the asset's raw content, or null if Roblox won't serve it. */
export async function fetchAsset(assetId: string, env: AssetEnv): Promise<Uint8Array | null> {
  if (env.ROBLOX_API_KEY) {
    const res = await fetch(OPEN_CLOUD_URL + assetId, { headers: { 'x-api-key': env.ROBLOX_API_KEY } })
    if (res.ok) {
      const { location } = (await res.json()) as { location?: string }
      if (location) {
        const bytes = await readBody(await fetch(location))
        if (bytes) return bytes
      }
    }
  }
  // Anonymous delivery still works for many older assets
  return readBody(await fetch(LEGACY_URL + assetId))
}

/** Parses asset content as a model, or returns null if it's something else (a mesh, an image…). */
export function parseModel(bytes: Uint8Array): RbxInstance[] | null {
  if (isBinaryModel(bytes)) return parseBinaryModel(bytes)
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).replace(/^﻿/, '').trimStart()
  if (head.startsWith('<roblox')) return parseXmlModel(new TextDecoder().decode(bytes))
  return null
}
