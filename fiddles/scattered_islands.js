// Scattered islands: a jittered Voronoi grid picks where islands sit, and
// Perlin noise shapes each island's coastline and terrain height.

function setup() {
  v.sea_y = 62;
  v.cell_size = 300; // average spacing between island seed points
  v.max_radius = 150; // largest an island can be
  v.existence_threshold = 0.45; // higher = fewer, sparser islands
}

function column() {
  v.grid_x = math.floor(v.originx / v.cell_size);
  v.grid_z = math.floor(v.originz / v.cell_size);

  v.min_dist = 999999;
  v.island_exists = 0;
  v.island_radius = 0;

  // Search the neighboring grid cells for the nearest island seed point.
  for (v.oz = -1; v.oz <= 1; v.oz++) {
    for (v.ox = -1; v.ox <= 1; v.ox++) {
      v.cx = v.grid_x + v.ox;
      v.cz = v.grid_z + v.oz;

      // One deterministic jittered seed point per grid cell.
      v.jx = (q.noise(v.cx * 12.9898 + 17.13, v.cz * 78.233 + 31.7) * 0.5 + 0.5) * v.cell_size;
      v.jz = (q.noise(v.cx * 93.9898 + 45.13, v.cz * 67.345 + 11.9) * 0.5 + 0.5) * v.cell_size;

      v.px = v.cx * v.cell_size + v.jx;
      v.pz = v.cz * v.cell_size + v.jz;

      v.dx = v.originx - v.px;
      v.dz = v.originz - v.pz;
      v.dist = math.sqrt(v.dx * v.dx + v.dz * v.dz);

      if (v.dist < v.min_dist) {
        v.min_dist = v.dist;

        // Whether this cell actually hosts an island, and how big it is.
        v.spawn_noise = q.noise(v.cx * 5.21 + 3.3, v.cz * 8.77 + 1.1) * 0.5 + 0.5;
        v.island_exists = v.spawn_noise > v.existence_threshold ? 1 : 0;

        v.size_noise = q.noise(v.cx * 3.71 + 9.9, v.cz * 6.33 + 2.2) * 0.5 + 0.5;
        v.island_radius = v.max_radius * (0.5 + v.size_noise * 0.5);
      }
    }
  }

  // Elevation stays 0 (open ocean) wherever no island claims this column.
  v.elevation = 0;

  if (v.island_exists >= 1) {
    // Voronoi distance gives the base island shape (round, falls off to 0 at the edge).
    v.shape_falloff = 1 - math.clamp(v.min_dist / v.island_radius, 0, 1);
    v.shape_falloff = math.pow(v.shape_falloff, 1.4); // sharpen the coastline

    // Perlin noise breaks up the perfect circle into a natural coastline/terrain.
    v.scale = 0.015;
    v.terrain_1 = q.noise(v.originx * v.scale, v.originz * v.scale) / 2 + 0.5;
    v.terrain_2 = (q.noise(v.originx * v.scale * 3, v.originz * v.scale * 3) / 2 + 0.5) * 0.5;
    v.terrain_noise = (v.terrain_1 + v.terrain_2) / 1.5;

    // Combine: Voronoi decides where land can be, Perlin decides its elevation.
    v.elevation = math.clamp(v.shape_falloff * (0.5 + v.terrain_noise * 0.7), 0, 1);
  }

  // Elevation 0.3 is the shoreline: below it is seabed, above it rises into land.
  v.height =
    v.elevation < 0.3 ? math.floor(v.sea_y - 12 + v.elevation * 40) : math.floor(v.sea_y + (v.elevation - 0.3) * 90);

  if (v.elevation < 0.38) {
    v.surface_color = { r: 0.85, g: 0.78, b: 0.55 }; // sand (also the seabed)
  } else if (v.elevation < 0.75) {
    // Grass/forest for most of the island
    v.surface_color = {
      r: 0.2 + (v.elevation - 0.38) * 0.25,
      g: 0.55 + (v.elevation - 0.38) * 0.2,
      b: 0.2,
    };
  } else {
    // Rocky peaks for the tallest islands
    v.peak = 0.5 + (v.elevation - 0.75) * 2;
    v.surface_color = { r: v.peak, g: v.peak, b: v.peak };
  }
}

function block() {
  v.depth = v.height - v.originy;

  // Above the ground: water up to sea level, air otherwise.
  if (v.depth < 0) {
    return v.originy <= v.sea_y ? "minecraft:water" : null;
  }

  if (v.depth === 0) return v.surface_color;
  if (v.depth < 3) {
    return { r: v.surface_color.r * 0.65, g: v.surface_color.g * 0.65, b: v.surface_color.b * 0.65 };
  }
  return { r: 0.45, g: 0.45, b: 0.47 };
}
