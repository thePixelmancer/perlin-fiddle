// Shaded mountain: the slope of the terrain is lit from a fixed direction, so
// the surface blocks are shaded and the mountain reads as 3D at a glance.

function setup() {
  v.seed = 22254;
  v.perlin_freq = 0.003;
}

function column() {
  // Base noise combined from two octaves
  v.perlin_1 = q.noise(v.originx * v.perlin_freq + v.seed, v.originz * v.perlin_freq);
  v.perlin_2 = q.noise(v.originx * v.perlin_freq * 2 + v.seed, v.originz * v.perlin_freq * 2) * 0.5;
  v.total_perlin = (v.perlin_1 + v.perlin_2) / 1.5;

  // Normalize height to [0..1]
  v.noise_height = v.total_perlin * 0.5 + 0.5;

  // Sea level (as a 0-1 noise height), mapped to world height 62.
  v.sea_level = 0.35;
  v.sea_y = 62;
  v.height = math.floor(v.sea_y + (v.noise_height - v.sea_level) * 160);

  // Neighbor noise for gradient calculation (offset by 2 units)
  v.xperlin_1 = q.noise((v.originx + 2) * v.perlin_freq + v.seed, v.originz * v.perlin_freq);
  v.xperlin_2 = q.noise((v.originx + 2) * v.perlin_freq * 2 + v.seed, v.originz * v.perlin_freq * 2) * 0.5;
  v.xtotal_perlin = (v.xperlin_1 + v.xperlin_2) / 1.5;

  v.zperlin_1 = q.noise(v.originx * v.perlin_freq + v.seed, (v.originz + 2) * v.perlin_freq);
  v.zperlin_2 = q.noise(v.originx * v.perlin_freq * 2 + v.seed, (v.originz + 2) * v.perlin_freq * 2) * 0.5;
  v.ztotal_perlin = (v.zperlin_1 + v.zperlin_2) / 1.5;

  // Calculate gradient (scale up slope for better contrast)
  v.slope_scale = 60;
  v.delta_x = ((v.xtotal_perlin - v.total_perlin) / 2) * v.slope_scale;
  v.delta_z = ((v.ztotal_perlin - v.total_perlin) / 2) * v.slope_scale;

  // Calculate normal length for lighting
  v.slope = math.sqrt(v.delta_x * v.delta_x + v.delta_z * v.delta_z + 1);

  // Calculate dot product with light direction (-1, -1, 1 normalized)
  v.dot = (-v.delta_x * -1 + -v.delta_z * -1 + 1 * 1) / (v.slope * math.sqrt(3));

  // Clamp shade between 0 and 1 and smoothstep for better contrast
  v.shade = math.max(0, math.min(1, v.dot));
  v.shade = math.hermite_blend(v.shade);

  v.is_snow = v.noise_height >= 0.63 || v.slope < 1.001;

  // Surface color by zone, darkened by the lighting.
  v.color = v.is_snow
    ? { r: 1.0, g: 1.0, b: 1.0 } // snow white
    : v.noise_height < 0.5
      ? { r: 0.2, g: 0.5, b: 0.2 } // green grass
      : v.noise_height < 0.7
        ? { r: 0.5, g: 0.5, b: 0.5 } // gray rocks
        : { r: 0.2, g: 0.2, b: 0.2 }; // dark rocks/cliffs

  v.light = math.clamp((v.shade / v.noise_height) * 0.7, 0, 1.2);
  v.surface_color = { r: v.color.r * v.light, g: v.color.g * v.light, b: v.color.b * v.light };
}

function block() {
  v.depth = v.height - v.originy;

  // Above the ground: water up to sea level, air otherwise.
  if (v.depth < 0) {
    return v.originy <= v.sea_y ? "minecraft:water" : null;
  }

  // Everything under the surface layer is plain rock.
  if (v.depth > 0) return { r: 0.35, g: 0.35, b: 0.37 };

  return v.surface_color;
}
