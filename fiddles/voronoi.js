// Grid-based Voronoi: each blob/cell is a flat-topped plateau with its own
// height and color.

export const TERRAIN = { setup, column, blocks };

function setup() {
  v.cell_size = 120;
}

function column() {
  v.grid_x = math.floor(v.originx / v.cell_size);
  v.grid_z = math.floor(v.originz / v.cell_size);

  v.min_dist = 999999;
  v.closest_x = 0;
  v.closest_z = 0;

  // Find nearest seed from base Voronoi neighborhood.
  for (v.oz = -1; v.oz <= 1; v.oz++) {
    for (v.ox = -1; v.ox <= 1; v.ox++) {
      v.cx = v.grid_x + v.ox;
      v.cz = v.grid_z + v.oz;

      // One deterministic feature point per grid cell.
      v.jx = (q.noise(v.cx * 12.9898 + 17.13, v.cz * 78.233 + 31.7) * 0.5 + 0.5) * v.cell_size;
      v.jz = (q.noise(v.cx * 93.9898 + 45.13, v.cz * 67.345 + 11.9) * 0.5 + 0.5) * v.cell_size;

      v.px = v.cx * v.cell_size + v.jx;
      v.pz = v.cz * v.cell_size + v.jz;

      v.dx = v.originx - v.px;
      v.dz = v.originz - v.pz;
      v.dist = math.sqrt(v.dx * v.dx + v.dz * v.dz);

      v.is_closest = v.dist < v.min_dist;
      v.closest_x = v.is_closest ? v.cx : v.closest_x;
      v.closest_z = v.is_closest ? v.cz : v.closest_z;
      v.min_dist = v.is_closest ? v.dist : v.min_dist;
    }
  }

  // Per-cell color and height directly from noise sampled by nearest cell id.
  v.r = q.noise(v.closest_x * 17.13 + 9.2, v.closest_z * 31.7 + 4.8) * 0.5 + 0.5;
  v.g = q.noise(v.closest_x * 23.91 + 1.3, v.closest_z * 11.4 + 8.7) * 0.5 + 0.5;
  v.b = q.noise(v.closest_x * 7.57 + 6.6, v.closest_z * 19.2 + 2.1) * 0.5 + 0.5;
  v.cell_height = math.floor(30 + (q.noise(v.closest_x * 5.3 + 2.4, v.closest_z * 9.1 + 7.7) * 0.5 + 0.5) * 60);
    return 1;
}

function blocks() {
  return v.originy <= v.cell_height ? { r: v.r, g: v.g, b: v.b } : null;
}
