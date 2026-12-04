// A minimal, format-independent view of a Roblox model file: just the
// instance tree and the few property kinds the lookups need.

export type Vector3 = { x: number; y: number; z: number }
export type PropValue = string | Vector3

export interface RbxInstance {
  className: string
  props: Map<string, PropValue>
  children: RbxInstance[]
}

/** Depth-first, document-order walk over every instance in the model. */
export function* walk(roots: RbxInstance[]): Generator<RbxInstance> {
  for (const root of roots) {
    yield root
    yield* walk(root.children)
  }
}

export function findFirst(roots: RbxInstance[], classNames: string[]): RbxInstance | undefined {
  for (const inst of walk(roots)) {
    if (classNames.includes(inst.className)) return inst
  }
  return undefined
}

/** Case-insensitive property lookup (MeshPart uses `TextureID`, SpecialMesh `TextureId`). */
export function getProp(inst: RbxInstance, name: string): PropValue | undefined {
  const direct = inst.props.get(name)
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  for (const [key, value] of inst.props) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

export function getString(inst: RbxInstance, name: string): string | undefined {
  const v = getProp(inst, name)
  return typeof v === 'string' ? v : undefined
}

/** First of several property names that holds a string, e.g. `MeshId` or its newer `MeshContent` form. */
export function getAnyString(inst: RbxInstance, names: string[]): string | undefined {
  for (const name of names) {
    const v = getString(inst, name)
    if (v) return v
  }
  return undefined
}

export function getVector3(inst: RbxInstance, name: string): Vector3 | undefined {
  const v = getProp(inst, name)
  return typeof v === 'object' ? v : undefined
}

/**
 * Pulls the numeric asset ID out of a content URL such as
 * `rbxassetid://123`, `http://www.roblox.com/asset/?id=123` or a bare `123`.
 * Returns undefined for anything that isn't a Roblox asset reference.
 */
export function assetIdFromContent(content: string | undefined): string | undefined {
  if (!content) return undefined
  const s = content.trim()
  if (/^\d+$/.test(s)) return s
  const m = s.match(/^rbxassetid:\/\/(\d+)/i) ?? s.match(/[?&]id=(\d+)/i)
  return m?.[1]
}
