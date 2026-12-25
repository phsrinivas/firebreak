/* Checks of the science and the engine. Run with `node tests/tests.js`, or open tests/tests.html. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && typeof require !== 'undefined';
  if (node) for (const f of ['rothermel', 'landscape', 'spread', 'optimizer']) require(require('path').join(__dirname, '..', 'js', f + '.js'));
  const FB = root.FB, tests = [];
  const test = (name, fn) => tests.push([name, fn]);
  const ok = (c, msg) => { if (!c) throw new Error(msg); };

  /* Anderson (1982), INT-GTR-122, tables for the grass, shrub, timber and slash groups: rate of spread (chains/hour) and flame
   * length (feet) at 5 mi/h midflame wind, 8% dead and 100% live fuel moisture, no slope. */
  const ANDERSON = {
    1: [78, 4], 2: [35, 6], 3: [104, 12], 4: [75, 19], 5: [18, 4], 6: [32, 6], 7: [20, 5],
    8: [1.6, 1.0], 9: [7.5, 2.6], 10: [7.9, 4.8], 11: [6.0, 3.5], 12: [13.0, 8.0], 13: [13.5, 10.5],
  };
  function andersonTable() {
    const m = { d1: 0.08, d10: 0.08, d100: 0.08, live: 1 }, { FT, MPH_FTMIN, CHAINS_HR } = FB.units;
    return Object.keys(ANDERSON).map((f) => {
      const bed = FB.fuelBed(f, m), r = FB.headFire(bed, 5 * MPH_FTMIN, 0, 0, 0)[0];
      return { model: +f, name: FB.FUELS[f].name, ros: (r / FT) * CHAINS_HR, rosPub: ANDERSON[f][0], flame: FB.intensity(bed, r).flame / FT, flamePub: ANDERSON[f][1] };
    });
  }

  test('Spread rate matches Anderson (1982): within 15% for 11 of 13 models, within 30% for all', () => {
    const e = andersonTable().map((r) => Math.abs(r.ros / r.rosPub - 1));
    const n = e.filter((x) => x <= 0.15).length;
    ok(n >= 11 && Math.max(...e) <= 0.3, `${n} within 15%, worst ${(100 * Math.max(...e)).toFixed(0)}%`);
    return `mean error ${(100 * e.reduce((a, b) => a + b) / 13).toFixed(1)}%, worst ${(100 * Math.max(...e)).toFixed(0)}%`;
  });
  test('Flame length matches Anderson (1982): within 12% for every model', () => {
    const e = andersonTable().map((r) => Math.abs(r.flame / r.flamePub - 1));
    ok(Math.max(...e) <= 0.12, `worst ${(100 * Math.max(...e)).toFixed(1)}%`);
    return `mean error ${(100 * e.reduce((a, b) => a + b) / 13).toFixed(1)}%, worst ${(100 * Math.max(...e)).toFixed(0)}%`;
  });
  test('Fire does not spread at the moisture of extinction', () => {
    for (const f of [1, 3, 8, 9, 13]) {
      const mx = FB.FUELS[f].mx, bed = FB.fuelBed(f, { d1: mx, d10: mx, d100: mx, live: 3 });
      ok(FB.headFire(bed, 400, 0, 0, 0)[0] < 1e-6, 'model ' + f + ' still spreads');
    }
  });
  test('Wind and upslope add up; opposing wind and slope partly cancel', () => {
    const bed = FB.fuelBed(2, { d1: 0.06, d10: 0.07, d100: 0.08, live: 0.9 });
    const r = (w, s) => FB.headFire(bed, w, 0, s, 0)[0];
    ok(r(200, 0.4) > r(200, 0) && r(200, 0) > r(0, 0) && r(200, -0.4) < r(200, 0), 'wrong order');
  });

  const wx = (wind, from) => ({ wind, from, midflame: true, moist: { d1: 0.08, d10: 0.08, d100: 0.08, live: 1 } });

  /* Uniform flat ground has an exact answer: t = distance / R(theta). */
  for (const [wind, from] of [[0, 270], [3, 270], [5, 250], [5, 213]]) {
    test(`Fire shape matches the exact ellipse (wind ${wind} mi/h from ${from} degrees)`, () => {
      const L = FB.flatLandscape(141, 141, 30, 1), S = FB.buildScenario(L, wx(wind, from)), c = 70 * 141 + 70;
      const B = FB.burn(S, [c], (60 * 30) / S.head[c], null);
      let worst = 0, sum = 0, n = 0, below = 0;
      for (let i = 0; i < B.t.length; i++) {
        const dx = (i % 141) - 70, dy = ((i / 141) | 0) - 70, d = Math.hypot(dx, dy);
        if (d < 5 || !(B.t[i] < Infinity)) continue;
        const e = B.t[i] / ((d * 30) / FB.rateAt(S.head[i], S.ecc[i], Math.atan2(dy, dx) - S.dir[i])) - 1;
        worst = Math.max(worst, e); below = Math.min(below, e); sum += e; n++;
      }
      ok(below > -1e-4, 'faster than the exact answer: ' + below);
      ok(sum / n < 0.03 && worst < 0.12, `mean ${(100 * sum / n).toFixed(1)}%, worst ${(100 * worst).toFixed(1)}%`);
      return `arrival late by ${(100 * sum / n).toFixed(1)}% on average, ${(100 * worst).toFixed(1)}% at worst (${n} cells)`;
    });
  }

  const ring = (L, cx, cy, R, seed) => { // closed loop with a wobbly radius, one cell thick
    const r = FB.rng(seed), a = [r() * 6, r() * 6], brk = new Uint8Array(L.nx * L.ny);
    const at = (th) => { const q = R * (1 + 0.2 * Math.sin(3 * th + a[0]) + 0.1 * Math.sin(7 * th + a[1])); return [Math.round(cx + q * Math.cos(th)), Math.round(cy + q * Math.sin(th))]; };
    for (let k = 0; k < 4000; k++) { const p = at((k / 4000) * 2 * Math.PI); brk[p[1] * L.nx + p[0]] = 1; }
    return brk;
  };
  const inside = (L, brk, c) => { // 4-connected flood fill
    const seen = new Uint8Array(brk.length), st = [c]; seen[c] = 1;
    while (st.length) { const i = st.pop(); for (const j of [i - 1, i + 1, i - L.nx, i + L.nx]) if (!brk[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    return seen;
  };
  test('A closed break holds: no leak across corners or long links (40 random loops)', () => {
    const L = FB.flatLandscape(80, 80, 30, 1), S = FB.buildScenario(L, wx(5, 250)), c = 40 * 80 + 40;
    for (let s = 1; s <= 40; s++) {
      const brk = ring(L, 40, 40, 18, s), inn = inside(L, brk, c), B = FB.burn(S, [c], 1e9, brk);
      B.t.forEach((t, i) => ok(t === Infinity || inn[i], `loop ${s} leaked`));
      ok(B.t.filter((t) => t < Infinity).length > 300, 'fire did not grow inside');
    }
  });
  test('The same loop with one gap does leak', () => {
    const L = FB.flatLandscape(80, 80, 30, 1), S = FB.buildScenario(L, wx(5, 270)), brk = ring(L, 40, 40, 18, 5);
    for (let y = 37; y <= 43; y++) for (let x = 41; x < 80; x++) brk[y * 80 + x] = 0;
    ok(FB.burn(S, [40 * 80 + 40], 1e9, brk).t[40 * 80 + 78] < Infinity, 'fire did not get out');
  });
  test('Fire never crosses water or rock', () => {
    const L = FB.makeLandscape(3), B = FB.burn(FB.buildScenario(L, { wind: 30, from: 200, dead: 4, live: 70 }), [20 * L.nx + 60], 1e9, null);
    B.t.forEach((t, i) => ok(L.fuel[i] || t === Infinity, 'unburnable cell burned'));
  });
  test('Adding a break never makes the fire arrive earlier', () => {
    const L = FB.makeLandscape(5), w = { wind: 30, from: 250, dead: 5, live: 80 };
    const [f] = FB.drawFires(L, w, 1, 9), S = FB.buildScenario(L, f.weather);
    const a = FB.burn(S, [f.ignition], 240, null), b = FB.burn(S, [f.ignition], 240, FB.randomBreaks(L, 80, 10, 4));
    a.t.forEach((t, i) => ok(b.t[i] >= t - 1e-9, 'earlier at ' + i));
  });
  test('The same seed gives the same landscape', () => {
    const a = FB.makeLandscape(8), b = FB.makeLandscape(8);
    ok(a.fuel.every((f, i) => f === b.fuel[i]) && a.homes.every((h, i) => h === b.homes[i]) && a.elev.every((h, i) => h === b.elev[i]), 'differs');
  });
  test('Every plan stays within the budget and keeps off homes and water', async () => {
    const L = FB.makeLandscape(1), w = { wind: 30, from: 137, dead: 5, live: 80 }, P = FB.prepare(L, FB.drawFires(L, w, 5, 3));
    const o = await FB.optimize(L, P, { horizon: 240, budget: 30, tries: 6, weather: w });
    ok(o.after <= o.before, 'optimizer made its own objective worse');
    const plans = { optimized: o.brk, line: FB.upwindLine(L, w, 30, 18), arcs: FB.upwindArcs(L, w, 30, 3), random: FB.randomBreaks(L, 30, 10, 1) };
    for (const k in plans) {
      const n = plans[k].reduce((a, b) => a + b, 0);
      ok(n <= 30, `${k} used ${n}`);
      if (k !== 'optimized') ok(n === 30, `${k} used only ${n}`);
      plans[k].forEach((b, i) => ok(!b || (L.fuel[i] && !L.homes[i]), k + ' on a home or water'));
    }
  });

  async function run() {
    const out = [];
    for (const [name, fn] of tests) {
      try { out.push({ name, pass: true, note: (await fn()) || '' }); } catch (e) { out.push({ name, pass: false, note: e.message }); }
    }
    return out;
  }
  root.FBTests = { run, andersonTable };
  if (node && require.main === module) run().then((r) => {
    for (const t of r) console.log(t.pass ? 'PASS' : 'FAIL', t.name, t.note ? '- ' + t.note : '');
    console.log('\nmodel  spread ch/h (ours, published)  flame ft (ours, published)');
    for (const t of andersonTable()) console.log(String(t.model).padStart(5), t.ros.toFixed(1).padStart(8), String(t.rosPub).padStart(6), t.flame.toFixed(1).padStart(12), String(t.flamePub).padStart(6));
    const bad = r.filter((t) => !t.pass).length;
    console.log(`\n${r.length - bad} of ${r.length} passed`);
    process.exitCode = bad ? 1 : 0;
  });
})(globalThis);
