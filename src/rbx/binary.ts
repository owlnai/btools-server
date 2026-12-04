// Reader for Roblox binary models (.rbxm). Only decodes what the lookups need:
// the instance tree plus String, SharedString and Vector3 properties.
// Format reference: https://dom.rojo.space/binary.html

import { decompress as zstdDecompress } from 'fzstd'
import type { PropValue, RbxInstance } from './model'

const MAGIC = '<roblox!'
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
const TYPE_STRING = 0x01
const TYPE_VECTOR3 = 0x0e
const TYPE_SHARED_STRING = 0x1c
const TYPE_CONTENT = 0x22
const CONTENT_SOURCE_URI = 1

const utf8 = new TextDecoder()

export function isBinaryModel(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && utf8.decode(bytes.subarray(0, 8)) === MAGIC
}

/** Decompresses one LZ4 block (no frame header), as Roblox writes them. */
export function lz4Block(src: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen)
  let i = 0
  let o = 0
  const readLength = (n: number) => {
    if (n !== 15) return n
    let b: number
    do {
      b = src[i++]!
      n += b
    } while (b === 255)
    return n
  }
  while (i < src.length) {
    const token = src[i++]!
    const literals = readLength(token >>> 4)
    if (o + literals > outLen || i + literals > src.length) throw new Error('Corrupt LZ4 block')
    out.set(src.subarray(i, i + literals), o)
    i += literals
    o += literals
    if (i >= src.length) break
    const offset = src[i]! | (src[i + 1]! << 8)
    i += 2
    if (offset === 0 || offset > o) throw new Error('Corrupt LZ4 block')
    const matchLength = readLength(token & 15) + 4
    if (o + matchLength > outLen) throw new Error('Corrupt LZ4 block')
    let m = o - offset
    for (let k = 0; k < matchLength; k++) out[o++] = out[m++]!
  }
  if (o !== outLen) throw new Error('Corrupt LZ4 block')
  return out
}

class Reader {
  pos = 0
  private view: DataView
  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  get remaining() {
    return this.bytes.length - this.pos
  }
  take(n: number): Uint8Array {
    if (n > this.remaining) throw new Error('Unexpected end of chunk')
    const out = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }
  u8() {
    return this.take(1)[0]!
  }
  u32() {
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }
  string() {
    return utf8.decode(this.take(this.u32()))
  }
  /** Interleaved big-endian 32-bit words, as used by every numeric array. */
  interleavedU32(count: number): Uint32Array {
    const b = this.take(count * 4)
    const out = new Uint32Array(count)
    for (let i = 0; i < count; i++) {
      out[i] = ((b[i]! << 24) | (b[count + i]! << 16) | (b[2 * count + i]! << 8) | b[3 * count + i]!) >>> 0
    }
    return out
  }
  interleavedI32(count: number): Int32Array {
    return Int32Array.from(this.interleavedU32(count), (v) => (v >>> 1) ^ -(v & 1))
  }
  referents(count: number): Int32Array {
    const refs = this.interleavedI32(count)
    for (let i = 1; i < count; i++) refs[i]! += refs[i - 1]!
    return refs
  }
  interleavedF32(count: number): Float32Array {
    const words = this.interleavedU32(count).map((v) => (v >>> 1) | ((v & 1) << 31))
    return new Float32Array(words.buffer)
  }
}

function readChunks(bytes: Uint8Array): { name: string; data: Uint8Array }[] {
  const r = new Reader(bytes)
  r.take(32) // magic, signature, version, class/instance counts, reserved
  const chunks: { name: string; data: Uint8Array }[] = []
  while (r.remaining >= 16) {
    const name = utf8.decode(r.take(4))
    const compressed = r.u32()
    const uncompressed = r.u32()
    r.take(4)
    let data: Uint8Array
    if (compressed === 0) {
      data = r.take(uncompressed)
    } else {
      const raw = r.take(compressed)
      data = ZSTD_MAGIC.every((b, i) => raw[i] === b) ? zstdDecompress(raw) : lz4Block(raw, uncompressed)
    }
    chunks.push({ name, data })
    if (name === 'END\0') break
  }
  return chunks
}

export function parseBinaryModel(bytes: Uint8Array): RbxInstance[] {
  if (!isBinaryModel(bytes)) throw new Error('Not a Roblox binary model')

  const classes = new Map<number, { name: string; refs: Int32Array }>()
  const byRef = new Map<number, RbxInstance>()
  const sharedStrings: string[] = []
  const roots: RbxInstance[] = []

  for (const { name, data } of readChunks(bytes)) {
    const r = new Reader(data)
    if (name === 'SSTR') {
      r.u32() // version
      const count = r.u32()
      for (let i = 0; i < count; i++) {
        r.take(16) // hash
        sharedStrings.push(r.string())
      }
    } else if (name === 'INST') {
      const classId = r.u32()
      const className = r.string()
      r.u8() // object format (1 = service)
      const refs = r.referents(r.u32())
      classes.set(classId, { name: className, refs })
      for (const ref of refs) byRef.set(ref, { className, props: new Map(), children: [] })
    } else if (name === 'PROP') {
      const cls = classes.get(r.u32())
      const propName = r.string()
      const type = r.u8()
      if (!cls) continue
      const n = cls.refs.length
      const values: (PropValue | undefined)[] = []
      if (type === TYPE_STRING) {
        for (let i = 0; i < n; i++) values.push(r.string())
      } else if (type === TYPE_SHARED_STRING) {
        for (const idx of r.interleavedU32(n)) values.push(sharedStrings[idx])
      } else if (type === TYPE_CONTENT) {
        // Newer files store MeshId/TextureId/Decal.Texture as Content: a source
        // type per instance, then the URIs of the ones that are URIs, in order
        const sources = r.interleavedI32(n)
        const uris: string[] = []
        for (let i = r.u32(); i > 0; i--) uris.push(r.string())
        let next = 0
        for (const source of sources) values.push(source === CONTENT_SOURCE_URI ? uris[next++] : undefined)
      } else if (type === TYPE_VECTOR3) {
        const [xs, ys, zs] = [r.interleavedF32(n), r.interleavedF32(n), r.interleavedF32(n)]
        for (let i = 0; i < n; i++) values.push({ x: xs[i]!, y: ys[i]!, z: zs[i]! })
      } else {
        continue // a type the lookups never need
      }
      values.forEach((value, i) => {
        if (value !== undefined) byRef.get(cls.refs[i]!)?.props.set(propName, value)
      })
    } else if (name === 'PRNT') {
      r.u8() // version
      const count = r.u32()
      const children = r.referents(count)
      const parents = r.referents(count)
      for (let i = 0; i < count; i++) {
        const child = byRef.get(children[i]!)
        if (!child) continue
        const parent = byRef.get(parents[i]!)
        if (parent) parent.children.push(child)
        else roots.push(child)
      }
    }
  }
  return roots
}
