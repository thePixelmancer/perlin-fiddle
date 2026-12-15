// Lunar surface: a jittered Voronoi grid picks where craters sit, and
// Perlin noise shapes each crater's floor and rim - same recipe as the
// scattered islands fiddle, just craters on a moon instead of islands in a sea.

function setup() {
  v.cell_size = 260; // average spacing between crater seed points
  v.max_radius = 130; // largest a crater can be
  v.existence_threshold = 0.4; // higher = fewer, sparser craters
  v.ground_y = 70; // height of the plain regolith
}

function column() {
  v.grid_x = math.floor(v.originx / v.cell_size);
  v.grid_z = math.floor(v.originz / v.cell_size);

  v.min_dist = 999999;
  v.crater_exists = 0;
  v.crater_radius = 0;

  // Search the neighboring grid cells for the nearest crater seed point.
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

        // Whether this cell actually hosts a crater, and how big it is.
        v.spawn_noise = q.noise(v.cx * 5.21 + 3.3, v.cz * 8.77 + 1.1) * 0.5 + 0.5;
        v.crater_exists = v.spawn_noise > v.existence_threshold ? 1 : 0;

        v.size_noise = q.noise(v.cx * 3.71 + 9.9, v.cz * 6.33 + 2.2) * 0.5 + 0.5;
        v.crater_radius = v.max_radius * (0.5 + v.size_noise * 0.5);
      }
    }
  }

  // Plain regolith: layered noise gives it a grainy texture and slight undulation.
  v.sea_scale = 0.02;
  v.sea_n1 = q.noise(v.originx * v.sea_scale, v.originz * v.sea_scale) / 2 + 0.5;
  v.sea_n2 = (q.noise(v.originx * v.sea_scale * 4, v.originz * v.sea_scale * 4) / 2 + 0.5) * 0.5;
  v.sea_texture = (v.sea_n1 + v.sea_n2) / 1.5;
  v.moon_color = {
    r: 0.66 + v.sea_texture * 0.2,
    g: 0.64 + v.sea_texture * 0.2,
    b: 0.72 + v.sea_texture * 0.2,
  };

  v.height = v.ground_y + math.floor(v.sea_texture * 3);
  v.surface_color = v.moon_color;

  if (v.crater_exists >= 1) {
    // A little high-frequency noise wobbles the rim distance so the crater edge
    // reads as slightly jagged instead of a perfect drafting-compass circle.
    v.jag_scale = 0.05;
    v.jag_noise = (q.noise(v.originx * v.jag_scale, v.originz * v.jag_scale) / 2) * 0.1;
    v.normalized_dist = math.clamp(v.min_dist / v.crater_radius + v.jag_noise, 0, 1);

    // Voronoi distance gives the crater bowl shape - round, deepest at center.
    v.crater_depth = math.pow(1 - v.normalized_dist, 1.4);

    if (v.crater_depth >= 0.3 && v.crater_depth < 0.38) {
      // Rim: a raised, pale ring of kicked-up dust
      v.height = v.ground_y + 6;
      v.surface_color = { r: 0.95, g: 0.9, b: 0.82 };
    } else if (v.crater_depth >= 0.38 && v.crater_depth < 0.75) {
      // Crater wall, cool dusty-lavender shadow deepening toward the floor
      v.height = math.floor(v.ground_y + 6 - (v.crater_depth - 0.38) * 90);
      v.surface_color = {
        r: 0.6 - (v.crater_depth - 0.38) * 0.5,
        g: 0.56 - (v.crater_depth - 0.38) * 0.45,
        b: 0.65 - (v.crater_depth - 0.38) * 0.4,
      };
    } else if (v.crater_depth >= 0.75) {
      // Crater floor: deep indigo shadow
      v.height = math.floor(v.ground_y + 6 - (v.crater_depth - 0.38) * 90);
      v.surface_color = {
        r: 0.28 - (v.crater_depth - 0.75) * 0.4,
        g: 0.24 - (v.crater_depth - 0.75) * 0.3,
        b: 0.38 - (v.crater_depth - 0.75) * 0.3,
      };
    }
  }
}

function block() {
  // Solid rock below the surface, vacuum above.
  if (v.originy > v.height) return null;
  if (v.originy === v.height) return v.surface_color;
  return { r: 0.4, g: 0.38, b: 0.43 };
}
