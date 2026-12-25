/* Optimizer against simple baselines, on fires the optimizer never saw.
 * Usage: node tests/benchmark.js [landscapes=12] [budget=60] [wind=30] [horizon=240] [training fires=24] [firstSeed=1] [save]
 * Landscapes run in parallel worker processes. "save" writes docs/benchmark.json. */
const path = require('path'), fs = require('fs'), os = require('os'), cp = require('child_process');
for (const f of ['rothermel', 'landscape', 'spread', 'optimizer']) require(path.join(__dirname, '..', 'js', f + '.js'));
const FB = globalThis.FB;
const a = process.argv.slice(2), num = (i, d) => (a[i] === undefined ? d : +a[i]);
const N = num(0, 12), budget = num(1, 60), wind = num(2, 30), horizon = num(3, 240), trainN = num(4, 24), first = num(5, 1), testN = 60;
const base = { wind, from: 270, dead: 5, live: 80 };

async function one(seed) {
  const L = FB.makeLandscape(seed), w = Object.assign({}, base, { from: (seed * 137) % 360 }); // a different wind each time
  const train = FB.prepare(L, FB.drawFires(L, w, trainN, 1000 + seed)), t0 = Date.now();
  const o = await FB.optimize(L, train, { horizon, budget, weather: w });
  const row = { seed, homes: L.totalHomes, cells: o.cells, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
  const plans = { none: [null], random: Array.from({ length: 10 }, (_, k) => FB.randomBreaks(L, budget, 10, 77 * seed + k)),
    line: [FB.upwindLine(L, w, budget, 18)], arcs: [FB.upwindArcs(L, w, budget, 3)], optimized: [o.brk] };
  for (const k in plans) row[k] = { homes: 0, ha: 0 };
  for (const f of FB.drawFires(L, w, testN, 500000 + seed)) { // one fire at a time, to keep memory small
    const P = FB.prepare(L, [f]);
    for (const k in plans) for (const b of plans[k]) {
      const e = FB.evaluate(L, P, horizon, b), q = testN * plans[k].length;
      row[k].homes += e.homes / q; row[k].ha += e.ha / q;
    }
  }
  return row;
}

if (process.send) process.on('message', async (s) => process.send(await one(s)));
else {
  const todo = Array.from({ length: N }, (_, k) => first + k), rows = [];
  const kids = Array.from({ length: Math.min(N, Math.max(1, Math.floor(os.cpus().length / 2))) }, () => cp.fork(__filename, a));
  const give = (k) => (todo.length ? k.send(todo.shift()) : k.kill());
  for (const k of kids) {
    k.on('message', (row) => {
      rows.push(row);
      if (rows.length === N) report(rows.sort((x, y) => x.seed - y.seed));
      give(k);
    });
    give(k);
  }
}

function report(rows) {
  const plans = ['none', 'random', 'line', 'arcs', 'optimized'], mean = {};
  for (const r of rows) console.log(String(r.seed).padStart(3), plans.map((k) => `${k} ${r[k].homes.toFixed(1)}/${r[k].ha.toFixed(0)}ha`).join('  '), `${r.seconds}s`);
  const avg = (f) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
  for (const k of plans) {
    const m = (mean[k] = { homes: avg((r) => r[k].homes), ha: avg((r) => r[k].ha) });
    m.homesCut = 1 - m.homes / mean.none.homes;
    if (k !== 'optimized') m.optimizerBetterOn = rows.filter((r) => r.optimized.homes < r[k].homes - 1e-9).length;
    console.log(k.padEnd(10), m.homes.toFixed(2), 'homes', (100 * m.homesCut).toFixed(1) + '% fewer', m.ha.toFixed(0), 'ha', k === 'optimized' ? '' : `optimizer better on ${m.optimizerBetterOn}/${rows.length}`);
  }
  if (a.includes('save')) fs.writeFileSync(path.join(__dirname, '..', 'docs', 'benchmark.json'), JSON.stringify({ weather: base, horizon, budget, trainFires: trainN, testFires: testN, mean, rows }, null, 1));
}
