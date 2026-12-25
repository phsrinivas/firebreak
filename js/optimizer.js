/* Firebreak placement.
 *   1. Draw possible fires (wind, direction, ignition point) from the weather setting.
 *   2. Trace the fastest path from each ignition to every home it reaches, and add up the
 *      traffic: cells that many homes' fastest paths share are natural choke points.
 *   3. Propose segments across the traffic, burn every fire against each proposal, and keep
 *      the one that cuts loss the most. Repeat, with traffic re-traced around the breaks so
 *      far, until the length budget is spent. If a simple layout does better, start from it.
 *   4. Revisit each segment once and move it if a better place now exists.
 */
(function (root) {
  'use strict';
  const FB = (root.FB = root.FB || {});
  const { LINKS } = FB;

  const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

  /* spread: {dir: sd in degrees, wind: sd as a fraction}. Ignitions are uniform over burnable
   * cells on the upwind side of the homes, at least `gap` cells from any home. */
  function drawFires(L, weather, count, seed, spread) {
    const r = FB.rng(seed), { nx, ny } = L, out = [], sp = Object.assign({ dir: 20, wind: 0.2, gap: 12 }, spread);
    const homeXY = [];
    L.homes.forEach((h, i) => { if (h) homeXY.push([i % nx, (i / nx) | 0]); });
    const mx = homeXY.reduce((a, h) => a + h[0], 0) / homeXY.length, my = homeXY.reduce((a, h) => a + h[1], 0) / homeXY.length;
    while (out.length < count) {
      const from = weather.from + sp.dir * gauss(r), wind = Math.max(2, weather.wind * (1 + sp.wind * gauss(r)));
      const a = (from * Math.PI) / 180, ux = Math.sin(a), uy = -Math.cos(a);
      let i = 0;
      for (let k = 0; k < 500; k++) {
        const x = 3 + Math.floor(r() * (nx - 6)), y = 3 + Math.floor(r() * (ny - 6));
        i = y * nx + x;
        if (L.fuel[i] && (x - mx) * ux + (y - my) * uy > 0 && !homeXY.some((h) => Math.hypot(h[0] - x, h[1] - y) < sp.gap)) break;
      }
      out.push({ weather: Object.assign({}, weather, { from, wind }), ignition: i });
    }
    return out;
  }

  const prepare = (L, fires) => fires.map((f) => ({ S: FB.buildScenario(L, f.weather), ignition: f.ignition }));

  /* Homes reached and hectares burned by one fire. */
  function outcome(L, B) {
    let homes = 0, cells = 0;
    for (let i = 0; i < B.t.length; i++) if (B.t[i] < Infinity) { cells++; homes += L.homes[i]; }
    return { homes, ha: (cells * L.cell * L.cell) / 1e4 };
  }

  /* What the optimizer minimizes, in "homes": each home reached costs 1/2 plus up to 1/2 more
   * the earlier the fire gets there (buying time is worth something), and each burned hectare
   * costs HA. The smooth part lets it see progress before a gap is fully closed. */
  const HA = 0.01;
  function loss(L, B, horizon) {
    let s = 0, cells = 0;
    const { t } = B, h = L.homes;
    for (let i = 0; i < t.length; i++) if (t[i] < Infinity) {
      cells++;
      if (h[i]) s += h[i] * (1 - (0.5 * t[i]) / horizon);
    }
    return s + (HA * cells * L.cell * L.cell) / 1e4;
  }

  const meanLoss = (L, P, horizon, brk) => {
    let s = 0;
    for (const p of P) s += loss(L, FB.burn(p.S, [p.ignition], horizon, brk), horizon);
    return s / P.length;
  };

  function line(L, x0, y0, x1, y1) { // cells of an 8-connected line, clipped to the map
    const out = [], n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1;
    for (let k = 0; k <= n; k++) {
      const x = Math.round(x0 + ((x1 - x0) * k) / n), y = Math.round(y0 + ((y1 - y0) * k) / n);
      if (x >= 0 && y >= 0 && x < L.nx && y < L.ny) out.push(y * L.nx + x);
    }
    return out;
  }

  /* Only burnable cells without a home can be cleared, and only new ones cost budget. */
  const canClear = (L, i) => L.fuel[i] > 0 && !L.homes[i];
  function stamp(L, brk, cells) {
    const added = [];
    for (const i of cells) if (canClear(L, i) && !brk[i]) { brk[i] = 1; added.push(i); }
    return added;
  }

  /* Traffic of home-bound fastest paths, with its mean direction, over all fires. */
  function traffic(L, P, horizon, brk) {
    const n = L.nx * L.ny, w = new Float32Array(n), vx = new Float32Array(n), vy = new Float32Array(n), fires = [];
    for (const p of P) {
      const onPath = new Uint8Array(n), B = FB.burn(p.S, [p.ignition], horizon, brk);
      fires.push({ onPath, loss: loss(L, B, horizon) });
      const load = new Float32Array(n), order = [];
      for (let i = 0; i < n; i++) if (B.t[i] < Infinity) { order.push(i); load[i] = L.homes[i]; }
      order.sort((a, b) => B.t[b] - B.t[a]);
      for (const i of order) { // latest first, so each load is complete before it moves upstream
        if (!load[i] || B.via[i] < 0) continue;
        const l = LINKS[B.via[i]], from = i - B.step[B.via[i]];
        load[from] += load[i];
        for (const c of l.touch) onPath[from + c[1] * L.nx + c[0]] = 1;
        for (const c of l.cells) {
          const j = from + c[1] * L.nx + c[0];
          w[j] += load[i]; vx[j] += (load[i] * l.dx) / l.dist; vy[j] += (load[i] * l.dy) / l.dist;
        }
      }
    }
    return { w, vx, vy, fires };
  }

  function propose(L, tr, brk, len, count, r) {
    const idx = [];
    for (let i = 0; i < tr.w.length; i++) if (tr.w[i] > 0 && canClear(L, i) && !brk[i]) idx.push(i);
    idx.sort((a, b) => tr.w[b] - tr.w[a]);
    const picked = [], out = [];
    // Busiest cells first, spaced out so proposals do not all crowd one spot.
    for (const gap of [6, 3]) for (const i of idx) {
      if (picked.length >= count) break;
      const x = i % L.nx, y = (i / L.nx) | 0;
      if (picked.some((p) => Math.hypot(p[0] - x, p[1] - y) < gap)) continue;
      picked.push([x, y]);
      const a = Math.atan2(tr.vy[i], tr.vx[i]) + Math.PI / 2;
      for (const turn of [0, (r() < 0.5 ? 1 : -1) * 0.45]) {
        const c = Math.cos(a + turn), s = Math.sin(a + turn), slide = turn ? (r() - 0.5) * len * 0.6 : 0, h = (len - 1) / 2;
        const g = (k) => [Math.round(x + c * k), Math.round(y + s * k)];
        const p = g(slide - h), q = g(slide + h);
        out.push(line(L, p[0], p[1], q[0], q[1]));
      }
    }
    return out;
  }

  /* Returns {brk, segments, cells, before, after}. `tick(progress, brk)` may return a promise. */
  async function optimize(L, P, cfg, tick) {
    // cfg.weather (optional) allows the simple upwind layouts as starting points.
    const { horizon, budget, len = 10, tries = 18, seed = 1, refine = true } = cfg;
    const r = FB.rng(seed), brk = new Uint8Array(L.nx * L.ny), segs = [];
    let used = 0, work = 0;
    const rounds = Math.ceil(budget / len), total = rounds * (refine ? 2 : 1);
    const before = meanLoss(L, P, horizon, null);
    let cur = before;

    const bestSegment = async (left) => {
      const tr = traffic(L, P, horizon, brk), cand = propose(L, tr, brk, len, tries, r);
      // A break that misses every fastest path to a home leaves all home arrival times as they
      // are, so that fire need not be burned again (its small change in area is ignored).
      const tryBreak = (add) => {
        let s = 0;
        P.forEach((p, k) => {
          const f = tr.fires[k];
          s += add.some((i) => f.onPath[i]) ? loss(L, FB.burn(p.S, [p.ignition], horizon, brk), horizon) : f.loss;
        });
        return s / P.length;
      };
      let best = null;
      for (let c = 0; c < cand.length; c++) {
        const add = stamp(L, brk, cand[c]);
        if (add.length > left) for (const i of add.splice(left)) brk[i] = 0;
        if (add.length) {
          const v = tryBreak(add);
          // Gain per cell, so half-length pieces that lean on a river can win.
          const score = (cur - v) / Math.sqrt(add.length);
          if (v < cur - 1e-9 && (!best || score > best.score)) best = { add, v, score };
        }
        for (const i of add) brk[i] = 0;
        if (tick) await tick(Math.min(0.99, (work + (c + 1) / cand.length) / total), brk);
      }
      work++;
      return best;
    };
    const place = (b) => { for (const i of b.add) brk[i] = 1; segs.push(b.add); used += b.add.length; cur = b.v; };

    while (used < budget) {
      const b = await bestSegment(budget - used);
      if (!b) break;
      place(b);
    }
    // Building piece by piece misses plans that only pay off once a long line is complete, so
    // also consider whole simple layouts, judged on the same fires, and refine the winner.
    if (cfg.weather) for (const layout of [upwindLine(L, cfg.weather, budget, 10), upwindLine(L, cfg.weather, budget, 18), upwindArcs(L, cfg.weather, budget, 3), upwindArcs(L, cfg.weather, budget, 6)]) {
      const v = meanLoss(L, P, horizon, layout);
      if (tick) await tick(Math.min(0.99, work / total), brk);
      if (v >= cur) continue;
      cur = v; brk.set(layout);
      segs.splice(0, segs.length, ...chop(L, layout, len));
      used = segs.reduce((a, q) => a + q.length, 0);
    }
    if (refine) for (let k = segs.length; k > 0; k--) {
      const old = segs.shift(), keep = cur;
      for (const i of old) brk[i] = 0;
      used -= old.length;
      cur = meanLoss(L, P, horizon, brk);
      const b = await bestSegment(budget - used);
      if (b && b.v < keep) place(b); else place({ add: old, v: keep });
    }
    if (tick) await tick(1, brk);
    return { brk, segments: segs, cells: used, before, after: cur };
  }

  /* Splits a finished layout into pieces of up to `len` neighbouring cells. */
  function chop(L, layout, len) {
    const left = new Set(), out = [];
    layout.forEach((b, i) => { if (b) left.add(i); });
    const near = (i) => [-L.nx - 1, -L.nx, -L.nx + 1, -1, 1, L.nx - 1, L.nx, L.nx + 1].map((d) => i + d).filter((j) => left.has(j));
    while (left.size) {
      let i = [...left].reduce((a, b) => (near(b).length < near(a).length ? b : a)); // start at an end
      const seg = [];
      while (i !== undefined && seg.length < len) { seg.push(i); left.delete(i); i = near(i)[0]; }
      out.push(seg);
    }
    return out;
  }

  /* ---- Baselines, with the same cell budget ---- */

  function randomBreaks(L, budget, len, seed) {
    const r = FB.rng(seed), brk = new Uint8Array(L.nx * L.ny);
    let used = 0;
    for (let k = 0; k < 2000 && used < budget; k++) {
      const x = r() * L.nx, y = r() * L.ny, a = r() * Math.PI, c = Math.cos(a) * len / 2, s = Math.sin(a) * len / 2;
      const add = stamp(L, brk, line(L, Math.round(x - c), Math.round(y - s), Math.round(x + c), Math.round(y + s)));
      for (const i of add.splice(Math.max(0, budget - used))) brk[i] = 0;
      used += add.length;
    }
    return brk;
  }

  /* One straight line across the wind, `off` cells upwind of the average home. */
  function upwindLine(L, weather, budget, off) {
    const brk = new Uint8Array(L.nx * L.ny), a = (weather.from * Math.PI) / 180, ux = Math.sin(a), uy = -Math.cos(a);
    let sx = 0, sy = 0;
    L.homes.forEach((h, i) => { sx += h * (i % L.nx); sy += h * ((i / L.nx) | 0); });
    const cx = sx / L.totalHomes + ux * off, cy = sy / L.totalHomes + uy * off;
    grow(L, brk, budget, (k) => [cx - uy * k, cy + ux * k]);
    return brk;
  }

  /* An arc on the upwind side of each neighbourhood, sharing the budget by size. */
  function upwindArcs(L, weather, budget, gap) {
    const brk = new Uint8Array(L.nx * L.ny), a0 = Math.atan2(-Math.cos((weather.from * Math.PI) / 180), Math.sin((weather.from * Math.PI) / 180));
    const tot = L.centers.reduce((a, c) => a + c.r, 0);
    let left = budget;
    L.centers.forEach((c, k) => {
      const share = k === L.centers.length - 1 ? left : Math.round((budget * c.r) / tot), R = c.r + gap;
      left -= grow(L, brk, Math.min(left, share), (s) => [c.x + R * Math.cos(a0 + s / R), c.y + R * Math.sin(a0 + s / R)]);
    });
    return brk;
  }

  /* Extends a curve both ways from its middle until the budget is spent. */
  function grow(L, brk, budget, at) {
    let used = 0, last = {};
    for (let k = 0; k < 400 && used < budget; k += 0.5) for (const s of k ? [k, -k] : [0]) {
      const p = at(s).map(Math.round), key = s < 0 ? 'b' : 'a', q = last[key] || last.a || p;
      last[key] = p;
      const add = stamp(L, brk, line(L, q[0], q[1], p[0], p[1]));
      for (const i of add.splice(Math.max(0, budget - used))) brk[i] = 0;
      used += add.length;
    }
    return used;
  }

  /* Average homes reached and hectares burned over a set of fires. */
  function evaluate(L, P, horizon, brk) {
    const per = P.map((p) => outcome(L, FB.burn(p.S, [p.ignition], horizon, brk)));
    const mean = (k) => per.reduce((a, o) => a + o[k], 0) / per.length;
    return { homes: mean('homes'), ha: mean('ha'), per };
  }

  Object.assign(FB, { drawFires, prepare, outcome, loss, optimize, randomBreaks, upwindLine, upwindArcs, evaluate, traffic });
})(typeof globalThis !== 'undefined' ? globalThis : this);
