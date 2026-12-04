--!strict
-- Building Tools import plugin: turns an export code back into parts.

local Config = require(script.Config)
local Importer = require(script.Importer)

local toolbar = plugin:CreateToolbar("Building Tools")
local button = toolbar:CreateButton("Import", "Import a Building Tools export by its code", "rbxassetid://141911973")
button.ClickableWhenViewportHidden = true

local widget = plugin:CreateDockWidgetPluginGuiAsync(
	"BToolsImporter",
	DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, false, 280, 170, 240, 150)
)
widget.Title = "Building Tools import"

local function serverUrl(): string
	local saved = plugin:GetSetting(Config.SERVER_URL_SETTING)
	return if type(saved) == "string" and saved ~= "" then saved else Config.DEFAULT_SERVER_URL
end

-- UI ---------------------------------------------------------------------------

local function themed(object: GuiObject, color: Enum.StudioStyleGuideColor)
	local function apply()
		local theme = settings().Studio.Theme :: StudioTheme
		if object:IsA("TextLabel") or object:IsA("TextBox") or object:IsA("TextButton") then
			(object :: any).TextColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainText)
		end
		object.BackgroundColor3 = theme:GetColor(color)
	end
	apply()
	settings().Studio.ThemeChanged:Connect(apply)
end

local root = Instance.new("Frame")
root.Size = UDim2.fromScale(1, 1)
root.BorderSizePixel = 0
themed(root, Enum.StudioStyleGuideColor.MainBackground)
root.Parent = widget

local padding = Instance.new("UIPadding")
for _, side in { "PaddingTop", "PaddingBottom", "PaddingLeft", "PaddingRight" } do
	(padding :: any)[side] = UDim.new(0, 10)
end
padding.Parent = root

local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 6)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = root

local function textBox(order: number, placeholder: string, text: string): TextBox
	local box = Instance.new("TextBox")
	box.LayoutOrder = order
	box.Size = UDim2.new(1, 0, 0, 28)
	box.PlaceholderText = placeholder
	box.Text = text
	box.ClearTextOnFocus = false
	box.Font = Enum.Font.SourceSans
	box.TextSize = 16
	box.TextXAlignment = Enum.TextXAlignment.Left
	themed(box, Enum.StudioStyleGuideColor.InputFieldBackground)
	local inner = Instance.new("UIPadding")
	inner.PaddingLeft = UDim.new(0, 6)
	inner.Parent = box
	box.Parent = root
	return box
end

local codeBox = textBox(1, "Export code, e.g. 4k6p7", "")

local importButton = Instance.new("TextButton")
importButton.LayoutOrder = 2
importButton.Size = UDim2.new(1, 0, 0, 28)
importButton.Text = "Import"
importButton.Font = Enum.Font.SourceSansBold
importButton.TextSize = 16
themed(importButton, Enum.StudioStyleGuideColor.DialogMainButton)
importButton.Parent = root

local status = Instance.new("TextLabel")
status.LayoutOrder = 3
status.Size = UDim2.new(1, 0, 0, 34)
status.BackgroundTransparency = 1
status.TextWrapped = true
status.TextXAlignment = Enum.TextXAlignment.Left
status.TextYAlignment = Enum.TextYAlignment.Top
status.Font = Enum.Font.SourceSans
status.TextSize = 14
status.Text = ""
themed(status, Enum.StudioStyleGuideColor.MainBackground)
status.Parent = root

local serverBox = textBox(4, "Server URL", serverUrl())
serverBox.TextSize = 12
serverBox.FocusLost:Connect(function()
	local url = serverBox.Text:gsub("%s", ""):gsub("/+$", "")
	plugin:SetSetting(Config.SERVER_URL_SETTING, if url == Config.DEFAULT_SERVER_URL then nil else url)
	serverBox.Text = serverUrl()
end)

-- Behaviour --------------------------------------------------------------------

local busy = false
local function runImport()
	if busy then
		return
	end
	busy = true
	importButton.Text = "Importing…"
	status.Text = ""
	local result = Importer.import(serverUrl(), codeBox.Text)
	if result.ok then
		local note = if #result.warnings > 0 then ` ({#result.warnings} properties skipped, see Output)` else ""
		status.Text = `Imported {result.model.Name}.{note}`
		for _, message in result.warnings do
			warn(`[Building Tools import] {message}`)
		end
	else
		status.Text = result.error
	end
	importButton.Text = "Import"
	busy = false
end

importButton.Activated:Connect(runImport)
codeBox.FocusLost:Connect(function(enterPressed)
	if enterPressed then
		runImport()
	end
end)

button.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)
widget:GetPropertyChangedSignal("Enabled"):Connect(function()
	button:SetActive(widget.Enabled)
	if widget.Enabled then
		codeBox:CaptureFocus()
	end
end)
