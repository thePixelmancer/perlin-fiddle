// Advanced Minecraft-like terrain and biome placement model.
// Climate fields and a Minecraft-style terrain shape (continentalness, erosion,
// peaks & valleys, rivers) give each column a surface height and a biome color.

function column() {
  v.x = v.originx;
  v.z = v.originz;

  // Continentalness: very low-frequency control of ocean vs landmass.
  v.c1 = q.noise(v.x * 0.00055, v.z * 0.00055) * 0.5 + 0.5;
  v.c2 = (q.noise(v.x * 0.0011 + 113.4, v.z * 0.0011 + 71.2) * 0.5 + 0.5) * 0.5;
  v.cont_raw = (v.c1 + v.c2) / 1.5;
  v.cont = math.clamp(math.pow(v.cont_raw, 1.08), 0, 1);

  // Erosion: higher erosion smooths terrain, lower erosion leaves rugged relief.
  v.e1 = 1 - math.abs(q.noise(v.x * 0.0028 + 211.2, v.z * 0.0028 + 95.7));
  v.e2 = (1 - math.abs(q.noise(v.x * 0.0056 - 61.1, v.z * 0.0056 + 44.9))) * 0.5;
  v.erosion = math.clamp((v.e1 + v.e2) / 1.5, 0, 1);
  v.rugged = math.clamp(1 - math.pow(v.erosion, 1.35), 0, 1);

  // Peaks/valleys style field using ridged and billow variants.
  v.p1 = 1 - math.abs(q.noise(v.x * 0.0017 + 87.3, v.z * 0.0017 - 11.2));
  v.p2 = (1 - math.abs(q.noise(v.x * 0.0034 - 140.6, v.z * 0.0034 + 15.4))) * 0.6;
  v.peaks = math.clamp((v.p1 + v.p2) / 1.6, 0, 1);

  // Climate: temperature and humidity with broad gradients + local variation.
  v.latitude = math.clamp(math.abs(v.z) / 7000, 0, 1);

  v.t1 = q.noise(v.x * 0.0012 + 300.1, v.z * 0.0012 - 217.5) * 0.5 + 0.5;
  v.t2 = (q.noise(v.x * 0.0024 - 14.3, v.z * 0.0024 + 62.8) * 0.5 + 0.5) * 0.45;
  v.temp = math.clamp(((v.t1 + v.t2) / 1.45) * 0.78 + (1 - v.latitude) * 0.22, 0, 1);

  v.h1 = q.noise(v.x * 0.00135 - 500.2, v.z * 0.00135 + 91.4) * 0.5 + 0.5;
  v.h2 = (q.noise(v.x * 0.0041 + 27.9, v.z * 0.0041 - 204.6) * 0.5 + 0.5) * 0.35;
  v.humidity = math.clamp((v.h1 + v.h2) / 1.35, 0, 1);

  // Base land shape from continentalness.
  v.sea_level = 0.5;
  v.inland = math.clamp((v.cont - 0.5) / 0.5, 0, 1);
  v.inland_curve = math.pow(v.inland, 1.2);

  // Large terrain components.
  v.hn1 = q.noise(v.x * 0.0085 + 12.6, v.z * 0.0085 - 85.1) * 0.5 + 0.5;
  v.hn2 = (q.noise(v.x * 0.017 + 51.2, v.z * 0.017 - 143.7) * 0.5 + 0.5) * 0.5;
  v.hill_noise = (v.hn1 + v.hn2) / 1.5;
  v.hills = v.hill_noise * 0.11 * (0.2 + 0.8 * v.inland_curve);
  v.mountains = math.pow(v.peaks, 2.1) * v.rugged * v.inland_curve * 0.68;
  v.pl1 = q.noise(v.x * 0.0032 - 302.0, v.z * 0.0032 + 410.7) * 0.5 + 0.5;
  v.pl2 = (q.noise(v.x * 0.0064 + 176.4, v.z * 0.0064 - 77.5) * 0.5 + 0.5) * 0.5;
  v.plateau_noise = (v.pl1 + v.pl2) / 1.5;
  v.plateaus = math.pow(v.plateau_noise, 2.4) * (1 - v.rugged) * v.inland_curve * 0.16;

  v.base_height = 0.26 + v.cont * 0.44;
  v.elevation = v.base_height + v.hills + v.mountains + v.plateaus;

  // Rivers from near-zero isocontours of a low/mid frequency field.
  v.rn1 = q.noise(v.x * 0.0047 + 73.3, v.z * 0.0047 - 13.9);
  v.rn2 = q.noise(v.x * 0.0094 - 111.0, v.z * 0.0094 + 54.1) * 0.55;
  v.river_signal = (v.rn1 + v.rn2) / 1.55;
  v.river_width = 0.05 + (1 - v.rugged) * 0.03;
  v.river_mask_raw = math.clamp((v.river_width - math.abs(v.river_signal)) / v.river_width, 0, 1);
  v.land_mask = v.elevation > v.sea_level ? 1 : 0;
  v.river_mask = v.river_mask_raw * v.land_mask;
  v.river_depth = v.river_mask * (0.16 + 0.14 * v.inland_curve);

  v.elevation = math.clamp(v.elevation - v.river_depth, 0, 1);

  // Turn the 0-1 elevation into world height: sea level (0.5) sits at Y 62.
  v.sea_y = 62;
  v.height = math.floor(v.sea_y + (v.elevation - v.sea_level) * 180);

  // Elevation-corrected climate.
  v.temp_eff = math.clamp(v.temp - math.max(0, v.elevation - 0.62) * 1.1, 0, 1);
  v.temp_eff = math.clamp((v.temp_eff - 0.5) * 1.45 + 0.5, 0, 1);
  v.hum_eff = math.clamp(v.humidity + (v.river_mask > 0.35 ? 0.12 : 0), 0, 1);
}

