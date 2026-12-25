/* Fire growth by minimum travel time (after Finney 2002): the arrival time at a cell is
 * the shortest travel time over all paths, found with Dijkstra's algorithm on the grid.
 * Each cell links to 48 neighbours (offsets up to 4 cells), and each link is timed piece by
 * piece through the cells it crosses, using the elliptical spread rate in that direction. */
(function (root) {
  'use strict';
  const FB = (root.FB = root.FB || {});
  const { FT, MPH_FTMIN } = FB.units;

  const REACH = 4;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);

  /* For each link: the cells it passes through with the share of its length in each, and
   * every cell it touches, corners included. A link is cut if ANY touched cell is a barrier,
   * so fire cannot slip between two break cells that meet only at a corner. */
  const LINKS = [];
  for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
    if ((!dx && !dy) || gcd(Math.abs(dx), Math.abs(dy)) !== 1) continue;
    const cuts = [0, 1];
    for (let k = 0; k < Math.abs(dx); k++) cuts.push((k + 0.5) / Math.abs(dx));
    for (let k = 0; k < Math.abs(dy); k++) cuts.push((k + 0.5) / Math.abs(dy));
    cuts.sort((a, b) => a - b);
    const cells = [], touch = [];
    const addTouch = (x, y) => { if (!touch.some((c) => c[0] === x && c[1] === y)) touch.push([x, y]); };
    for (let k = 1; k < cuts.length; k++) {
      const len = cuts[k] - cuts[k - 1];
      if (len < 1e-9) { // crosses exactly at a corner: touches both side cells
        const px = cuts[k] * dx, py = cuts[k] * dy;
        for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) addTouch(Math.round(px + a), Math.round(py + b));
        continue;
      }
      const mid = (cuts[k] + cuts[k - 1]) / 2, x = Math.round(mid * dx), y = Math.round(mid * dy);
      cells.push([x, y, len]); addTouch(x, y);
    }
    LINKS.push({ dx, dy, dist: Math.hypot(dx, dy), ang: Math.atan2(dy, dx), cells, touch });
  }
  const K = LINKS.length;

  /* weather: {wind (mi/h at 20 ft), from (degrees the wind comes FROM), dead (%), live (%)} */
  function moistures(w) {
    const d = w.dead / 100; // larger dead fuels are taken 1 and 2 points wetter
    return { d1: d, d10: d + 0.01, d100: d + 0.02, live: w.live / 100 };
  }

  /* Head rate, direction and eccentricity for every cell, then the time over every link. */
  function buildScenario(L, weather) {
    const { nx, ny, cell, fuel } = L, n = nx * ny;
    const m = weather.moist || moistures(weather);
    const to = ((weather.from + 180) * Math.PI) / 180;
    const ux = Math.sin(to), uy = -Math.cos(to); // map axes: x east, y south
    const beds = [];
    for (let f = 1; f <= 13; f++) {
      beds[f] = FB.fuelBed(f, m);
      beds[f].u = weather.wind * MPH_FTMIN * (weather.midflame ? 1 : FB.windAdjustment(f));
    }
    const head = new Float32Array(n), dir = new Float32Array(n), ecc = new Float32Array(n);
    const slow = new Float32Array(n * K); // min per metre, by cell and link direction
    for (let i = 0; i < n; i++) {
      if (!fuel[i]) { slow.fill(Infinity, i * K, i * K + K); continue; }
      const b = beds[fuel[i]], h = FB.headFire(b, b.u * ux, b.u * uy, L.gx[i], L.gy[i]);
      head[i] = h[0]; dir[i] = h[1]; ecc[i] = h[2];
      for (let k = 0; k < K; k++) slow[i * K + k] = h[0] > 0 ? 1 / FB.rateAt(h[0], h[2], LINKS[k].ang - h[1]) : Infinity;
    }
    const time = new Float32Array(n * K).fill(Infinity);
    for (let k = 0; k < K; k++) {
      const l = LINKS[k], D = l.dist * cell;
      const y0 = Math.max(0, -l.dy), y1 = Math.min(ny, ny - l.dy), x0 = Math.max(0, -l.dx), x1 = Math.min(nx, nx - l.dx);
      const off = l.cells.map((c) => c[1] * nx + c[0]), len = l.cells.map((c) => c[2]);
      const toff = l.touch.map((c) => c[1] * nx + c[0]);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * nx + x;
        let t = 0;
        for (let c = 0; c < toff.length; c++) if (!fuel[i + toff[c]]) { t = Infinity; break; }
        for (let c = 0; t < Infinity && c < off.length; c++) t += len[c] * slow[(i + off[c]) * K + k];
        time[i * K + k] = t * D;
      }
    }
    return { L, weather, beds, head, dir, ecc, time };
  }

  /* Marks every cell within reach of a barrier, so other cells can skip the barrier test. */
  function nearMask(L, brk) {
    const { nx, ny } = L, near = new Uint8Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (brk[y * nx + x])
      for (let b = Math.max(0, y - REACH); b <= Math.min(ny - 1, y + REACH); b++)
        near.fill(1, b * nx + Math.max(0, x - REACH), b * nx + Math.min(nx - 1, x + REACH) + 1);
    return near;
  }

  let heapT = new Float64Array(1 << 16), heapI = new Int32Array(1 << 16);

  /* Arrival time (min) at every cell up to `horizon`. brk: Uint8Array of firebreak cells.
   * via[i] is the link that reached cell i, or -1. */
  function burn(S, ignitions, horizon, brk) {
    const { nx, ny } = S.L, n = nx * ny, time = S.time;
    const t = new Float64Array(n).fill(Infinity), via = new Int16Array(n).fill(-1), done = new Uint8Array(n);
    const near = brk ? nearMask(S.L, brk) : null;
    const step = LINKS.map((l) => l.dy * nx + l.dx);
    const touch = LINKS.map((l) => l.touch.map((c) => c[1] * nx + c[0]));
    let size = 0;
    const push = (d, i) => {
      if (size === heapT.length) {
        const a = new Float64Array(size * 2), b = new Int32Array(size * 2);
        a.set(heapT); b.set(heapI); heapT = a; heapI = b;
      }
      let c = size++;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (heapT[p] <= d) break;
        heapT[c] = heapT[p]; heapI[c] = heapI[p]; c = p;
      }
      heapT[c] = d; heapI[c] = i;
    };
    for (const i of ignitions) if (S.L.fuel[i] && !(brk && brk[i])) { t[i] = 0; push(0, i); }
    while (size) {
      const d = heapT[0], i = heapI[0], ld = heapT[--size], li = heapI[size];
      let c = 0;
      for (;;) {
        let q = 2 * c + 1;
        if (q >= size) break;
        if (q + 1 < size && heapT[q + 1] < heapT[q]) q++;
        if (heapT[q] >= ld) break;
        heapT[c] = heapT[q]; heapI[c] = heapI[q]; c = q;
      }
      heapT[c] = ld; heapI[c] = li;
      if (done[i]) continue;
      done[i] = 1;
      const base = i * K, chk = near && near[i];
      for (let k = 0; k < K; k++) {
        const nt = d + time[base + k];
        if (!(nt <= horizon)) continue;
        const j = i + step[k];
        if (nt >= t[j]) continue;
        if (chk) {
          const tc = touch[k]; let cut = false;
          for (let q = 0; q < tc.length; q++) if (brk[i + tc[q]]) { cut = true; break; }
          if (cut) continue;
        }
        t[j] = nt; via[j] = k; push(nt, j);
      }
    }
    return { t, via, step };
  }

  /* Flame length (m) at a cell from the rate in the direction the fire arrived. */
  function flameAt(S, B, i) {
    if (!(B.t[i] < Infinity)) return 0;
    const r = B.via[i] < 0 ? S.head[i] : FB.rateAt(S.head[i], S.ecc[i], LINKS[B.via[i]].ang - S.dir[i]);
    return FB.intensity(S.beds[S.L.fuel[i]], r).flame;
  }

  Object.assign(FB, { LINKS, buildScenario, burn, flameAt });
})(typeof globalThis !== 'undefined' ? globalThis : this);
