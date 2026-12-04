<p align="center">
  <img src="btools%20revived%20horizontal.png" alt="btools revived" width="100%">
</p>

# btools-server

A replacement for the server behind [Building Tools by F3X](https://github.com/F3XTeam/RBX-Building-Tools) (`f3xteam.com/bt`), which no longer responds. It runs on Cloudflare Workers, keeps exports in R2, and comes with a Studio plugin to import them.

BTools only needs a different host. The paths, request bodies and responses are the ones `SyncAPI.lua` already sends and reads.

## API

The API reference is at [`https://btools.owln.ai`](https://btools.owln.ai) (Scalar), from the OpenAPI 3.1 document at `/openapi.json` (`src/openapi.ts`). The route tests check every real response against that document, so it can't drift from the code.

| Route | Called by | Request | Response |
| --- | --- | --- | --- |
| `POST /bt/export` | `SyncAPI` `Export` (Shift-P) | JSON `{ data, version, userId }`, `data` being the JSON build from `SerializationV3`. Roblox gzips the body (`PostAsync(..., compress = true)`) | `{ "success": true, "id": "4k6p7" }` |
| `GET /bt/export/:code` | Studio import plugin | | `{ success, id, version, data, createdAt }` |
| `GET /bt/getFirstMeshData/:assetId` | Mesh tool, when you type an ID | | `{ success, meshID, textureID, tint: {x,y,z}, scale: {x,y,z} }`, always as a 200 response. A model with no mesh returns `{ "success": false }`, so the tool keeps the ID as typed |
| `GET /bt/getDecalImageID/:assetId` | Texture and Mesh tools | | Image ID as plain text. When there's no image the server answers 404, so `GetAsync` throws and the tool keeps the ID as typed |

## Changes from the original

- **No database server.** Exports are R2 objects under `exports/<code>.json`.
- **Codes are easy to type.** Each code is 5 characters long, like the in-game codes F3X's server gave out (games that check the length keep working). Codes use no characters that look alike (`0/o`, `1/l/i`) and are case-insensitive.
- **Exports are validated.** Gzipped bodies are inflated with a size cap, and only something that looks like a BTools build is stored, so the server can't be used as a free file host.
- **Per-user rate limit.** A Workers rate limit binding (20 exports a minute per user) can be removed in `wrangler.jsonc`.
- **Asset lookups read today's formats.** The server reads binary `.rbxm` (LZ4 and zstd, including the new `Content` property type that `MeshContent`/`TextureContent` use) as well as XML `.rbxmx`. It also handles MeshPart handles and clothing templates. Results are cached at the edge for a week.
- **Assets that need sign-in.** Roblox now requires authentication for many assets. Set `ROBLOX_API_KEY` to a user-owned Open Cloud key with the `legacy-asset:manage` scope. Without a key, the server tries anonymous delivery, which still works for older catalog items.

## Develop

```bash
pnpm install
pnpm test          # unit and route tests (fixtures in test/fixtures, rebuild with `pnpm fixtures`)
pnpm typecheck
pnpm dev           # wrangler dev on :8787 with a local R2
pnpm plugin        # builds dist/BToolsImporter.rbxmx with Rojo
```

## Deploy

```bash
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create btools-exports
pnpm exec wrangler secret put ROBLOX_API_KEY   # optional, see above
pnpm run deploy
```

Live at `https://btools.owln.ai/bt` (custom domain in `wrangler.jsonc`), which is the default in `plugin/src/Config.luau`. Change it there if it moves. `https://btools-server.unai.workers.dev/bt` serves the same Worker; set `workers_dev` to `false` to turn it off.

## Pointing games at it

BTools hardcodes `http://f3xteam.com/bt` and auto-updates from F3X's own Roblox assets, so a game only reaches this server once it keeps its own copy of the tool with the three URLs changed. In Studio, run this in the command bar. It loads the current official tool (asset `142785488`), points it here, turns auto-updating off (the updater would swap it back to F3X's copy) and puts it in `ServerStorage`:

```lua
local tool = game:GetObjects("rbxassetid://142785488")[1]
local sync = tool.SyncAPI.SyncModule
local source, count = sync.Source:gsub("http://f3xteam%.com/bt/", "https://btools.owln.ai/bt/")
assert(count == 3, "expected 3 URLs, found " .. count)
sync.Source = source
tool.AutoUpdate.Value = false
tool.Parent = game:GetService("ServerStorage")
```

Then give players that copy instead of loading F3X's module (`require(580330877)`, which is what Adonis's `:btools` does). Games need **Allow HTTP Requests** on. Code a game wrote against the old server (checking for 5-character codes, fetching `/bt/export/<code>`) keeps working: only the host changes.

## Studio plugin

`plugin/` contains a Rojo project. In Studio, click **Building Tools → Import**, type the code, and press Enter. The build lands in the workspace as one model, selected, as a single undo step. Any property that no longer applies is skipped and noted in Output, so the rest of the import still goes through.
