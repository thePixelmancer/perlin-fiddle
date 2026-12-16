// Four colored tiles show different transforms of the same noise field:
// green = raw noise, orange = absolute, cyan = inverted absolute (ridges),
// purple = cubed signed noise. The tiles repeat in both directions.

export const TERRAIN = { setup, column, blocks };

function setup() {
  v.tile_size = 128;
  v.frequency = 0.02;
  v.base_y = 40;
  v.height_scale = 72;
}

function column() {
  v.tile_x = math.floor(v.originx / v.tile_size);
  v.local_x = v.originx - v.tile_x * v.tile_size;
  v.local_z = v.originz - math.floor(v.originz / v.tile_size) * v.tile_size;
  v.technique = v.tile_x - math.floor(v.tile_x / 4) * 4;

  // Each tile samples the same coordinates so their shapes can be compared.
  v.n = q.noise((v.local_x + 312) * v.frequency, (v.local_z + 89) * v.frequency);
  v.value = v.technique == 0 ? v.n * 0.5 + 0.5
    : v.technique == 1 ? math.abs(v.n)
    : v.technique == 2 ? 1 - math.abs(v.n)
    : v.n * v.n * v.n * 0.5 + 0.5;
  v.red = v.technique == 0 ? 0.25 : v.technique == 1 ? 0.95 : v.technique == 2 ? 0.2 : 0.75;
  v.green = v.technique == 0 ? 0.8 : v.technique == 1 ? 0.55 : v.technique == 2 ? 0.8 : 0.35;
  v.blue = v.technique == 0 ? 0.35 : v.technique == 1 ? 0.2 : 0.9;
  v.brightness = 0.55 + v.value * 0.45;

  // A low dark border separates adjacent tiles.
  v.border = v.local_x < 2 || v.local_z < 2;
  v.height = v.border ? v.base_y : math.floor(v.base_y + v.value * v.height_scale);
    return 1;
}

function blocks() {
  return v.originy > v.height ? null
    : v.border ? { r: 0.12, g: 0.12, b: 0.15 }
    : v.originy < v.height - 2 ? { r: 0.28, g: 0.28, b: 0.3 }
    : { r: v.red * v.brightness, g: v.green * v.brightness, b: v.blue * v.brightness };
}
