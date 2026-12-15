// Block name -> color mapping used when a script returns a block name such as "minecraft:stone".
// Loaded by the voxel worker with importScripts, so it has to stay a plain (non-module) script.
//
// color:   [r, g, b], each 0-255
// opacity: optional, 0-1 (default 1). Anything below 1 is drawn as a transparent block.
//
// side:    optional [r, g, b] for blocks that look different on the sides. `color` is then the top, the
//          sides and bottom use `side`, and the top SIDE_STRIP_HEIGHT of every side keeps the `color`
//          (like the grass overhang in Minecraft). Only for opaque blocks.
//
// Names are case-insensitive and the "minecraft:" prefix is optional ("stone" works too).
// Add your own entries here to use custom names.
const BLOCKS = {
  // Terrain
  "minecraft:stone": { color: [125, 125, 125] },
  "minecraft:granite": { color: [149, 103, 85] },
  "minecraft:diorite": { color: [188, 188, 188] },
  "minecraft:andesite": { color: [136, 136, 136] },
  "minecraft:deepslate": { color: [77, 77, 82] },
  "minecraft:bedrock": { color: [85, 85, 85] },
  "minecraft:cobblestone": { color: [122, 122, 122] },
  "minecraft:mossy_cobblestone": { color: [98, 127, 98] },
  "minecraft:dirt": { color: [134, 96, 67] },
  "minecraft:coarse_dirt": { color: [119, 85, 59] },
  "minecraft:podzol": { color: [91, 63, 24] },
  "minecraft:mycelium": { color: [111, 99, 105] },
  "minecraft:grass_block": { color: [95, 159, 53], side: [134, 96, 67] },
  "minecraft:sand": { color: [219, 207, 163] },
  "minecraft:red_sand": { color: [190, 102, 33] },
  "minecraft:sandstone": { color: [216, 203, 155] },
  "minecraft:red_sandstone": { color: [186, 99, 29] },
  "minecraft:gravel": { color: [131, 127, 126] },
  "minecraft:clay": { color: [160, 166, 179] },
  "minecraft:terracotta": { color: [152, 94, 67] },
  "minecraft:snow_block": { color: [249, 254, 254] },
  "minecraft:snow": { color: [249, 254, 254] },
  "minecraft:packed_ice": { color: [141, 180, 250] },
  "minecraft:blue_ice": { color: [116, 167, 253] },
  "minecraft:obsidian": { color: [15, 11, 25] },
  "minecraft:netherrack": { color: [97, 38, 38] },
  "minecraft:basalt": { color: [80, 81, 86] },
  "minecraft:end_stone": { color: [219, 222, 158] },
  "minecraft:magma_block": { color: [142, 63, 31] },
  "minecraft:glowstone": { color: [171, 131, 84] },

  // Ores
  "minecraft:coal_ore": { color: [105, 105, 105] },
  "minecraft:iron_ore": { color: [136, 129, 122] },
  "minecraft:copper_ore": { color: [124, 125, 120] },
  "minecraft:gold_ore": { color: [143, 140, 125] },
  "minecraft:redstone_ore": { color: [133, 107, 107] },
  "minecraft:lapis_ore": { color: [102, 112, 134] },
  "minecraft:diamond_ore": { color: [121, 141, 140] },
  "minecraft:emerald_ore": { color: [108, 136, 115] },

  // Wood and plants
  "minecraft:oak_log": { color: [109, 85, 50] },
  "minecraft:birch_log": { color: [216, 215, 210] },
  "minecraft:spruce_log": { color: [58, 37, 16] },
  "minecraft:oak_planks": { color: [162, 130, 78] },
  "minecraft:birch_planks": { color: [192, 175, 121] },
  "minecraft:spruce_planks": { color: [114, 84, 48] },
  "minecraft:oak_leaves": { color: [60, 140, 30] },
  "minecraft:birch_leaves": { color: [128, 167, 85] },
  "minecraft:spruce_leaves": { color: [61, 98, 61] },
  "minecraft:cactus": { color: [85, 127, 43] },
  "minecraft:moss_block": { color: [89, 109, 45] },

  // Liquids
  "minecraft:water": { color: [63, 118, 228], opacity: 0.6 },
  "minecraft:lava": { color: [207, 92, 15] },
};

// Fraction of a side face, measured from the top, that uses the top color for blocks with a `side` color.
const SIDE_STRIP_HEIGHT = 0.25;

// Names that mean "no block", same as returning a falsy value.
const AIR_BLOCKS = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);

/** Normalize a block name to its namespaced, lower-case form. */
function normalizeBlockName(name) {
  const id = name.trim().toLowerCase();
  return id.includes(":") ? id : `minecraft:${id}`;
}
