/* Up Peak — elevator group-control simulator core. Pure JS, node-testable. */
(function (root) {
  'use strict';
  const DT = 0.1;
  const CFG = { vmax: 1.3, acc: 0.65, cap: 8, tFloor: 0.9, tStop: 7.5, door: 0.9, dwell: 1.4, perPax: 0.8 };

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const POLICIES = ['nearest', 'zone', 'etd', 'dest', 'manual'];
  const PARKING = ['stay', 'lobby', 'spread'];

  class Sim {
    constructor(scn, opts) {
      opts = opts || {};
      this.scn = scn; this.N = scn.floors; this.t = 0;
      this.rand = rng(scn.seed || 1);
      this.policy = opts.policy || 'etd';
      this.parking = opts.parking || 'stay';
      this.hold = opts.hold === undefined ? 10 : opts.hold;
      this.banks = 1;
      this.cars = [];
      for (let i = 0; i < scn.cars; i++) {
        this.cars.push({ id: i, pos: i === 0 ? 0 : Math.round(i * (this.N - 1) / scn.cars), vel: 0, dir: 0, ph: 'idle', timer: 0, riders: [], oos: false, target: null, park: null, served: 0, door: 0, lastFloor: 0, off: false, dist: 0, bank: 0 });
      }
      this.waiting = []; this.done = []; this.nextId = 1;
      this.assign = {}; // key f*2+(dir>0?1:0) -> car id
      this.events = (scn.events || []).map(e => Object.assign({ fired: false, ended: false }, e));
      this.log = [];
      this.finished = false;
      this.accum = 0;
    }
    setPolicy(pol) {
      if (pol === this.policy) return;
      this.policy = pol; this.assign = {};
      for (const p of this.waiting) p.car = -1;
      if (pol === 'dest') for (const p of this.waiting) this.assignDest(p);
      else if (pol !== 'manual') {
        const seen = {};
        for (const p of this.waiting) { const k = this.key(p.o, p.dir, p.bank); if (!seen[k]) { seen[k] = 1; this.assignCall(p.o, p.dir, p.bank); } }
      }
    }
    key(f, d, b) { return (f * 2 + (d > 0 ? 1 : 0)) * 8 + (b || 0); }
    kF(k) { return k >> 4; } kD(k) { return ((k >> 3) & 1) ? 1 : -1; } kB(k) { return k & 7; }
    bankOf(f) { if (this.banks <= 1 || f <= 0) return 0; return Math.min(this.banks - 1, Math.floor((f - 1) / ((this.N - 1) / this.banks))); }
    can(c, p) { return this.banks <= 1 || p.bank === c.bank; }
    setBanks(n) {
      n = Math.max(1, Math.min(n, this.cars.length, 3)); if (n === this.banks) return;
      this.banks = n; this.assign = {};
      this.cars.forEach(c => { c.bank = n > 1 ? c.id % n : 0; });
      for (const p of this.waiting) { p.bank = n > 1 ? this.bankOf(p.o > 0 ? p.o : p.d) : 0; p.car = -1; }
      if (this.policy === 'dest') for (const p of this.waiting) this.assignDest(p);
      else if (this.policy !== 'manual') { const seen = {}; for (const p of this.waiting) { const k = this.key(p.o, p.dir, p.bank); if (!seen[k]) { seen[k] = 1; this.assignCall(p.o, p.dir, p.bank); } } }
    }
    rates() { const r = this.scn.profile(this.t / 60), k = this.scn.scale || 1; return { up: r.up * k, down: r.down * k, inter: r.inter * k }; }

    // ---------- demand ----------
    spawn() {
      const r = this.rates(); // pax/min {up, down, inter}
      const N = this.N;
      const mk = (o, d) => {
        let fin = null;
        if (this.banks > 1 && o > 0 && d > 0 && this.bankOf(o) !== this.bankOf(d)) { fin = d; d = 0; }
        const p = { id: this.nextId++, o, d, dir: d > o ? 1 : -1, t0: this.t, tBoard: null, tDone: null, car: -1, bank: this.banks > 1 ? this.bankOf(o > 0 ? o : d) : 0, fin };
        this.waiting.push(p);
        this.newPax(p);
      };
      const w = this.scn.floorWeight || (() => 1);
      const pick = () => { // weighted non-lobby floor
        let tot = 0; for (let f = 1; f < N; f++) tot += w(f);
        let x = this.rand() * tot;
        for (let f = 1; f < N; f++) { x -= w(f); if (x <= 0) return f; }
        return N - 1;
      };
      const rolls = [[r.up || 0, () => mk(0, pick())], [r.down || 0, () => mk(pick(), 0)], [r.inter || 0, () => {
        const a = pick(); let b = pick(); let g = 0; while (b === a && g++ < 20) b = pick(); if (b !== a) mk(a, b);
      }]];
      for (const [rate, fn] of rolls) if (this.rand() < rate / 60 * DT) fn();
    }
    newPax(p) {
      if (this.policy === 'dest') this.assignDest(p);
      else if (this.policy !== 'manual') {
        const k = this.key(p.o, p.dir, p.bank);
        if (this.assign[k] === undefined) this.assignCall(p.o, p.dir, p.bank);
      }
    }

    // ---------- route estimation ----------
    // items: pickups {f,dir,pax:[{dest,id}]}, drops {f,id}
    stopsOf(c, extra) {
      const picks = {}, drops = [];
      for (const p of c.riders) drops.push({ f: p.d, id: p.id });
      if (this.policy === 'dest') {
        for (const p of this.waiting) if (p.car === c.id) {
          const k = this.key(p.o, p.dir, p.bank);
          (picks[k] = picks[k] || { f: p.o, dir: p.dir, pax: [] }).pax.push({ dest: p.d, id: p.id });
        }
      } else {
        for (const k in this.assign) if (this.assign[k] === c.id) {
          const f = this.kF(k), dir = this.kD(k), bk = this.kB(k);
          const n = this.waiting.filter(p => p.o === f && p.dir === dir && p.bank === bk).length;
          const pax = []; for (let i = 0; i < Math.max(1, n); i++) pax.push({ dest: null, id: 'c' + k + '_' + i });
          picks[k] = { f, dir, pax };
        }
      }
      if (extra) {
        const k = this.key(extra.o, extra.dir, extra.bank);
        const e = picks[k] = picks[k] || { f: extra.o, dir: extra.dir, pax: [] };
        e.pax = e.pax.concat([{ dest: extra.dest, id: extra.id }]);
      }
      return { picks: Object.values(picks), drops };
    }
    // simulate collective sweep from car state; returns map id->{tPick,tDrop}
    estimate(c, extra) {
      const st = this.stopsOf(c, extra);
      let picks = st.picks.map(x => ({ f: x.f, dir: x.dir, pax: x.pax.slice() }));
      let drops = st.drops.slice();
      const res = {};
      let pos = c.pos, dir = c.dir, t = 0;
      // time to reach the first stoppable floor if moving
      if (c.vel !== 0) {
        const bd = c.vel * c.vel / (2 * CFG.acc);
        pos = c.vel > 0 ? Math.ceil(c.pos + bd - 1e-6) : Math.floor(c.pos - bd + 1e-6);
        t += Math.abs(pos - c.pos) * CFG.tFloor * 0.8;
        dir = c.vel > 0 ? 1 : -1;
      } else if (c.ph !== 'idle') { t += 3; }
      if (dir === 0) dir = null;
      let guard = 0;
      const total = () => picks.length + drops.length;
      while (total() && guard++ < 80) {
        const cands = [];
        const eff = dir;
        const flag = (f, d) => drops.some(x => x.f === f) || picks.some(p => p.f === f && p.dir === d);
        const all = picks.map(p => p.f).concat(drops.map(x => x.f));
        const nearestIn = (d) => {
          let best = null;
          for (const f of all) {
            if (d > 0 ? f < pos - 1e-9 : f > pos + 1e-9) continue;
            if (d > 0 ? f === pos && false : false) continue;
            if (flag(f, d) || !all.some(g => d > 0 ? g > f : g < f)) {
              if (best === null || Math.abs(f - pos) < Math.abs(best - pos)) best = f;
            }
          }
          return best;
        };
        let d = eff;
        let f = null;
        if (d === null) { // choose nearest stop
          let best = null; for (const g of all) if (best === null || Math.abs(g - pos) < Math.abs(best - pos)) best = g;
          f = best; d = f >= pos ? 1 : -1;
        } else {
          f = nearestIn(d);
          if (f === null) { d = -d; f = nearestIn(d); }
          if (f === null) { let best = null; for (const g of all) if (best === null || Math.abs(g - pos) < Math.abs(best - pos)) best = g; f = best; d = f >= pos ? 1 : -1; }
        }
        t += Math.abs(f - pos) * CFG.tFloor + CFG.tStop; pos = f; dir = d;
        let load = 0;
        // drops
        const dn = drops.filter(x => x.f === f);
        for (const x of dn) { (res[x.id] = res[x.id] || {}).tDrop = t; load++; }
        drops = drops.filter(x => x.f !== f);
        // pickups matching dir (or any if nothing beyond)
        const beyond = [...picks.map(p => p.f), ...drops.map(x => x.f)].some(g => d > 0 ? g > f : g < f);
        const rest = [];
        for (const p of picks) {
          if (p.f === f && (p.dir === d || !beyond)) {
            for (const px of p.pax) { (res[px.id] = res[px.id] || {}).tPick = t; load++; if (px.dest !== null) drops.push({ f: px.dest, id: px.id }); }
          } else rest.push(p);
        }
        picks = rest;
        t += load * CFG.perPax * 0.5;
      }
      return res;
    }
    costOf(c, extra) {
      const base = this.estimate(c, null), withx = this.estimate(c, extra);
      let delay = 0;
      for (const id in base) {
        const a = base[id], b = withx[id] || {};
        if (a.tDrop !== undefined && b.tDrop !== undefined) delay += (b.tDrop - a.tDrop);
        else if (a.tPick !== undefined && b.tPick !== undefined) delay += (b.tPick - a.tPick);
      }
      const me = withx[extra.id] || {};
      let own = (me.tDrop !== undefined) ? me.tDrop : (me.tPick !== undefined ? me.tPick + 25 : 600);
      const load = c.riders.length;
      return own + delay * (this.dw === undefined ? 1 : this.dw) + load * 0.6;
    }

    // ---------- assignment ----------
    liveCars() { return this.cars.filter(c => !c.oos && !c.off); }
    assignCall(f, dir, bank) {
      const k = this.key(f, dir, bank);
      const cars = this.liveCars().filter(c => this.banks <= 1 || c.bank === bank); if (!cars.length) return;
      let best = null, bs = -Infinity;
      if (this.policy === 'nearest') {
        const N = this.N;
        for (const c of cars) {
          const d = Math.abs(c.pos - f);
          let fs;
          const moving = c.dir !== 0 || c.vel !== 0;
          const towards = (c.dir > 0 && f >= c.pos) || (c.dir < 0 && f <= c.pos);
          if (!moving && c.riders.length === 0) fs = N + 2 - d;
          else if (towards && c.dir === dir) fs = N + 2 - d;
          else if (towards) fs = N + 1 - d;
          else fs = 1;
          fs -= c.riders.length * 0.01;
          if (fs > bs) { bs = fs; best = c; }
        }
      } else if (this.policy === 'zone') {
        const live = cars.length, band = (this.N - 1) / live;
        if (f === 0) { // lobby: least-loaded car near lobby
          for (const c of cars) { const s = -c.pos * 0.2 - c.riders.length * 2 - (c.dir < 0 ? -5 : 0) - this.pendingCount(c) * 3 ; if (s > bs) { bs = s; best = c; } }
        } else {
          const z = Math.min(live - 1, Math.floor((f - 1) / band));
          best = cars[z];
        }
      } else { // etd
        const extra = { o: f, dir, dest: null, id: 'new', bank };
        for (const c of cars) { const s = -this.costOf(c, extra) - (c.riders.length >= CFG.cap ? 100 : 0); if (s > bs) { bs = s; best = c; } }
      }
      if (best) this.assign[k] = best.id;
    }
    pendingCount(c) { let n = 0; for (const k in this.assign) if (this.assign[k] === c.id) n++; return n; }
    reassign() {
      if (this.policy === 'dest') {
        for (const p of this.waiting) {
          if (p.car < 0) continue;
          const cur = this.cars[p.car];
          if (cur.oos || (cur.pos === p.o && cur.ph !== 'idle') ) continue;
          const old = p.car; p.car = -1;
          const sc = this.liveCars().filter(c => this.banks <= 1 || c.bank === p.bank).map(c => ({ c, s: -this.costOf(c, { o: p.o, dir: p.dir, dest: p.d, id: p.id, bank: p.bank }) }));
          p.car = old;
          const me = sc.find(x => x.c.id === old), best = sc.reduce((a, b) => b.s > a.s ? b : a);
          if (best.c.id !== old && (!me || best.s > me.s + 8)) p.car = best.c.id;
        }
      } else if (this.policy === 'etd') {
        const done = {};
        for (const p of this.waiting) {
          const k = this.key(p.o, p.dir, p.bank); if (done[k]) continue; done[k] = 1;
          const cid = this.assign[k]; if (cid === undefined) continue;
          const cur = this.cars[cid];
          if (cur.oos || (cur.pos === p.o && cur.ph !== 'idle')) continue;
          const extra = { o: p.o, dir: p.dir, dest: null, id: 'new', bank: p.bank };
          delete this.assign[k];
          const sc = this.liveCars().filter(c => this.banks <= 1 || c.bank === p.bank).map(c => ({ c, s: -this.costOf(c, extra) }));
          this.assign[k] = cid;
          const me = sc.find(x => x.c.id === cid), best = sc.reduce((a, b) => b.s > a.s ? b : a);
          if (best.c.id !== cid && (!me || best.s > me.s + 8)) this.assign[k] = best.c.id;
        }
      }
    }
    assignDest(p) {
      const cars = this.liveCars().filter(c => this.banks <= 1 || c.bank === p.bank); if (!cars.length) return;
      let best = null, bs = -Infinity;
      for (const c of cars) {
        const extra = { o: p.o, dir: p.dir, dest: p.d, id: p.id, bank: p.bank };
        const grouped = this.waiting.filter(q => q.car === c.id && q.o === p.o && q.dir === p.dir).length;
        let s = -this.costOf(c, extra);
        if (grouped >= CFG.cap) s -= 200;
        const loading = c.pos === p.o && (c.ph === 'open' || c.ph === 'idle') && c.riders.length + grouped < CFG.cap && (c.dir === 0 || c.dir === p.dir);
        if (loading) s += 40;
        if (c.riders.some(q => q.d === p.d) || this.waiting.some(q => q.car === c.id && q.d === p.d)) s += 8;
        s -= (c.riders.length + this.waiting.filter(q => q.car === c.id).length) * 0.5;
        if (s > bs) { bs = s; best = c; }
      }
      p.car = best.id;
    }
    manualAssign(f, dir, carId, bank) {
      const c = this.cars[carId]; if (!c || c.oos) return false;
      if (bank === undefined) { const p0 = this.waiting.find(p => p.o === f && p.dir === dir && (this.banks <= 1 || p.bank === c.bank)); if (!p0) return false; bank = p0.bank; }
      if (!this.waiting.some(p => p.o === f && p.dir === dir && p.bank === bank)) return false;
      this.assign[this.key(f, dir, bank)] = carId; return true;
    }

    // ---------- car logic ----------
    stopFlags(c) {
      const fl = {}; // floor -> {u,d,x}
      const g = f => fl[f] || (fl[f] = { u: false, d: false, x: false });
      for (const p of c.riders) g(p.d).x = true;
      if (this.policy === 'dest') {
        for (const p of this.waiting) if (p.car === c.id) { const e = g(p.o); if (p.dir > 0) e.u = true; else e.d = true; }
      } else {
        for (const k in this.assign) if (this.assign[k] === c.id) {
          const e = g(this.kF(k)); if (this.kD(k) > 0) e.u = true; else e.d = true;
        }
      }
      return fl;
    }
    qualifies(fl, s, dir) {
      const e = fl[s];
      if (e.x || (dir > 0 ? e.u : e.d)) return true;
      for (const f in fl) if (dir > 0 ? +f > s : +f < s) return false;
      return true;
    }
    decideDir(c, f, fl) {
      let above = false, below = false;
      for (const k in fl) { const kk = +k; if (kk > f) above = true; else if (kk < f) below = true; }
      const e = fl[f];
      if (e) { if (e.u && !above && !below) return 1; if (e.d && !above && !below) return -1; if (e.u && c.dir >= 0) above = true; if (e.d && c.dir <= 0) below = true; if (e.u && e.d) { above = above || true; } }
      const pref = c.dir;
      if (pref >= 0 && above) return 1;
      if (pref <= 0 && below) return -1;
      if (above) return 1;
      if (below) return -1;
      return 0;
    }
    startOOS(c) {
      c.oos = true; c.park = null;
      for (const k of Object.keys(this.assign)) if (this.assign[k] === c.id) delete this.assign[k];
      for (const p of this.waiting) if (p.car === c.id) { p.car = -1; this.assignDest(p); }
      this.log.push({ t: this.t, msg: 'Car ' + 'ABCDEFGH'[c.id] + ' out of service' });
    }
    endOOS(c) { c.oos = false; this.log.push({ t: this.t, msg: 'Car ' + 'ABCDEFGH'[c.id] + ' back in service' }); }

    arrive(c, f) {
      c.pos = f; c.vel = 0; c.target = null; c.lastFloor = f;
      let nOut = 0, nIn = 0;
      // discharge
      const stay = [];
      for (const p of c.riders) { if (p.d === f) { p.tDone = this.t; this.done.push(p); nOut++; if (p.fin) { const q = { id: this.nextId++, o: 0, d: p.fin, dir: 1, t0: this.t, tBoard: null, tDone: null, car: -1, bank: this.banks > 1 ? this.bankOf(p.fin) : 0, fin: null }; this.waiting.push(q); this.newPax(q); } } else stay.push(p); }
      c.riders = stay; c.served += nOut;
      if (c.oos) { // eject everybody to this floor
        for (const p of c.riders) { p.o = f; p.dir = p.d > f ? 1 : -1; p.car = -1; this.waiting.push(p); this.newPax(p); }
        c.riders = []; c.dir = 0; c.ph = 'open'; c.timer = CFG.dwell + 1.5; c.door = 0; return;
      }
      const fl = this.stopFlags(c);
      // include waiting pax at this floor for direction decision
      const here = this.waiting.filter(p => p.o === f && this.can(c, p) && (this.policy === 'dest' ? p.car === c.id : true));
      if (this.policy !== 'dest') {
        const e = fl[f] = fl[f] || { u: false, d: false, x: false };
        for (const p of here) if (p.dir > 0) e.u = true; else e.d = true;
        // only the car's matching-direction call should be considered if assigned
      } else {
        const e = fl[f] = fl[f] || { u: false, d: false, x: false };
        for (const p of here) { if (p.dir > 0) e.u = true; else e.d = true; }
      }
      let nd = this.decideDir(c, f, fl);
      if (nd === 0 && here.length) nd = here[0].dir;
      c.dir = nd;
      this.board(c, f, here, nd);
      nIn = c.boarded || 0;
      // re-decide direction with riders
      const fl2 = this.stopFlags(c);
      const nd2 = this.decideDir(c, f, fl2);
      if (nd2 !== 0) c.dir = nd2; else if (!c.riders.length) c.dir = nd === 0 ? 0 : nd;
      if (c.riders.length === 0 && nd2 === 0) c.dir = 0;
      c.ph = 'open'; c.timer = CFG.dwell + CFG.perPax * (nOut + nIn) * 0.8; c.door = 0; c.holdLeft = f === 0 ? this.hold : 0;
    }
    board(c, f, here, dir) {
      c.boarded = 0;
      const cand = here.filter(p => dir === 0 || p.dir === dir).sort((a, b) => a.t0 - b.t0);
      for (const p of cand) {
        if (c.riders.length >= CFG.cap) break;
        this.waiting.splice(this.waiting.indexOf(p), 1);
        p.tBoard = this.t; p.car = c.id; c.riders.push(p); c.boarded++;
      }
      // clean up assignments with no waiters
      this.cleanAssign();
      // leftovers: free the assignment so they are reassigned
      for (const dd of [1, -1]) {
        const k = this.key(f, dd, c.bank);
        if (this.assign[k] === c.id && this.waiting.some(p => p.o === f && p.dir === dd && p.bank === c.bank)) {
          delete this.assign[k];
          if (this.policy !== 'manual' && this.policy !== 'dest') this.assignCall(f, dd, c.bank);
        }
      }
      if (this.policy === 'dest') for (const p of this.waiting) if (p.o === f && p.car === c.id && c.riders.length >= CFG.cap) { /* wait for the next trip */ }
    }
    cleanAssign() {
      for (const k of Object.keys(this.assign)) {
        const f = this.kF(k), dir = this.kD(k), bk = this.kB(k);
        if (!this.waiting.some(p => p.o === f && p.dir === dir && p.bank === bk)) delete this.assign[k];
      }
    }

    setOff(id, off) {
      const c = this.cars[id]; if (!c || c.oos) return;
      if (off && this.liveCars().length <= 1) return;
      c.off = off;
      if (off) {
        for (const k of Object.keys(this.assign)) if (this.assign[k] === c.id) delete this.assign[k];
        for (const p of this.waiting) if (p.car === c.id) { p.car = -1; if (this.policy === 'dest') this.assignDest(p); }
      }
    }
    stepCar(c) {
      const before = c.pos;
      this.stepCar0(c);
      c.dist += Math.abs(c.pos - before);
    }
    stepCar0(c) {
      const dt = DT;
      if (c.ph === 'open') {
        c.door = Math.min(1, c.door + dt / CFG.door);
        if (c.door >= 1) { c.timer -= dt; }
        // late arrivals at this floor can board while open
        if (c.door >= 1 && !c.oos) {
          const f = c.pos;
          const here = this.waiting.filter(p => p.o === f && this.can(c, p) && (this.policy === 'dest' ? p.car === c.id : (c.dir === 0 || p.dir === c.dir)) && (c.dir === 0 || p.dir === c.dir));
          if (here.length && c.riders.length < CFG.cap) {
            if (c.dir === 0) c.dir = here[0].dir;
            this.board(c, f, here, c.dir); c.timer = Math.max(c.timer, 0.8 + CFG.perPax * c.boarded);
          }
        }
        if (c.door >= 1 && c.holdLeft > 0 && !c.oos) {
          c.holdLeft -= dt;
          if (c.riders.length > 0 && c.riders.length < CFG.cap) c.timer = Math.max(c.timer, 0.3);
        }
        if (c.timer <= 0) c.ph = 'close';
        return;
      }
      if (c.ph === 'close') {
        c.door = Math.max(0, c.door - dt / CFG.door);
        if (!c.oos) {
          const f = c.pos;
          const here = this.waiting.filter(p => p.o === f && this.can(c, p) && (this.policy === 'dest' ? p.car === c.id : true) && (c.dir === 0 || p.dir === c.dir) && c.riders.length < CFG.cap);
          if (here.length && c.door > 0.3) { c.ph = 'open'; c.timer = 0.6; return; }
        }
        if (c.door <= 0) { c.ph = 'idle'; }
        return;
      }
      if (c.ph === 'idle') {
        c.vel = 0;
        if (c.oos) return;
        const fl = this.stopFlags(c);
        const f = Math.round(c.pos);
        if (fl[f] && (fl[f].u || fl[f].d)) {
          // a call here for me
          const here = this.waiting.filter(p => p.o === f && this.can(c, p) && (this.policy === 'dest' ? p.car === c.id : true));
          if (fl[f].x) { this.arrive(c, f); return; }
          if (here.length && c.riders.length < CFG.cap) {
            const fl3 = JSON.parse(JSON.stringify(fl));
            for (const p of here) { if (p.dir > 0) fl3[f].u = true; else fl3[f].d = true; }
            const nd = this.decideDir(c, f, fl3);
            if (nd === 0 || here.some(p => p.dir === nd)) { this.arrive(c, f); return; }
          }
        }
        const keys = Object.keys(fl);
        if (keys.length) {
          const d = this.decideDir(c, f, fl);
          if (d === 0) { c.dir = 0; return; }
          c.dir = d; c.ph = 'move'; c.park = null; return;
        }
        // nothing to do
        c.dir = 0;
        if (this.parkTarget(c) !== null && Math.abs(this.parkTarget(c) - c.pos) > 0.5) { c.ph = 'move'; c.dir = this.parkTarget(c) > c.pos ? 1 : -1; c.parking = true; }
        return;
      }
      // moving
      const fl = this.stopFlags(c);
      const dirv = c.dir || (c.vel > 0 ? 1 : -1);
      const bd = c.vel * c.vel / (2 * CFG.acc);
      let tgt = null;
      const minStop = c.vel > 0 ? c.pos + bd - 1e-6 : c.pos - bd + 1e-6;
      if (c.oos) {
        tgt = dirv > 0 ? Math.ceil(minStop - 1e-9) : Math.floor(minStop + 1e-9);
        if (c.vel === 0) tgt = Math.round(c.pos);
      } else if (Object.keys(fl).length) {
        c.parking = false;
        const fs = Object.keys(fl).map(Number).sort((a, b) => dirv > 0 ? a - b : b - a);
        for (const s of fs) {
          if (dirv > 0 ? s < minStop : s > minStop) continue;
          if (dirv > 0 ? s <= c.pos + 1e-6 && c.vel === 0 : s >= c.pos - 1e-6 && c.vel === 0) { if (Math.abs(s - c.pos) > 1e-6) continue; }
          if (this.qualifies(fl, s, dirv)) { tgt = s; break; }
        }
        if (c.target !== null && c.vel !== 0 && fl[c.target] && (dirv > 0 ? c.target >= c.pos : c.target <= c.pos) && (tgt === null || Math.abs(c.target - c.pos) < Math.abs(tgt - c.pos))) tgt = c.target;
        if (tgt === null) { // nothing ahead: reverse if idle, else stop at the next floor
          if (c.vel === 0) {
            const d = this.decideDir(c, Math.round(c.pos), fl); c.dir = d || 0; if (!d) c.ph = 'idle'; return;
          }
          tgt = dirv > 0 ? Math.ceil(minStop - 1e-9) : Math.floor(minStop + 1e-9);
        }
      } else {
        const pt = this.parkTarget(c);
        if (pt === null || !c.parking) { // stop at the nearest floor
          tgt = c.vel === 0 ? Math.round(c.pos) : (dirv > 0 ? Math.ceil(minStop - 1e-9) : Math.floor(minStop + 1e-9));
        } else {
          tgt = pt;
          if (dirv > 0 ? tgt < minStop : tgt > minStop) tgt = dirv > 0 ? Math.ceil(minStop - 1e-9) : Math.floor(minStop + 1e-9);
          if (c.vel === 0 && Math.abs(tgt - c.pos) < 0.5) { c.ph = 'idle'; c.parking = false; return; }
        }
      }
      tgt = Math.max(0, Math.min(this.N - 1, tgt));
      c.target = tgt;
      const rem = tgt - c.pos, sgn = rem >= 0 ? 1 : -1, ar = Math.abs(rem);
      if (c.vel === 0 && ar < 1e-6) { // already there
        if (c.oos || (fl[tgt] && (fl[tgt].u || fl[tgt].d || fl[tgt].x))) { this.arrive(c, tgt); } else { c.ph = 'idle'; }
        return;
      }
      const vdes = Math.min(CFG.vmax, Math.sqrt(2 * CFG.acc * ar) + 0.04);
      let v = Math.abs(c.vel);
      if (c.vel !== 0 && Math.sign(c.vel) !== sgn) { v = Math.max(0, v - CFG.acc * dt); c.vel = Math.sign(c.vel) * v; c.pos += c.vel * dt; return; }
      v = v < vdes ? Math.min(vdes, v + CFG.acc * dt) : Math.max(vdes, v - CFG.acc * dt * 1.5);
      v = Math.max(v, 0.05);
      const step = v * dt;
      if (ar <= step + 1e-6) {
        c.pos = tgt; c.vel = 0;
        if (c.oos || (fl[tgt] && (fl[tgt].u || fl[tgt].d || fl[tgt].x))) this.arrive(c, tgt);
        else c.ph = 'idle';
        return;
      }
      c.vel = sgn * v; c.pos += c.vel * dt; c.dir = c.dir || sgn;
    }
    parkTarget(c) {
      if (c.off) return 0;
      if (this.parking === 'stay') return null;
      if (this.parking === 'lobby') return 0;
      // spread: idle cars share the building evenly
      const idle = this.liveCars().filter(x => x.ph === 'idle' || x.parking).filter(x => x.riders.length === 0 && Object.keys(this.stopFlags(x)).length === 0).sort((a, b) => a.pos - b.pos);
      const k = idle.indexOf(c); if (k < 0) return null;
      return Math.round((k + 0.5) / idle.length * (this.N - 1) * 0.9 + (this.N - 1) * 0.05);
    }

    tickOne() {
      this.spawn();
      for (const e of this.events) {
        if (!e.fired && this.t >= e.t * 60) { e.fired = true; this.startOOS(this.cars[e.car]); }
        if (e.fired && !e.ended && this.t >= (e.t + e.dur) * 60) { e.ended = true; this.endOOS(this.cars[e.car]); }
      }
      // unassigned calls (after out-of-service etc.)
      if (this.policy !== 'manual' && this.policy !== 'dest') {
        const seen = {};
        for (const p of this.waiting) { const k = this.key(p.o, p.dir, p.bank); if (!seen[k] && this.assign[k] === undefined) { seen[k] = 1; this.assignCall(p.o, p.dir, p.bank); } }
      }
      if (Math.abs(this.t / 3 - Math.round(this.t / 3)) < DT / 6) this.reassign();
      for (const c of this.cars) this.stepCar(c);
      this.t += DT;
      if (this.t >= this.scn.duration * 60) this.finished = true;
    }
    advance(sec) { // advance sim by sec seconds
      this.accum += sec;
      while (this.accum >= DT - 1e-9 && !this.finished) { this.accum -= DT; this.tickOne(); }
    }
    runAll() { while (!this.finished) this.tickOne(); return this.stats(); }

    // ---------- stats ----------
    stats() {
      const d = this.done, n = d.length;
      let w = 0, r = 0, long = 0, mx = 0;
      for (const p of d) { const wt = p.tBoard - p.t0; w += wt; r += p.tDone - p.tBoard; if (wt > 60) long++; if (wt > mx) mx = wt; }
      let wl = 0, lw = 0;
      for (const p of this.waiting) { const wt = this.t - p.t0; wl += wt; if (wt > 60) lw++; if (wt > mx) mx = wt; }
      let rl = 0; for (const c of this.cars) for (const p of c.riders) { const wt = p.tBoard - p.t0; wl += wt; if (wt > 60) lw++; if (wt > mx) mx = wt; rl++; }
      const left = this.waiting.length + rl;
      const total = n + left;
      let dist = 0; for (const c of this.cars) dist += c.dist;
      return {
        dist, perPax: total ? dist / total : 0,
        served: n, left, total,
        avgWait: total ? (w + wl) / total : 0,
        avgRide: n ? r / n : 0,
        pctLong: total ? (long + lw) / total * 100 : 0,
        maxWait: mx,
        get cost() { return this.avgWait + 1.5 * this.perPax; }
      };
    }
  }

  const api = { Sim, CFG, DT, POLICIES, PARKING, rng };
  if (typeof module !== 'undefined') module.exports = api; else root.UpSim = api;
})(typeof window !== 'undefined' ? window : this);
