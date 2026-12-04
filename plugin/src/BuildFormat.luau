--!strict
-- Rebuilds instances from a Building Tools export (build format version 3).
--
-- A build is { Version = 3, Items = { Datum, ... } }. Each Datum is an array:
--   [1] type code, [2] index of the parent item (0 = top level), [3] name ('' = default)
-- followed by fields that depend on the type (see the readers below).

local BuildFormat = {}

local CLASS_BY_CODE: { [number]: string } = {
	[0] = "Part",
	[1] = "WedgePart",
	[2] = "CornerWedgePart",
	[3] = "VehicleSeat",
	[4] = "Seat",
	[5] = "TrussPart",
	[6] = "SpecialMesh",
	[7] = "Texture",
	[8] = "Decal",
	[9] = "PointLight",
	[10] = "SpotLight",
	[11] = "SurfaceLight",
	[12] = "Smoke",
	[13] = "Fire",
	[14] = "Sparkles",
	[15] = "Model",
	[18] = "Folder",
}

-- Name an item gets when its Datum[3] is empty
local DEFAULT_NAME: { [string]: string } = {
	WedgePart = "Wedge",
	CornerWedgePart = "CornerWedge",
	TrussPart = "Truss",
	SpecialMesh = "Mesh",
}

type Datum = { any }
type Warn = (string) -> ()

local function vector3(d: Datum, from: number): Vector3
	return Vector3.new(d[from], d[from + 1], d[from + 2])
end

local function color3(d: Datum, from: number): Color3
	return Color3.new(d[from], d[from + 1], d[from + 2])
end

-- Field readers, keyed by class. Each returns property -> value.
local function readBasePart(d: Datum)
	return {
		Size = vector3(d, 4),
		CFrame = CFrame.new(table.unpack(d, 7, 18)),
		Color = color3(d, 19),
		Material = d[22],
		Anchored = d[23] == 1,
		CanCollide = d[24] == 1,
		Reflectance = d[25],
		Transparency = d[26],
		TopSurface = d[27],
		BottomSurface = d[28],
		FrontSurface = d[29],
		BackSurface = d[30],
		LeftSurface = d[31],
		RightSurface = d[32],
	}
end

local function readLight(d: Datum)
	return { Brightness = d[4], Color = color3(d, 5), Enabled = d[8] == 1, Shadows = d[9] == 1, Range = d[10] }
end

local function readAngledLight(d: Datum)
	local props = readLight(d)
	props.Angle = d[11]
	props.Face = d[12]
	return props
end

local function readDecal(d: Datum)
	return { Texture = d[4], Transparency = d[5], Face = d[6] }
end

local READERS: { [string]: (Datum) -> { [string]: any } } = {
	Part = function(d)
		local props = readBasePart(d)
		props.Shape = d[33]
		return props
	end,
	WedgePart = readBasePart,
	CornerWedgePart = readBasePart,
	Seat = readBasePart,
	VehicleSeat = function(d)
		local props = readBasePart(d)
		props.MaxSpeed = d[33]
		props.Torque = d[34]
		props.TurnSpeed = d[35]
		return props
	end,
	TrussPart = function(d)
		local props = readBasePart(d)
		props.Style = d[33]
		return props
	end,
	SpecialMesh = function(d)
		return {
			MeshType = d[4],
			MeshId = d[5],
			TextureId = d[6],
			Offset = vector3(d, 7),
			Scale = vector3(d, 10),
			VertexColor = vector3(d, 13),
		}
	end,
	Decal = readDecal,
	Texture = function(d)
		local props = readDecal(d)
		props.StudsPerTileU = d[7]
		props.StudsPerTileV = d[8]
		return props
	end,
	PointLight = readLight,
	SpotLight = readAngledLight,
	SurfaceLight = readAngledLight,
	Smoke = function(d)
		return {
			Enabled = d[4] == 1,
			Color = color3(d, 5),
			Size = d[8],
			RiseVelocity = d[9],
			Opacity = d[10],
		}
	end,
	Fire = function(d)
		return {
			Enabled = d[4] == 1,
			Color = color3(d, 5),
			SecondaryColor = color3(d, 8),
			Heat = d[11],
			Size = d[12],
		}
	end,
	Sparkles = function(d)
		return { Enabled = d[4] == 1, SparkleColor = color3(d, 5) }
	end,
	Model = function()
		return {}
	end,
	Folder = function()
		return {}
	end,
}

--[[
	Returns the top-level instances of the build, unparented. Properties that
	fail to apply (e.g. an enum value Roblox has since removed) are skipped and
	reported through `warn` instead of aborting the whole import.
]]
function BuildFormat.inflate(build: { Version: number?, Items: { Datum } }, warn: Warn?): { Instance }
	local report: Warn = warn or function() end
	local instances: { [number]: Instance } = {}

	for index, datum in build.Items do
		local className = CLASS_BY_CODE[datum[1]]
		local reader = className and READERS[className]
		if not reader then
			report(`Skipped item {index}: unknown type {datum[1]}`)
			continue
		end
		local item = Instance.new(className)
		item.Name = if datum[3] == "" then DEFAULT_NAME[className] or className else datum[3]
		for property, value in reader(datum) do
			if value == nil then
				continue
			end
			local ok, err = pcall(function()
				(item :: any)[property] = value
			end)
			if not ok then
				report(`{item.Name}.{property}: {err}`)
			end
		end
		instances[index] = item
	end

	-- Second pass: parents, once every item exists
	local roots = {}
	for index, datum in build.Items do
		local item = instances[index]
		if not item then
			continue
		end
		local parent = instances[datum[2]]
		if parent then
			item.Parent = parent
		else
			table.insert(roots, item)
		end
	end
	-- PrimaryPart must already be inside the model, so this waits for parenting
	for index, datum in build.Items do
		local item = instances[index]
		local primary = datum[4] ~= 0 and instances[datum[4]]
		if item and item:IsA("Model") and primary and primary:IsA("BasePart") and primary:IsDescendantOf(item) then
			item.PrimaryPart = primary
		end
	end
	return roots
end

return BuildFormat
