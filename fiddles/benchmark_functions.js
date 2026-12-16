// Speed benchmark, function version. benchmark_object.js is the same terrain written as a terrain object:
// both produce identical blocks, so any difference in generation time comes from how the code is given.
// Heavy on purpose: a domain-warped 5-octave surface with rivers, plus caves and ores that call q.noise()
// for most blocks below the surface.

export const TERRAIN = { setup, column, blocks };

function setup() {
  v.sea_y = 62;
  v.amplitude = 40;
}

// Weighted average of several noise octaves, in the range of q.noise() (-1 to 1).
function fractalNoise(octaves, scale, x, z) {
  let amp = 1;
  let freq = 1 / scale;
  let total = 0;
  let sum = 0;

  for (let i = 0; i < octaves; i++) {
    const off = i * 173; // different offset per octave so layers don't line up
    sum += amp * q.noise((x + off) * freq, (z + off) * freq);
    total += amp;
    amp *= 0.5;
    freq *= 2;
  }

  return sum / total;
}

function column() {
  // Warp the position with two low-frequency noises.
  v.wx = v.originx + q.noise(v.originx * 0.01, v.originz * 0.01) * 30;
  v.wz = v.originz + q.noise((v.originx + 500) * 0.01, (v.originz + 500) * 0.01) * 30;

  // Base terrain, then rivers carved where a second noise is close to 0.
  v.base = fractalNoise(5, 200, v.wx, v.wz);
  v.river = math.abs(q.noise(v.wx * 0.004, v.wz * 0.004));
  v.carve = math.clamp((0.06 - v.river) / 0.06, 0, 1) * 0.5;
  v.height = math.floor(v.sea_y + (v.base - v.carve) * v.amplitude);
  return 1;
}

function blocks() {
  const x = v.originx;
  const y = v.originy;
  const z = v.originz;
  const height = v.height;

  // Caves and ores come first so they replace the stone.
  if (y < height - 6 && y > 0 && q.noise(x * 0.04 + y * 0.07, z * 0.04 - y * 0.07) > 0.5) return "minecraft:air";
  if (y < height - 8 && q.noise(x * 0.2 + 300, z * 0.2 + y * 0.2) > 0.8) return "minecraft:iron_ore";
  if (y == height && height > v.sea_y + 1) return "minecraft:grass_block";
  if (y <= height && y >= height - 2 && height <= v.sea_y + 1) return "minecraft:sand";
  if (y > height - 4 && y < height) return "minecraft:dirt";
  if (y <= height - 4) return "minecraft:stone";
  if (y <= v.sea_y) return "minecraft:water";
  return null;
}
