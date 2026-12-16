// Terrain definition, shared by the Minecraft build and Perlin Fiddle: paste this whole file into the
// fiddle to preview what the addon generates. It is self-contained (no imports).
// Each step is a Molang string. Arrays of lines are joined with no separator so the lines can be
// commented (end each statement with ";"). Template literals can call the helper below.
// Variables set in one step stay available in the later ones.
export const TERRAIN = {
  settings: {
    base_y: 0,
    extent: [-32, 100],
  },
  // Runs once per chunk.
  setup: [
    //-- Initialize base terrain parameters
    "v.base_y = 64;",
    "v.amplitude = 24;",
  ].join(""),

  // Optional: more per-chunk Molang that runs right after setup (v.originx / v.originz are the chunk
  // origin). Ending it with "return 0;" skips the chunk; otherwise do not return anything.
  // Chunks can generate at the same time, so never rely on state shared between chunks.
  // chunk: "...",

  // Runs once per column: noise sets the surface height. Must return 1 to generate the column or 0 to skip it.
  column: [
    `v.height = math.floor(v.base_y + ${fractalNoise({ octaves: 3, scale: 100 })} * v.amplitude);`,
    "return 1;",
  ].join(""),

  // Runs once per block, top to bottom: the first rule whose `condition` is true places its `places_block`.
  // `places_block` is a block name, or an { r, g, b } color (0 to 1) for the fiddle only: the game build skips
  // those rules. Names are colored by the fiddle's own block-to-color database.
  blocks: [
    { condition: "v.originy == v.height", places_block: "minecraft:grass_block" },
    { condition: "v.originy > v.height - 4 && v.originy < v.height", places_block: "minecraft:dirt" },
    { condition: "v.originy <= v.height - 4", places_block: "minecraft:stone" },
  ],
};

/* ---- Helper (returns a Molang string) ------------------------------------------------- */

/**
 * Weighted average of several noise octaves, in the range of q.noise() (-1 to 1).
 * @param {object} p
 * @param {number} p.octaves how many q.noise() calls
 * @param {number} p.scale base feature size in blocks
 * @param {number} [p.persistence] amplitude multiplier per octave (default 0.5)
 * @param {number} [p.lacunarity] frequency multiplier per octave (default 2)
 * @param {string} [p.x] Molang for the x position
 * @param {string} [p.z] Molang for the z position
 */
function fractalNoise(p) {
  const { octaves, scale, persistence = 0.5, lacunarity = 2, x = "v.originx", z = "v.originz" } = p;

  let amp = 1;
  let freq = 1 / scale;
  let total = 0;
  const terms = [];

  for (let i = 0; i < octaves; i++) {
    const off = i * 173; // different offset per octave so layers don't line up
    terms.push(`${amp} * q.noise((${x} + ${off}) * ${freq}, (${z} + ${off}) * ${freq})`);
    total += amp;
    amp *= persistence;
    freq *= lacunarity;
  }

  return `(${terms.join(" + ")}) / ${total}`;
}
