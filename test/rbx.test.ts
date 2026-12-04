import { loadFixture } from './load'
import { describe, expect, it } from 'vitest'
import { parseModel } from '../src/assets'
import { decalImageId, firstMeshData } from '../src/lookup'
import { assetIdFromContent } from '../src/rbx/model'

const fixture = loadFixture
const model = (name: string) => parseModel(fixture(name))!

describe('getFirstMeshData', () => {
  it('reads a SpecialMesh hat from a real XML catalog asset', () => {
    expect(firstMeshData(model('hat-xml.rbxmx'))).toEqual({
      success: true,
      meshID: '1028604',
      textureID: '1028605',
      tint: { x: 1, y: 1, z: 1 },
      scale: { x: 1, y: 1, z: 1 },
    })
  })

  it('reads a SpecialMesh from a binary model (Content-typed MeshContent, LZ4)', () => {
    expect(firstMeshData(model('hat.rbxm'))).toEqual({
      success: true,
      meshID: '1028604',
      textureID: '1028605',
      tint: { x: 0.25, y: 0.5, z: 1 },
      scale: { x: 1.25, y: -0.5, z: 3 },
    })
  })

  it('falls back to a MeshPart handle', () => {
    expect(firstMeshData(model('meshpart.rbxm'))).toEqual({ success: true, meshID: '5555', textureID: '6666' })
  })

  it('reports failure for models without meshes', () => {
    expect(firstMeshData(model('shirt-xml.rbxmx'))).toEqual({ success: false })
  })

  it('does not treat raw mesh files as models', () => {
    expect(parseModel(fixture('mesh-raw.mesh'))).toBeNull()
  })
})

describe('getDecalImageID', () => {
  it('reads a binary Decal', () => expect(decalImageId(model('decal.rbxm'))).toBe('987654'))
  it('reads clothing templates', () => expect(decalImageId(model('shirt-xml.rbxmx'))).toBe('607785311'))
  it('ignores models without images', () => expect(decalImageId(model('meshpart.rbxm'))).toBeUndefined())
})

describe('assetIdFromContent', () => {
  it.each([
    ['rbxassetid://123', '123'],
    ['http://www.roblox.com/asset/?id=456', '456'],
    ['https://www.roblox.com/asset/?version=1&id=789', '789'],
    ['42', '42'],
    ['rbxasset://textures/face.png', undefined],
    ['', undefined],
  ])('%s → %s', (input, expected) => expect(assetIdFromContent(input)).toBe(expected))
})
