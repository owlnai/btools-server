// The two asset lookups BTools' Mesh and Texture tools call.

import {
  assetIdFromContent,
  findFirst,
  getAnyString,
  getVector3,
  type RbxInstance,
  type Vector3,
} from './rbx/model'

/** Response body of GET /bt/getFirstMeshData/:id, read by Tools/Mesh.lua. */
export interface MeshData {
  success: boolean
  meshID?: string
  textureID?: string
  tint?: Vector3
  scale?: Vector3
}

// Files saved since Roblox's Content migration use the *Content names
const MESH_PROPS = ['MeshId', 'MeshContent']
const TEXTURE_PROPS = ['TextureId', 'TextureContent'] // case-insensitive, so MeshPart's TextureID too

export function firstMeshData(roots: RbxInstance[]): MeshData {
  // Accessories and hats carry a SpecialMesh, which has everything the tool sets
  const special = findFirst(roots, ['SpecialMesh', 'FileMesh'])
  if (special) {
    const meshID = assetIdFromContent(getAnyString(special, MESH_PROPS))
    if (meshID) {
      return {
        success: true,
        meshID,
        textureID: assetIdFromContent(getAnyString(special, TEXTURE_PROPS)),
        tint: getVector3(special, 'VertexColor'),
        scale: getVector3(special, 'Scale'),
      }
    }
  }
  // Newer accessories use a MeshPart handle instead: no tint or scale to copy
  const meshPart = findFirst(roots, ['MeshPart'])
  if (meshPart) {
    const meshID = assetIdFromContent(getAnyString(meshPart, MESH_PROPS))
    if (meshID) {
      return { success: true, meshID, textureID: assetIdFromContent(getAnyString(meshPart, TEXTURE_PROPS)) }
    }
  }
  return { success: false }
}

const IMAGE_PROPERTIES: [className: string, property: string[]][] = [
  ['Decal', ['Texture', 'TextureContent']],
  ['Texture', ['Texture', 'TextureContent']],
  ['Shirt', ['ShirtTemplate']],
  ['Pants', ['PantsTemplate']],
  ['ShirtGraphic', ['Graphic']],
]

/** Image asset ID behind a decal (or clothing) asset; body of GET /bt/getDecalImageID/:id. */
export function decalImageId(roots: RbxInstance[]): string | undefined {
  const inst = findFirst(
    roots,
    IMAGE_PROPERTIES.map(([cls]) => cls),
  )
  if (!inst) return undefined
  const properties = IMAGE_PROPERTIES.find(([cls]) => cls === inst.className)![1]
  return assetIdFromContent(getAnyString(inst, properties))
}
