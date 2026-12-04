// OpenAPI description of the server, served at /openapi.json and rendered by
// Scalar at /. The paths and shapes are the ones BTools already uses, so this
// documents a fixed contract; test/worker.test.ts checks real responses against it.

const SCALAR_VERSION = '1.87.0'

const vector3 = {
  type: 'object',
  required: ['x', 'y', 'z'],
  properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
}

const failure = {
  type: 'object',
  required: ['success', 'error'],
  properties: { success: { const: false }, error: { type: 'string' } },
}

const assetIdParam = {
  name: 'assetId',
  in: 'path',
  required: true,
  description: 'Roblox asset ID',
  schema: { type: 'string', pattern: '^\\d{1,20}$' },
  example: '1028606',
}

const jsonResponse = (description: string, schema: object) => ({
  description,
  content: { 'application/json': { schema } },
})
const textResponse = (description: string, example: string) => ({
  description,
  content: { 'text/plain': { schema: { type: 'string' }, example } },
})
const failureRef = { $ref: '#/components/schemas/Failure' }

export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Building Tools server',
    version: '1.0.0',
    description: [
      'A replacement for the server behind Building Tools by F3X (`f3xteam.com/bt`).',
      '',
      'The `/bt` paths and their bodies are fixed by what BTools already sends and reads, so a game only needs a copy of the tool that points at this host. `GET /bt/export/{code}` is new: the Studio import plugin uses it to download a build.',
      '',
      'Plain `http://` works as well as `https://`, as the original tool used it.',
    ].join('\n'),
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Exports', description: 'Builds players export from BTools (Shift-P) and import in Studio.' },
    { name: 'Asset lookups', description: 'Called by the Mesh and Texture tools when a player types an asset ID.' },
  ],
  paths: {
    '/bt/export': {
      post: {
        tags: ['Exports'],
        operationId: 'createExport',
        summary: 'Export a build',
        description:
          'Stores a build and returns the code the player types into the Studio plugin. Roblox gzips the body (`HttpService:PostAsync(..., compress = true)`); uncompressed bodies are accepted too. Limited to 8 MB as sent, 32 MB once inflated, and 20 exports a minute per user.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ExportRequest' },
              example: {
                data: '{"Version":3,"Items":[[15,0,"House",0]]}',
                version: 3,
                userId: 1,
              },
            },
          },
        },
        responses: {
          200: jsonResponse('Stored', { $ref: '#/components/schemas/ExportCreated' }),
          400: jsonResponse('The body is not a BTools build', failureRef),
          413: jsonResponse('The build is too large', failureRef),
          429: jsonResponse('Too many exports from this user in the last minute', failureRef),
        },
      },
    },
    '/bt/export/{code}': {
      get: {
        tags: ['Exports'],
        operationId: 'getExport',
        summary: 'Download a build',
        description: 'Returns an exported build by its code. Codes are case-insensitive.',
        parameters: [
          {
            name: 'code',
            in: 'path',
            required: true,
            description: 'Code returned by `POST /bt/export`',
            schema: { type: 'string', pattern: '^[2-9a-hjkmnp-zA-HJKMNP-Z]{5}$' },
            example: '4k6p7',
          },
        ],
        responses: {
          200: jsonResponse('The build', { $ref: '#/components/schemas/StoredExport' }),
          400: jsonResponse('Not a valid code', failureRef),
          404: jsonResponse('No export with that code', failureRef),
        },
      },
    },
    '/bt/getFirstMeshData/{assetId}': {
      get: {
        tags: ['Asset lookups'],
        operationId: 'getFirstMeshData',
        summary: 'Mesh inside a model asset',
        description:
          'Finds the first `SpecialMesh` (or, failing that, `MeshPart`) in a model asset such as a hat, and returns what the Mesh tool copies from it. Always answers 200: when there is no mesh, the body is `{ "success": false }` and the tool keeps the ID as typed. Results are cached for a week, misses for an hour.',
        parameters: [assetIdParam],
        responses: {
          200: jsonResponse('Mesh data, or `success: false` when the asset has no mesh', {
            oneOf: [{ $ref: '#/components/schemas/MeshData' }, { $ref: '#/components/schemas/MeshNotFound' }],
          }),
          400: textResponse('The asset ID is not a number', 'Invalid asset ID'),
        },
      },
    },
    '/bt/getDecalImageID/{assetId}': {
      get: {
        tags: ['Asset lookups'],
        operationId: 'getDecalImageID',
        summary: 'Image behind a decal asset',
        description:
          'Returns the image asset ID behind a decal, texture or clothing asset, as plain text. When there is no image the answer is a 404, so `GetAsync` throws and the tool uses the typed ID as the image itself. Results are cached for a week, misses for an hour.',
        parameters: [{ ...assetIdParam, example: '607785314' }],
        responses: {
          200: textResponse('Image asset ID', '607785311'),
          400: textResponse('The asset ID is not a number', 'Invalid asset ID'),
          404: textResponse('The asset is not a decal', 'Not a decal'),
        },
      },
    },
  },
  components: {
    schemas: {
      ExportRequest: {
        type: 'object',
        required: ['data', 'version'],
        properties: {
          data: {
            type: 'string',
            description:
              'The build, JSON-encoded by BTools (`SerializationV3`): `{ "Version": 3, "Items": [...] }`. It must contain an `Items` array.',
          },
          version: { type: 'integer', description: 'Build format version, 3 for current BTools', example: 3 },
          userId: { type: 'integer', description: 'Roblox user ID of the exporting player' },
        },
      },
      ExportCreated: {
        type: 'object',
        required: ['success', 'id'],
        properties: {
          success: { const: true },
          id: { type: 'string', description: 'Export code, 5 characters', example: '4k6p7' },
        },
      },
      StoredExport: {
        type: 'object',
        required: ['success', 'id', 'version', 'data', 'createdAt'],
        properties: {
          success: { const: true },
          id: { type: 'string', example: '4k6p7' },
          version: { type: 'integer', example: 3 },
          data: { type: 'string', description: 'The build as it was exported' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      MeshData: {
        type: 'object',
        required: ['success', 'meshID'],
        properties: {
          success: { const: true },
          meshID: { type: 'string', example: '1028604' },
          textureID: { type: 'string', example: '1028605' },
          tint: { ...vector3, description: '`SpecialMesh.VertexColor`; absent for a `MeshPart`' },
          scale: { ...vector3, description: '`SpecialMesh.Scale`; absent for a `MeshPart`' },
        },
      },
      MeshNotFound: {
        type: 'object',
        required: ['success'],
        properties: { success: { const: false } },
      },
      Failure: failure,
    },
  },
} as const

export const docsPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Building Tools server</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_VERSION}"></script>
    <script>
      Scalar.createApiReference('#app', { url: '/openapi.json' })
    </script>
  </body>
</html>
`
