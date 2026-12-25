/* Rothermel (1972) surface fire spread model with Albini's (1976) adjustments,
 * for Anderson's 13 fuel models. Equations as collected in Andrews (2018), RMRS-GTR-371.
 * The internals use the model's native units (ft, lb, min, Btu); the exported
 * functions say which units they return.
 */
(function (root) {
  'use strict';
  const FB = (root.FB = root.FB || {});

  const TONS_AC = 2000 / 43560; // tons/acre -> lb/ft^2
  const FT = 0.3048;
  const MPH_FTMIN = 88; // 1 mi/h = 88 ft/min
  const CHAINS_HR = 60 / 66; // ft/min -> chains/hour

  // Loads (tons/acre), depth (ft) and dead extinction moisture (%): Anderson (1982), table 1.
  // Surface-area-to-volume ratios (1/ft) are not in Anderson's table; see README, "Data sources".
  // [name, group, 1h, 10h, 100h, live, depth, Mx, sav1h, savLive]
  const T = {
    1: ['Short grass', 'grass', 0.74, 0, 0, 0, 1.0, 12, 3500, 0],
    2: ['Timber, grass and understory', 'grass', 2.0, 1.0, 0.5, 0.5, 1.0, 15, 3000, 1500],
    3: ['Tall grass', 'grass', 3.01, 0, 0, 0, 2.5, 25, 1500, 0],
    4: ['Chaparral', 'shrub', 5.01, 4.01, 2.0, 5.01, 6.0, 20, 2000, 1500],
    5: ['Brush', 'shrub', 1.0, 0.5, 0, 2.0, 2.0, 20, 2000, 1500],
    6: ['Dormant brush', 'shrub', 1.5, 2.5, 2.0, 0, 2.5, 25, 1750, 0],
    7: ['Southern rough', 'shrub', 1.13, 1.87, 1.5, 0.37, 2.5, 40, 1750, 1550],
    8: ['Closed timber litter', 'timber', 1.5, 1.0, 2.5, 0, 0.2, 30, 2000, 0],
    9: ['Hardwood litter', 'timber', 2.92, 0.41, 0.15, 0, 0.2, 25, 2500, 0],
    10: ['Timber, litter and understory', 'timber', 3.01, 2.0, 5.01, 2.0, 1.0, 25, 2000, 1500],
    11: ['Light logging slash', 'slash', 1.5, 4.51, 5.51, 0, 1.0, 15, 1500, 0],
    12: ['Medium logging slash', 'slash', 4.01, 14.03, 16.53, 0, 2.3, 20, 1500, 0],
    13: ['Heavy logging slash', 'slash', 7.01, 23.04, 28.05, 0, 3.0, 25, 1500, 0],
  };
  const FUELS = {};
  for (const k in T) {
    const r = T[k];
    FUELS[k] = {
      id: +k, name: r[0], group: r[1], load: [r[2], r[3], r[4]], live: r[5],
      depth: r[6], mx: r[7] / 100, sav: [r[8], 109, 30], savLive: r[9],
    };
  }

  const RHO_P = 32, S_T = 0.0555, S_E = 0.01, HEAT = 8000;
  const BINS = [1200, 192, 96, 48, 16, 0];
  const bin = (s) => BINS.findIndex((b) => s >= b);

  const etaM = (m, mx) => {
    if (mx <= 0) return 0;
    const r = Math.min(1, m / mx);
    return Math.max(0, 1 - 2.59 * r + 5.11 * r * r - 3.52 * r * r * r);
  };

  /* Everything about a fuel bed that does not depend on wind or slope.
   * m: {d1, d10, d100, live} moisture contents as fractions of dry weight. */
  function fuelBed(id, m) {
    const f = FUELS[id];
    const dead = [0, 1, 2]
      .map((i) => ({ w: f.load[i] * TONS_AC, s: f.sav[i], m: [m.d1, m.d10, m.d100][i] }))
      .filter((c) => c.w > 0);
    const live = f.live > 0 ? [{ w: f.live * TONS_AC, s: f.savLive, m: m.live }] : [];

    const area = (c) => c.reduce((a, p) => a + (p.w * p.s) / RHO_P, 0);
    const Ad = area(dead), Al = area(live), fd = Ad / (Ad + Al), fl = 1 - fd;

    // Per-category weighted values. The net load uses Albini's size-class weights.
    const cat = (cls, A) => {
      const o = { sav: 0, m: 0, wn: 0, q: 0 };
      if (!cls.length) return o;
      const frac = cls.map((p) => (p.w * p.s) / RHO_P / A);
      cls.forEach((p, i) => {
        let g = 0;
        cls.forEach((q, j) => { if (bin(q.s) === bin(p.s)) g += frac[j]; });
        o.sav += frac[i] * p.s;
        o.m += frac[i] * p.m;
        o.wn += g * p.w * (1 - S_T);
        o.q += frac[i] * Math.exp(-138 / p.s) * (250 + 1116 * p.m);
      });
      return o;
    };
    const D = cat(dead, Ad), L = cat(live, Al);

    // Live fuel moisture of extinction.
    let mxLive = 0;
    if (live.length) {
      let a = 0, am = 0, b = 0;
      dead.forEach((p) => { const e = p.w * Math.exp(-138 / p.s); a += e; am += e * p.m; });
      live.forEach((p) => { b += p.w * Math.exp(-500 / p.s); });
      mxLive = Math.max(f.mx, 2.9 * (a / b) * (1 - am / a / f.mx) - 0.226);
    }

    const sav = fd * D.sav + fl * L.sav;
    const rhoB = (dead.concat(live)).reduce((a, p) => a + p.w, 0) / f.depth;
    const beta = rhoB / RHO_P;
    const ratio = beta / (3.348 * Math.pow(sav, -0.8189));
    const s15 = Math.pow(sav, 1.5);
    const A = 133 * Math.pow(sav, -0.7913);
    const gamma = (s15 / (495 + 0.0594 * s15)) * Math.pow(ratio, A) * Math.exp(A * (1 - ratio));
    const etaS = Math.min(1, 0.174 * Math.pow(S_E, -0.19));
    const IR = gamma * HEAT * etaS * (D.wn * etaM(D.m, f.mx) + L.wn * etaM(L.m, mxLive));
    const xi = Math.exp((0.792 + 0.681 * Math.sqrt(sav)) * (beta + 0.1)) / (192 + 0.2595 * sav);
    const R0 = (IR * xi) / (rhoB * (fd * D.q + fl * L.q));

    const B = 0.02526 * Math.pow(sav, 0.54);
    const windK = 7.47 * Math.exp(-0.133 * Math.pow(sav, 0.55)) *
      Math.pow(ratio, -0.715 * Math.exp(-3.59e-4 * sav));
    return {
      id, sav, beta, IR, R0, B, windK,
      slopeK: 5.275 * Math.pow(beta, -0.3),
      residence: 384 / sav, // min
      windLimit: 0.9 * IR, // ft/min
    };
  }

  const phiW = (bed, u) => (u > 0 ? bed.windK * Math.pow(u, bed.B) : 0);
  const windFromPhi = (bed, p) => (p > 0 ? Math.pow(p / bed.windK, 1 / bed.B) : 0);

  /* Length-to-width ratio of the fire ellipse from effective midflame wind (m/s),
   * Anderson (1983) as modified by Finney (1998) so that LW = 1 with no wind; capped at 8. */
  const lengthToWidth = (u) =>
    Math.min(8, 0.936 * Math.exp(0.2566 * u) + 0.461 * Math.exp(-0.1548 * u) - 0.397);

  /* Head fire for one cell. Wind and upslope are vectors in map axes (x east, y south).
   * (wx, wy): midflame wind, ft/min, pointing where the wind blows TO.
   * (sx, sy): gradient of elevation (rise/run), pointing upslope.
   * Returns [head rate m/min, direction radians, ellipse eccentricity]. */
  function headFire(bed, wx, wy, sx, sy) {
    if (!(bed.R0 > 0)) return [0, 0, 0];
    const u = Math.hypot(wx, wy), s = Math.hypot(sx, sy);
    const pw = phiW(bed, u), ps = bed.slopeK * s * s;
    const vx = (u > 0 ? (pw * wx) / u : 0) + (s > 0 ? (ps * sx) / s : 0);
    const vy = (u > 0 ? (pw * wy) / u : 0) + (s > 0 ? (ps * sy) / s : 0);
    let phi = Math.hypot(vx, vy);
    let ue = windFromPhi(bed, phi);
    if (ue > bed.windLimit) { ue = bed.windLimit; phi = phiW(bed, ue); }
    const lw = lengthToWidth((ue * FT) / 60);
    return [bed.R0 * (1 + phi) * FT, Math.atan2(vy, vx), Math.sqrt(Math.max(0, lw * lw - 1)) / lw];
  }

  /* Rate at angle theta from the head, for an ellipse with the ignition at its rear focus. */
  const rateAt = (head, ecc, theta) => (head * (1 - ecc)) / (1 - ecc * Math.cos(theta));

  /* Byram fireline intensity (kW/m) and flame length (m) for a spread rate in m/min. */
  function intensity(bed, rate) {
    const btu = (bed.IR * bed.residence * (rate / FT)) / 60; // Btu/ft/s
    return { kWm: btu * 3.4614, flame: 0.45 * Math.pow(btu, 0.46) * FT };
  }

  /* Midflame / 20-ft wind. Albini & Baughman (1979), as given in Andrews (2018).
   * Timber-litter models sit under an assumed canopy: 50 ft tall, 50% cover, crown ratio 0.5. */
  function windAdjustment(id) {
    const f = FUELS[id];
    if (f.group === 'timber') {
      const H = 50, fill = (0.5 * 0.5) / 3;
      return 0.555 / (Math.sqrt(fill * H) * Math.log((20 + 0.36 * H) / (0.13 * H)));
    }
    return 1.83 / Math.log((20 + 0.36 * f.depth) / (0.13 * f.depth));
  }

  Object.assign(FB, {
    FUELS, fuelBed, headFire, rateAt, intensity, windAdjustment, lengthToWidth,
    units: { FT, MPH_FTMIN, CHAINS_HR },
  });
  if (typeof module !== 'undefined') module.exports = FB;
})(typeof globalThis !== 'undefined' ? globalThis : this);
