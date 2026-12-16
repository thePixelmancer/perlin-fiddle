// Basic 3D terrain: layered noise sets the surface height of every column,
// rivers are carved into it, and the script fills each block by its depth.

export const TERRAIN = { setup, column, blocks };

function setup() {
  v.sea_y = 62;
  v.scale = 0.005;
}

function column() {
  // Terrain base octaves
  v.oct1 = q.noise(v.originx * v.scale, v.originz * v.scale) / 2 + 0.5;
  v.oct2 = (q.noise(v.originx * v.scale * 2, v.originz * v.scale * 2) / 2 + 0.5) * 0.5;
  v.oct3 = (q.noise(v.originx * v.scale * 4, v.originz * v.scale * 4) / 2 + 0.5) * 0.25;
  v.oct4 = (q.noise(v.originx * v.scale * 8, v.originz * v.scale * 8) / 2 + 0.5) * 0.125;
  v.oct5 = (q.noise(v.originx * v.scale * 16, v.originz * v.scale * 16) / 2 + 0.5) * 0.0625;

  v.elevation = (v.oct1 + v.oct2 + v.oct3 + v.oct4 + v.oct5) / (1 + 0.5 + 0.25 + 0.125 + 0.0625);
  v.elevation = math.pow(v.elevation, 1.3);
  v.elevation = math.clamp(v.elevation, 0, 1);

  // River noise (higher frequency)
  v.river_scale = 0.01;
  v.river_noise = q.noise(v.originx * v.river_scale, v.originz * v.river_scale);

  // Distance to the river centerline: close to 0 means river center
  v.river_dist = math.abs(v.river_noise);
  v.river_width = 0.02; // smaller = thinner rivers

  // Carve river into elevation by subtracting based on distance to river centerline
  v.river_effect = math.clamp((v.river_width - v.river_dist) / v.river_width, 0, 1) * 0.4; // max carve depth 0.4
  v.elevation = math.clamp(v.elevation - v.river_effect, 0, 1);

  // Elevation 0.35 (the old shoreline) sits at sea level; the rest spreads around it.
  v.height = math.floor(v.sea_y + (v.elevation - 0.35) * 120);

  // Beach, grass, rock and snow bands by elevation.
  v.red = v.elevation < 0.35 ? 0.8
    : v.elevation < 0.55 ? 0.9 - (v.elevation - 0.35) * 2.5 * 0.3
    : v.elevation < 0.75 ? 0.4 + (v.elevation - 0.55) * 5 * 0.2
    : 0.8 + (v.elevation - 0.75) * 4;
  v.green = v.elevation < 0.35 ? 0.75
    : v.elevation < 0.55 ? 0.85 - (v.elevation - 0.35) * 2.5 * 0.25
    : v.elevation < 0.75 ? 0.7 + (v.elevation - 0.55) * 5 * 0.15
    : 0.8 + (v.elevation - 0.75) * 4;
  v.blue = v.elevation < 0.35 ? 0.5
    : v.elevation < 0.55 ? 0.6 - (v.elevation - 0.35) * 2.5 * 0.2
    : v.elevation < 0.75 ? 0.3 - (v.elevation - 0.55) * 5 * 0.1
    : 0.8 + (v.elevation - 0.75) * 4;
  return 1;
}

function blocks() {
  v.depth = v.height - v.originy; // blocks below the surface

  // Water above low ground, surface colors, darker subsurface, then stone.
  return v.depth < 0 ? (v.originy <= v.sea_y ? "minecraft:water" : null)
    : v.depth == 0 ? { r: v.red, g: v.green, b: v.blue }
    : v.depth < 4 ? { r: v.red * 0.65, g: v.green * 0.65, b: v.blue * 0.65 }
    : { r: 0.45, g: 0.45, b: 0.47 };
}
