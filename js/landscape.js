/* Synthetic landscape: terrain, fuels and homes, all from one integer seed.
 * Nothing here is a real place. */
(function (root) {
  'use strict';
  const FB = (root.FB = root.FB || {});

  function rng(seed) { // mulberry32
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function noise(seed) { // smooth value noise, fractal sum in [0, 1]
    const r = rng(seed), N = 64, g = new Float32Array(N * N).map(() => r());
    const at = (x, y) => g[(y & 63) * N + (x & 63)];
    const one = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const u = fx * fx * fx * (fx * (6 * fx - 15) + 10), v = fy * fy * fy * (fy * (6 * fy - 15) + 10);
      const a = at(xi, yi) * (1 - u) + at(xi + 1, yi) * u;
      const b = at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u;
      return a * (1 - v) + b * v;
    };
    return (x, y, oct) => {
      let s = 0, amp = 1, tot = 0, f = 1;
      for (let o = 0; o < oct; o++) { s += amp * one(x * f + o * 17.3, y * f + o * 9.1); tot += amp; amp *= 0.5; f *= 2; }
      return s / tot;
    };
  }

  /* fuel: 1-13, or 0 for unburnable (water, rock). homes: number of homes in the cell. */
  function makeLandscape(seed, opt) {
    const { nx = 140, ny = 100, cell = 30 } = opt || {};
    const n = nx * ny, elev = new Float32Array(n), fuel = new Uint8Array(n), homes = new Uint8Array(n);
    const hill = noise(seed * 7 + 1), wet = noise(seed * 7 + 2), patch = noise(seed * 7 + 3);
    const r = rng(seed * 7 + 4);

    // A river valley crosses the map; hills rise away from it.
    const y0 = ny * (0.35 + 0.3 * r()), tilt = (r() - 0.5) * 0.3, wob = 6 + 6 * r(), ph = r() * 6;
    const river = (x) => y0 + tilt * (x - nx / 2) + wob * Math.sin(x / 17 + ph);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const d = Math.abs(y - river(x)), rise = 1 - Math.exp(-d / 28);
      elev[y * nx + x] = 180 + 90 * rise + 420 * rise * Math.pow(hill(x / 34, y / 34, 4), 1.4);
    }
    const bridgeless = r() < 0.5; // half of the rivers dry up part-way, so fire can cross
    const dryFrom = nx * (0.3 + 0.5 * r());
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = y * nx + x, d = Math.abs(y - river(x));
      if (d < 1.1 && (bridgeless || x < dryFrom)) { fuel[i] = 0; continue; }
      const w = wet(x / 26, y / 26, 3) + (d < 7 ? 0.12 : 0), p = patch(x / 11, y / 11, 2);
      const h = (elev[i] - 180) / 400;
      let f;
      if (w < 0.42) f = p < 0.55 ? 1 : 3;
      else if (w < 0.5) f = p < 0.5 ? 2 : 5;
      else if (w < 0.57) f = p < 0.38 ? 4 : p < 0.62 ? 6 : 5;
      else f = p < 0.45 ? 10 : p < 0.6 ? 9 : 8;
      if (h > 0.72 && p > 0.62) f = 0; // rock outcrop
      fuel[i] = f;
    }

    // Three neighbourhoods and some scattered homes, on the gentler ground.
    const slopeAt = (x, y) => Math.hypot(elev[y * nx + x + 1] - elev[y * nx + x - 1], elev[(y + 1) * nx + x] - elev[(y - 1) * nx + x]) / (2 * cell);
    const centers = [];
    const cx = nx * (0.5 + 0.12 * (r() - 0.5)), cy = ny * (0.5 + 0.12 * (r() - 0.5));
    for (let tries = 0; centers.length < 3 && tries < 4000; tries++) {
      const x = Math.round(cx + (r() - 0.5) * nx * 0.42), y = Math.round(cy + (r() - 0.5) * ny * 0.5);
      if (fuel[y * nx + x] === 0 || slopeAt(x, y) > 0.25 + tries / 4000) continue;
      if (centers.some((c) => Math.hypot(c.x - x, c.y - y) < 17)) continue;
      centers.push({ x, y, r: 3.5 + 2.5 * r() });
    }
    const put = (x, y, k) => {
      if (x < 2 || y < 2 || x >= nx - 2 || y >= ny - 2) return;
      const i = y * nx + x;
      if (fuel[i] === 0) return;
      homes[i] = Math.min(4, homes[i] + k);
      if (fuel[i] === 4 || fuel[i] >= 10) fuel[i] = 2; // yards are thinned
    };
    for (const c of centers) for (let k = 0; k < c.r * c.r * 2; k++) {
      const a = r() * 6.2832, d = c.r * Math.sqrt(r());
      put(Math.round(c.x + d * Math.cos(a)), Math.round(c.y + d * Math.sin(a)), 1);
    }
    for (let k = 0; k < 18; k++) put(Math.round(cx + (r() - 0.5) * nx * 0.55), Math.round(cy + (r() - 0.5) * ny * 0.6), 1);
    return finish({ seed, nx, ny, cell, elev, fuel, homes, centers });
  }

  function finish(L) { // elevation gradient (rise/run) by central differences
    const { nx, ny, cell, elev } = L;
    L.gx = new Float32Array(nx * ny); L.gy = new Float32Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = y * nx + x, x0 = Math.max(0, x - 1), x1 = Math.min(nx - 1, x + 1), y0 = Math.max(0, y - 1), y1 = Math.min(ny - 1, y + 1);
      L.gx[i] = (elev[y * nx + x1] - elev[y * nx + x0]) / ((x1 - x0) * cell);
      L.gy[i] = (elev[y1 * nx + x] - elev[y0 * nx + x]) / ((y1 - y0) * cell);
    }
    L.totalHomes = L.homes.reduce((a, b) => a + b, 0);
    return L;
  }

  /* Uniform flat test bed, for checking the engine against the analytic ellipse. */
  function flat(nx, ny, cell, fuelId) {
    const n = nx * ny;
    return finish({ seed: 0, nx, ny, cell, elev: new Float32Array(n), fuel: new Uint8Array(n).fill(fuelId), homes: new Uint8Array(n), centers: [] });
  }

  Object.assign(FB, { rng, makeLandscape, flatLandscape: flat });
})(typeof globalThis !== 'undefined' ? globalThis : this);
