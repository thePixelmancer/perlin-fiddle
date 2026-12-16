// Skylands: floating islands. Layered noise decides where an island hangs and how thick it is;
// the underside stretches into a ragged point like a classic sky island, and a second slow noise
// warps the whole layer up and down so the islands don't all float at the same height.
// The biome (grass, podzol, netherrack, ...) comes from temperature/humidity/erosion/weirdness
// noises, with the island noise itself acting as continentalness.
//
// Written as Molang text so it can be copied into the game as it is (no loops or if statements:
// the climate walk is unrolled by walkToPeak() and every choice is a ternary).
export const TERRAIN = {
  // y range scanned in every column, relative to base_y: from below the deepest spike to above the tallest island.
  settings: {
    base_y: 0,
    extent: [-24, 200],
  },

  setup: [
    "v.frequency = 0.002;",
    "v.cutoff = 0.25;", // noise above this becomes island, higher = fewer, smaller islands
    "v.height_scale = 64;", // how far the top rises above the center at full strength
    "v.bottom_stretch = 2;", // the underside reaches this many times deeper than the top rises
    "v.mirror_y = 128;", // height the islands are centered on
    "v.beach_width = 0.05;", // how far in from the edge (in noise units) the beach reaches
    "v.spike_depth = 24;", // how far the underside spikes hang below the smooth bottom
    "v.spike_frequency = 0.035;",
    "v.rough_frequency = 0.12;", // fine bumps on the underside
    "v.warp_frequency = 0.0008;",
    "v.warp_offset = 100;",
    "v.warp_amplitude = 20;",
    // How quickly the climate changes between islands.
    "v.climate_frequency = 0.002;",
  ].join(""),

  column: [
    "v.n = (q.noise(v.originx * v.frequency, v.originz * v.frequency)",
    " + q.noise(v.originx * v.frequency * 2, v.originz * v.frequency * 2) * 0.5",
    " + q.noise(v.originx * v.frequency * 4, v.originz * v.frequency * 4) * 0.25) / 1.75;",

    "v.height = (v.n - v.cutoff) * v.height_scale;",
    "v.warp = q.noise(v.originx * v.warp_frequency + v.warp_offset, v.originz * v.warp_frequency + v.warp_offset) * v.warp_amplitude;",
    "v.center = v.mirror_y + v.warp;",
    "v.top = v.center + v.height;",

    // The top stays smooth, the underside is rugged: ridged noise hangs spikes (stalactites) off it and
    // fine noise chips at it. Both fade in with the island's thickness so the thin edges stay intact.
    "v.thickness = math.clamp(v.height / 16, 0, 1);",
    "v.spikes = math.pow(1 - math.abs(q.noise(v.originx * v.spike_frequency, v.originz * v.spike_frequency)), 3);",
    "v.chips = q.noise(v.originx * v.rough_frequency, v.originz * v.rough_frequency);",
    "v.bottom = v.center - v.height * v.bottom_stretch - (v.spikes * v.spike_depth + v.chips * 4) * v.thickness;",

    // Within the beach width of the island's edge the surface is sand instead of grass.
    "v.is_beach = v.n - v.cutoff < v.beach_width;",

    // Biomes: picked from vanilla-style climate noises (offsets keep them independent). Continentalness
    // is the island noise v.n itself: there is no sea here, so "how far inland" is simply how far v.n
    // is above the island cutoff.
    // The climate is sampled at the island's peak rather than at the column, so a whole island shares
    // one biome instead of the climate cutting across it. The peak is found by walking uphill on the
    // island noise with shrinking steps, so every column of an island lands on (nearly) the same spot.
    "v.ax = v.originx;",
    "v.az = v.originz;",
    walkToPeak(12),
    "v.temperature = q.noise(v.ax * v.climate_frequency + 1000, v.az * v.climate_frequency + 1000);",
    "v.humidity = q.noise(v.ax * v.climate_frequency + 2000, v.az * v.climate_frequency + 2000);",
    "v.erosion = q.noise(v.ax * v.climate_frequency * 1.5 + 3000, v.az * v.climate_frequency * 1.5 + 3000);",
    "v.weirdness = q.noise(v.ax * v.climate_frequency * 1.5 + 4000, v.az * v.climate_frequency * 1.5 + 4000);",
    "v.continentalness = v.n - v.cutoff;",

    // Biome ids (see the rules in blocks):
    // 0 plains, 1 forest (podzol), 2 nether, 3 desert, 4 snowy, 5 mushroom, 6 end, 7 badlands,
    // 8 stony peak. Noise values cluster near 0, so the thresholds are small.
    "v.biome = v.temperature < -0.2 ? 4",
    " : v.temperature > 0.2 ? (v.humidity > 0.1 ? 0 : v.humidity > -0.1 ? 7 : 3)",
    " : v.humidity > 0.1 ? 1 : 0;",

    // High weirdness replaces the biome with an exotic one chosen by temperature.
    "v.biome = v.weirdness > 0.35 ? (v.temperature > 0.1 ? 2 : v.temperature < -0.1 ? 6 : 5) : v.biome;",

    // Deep inland with low erosion the island rises into bare rock.
    "v.biome = v.continentalness > 0.2 && v.erosion < -0.15 && v.biome < 2 ? 8 : v.biome;",

    // Columns with no island stay empty, so no block rule runs for them.
    "return v.n > v.cutoff;",
  ].join(""),

  // The first rule that matches places its block; a block outside the island matches no rule and stays air.
  blocks: [
    rule("v.biome == 0 && v.is_beach && LAYER == 0", "minecraft:sand"),
    rule("v.biome == 0 && v.is_beach && LAYER < 4", "minecraft:sandstone"),
    rule("v.biome == 0 && LAYER == 0", "minecraft:grass_block"),
    rule("v.biome == 1 && LAYER == 0", "minecraft:podzol"),
    rule("v.biome == 2 && LAYER < 4", "minecraft:netherrack"),
    rule("v.biome == 2", "minecraft:basalt"),
    rule("v.biome == 3 && LAYER < 4", "minecraft:sand"),
    rule("v.biome == 3", "minecraft:sandstone"),
    rule("v.biome == 4 && LAYER == 0", "minecraft:snow_block"),
    rule("v.biome == 5 && LAYER == 0", "minecraft:mycelium"),
    rule("v.biome == 6", "minecraft:end_stone"),
    rule("v.biome == 7 && LAYER == 0", "minecraft:red_sand"),
    rule("v.biome == 7 && LAYER < 4", "minecraft:terracotta"),
    rule("v.biome == 8 && LAYER < 3", "minecraft:gravel"),
    rule("v.biome <= 5 && LAYER < 4", "minecraft:dirt"),
    rule("1", "minecraft:stone"),
  ],
};

