// Basic 3D terrain: layered noise sets the surface height of every column,
// rivers are carved into it, and the script fills each block by its depth.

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
  v.surface_color =
    v.elevation < 0.35
      ? { r: 0.8, g: 0.75, b: 0.5 }
      : v.elevation < 0.55
        ? {
            r: 0.9 - (v.elevation - 0.35) * 2.5 * 0.3,
            g: 0.85 - (v.elevation - 0.35) * 2.5 * 0.25,
            b: 0.6 - (v.elevation - 0.35) * 2.5 * 0.2,
          }
        : v.elevation < 0.75
          ? {
              r: 0.4 + (v.elevation - 0.55) * 5 * 0.2,
              g: 0.7 + (v.elevation - 0.55) * 5 * 0.15,
              b: 0.3 - (v.elevation - 0.55) * 5 * 0.1,
            }
          : {
              r: 0.8 + (v.elevation - 0.75) * 4,
              g: 0.8 + (v.elevation - 0.75) * 4,
              b: 0.8 + (v.elevation - 0.75) * 4,
            };
}

function block() {
  v.depth = v.height - v.originy; // blocks below the surface

  // Above the ground: water up to sea level, air otherwise.
  if (v.depth < 0) {
    return v.originy <= v.sea_y ? "minecraft:water" : null;
  }

  if (v.depth === 0) return v.surface_color;

  // A few blocks of darker subsurface, then stone.
  if (v.depth < 4) {
    return { r: v.surface_color.r * 0.65, g: v.surface_color.g * 0.65, b: v.surface_color.b * 0.65 };
  }
  return { r: 0.45, g: 0.45, b: 0.47 };
}