function block() {
  v.depth = v.height - v.originy; // blocks below the surface

  // Above the ground: water up to sea level, air otherwise.
  if (v.depth < 0) {
    return v.originy <= v.sea_y ? "minecraft:water" : null;
  }

  // Below the surface: stone. Biome colors are only worked out for surface blocks.
  if (v.depth > 0) {
    return v.depth < 4 ? { r: 0.5, g: 0.4, b: 0.3 } : { r: 0.45, g: 0.45, b: 0.47 };
  }

  // Biome + terrain color assignment for the surface block.
  if (v.elevation < v.sea_level + 0.015) {
    // Seabed and beach/coast
    return { r: 0.76, g: 0.71, b: 0.5 };
  }

  // Rivers on land (freeze in cold climates).
  if (v.river_mask > 0.42 && v.elevation > v.sea_level) {
    if (v.temp_eff < 0.3) {
      return { r: 0.86, g: 0.95, b: 1.0 };
    }
    return { r: 0.12, g: 0.4, b: 0.76 };
  }

  // High mountains and alpine zones.
  if (v.elevation > 0.87) {
    if (v.temp_eff < 0.4) {
      return { r: 0.97, g: 0.98, b: 1.0 };
    }
    return { r: 0.61, g: 0.56, b: 0.49 };
  }

  if (v.elevation > 0.76 && v.temp_eff < 0.38) {
    return { r: 0.62, g: 0.67, b: 0.62 };
  }

  // Dry branch: desert, badlands, savanna.
  if (v.hum_eff < 0.26) {
    if (v.temp_eff > 0.66) {
      // Desert
      return { r: 0.92, g: 0.8, b: 0.45 };
    }
    if (v.rugged > 0.62) {
      // Badlands style
      return { r: 0.82, g: 0.42, b: 0.24 };
    }
    // Cool dry steppe
    return { r: 0.67, g: 0.66, b: 0.5 };
  }

  // Temperate to tropical branch.
  if (v.temp_eff < 0.22) {
    // Snow biome (strong cold identity)
    return { r: 0.9, g: 0.96, b: 1.0 };
  }

  if (v.temp_eff < 0.38) {
    // Cold biomes: taiga/tundra with blue-cyan cast
    if (v.hum_eff > 0.58) {
      return { r: 0.64, g: 0.8, b: 0.76 };
    }
    return { r: 0.58, g: 0.72, b: 0.74 };
  }

  if (v.temp_eff < 0.58) {
    // Plains/forest
    if (v.hum_eff > 0.62) {
      return { r: 0.24, g: 0.56, b: 0.22 };
    }
    return { r: 0.42, g: 0.7, b: 0.31 };
  }

  if (v.temp_eff < 0.76) {
    // Warm forest/jungle edge
    if (v.hum_eff > 0.72) {
      return { r: 0.08, g: 0.48, b: 0.16 };
    }
    return { r: 0.44, g: 0.67, b: 0.22 };
  }

  // Hot climates: savanna to jungle.
  if (v.hum_eff > 0.7) {
    return { r: 0.06, g: 0.44, b: 0.14 };
  }

  return { r: 0.7, g: 0.69, b: 0.22 };
}
