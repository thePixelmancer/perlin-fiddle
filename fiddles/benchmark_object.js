// Speed benchmark, terrain object version. benchmark_functions.js is the same terrain written as functions:
// both produce identical blocks, so any difference in generation time comes from how the code is given.
// Heavy on purpose: a domain-warped 5-octave surface with rivers, plus caves and ores that call q.noise()
// for most blocks below the surface.
export const TERRAIN = {
  settings: {
    base_y: 0,
    extent: [-32, 100],
  },

  setup: [
    "v.sea_y = 62;",
    "v.amplitude = 40;",
  ].join(""),

  column: [
    // Warp the position with two low-frequency noises.
    "v.wx = v.originx + q.noise(v.originx * 0.01, v.originz * 0.01) * 30;",
    "v.wz = v.originz + q.noise((v.originx + 500) * 0.01, (v.originz + 500) * 0.01) * 30;",
    // Base terrain, then rivers carved where a second noise is close to 0.
    `v.base = ${fractalNoise({ octaves: 5, scale: 200, x: "v.wx", z: "v.wz" })};`,
    "v.river = math.abs(q.noise(v.wx * 0.004, v.wz * 0.004));",
    "v.carve = math.clamp((0.06 - v.river) / 0.06, 0, 1) * 0.5;",
    "v.height = math.floor(v.sea_y + (v.base - v.carve) * v.amplitude);",
    "return 1;",
  ].join(""),

  // The first rule that matches places its block. Caves and ores come first so they replace the stone.
  blocks: [
    { condition: "v.originy < v.height - 6 && v.originy > 0 && q.noise(v.originx * 0.04 + v.originy * 0.07, v.originz * 0.04 - v.originy * 0.07) > 0.5", places_block: "minecraft:air" },
    { condition: "v.originy < v.height - 8 && q.noise(v.originx * 0.2 + 300, v.originz * 0.2 + v.originy * 0.2) > 0.8", places_block: "minecraft:iron_ore" },
    { condition: "v.originy == v.height && v.height > v.sea_y + 1", places_block: "minecraft:grass_block" },
    { condition: "v.originy <= v.height && v.originy >= v.height - 2 && v.height <= v.sea_y + 1", places_block: "minecraft:sand" },
    { condition: "v.originy > v.height - 4 && v.originy < v.height", places_block: "minecraft:dirt" },
    { condition: "v.originy <= v.height - 4", places_block: "minecraft:stone" },
    { condition: "v.originy <= v.sea_y", places_block: "minecraft:water" },
  ],
};

/* ---- Helper (returns a Molang string) ------------------------------------------------- */

/** Weighted average of several noise octaves, in the range of q.noise() (-1 to 1). */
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