/* ---- Helpers (return Molang strings) -------------------------------------------------- */

/** A block rule that only applies inside the island. LAYER is how many blocks below the surface (0 = the surface block). */
function rule(condition, places_block) {
  const inside = "v.originy <= v.top && v.originy >= v.bottom";
  return { condition: `${inside} && (${condition.replaceAll("LAYER", "math.floor(v.top - v.originy)")})`, places_block };
}

/** Molang has no loops here, so each uphill step on the island noise is written out, with the step shrinking by 25% each time. */
function walkToPeak(steps) {
  const lines = [];
  let step = 100;
  for (let i = 0; i < steps; i++) {
    lines.push(
      "v.gx = q.noise((v.ax + 8) * v.frequency, v.az * v.frequency) - q.noise((v.ax - 8) * v.frequency, v.az * v.frequency);",
      "v.gz = q.noise(v.ax * v.frequency, (v.az + 8) * v.frequency) - q.noise(v.ax * v.frequency, (v.az - 8) * v.frequency);",
      "v.glen = math.sqrt(v.gx * v.gx + v.gz * v.gz) + 0.000001;",
      `v.ax = v.ax + (v.gx / v.glen) * ${step};`,
      `v.az = v.az + (v.gz / v.glen) * ${step};`
    );
    step *= 0.75;
  }
  return lines.join("");
}
