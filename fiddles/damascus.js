// Domain warping: noise is sampled at coordinates that were themselves
// shifted by other noise, which swirls the terrain into flowing shapes.

function column() {
  // Warp using two offset noise samples
  v.warpX = q.noise(v.originx * 0.01, v.originz * 0.01) * 20;
  v.warpZ = q.noise((v.originx + 1234) * 0.01, (v.originz + 1234) * 0.01) * 20;

  // Sample main noise at warped coordinates
  v.n = q.noise(v.originx * 0.01 + v.warpX, v.originz * 0.01 + v.warpZ) / 2 + 0.5;

  v.height = math.floor(30 + v.n * 80);
}

function block() {
  // Solid below the surface, shaded by height; air above.
  return v.originy <= v.height ? { r: v.n, g: v.n, b: v.n } : null;
}
