<p align="center">
  <img src="btools%20revived%20horizontal.png" alt="btools revived" width="100%">
</p>

# btools-server

A drop-in replacement for the server behind [Building Tools by F3X](https://github.com/F3XTeam/RBX-Building-Tools) (`f3xteam.com/bt`), which no longer responds. It runs on Cloudflare Workers, stores exports in R2, and includes a [Roblox Studio plugin](https://create.roblox.com/store/asset/77796320275565/BTools-Revived-Importer) to import builds.

You can use the public instance (https://btools.owln.ai) with auto-generated API docs, or self-host your own!

BTools only needs a different host. The rest was reverse-engineered so the API contract (paths, request bodies, and response) matches Sync.lua anyways.


> [!WARNING]
> This server does NOT contain the old F3X builds. If you happen to somehow have them, happy to work on a backfill! Open an issue or contact me.


## API
(see [`/openapi.json`](src/openapi.ts))

| Route | Called by | Request | Response |
| --- | --- | --- | --- |
| `POST /bt/export` | `SyncAPI` `Export` (Shift+P) | JSON `{ data, version, userId }`, where `data` is the JSON build from `SerializationV3`. Roblox gzips the body (`PostAsync(..., compress = true)`) | `{ "success": true, "id": "4k6p7" }` |
| `GET /bt/export/:code` | Studio import plugin | — | `{ success, id, version, data, createdAt }` |
| `GET /bt/getFirstMeshData/:assetId` | Mesh tool (when entering an ID) | — | `{ success, meshID, textureID, tint: {x,y,z}, scale: {x,y,z} }`, always HTTP `200`. A model with no mesh returns `{ "success": false }`, so the tool keeps the ID as typed |
| `GET /bt/getDecalImageID/:assetId` | Texture and Mesh tools | — | Image ID as plain text. When no image is found, returns `404` so `GetAsync` throws and the tool keeps the ID as typed |

## Changes from the original

- **No database server.** Exports are stored directly as R2 objects under `exports/<code>.json`.
- **Easy-to-type codes.** Each code is 5 characters long, matching what the original F3X server generated (so games that check code length keep working). Codes are case-insensitive and skip lookalike characters (`0`/`o`, `1`/`l`/`i`).
- **Validated exports.** Gzipped payloads are inflated with a size cap and checked to make sure they actually look like a BTools build, preventing the server from being abused as a free file host.
- **Per-user rate limiting.** Uses a Workers rate-limit binding set to 20 exports per minute per user, which you can adjust or remove in `wrangler.jsonc`.
- **Modern Roblox asset support.** Parses both binary `.rbxm` (LZ4 and zstd, including the newer `Content` property type used by `MeshContent`/`TextureContent`) and XML `.rbxmx`, plus `MeshPart` handles and clothing templates. Lookups are cached at the edge for 7 days.
- **Authenticated asset lookups.** Since Roblox now requires authentication for many assets, you can set `ROBLOX_API_KEY` to a user-owned Open Cloud key with the `legacy-asset:manage` scope. If omitted, the server falls back to anonymous delivery, which still works for older catalog items.

## Development

```bash
pnpm install
pnpm test          # unit and route tests (fixtures in test/fixtures; rebuild with `pnpm fixtures`)
pnpm typecheck
pnpm dev           # run wrangler dev on :8787 with local R2
pnpm plugin        # build dist/BToolsImporter.rbxmx with Rojo

```

## Deployment

```bash
pnpm exec wrangler login
pnpm exec wrangler r2 bucket create btools-exports
pnpm exec wrangler secret put ROBLOX_API_KEY   # optional; see above
pnpm run deploy

```

To configure a custom domain, please set one via `wrangler.jsonc`, which is also the default in `plugin/src/Config.luau`. Keep in mind that the public's instance real worker domain `https://btools-server.unai.workers.dev/bt` points to the same Worker; set `workers_dev` to `false` in `wrangler.jsonc` to disable it.

## Pointing games at it

BTools hardcodes `http://f3xteam.com/bt` and auto-updates from F3X's Roblox asset, so a game will only use this server if it distributes a patched copy of the tool. Run the following snippet in the Roblox Studio **Command Bar** to load the official tool (asset `142785488`), rewrite its three server URLs, disable auto-updating so it doesn't revert itself, and place it in `ServerStorage`:

```lua
local tool = game:GetObjects("rbxassetid://142785488")[1]
local sync = tool.SyncAPI.SyncModule
local source, count = sync.Source:gsub("http://f3xteam%.com/bt/", "[https://btools.owln.ai/bt/](https://btools.owln.ai/bt/)")
assert(count == 3, "expected 3 URLs, found " .. count)
sync.Source = source
tool.AutoUpdate.Value = false
tool.Parent = game:GetService("ServerStorage")
```

To set it back...should BTools ever come back just run the same code but just run the same script in reverse (replace btools with f3xteam, and re-enable AutoUpdate). 

Give players that copy instead of loading F3X's live module (`require(580330877)`, which is what Adonis's `:btools` command uses), and make sure **Allow HTTP Requests** is enabled in **Game Settings > Security**. Any game code written against the original server (checking for 5-character codes or fetching `/bt/export/<code>`) will continue working without changes.

## Studio plugin

Install **[BTools Revived Importer](https://create.roblox.com/store/asset/77796320275565/BTools-Revived-Importer)** from the Roblox Creator Store (or build it from the Rojo project in `plugin/`). In Studio, click **Building Tools → Import**, enter an export code, and press **Enter**. The build is inserted into `Workspace` as a selected `Model` in a single undo step. Any deprecated or inapplicable properties are skipped and noted in Output so the rest of the build still imports cleanly.
