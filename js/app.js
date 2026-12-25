/* The page: drawing, controls and playback. All the science is in the other files. */
(function () {
  'use strict';
  const FB = globalThis.FB, $ = (id) => document.getElementById(id);
  const HORIZON = 240, SEARCH_FIRES = 24, TEST_FIRES = 40, PX = 8;

  const COLORS = { 0: '#7d99a6', 1: '#e3d394', 2: '#cbc582', 3: '#d9b866', 4: '#8a8f4a', 5: '#a9b07a', 6: '#b39a6b', 7: '#97a05c', 8: '#6f9468', 9: '#94a865', 10: '#4b7350', 11: '#a58a72', 12: '#8d705b', 13: '#735646' };
  const HELP = { fire: 'Click the map to choose where the fire starts.', draw: 'Drag on the map to clear a firebreak.', erase: 'Drag over a firebreak to remove it.', fuel: 'Drag on the map to change what grows there.' };

  const map = $('map'), ctx = map.getContext('2d');
  let L, S, B, brk, ignition, base, tool = 'fire', now = HORIZON, playing = false, job = 0, plans = null, shown = null;
  const small = document.createElement('canvas'), sctx = small.getContext('2d');

  const weather = () => ({ wind: +$('iWind').value, from: +$('iFrom').value, dead: +$('iDead').value, live: +$('iLive').value });
  const hm = (t) => `${Math.floor(t / 60)} h ${String(Math.round(t) % 60).padStart(2, '0')} min`;
  const count = (a) => { let n = 0; for (const v of a) n += v; return n; };
  const compass = (d) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8];

  /* ---- Drawing ---- */

  function drawBase() { // fuel colours, hill shading and 40 m contour lines
    const { nx, ny, elev, fuel } = L, W = nx * PX, H = ny * PX;
    base = document.createElement('canvas'); base.width = W; base.height = H;
    const c = base.getContext('2d'), im = c.createImageData(W, H), rgb = {};
    for (const k in COLORS) rgb[k] = [1, 3, 5].map((i) => parseInt(COLORS[k].slice(i, i + 2), 16));
    const smooth = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const gx = Math.min(nx - 1.001, Math.max(0, (x + 0.5) / PX - 0.5)), gy = Math.min(ny - 1.001, Math.max(0, (y + 0.5) / PX - 0.5));
      const a = gx | 0, b = gy | 0, u = gx - a, v = gy - b, i = b * nx + a;
      smooth[y * W + x] = (elev[i] * (1 - u) + elev[i + 1] * u) * (1 - v) + (elev[i + nx] * (1 - u) + elev[i + nx + 1] * u) * v;
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y / PX) | 0) * nx + ((x / PX) | 0), p = y * W + x, col = rgb[fuel[i]];
      const e = smooth[p], ex = smooth[y * W + Math.min(W - 1, x + 1)], ey = smooth[Math.min(H - 1, y + 1) * W + x];
      let k = fuel[i] ? Math.min(1.1, Math.max(0.62, 0.97 + 0.035 * PX * ((ex - e) + (ey - e)))) : 1;
      if (fuel[i] && (Math.floor(e / 40) !== Math.floor(ex / 40) || Math.floor(e / 40) !== Math.floor(ey / 40))) k *= 0.84;
      for (let q = 0; q < 3; q++) im.data[p * 4 + q] = Math.min(255, col[q] * k);
      im.data[p * 4 + 3] = 255;
    }
    c.putImageData(im, 0, 0);
  }

  function draw() {
    const { nx, ny, homes } = L;
    ctx.drawImage(base, 0, 0);
    // Fire: a bright moving front over a char that keeps some of the ground showing.
    const im = sctx.createImageData(nx, ny), d = im.data;
    for (let i = 0; i < B.t.length; i++) {
      const age = now - B.t[i];
      if (!(age >= 0)) continue;
      const hot = Math.max(0, 1 - age / 14), o = i * 4;
      d[o] = 52 + 203 * Math.min(1, hot * 1.6); d[o + 1] = 40 + 150 * hot * hot; d[o + 2] = 36 - 20 * hot; d[o + 3] = 178 + 70 * hot;
    }
    sctx.putImageData(im, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(small, 0, 0, map.width, map.height);
    // Firebreaks: pale cleared ground with a dark edge.
    for (const [grow, col] of [[2, '#1d211b'], [-0.5, '#fffdf4']]) {
      ctx.fillStyle = col;
      for (let i = 0; i < brk.length; i++) if (brk[i]) ctx.fillRect((i % nx) * PX - grow, ((i / nx) | 0) * PX - grow, PX + 2 * grow, PX + 2 * grow);
    }
    for (let i = 0; i < homes.length; i++) if (homes[i]) {
      const hit = B.t[i] <= now, x = (i % nx) * PX, y = ((i / nx) | 0) * PX;
      ctx.fillStyle = hit ? '#fff' : '#16203a'; ctx.fillRect(x, y, PX, PX);
      ctx.fillStyle = hit ? '#d21f0b' : '#fff'; ctx.fillRect(x + 1.5, y + 1.5, PX - 3, PX - 3);
    }
    const fx = ((ignition % nx) + 0.5) * PX, fy = (((ignition / nx) | 0) + 0.5) * PX;
    ctx.beginPath(); ctx.arc(fx, fy, 11, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = '#c8420c'; ctx.stroke();
    ctx.beginPath(); ctx.arc(fx, fy, 4, 0, 7); ctx.fillStyle = '#c8420c'; ctx.fill();
  }

  function stats() {
    let homes = 0, cells = 0, first = Infinity, flame = 0;
    for (let i = 0; i < B.t.length; i++) {
      const t = B.t[i];
      if (L.homes[i] && t < first) first = t;
      if (t <= now) { cells++; homes += L.homes[i]; flame = Math.max(flame, FB.flameAt(S, B, i)); }
    }
    $('sHomes').textContent = `${homes} of ${L.totalHomes}`;
    $('sArea').textContent = `${Math.round((cells * L.cell * L.cell) / 1e4)} ha`;
    $('sFirst').textContent = first <= HORIZON ? hm(first) : 'never';
    $('sFlame').textContent = `${flame.toFixed(1)} m`;
    $('clock').value = now; $('clockOut').textContent = hm(now);
    $('used').textContent = `${((count(brk) * L.cell) / 1000).toFixed(1)} km`;
  }

  function burn() { B = FB.burn(S, [ignition], HORIZON, brk); draw(); stats(); }
  function rebuild() { S = FB.buildScenario(L, weather()); burn(); }

  /* ---- State changes ---- */

  function labels() {
    const w = weather();
    $('oWind').textContent = `${w.wind} mi/h`; $('oFrom').textContent = `${compass(w.from)} (${w.from}°)`;
    $('oDead').textContent = `${w.dead}%`; $('oLive').textContent = `${w.live}%`;
    $('oBudget').textContent = `${((+$('iBudget').value * 30) / 1000).toFixed(2)} km`;
    $('wind').querySelector('svg').style.transform = `rotate(${w.from + 180}deg)`;
    $('wind').querySelector('span').textContent = `${w.wind} mi/h`;
  }

  /* Anything that changes the problem stops a running search and drops old results. */
  function stale(msg) {
    job++; plans = null; shown = null;
    $('results').hidden = true; $('bar').hidden = true;
    for (const b of ['optimize', 'test']) $(b).disabled = false;
    $('optimize').textContent = 'Find the best places';
    if (msg) $('status').textContent = msg;
  }

  function load(seed) {
    stale('The search burns 24 possible fires against each idea, then tests its plan on 40 new ones.');
    L = FB.makeLandscape(seed); brk = new Uint8Array(L.nx * L.ny);
    map.width = L.nx * PX; map.height = L.ny * PX; small.width = L.nx; small.height = L.ny;
    $('seed').value = seed; $('iFrom').value = Math.round(((seed * 137) % 360) / 5) * 5 % 360;
    labels();
    // Open on the most threatening of a few possible fires.
    let worst = -1;
    S = FB.buildScenario(L, weather());
    for (const f of FB.drawFires(L, weather(), 12, seed + 40, { dir: 0, wind: 0 })) {
      const h = FB.outcome(L, FB.burn(S, [f.ignition], HORIZON, null)).homes;
      if (h > worst) { worst = h; ignition = f.ignition; }
    }
    now = HORIZON; drawBase(); burn();
  }

  /* ---- Search and testing ---- */

  const pause = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  function breather(id) { // hands control back to the page about 30 times a second
    let last = performance.now();
    return async (fn) => {
      if (performance.now() - last < 30) return;
      if (fn) fn();
      await pause(); last = performance.now();
      if (id !== job) throw new Error('stopped');
    };
  }

  async function testPlans(id, list) {
    const w = weather(), rest = breather(id), sum = list.map(() => 0);
    const fires = FB.drawFires(L, w, TEST_FIRES, 900000 + L.seed); // never the search's own fires
    for (let k = 0; k < fires.length; k++) {
      const P = FB.prepare(L, [fires[k]]);
      for (let j = 0; j < list.length; j++) sum[j] += FB.evaluate(L, P, HORIZON, list[j].brk).homes / fires.length;
      $('bar').value = (k + 1) / fires.length;
      $('status').textContent = `Testing on new fires: ${k + 1} of ${fires.length}`;
      await rest();
    }
    list.forEach((p, j) => { p.homes = sum[j]; });
    return list;
  }

  const baselines = (budget) => [
    { name: 'No breaks', brk: new Uint8Array(L.nx * L.ny) },
    { name: 'Straight line upwind', brk: FB.upwindLine(L, weather(), budget, 18) },
    { name: 'Arcs by each neighbourhood', brk: FB.upwindArcs(L, weather(), budget, 3) },
  ];

  async function run(kind) {
    const mine = count(brk) && !shown ? brk.slice() : plans && plans.find((p) => p.mine) ? plans.find((p) => p.mine).brk : null;
    if (kind === 'test' && !mine) { $('status').textContent = 'Draw a break on the map first, then test it.'; pick('draw'); return; }
    const old = plans && plans.find((p) => p.best);
    stale(); const id = job;
    stop();
    $('bar').hidden = false; $('bar').value = 0; $('test').disabled = true; $('optimize').textContent = 'Stop';
    try {
      const budget = +$('iBudget').value, list = baselines(budget);
      if (kind === 'optimize') {
        const P = [], rest = breather(id), fires = FB.drawFires(L, weather(), SEARCH_FIRES, 1000 + L.seed);
        $('status').textContent = 'Setting up 24 possible fires';
        for (const f of fires) { P.push(FB.prepare(L, [f])[0]); await rest(); }
        let last = -1;
        const o = await FB.optimize(L, P, { horizon: HORIZON, budget, weather: weather() }, (p, b) => rest(() => {
          $('bar').value = p; $('status').textContent = `Searching: ${Math.round(p * 100)}%`;
          const n = count(b);
          if (n !== last) { last = n; brk = b.slice(); draw(); }
        }));
        list.push({ name: 'Search result', brk: o.brk, best: true });
      } else if (old) list.push(old);
      if (mine) list.push({ name: `Your breaks (${((count(mine) * L.cell) / 1000).toFixed(1)} km)`, brk: mine, mine: true });
      await testPlans(id, list);
      plans = list;
      const pickP = list.find((p) => (kind === 'optimize' ? p.best : p.mine));
      const none = list[0].homes, cut = none > 0 ? 1 - pickP.homes / none : 0;
      $('status').textContent = none < 0.05 ? 'These fires rarely reach any homes, so there is little to gain here. Try stronger wind or another map.'
        : `${pickP.best ? 'The search result' : 'Your plan'} cut homes reached by ${Math.round(cut * 100)}% on fires it had not seen.`;
      show(pickP);
    } catch (e) {
      if (e.message !== 'stopped') throw e;
      return;
    }
    $('bar').hidden = true; $('test').disabled = false; $('optimize').textContent = 'Find the best places';
  }

  function show(p) {
    shown = p; brk = p.brk.slice(); burn();
    $('results').hidden = false;
    const top = Math.max(...plans.map((q) => q.homes), 0.01);
    $('plans').replaceChildren(...plans.map((q) => {
      const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('span'), v = document.createElement('b'), bar = document.createElement('i');
      b.type = 'button'; s.textContent = q.name; v.textContent = q.homes.toFixed(1); bar.style.width = `${(100 * q.homes) / top}%`;
      b.setAttribute('aria-pressed', q === p); b.className = q.best ? 'best' : '';
      b.append(s, v, bar); b.onclick = () => { show(q); [...$('plans').querySelectorAll('button')][plans.indexOf(q)].focus(); };
      li.append(b); return li;
    }));
  }

  /* ---- Playback ---- */

  let prev = 0;
  function frame(ts) {
    if (!playing) return;
    now = Math.min(HORIZON, now + Math.min(100, ts - prev) * 0.03); prev = ts;
    draw(); stats();
    if (now >= HORIZON) stop(); else requestAnimationFrame(frame);
  }
  function stop() { playing = false; $('play').textContent = 'Play'; }
  $('play').onclick = () => {
    if (playing) return stop();
    if (now >= HORIZON) now = 0;
    playing = true; $('play').textContent = 'Pause'; prev = performance.now(); requestAnimationFrame(frame);
  };
  $('clock').oninput = (e) => { stop(); now = +e.target.value; draw(); stats(); };

  /* ---- Map input ---- */

  function pick(t) {
    tool = t; $('toolHelp').textContent = HELP[t]; $('fuelPick').hidden = t !== 'fuel';
    for (const b of $('tools').children) b.setAttribute('aria-pressed', b.dataset.tool === t);
  }
  $('tools').onclick = (e) => { if (e.target.dataset.tool) pick(e.target.dataset.tool); };

  const cellAt = (e) => {
    const r = map.getBoundingClientRect();
    return [Math.min(L.nx - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * L.nx))), Math.min(L.ny - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * L.ny)))];
  };
  let drag = null;
  function stroke(a, b) {
    const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 1);
    for (let k = 0; k <= n; k++) {
      const x = Math.round(a[0] + ((b[0] - a[0]) * k) / n), y = Math.round(a[1] + ((b[1] - a[1]) * k) / n), R = tool === 'draw' ? 0 : tool === 'erase' ? 1 : 2;
      for (let v = Math.max(0, y - R); v <= Math.min(L.ny - 1, y + R); v++) for (let u = Math.max(0, x - R); u <= Math.min(L.nx - 1, x + R); u++) {
        const i = v * L.nx + u;
        if (tool === 'draw') { if (L.fuel[i] && !L.homes[i]) brk[i] = 1; } else if (tool === 'erase') brk[i] = 0; else if (!L.homes[i]) L.fuel[i] = +$('fuel').value;
      }
    }
  }
  const busy = () => !$('bar').hidden;
  map.onpointerdown = (e) => {
    const c = cellAt(e), i = c[1] * L.nx + c[0];
    $('tip').hidden = true;
    if (tool === 'fire') {
      if (!L.fuel[i] || (brk[i] && !busy())) { $('status').textContent = 'Nothing burns there. Choose a spot with vegetation.'; return; }
      ignition = i; stop(); burn(); return;
    }
    if (busy()) stale('Search stopped because the map changed.');
    if (tool === 'fuel') stale('The map changed, so earlier test results were cleared.');
    if (shown) { shown = null; for (const b of $('plans').querySelectorAll('button')) b.setAttribute('aria-pressed', false); }
    stop(); map.setPointerCapture(e.pointerId); drag = c; stroke(c, c); draw();
  };
  map.onpointermove = (e) => {
    const c = cellAt(e), i = c[1] * L.nx + c[0];
    if (drag) { stroke(drag, c); drag = c; if (tool === 'fuel') drawBase(); draw(); return; }
    const f = L.fuel[i], t = $('tip'), r = map.getBoundingClientRect(), lines = [];
    if (brk[i]) lines.push('Firebreak');
    else if (!f) lines.push('Water or rock: does not burn');
    else {
      lines.push(L.homes[i] ? `${L.homes[i]} home${L.homes[i] > 1 ? 's' : ''}, in ${FB.FUELS[f].name.toLowerCase()}` : FB.FUELS[f].name);
      lines.push(`Slope ${Math.round(100 * Math.hypot(L.gx[i], L.gy[i]))}%, top speed ${S.head[i].toFixed(1)} m/min`);
      if (B.t[i] <= HORIZON) lines.push(`Fire arrives at ${hm(B.t[i])}, flames ${FB.flameAt(S, B, i).toFixed(1)} m`);
    }
    t.textContent = lines.join('\n'); t.hidden = false;
    const x = e.clientX - r.left, y = e.clientY - r.top;
    t.style.left = `${Math.max(0, Math.min(x + 14, r.width - t.offsetWidth))}px`;
    t.style.top = `${y + 18 + t.offsetHeight > r.height ? y - t.offsetHeight - 8 : y + 18}px`;
  };
  map.onpointerleave = () => { $('tip').hidden = true; };
  map.onpointerup = map.onpointercancel = () => {
    if (!drag) return;
    drag = null;
    if (tool === 'fuel') { if (!L.fuel[ignition]) load(L.seed); else rebuild(); } else burn();
  };

  /* ---- Controls ---- */

  let timer = 0;
  for (const id of ['iWind', 'iFrom', 'iDead', 'iLive']) $(id).oninput = () => {
    labels(); stop(); if (busy() || plans) stale('The weather changed, so earlier test results were cleared.');
    clearTimeout(timer); timer = setTimeout(rebuild, 60);
  };
  $('iBudget').oninput = () => { labels(); if (busy()) stale('Search stopped because the length changed.'); };
  $('optimize').onclick = () => { if (busy()) { stale('Search stopped.'); burn(); } else run('optimize'); };
  $('test').onclick = () => run('test');
  $('clear').onclick = () => { stale('Breaks cleared.'); brk = new Uint8Array(L.nx * L.ny); burn(); };
  $('seed').onchange = (e) => { stop(); load(Math.min(99999, Math.max(1, Math.round(+e.target.value) || 1))); };
  $('next').onclick = () => { stop(); load((+$('seed').value % 99999) + 1); };

  for (const k in FB.FUELS) $('fuel').add(new Option(`${k}. ${FB.FUELS[k].name}`, k));
  $('fuel').add(new Option('Water or rock', 0));
  const key = [[1, 'Grass'], [2, 'Grass under trees'], [5, 'Brush'], [4, 'Chaparral'], [8, 'Light timber litter'], [10, 'Heavy timber'], [0, 'Water or rock']];
  $('legend').innerHTML = key.map(([k, n]) => `<li><i style="background:${COLORS[k]}"></i>${n}</li>`).join('') +
    '<li><i style="background:#fff;border:2px solid #16203a"></i>Home</li><li><i style="background:#d21f0b;border:2px solid #fff;outline:1px solid #777"></i>Home reached</li><li><i style="background:#fffdf4;border:2px solid #1d211b"></i>Firebreak</li>';
  pick('fire'); load(5);
})();
