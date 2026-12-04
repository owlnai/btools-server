--!strict
-- Downloads an export by its code and rebuilds it in the workspace.

local ChangeHistoryService = game:GetService("ChangeHistoryService")
local HttpService = game:GetService("HttpService")
local Selection = game:GetService("Selection")

local BuildFormat = require(script.Parent.BuildFormat)

local Importer = {}

export type Result = { ok: true, model: Model, warnings: { string } } | { ok: false, error: string }

local CODE_PATTERN = "^[%w]+$"

local function fetchBuild(serverUrl: string, code: string): (boolean, any)
	local ok, response = pcall(HttpService.RequestAsync, HttpService, {
		Url = `{serverUrl}/export/{code}`,
		Method = "GET",
	})
	if not ok then
		return false, `Could not reach the server: {response}`
	end
	if response.StatusCode == 404 then
		return false, "No export with that code."
	end
	if not response.Success then
		return false, `Server error ({response.StatusCode}).`
	end
	local decoded, body = pcall(HttpService.JSONDecode, HttpService, response.Body)
	if not decoded or type(body) ~= "table" or not body.success then
		return false, "The server sent an unexpected response."
	end
	if body.version ~= 3 then
		return false, `This export uses build format {body.version}, which this plugin can't read.`
	end
	local parsed, build = pcall(HttpService.JSONDecode, HttpService, body.data)
	if not parsed or type(build) ~= "table" or type(build.Items) ~= "table" then
		return false, "The export is damaged."
	end
	return true, build
end

function Importer.import(serverUrl: string, rawCode: string): Result
	local code = rawCode:gsub("%s", ""):lower()
	if code == "" or not code:match(CODE_PATTERN) then
		return { ok = false, error = "Enter the code BTools showed when you exported." }
	end

	local fetched, buildOrError = fetchBuild(serverUrl, code)
	if not fetched then
		return { ok = false, error = buildOrError }
	end

	local warnings = {}
	local roots = BuildFormat.inflate(buildOrError, function(message)
		table.insert(warnings, message)
	end)
	if #roots == 0 then
		return { ok = false, error = "The export has nothing to import." }
	end

	local recording = ChangeHistoryService:TryBeginRecording(`Import BTools export {code}`)
	local model = Instance.new("Model")
	model.Name = `BTools export {code}`
	for _, root in roots do
		root.Parent = model
	end
	model.Parent = workspace
	Selection:Set({ model })
	if recording then
		ChangeHistoryService:FinishRecording(recording, Enum.FinishRecordingOperation.Commit)
	end

	return { ok = true, model = model, warnings = warnings }
end

return Importer
