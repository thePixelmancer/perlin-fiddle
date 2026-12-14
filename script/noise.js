const queryNoise = (() => {
  // MT19937, seeded with 2345.
  const mt = new Uint32Array(624);
  mt[0] = 2345;

  for (let i = 1; i < 624; i++) {
    const prev = mt[i - 1];
    mt[i] = (Math.imul(1812433253, prev ^ (prev >>> 30)) + i) >>> 0;
  }

  let index = 624;

  function nextUint32() {
    if (index >= 624) {
      for (let i = 0; i < 624; i++) {
        const y =
          (mt[i] & 0x80000000) |
          (mt[(i + 1) % 624] & 0x7fffffff);

        mt[i] =
          mt[(i + 397) % 624] ^
          (y >>> 1) ^
          ((y & 1) ? 0x9908b0df : 0);
      }
      index = 0;
    }

    let y = mt[index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  // The original constructor consumes three values for unused offsets.
  nextUint32();
  nextUint32();
  nextUint32();

  const p = new Uint8Array(512);
  for (let i = 0; i < 256; i++) p[i] = i;

  for (let i = 0; i < 256; i++) {
    const j = i + (nextUint32() % (256 - i));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
    p[i + 256] = p[i];
  }

  const f2 = 0.5 * (Math.sqrt(3) - 1);
  const g2 = (3 - Math.sqrt(3)) / 6;

  const gradients = [
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0], [-1, 0], [1, 0], [-1, 0],
    [0, 1], [0, -1], [0, 1], [0, -1]
  ];

  const fastfloor = v => v <= 0 ? Math.trunc(v) - 1 : Math.trunc(v);

  function corner(x, y, gradient) {
    const t = 0.5 - x * x - y * y;
    if (t < 0) return 0;
    return t * t * t * t * (gradient[0] * x + gradient[1] * y);
  }

  return function queryNoise(x, z) {
    const s = (x + z) * f2;
    const i = fastfloor(x + s);
    const j = fastfloor(z + s);
    const ii = i & 255;
    const jj = j & 255;

    const t = (i + j) * g2;
    const x0 = x - (i - t);
    const y0 = z - (j - t);

    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;

    const x1 = x0 - i1 + g2;
    const y1 = y0 - j1 + g2;
    const x2 = x0 - 1 + 2 * g2;
    const y2 = y0 - 1 + 2 * g2;

    const gi0 = p[(ii + p[jj]) & 511] % 12;
    const gi1 = p[(ii + i1 + p[(jj + j1) & 511]) & 511] % 12;
    const gi2 = p[(ii + 1 + p[(jj + 1) & 511]) & 511] % 12;

    const n0 = corner(x0, y0, gradients[gi0]);
    const n1 = corner(x1, y1, gradients[gi1]);
    const n2 = corner(x2, y2, gradients[gi2]);

    return 70 * (n0 + n1 + n2);
  };
})();