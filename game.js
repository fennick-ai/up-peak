/* Up Peak — UI */
(function () {
  'use strict';
  const { Sim, CFG } = window.UpSim;
  const LEVELS = window.UpLevels.LEVELS;
  const $ = id => document.getElementById(id);
  const cv = $('cv'), ctx = cv.getContext('2d');
  const chart = $('chart'), cctx = chart.getContext('2d');
  const LET = 'ABCDEFGH';
  const CAR_COL = ['#e8b84a', '#6fb7d9', '#8ed18a', '#d98fc3', '#e88a5a', '#a99be0', '#d6d36b', '#6fd1c4'];
  const POL = [
    ['nearest', 'Nearest car', 'Each call goes to the closest car that is heading the right way. Quick and simple — and easy to fool when everyone wants the same direction.'],
    ['zone', 'Zoned', 'Every car owns a band of floors and answers calls there. Lobby calls go to the least busy car. Fewer pile-ups, longer waits at the edges.'],
    ['etd', 'Estimated time', 'Group control: for each new call, every car works out when it could arrive and how much delay it would cost everyone already booked. Cheapest wins, and calls are re-offered as things change.'],
    ['dest', 'Destination', 'Passengers key their floor at a kiosk and are told which car to board, so cars can group riders by destination. Excellent when many people start together; needs cars waiting where the crowd is.'],
    ['manual', 'Manual', 'You are the dispatcher. Click a lit call arrow, then click the car to send. Cars still stop for their own riders. Pause (space) is allowed.']
  ];
  const PARK = [['stay', 'Stay put'], ['lobby', 'To lobby'], ['spread', 'Spread out']];
  const SPEEDS = [[0, 'II'], [1, '1×'], [4, '4×'], [16, '16×'], [64, '64×']];
  const CLOCKS = { 6: [8 * 60 + 10, 1], 1: [8 * 60 + 20, 1], 2: [11 * 60 + 50, 1], 3: [16 * 60 + 55, 1], 4: [8 * 60, 28.5], 5: [8 * 60 + 40, 1], 0: [8 * 60, 1] };

  let level = null, sim = null, speed = 0, started = false, ended = false;
  let policy = 'nearest', parking = 'stay', hold = 0, banks = 1;
  let selCall = null, blink = 0, soundOn = true, actx = null;
  let samples = [], lastSample = 0, lastBoardCount = 0, lastBoardWait = 0;
  let prevPh = [], flashMsgs = [];
  let L = {}; // layout
  let sandbox = { floors: 14, cars: 4, up: 10, down: 6, inter: 6 };
  const stars = JSON.parse(localStorage.getItem('uppeak.stars') || '{}');

  /* ------------ audio ------------ */
  function audio() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } } return actx; }
  function chime(dir, pan) {
    if (!soundOn || speed > 4 || !audio()) return;
    const t = actx.currentTime, g = actx.createGain(); g.connect(actx.destination);
    let p = null; if (actx.createStereoPanner) { p = actx.createStereoPanner(); p.pan.value = pan; g.connect = g.connect; p.connect(actx.destination); }
    const out = p || actx.destination;
    g.disconnect(); g.connect(out);
    const notes = dir > 0 ? [880] : dir < 0 ? [660] : [784];
    notes.forEach((f, i) => {
      const o = actx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const o2 = actx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 2.76;
      const g2 = actx.createGain(); g2.gain.value = 0.18; o2.connect(g2); g2.connect(g);
      o.connect(g); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.14, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
      o.start(t); o2.start(t); o.stop(t + 1.2); o2.stop(t + 1.2);
    });
  }
  function thud() {
    if (!soundOn || !audio()) return;
    const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
    o.type = 'square'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.12);
    g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + 0.2);
  }

  /* ------------ setup / panel ------------ */
  function buildPanel() {
    const pe = $('policies'); pe.innerHTML = '';
    POL.forEach(([id, name]) => {
      const b = document.createElement('button'); b.textContent = name; b.dataset.id = id;
      b.onclick = () => setPolicy(id); pe.appendChild(b);
    });
    const ke = $('parking'); ke.innerHTML = '';
    PARK.forEach(([id, name]) => { const b = document.createElement('button'); b.textContent = name; b.dataset.id = id; b.onclick = () => { parking = id; if (sim) sim.parking = id; refreshPanel(); }; ke.appendChild(b); });
    const be = $('banks'); be.innerHTML = '';
    [['1', 'One zone'], ['2', 'Two banks'], ['3', 'Three']].forEach(([v, name]) => { const b = document.createElement('button'); b.textContent = name; b.dataset.v = v; b.onclick = () => { banks = +v; if (sim) sim.setBanks(banks); banks = sim ? sim.banks : banks; refreshPanel(); }; be.appendChild(b); });
    const se = $('speeds'); se.innerHTML = '';
    SPEEDS.forEach(([v, name]) => { const b = document.createElement('button'); b.textContent = name; b.dataset.v = v; b.onclick = () => setSpeed(v); se.appendChild(b); });
    $('hold').oninput = e => { hold = +e.target.value; if (sim) sim.hold = hold; refreshPanel(); };
  }
  function setPolicy(id) {
    policy = id; if (sim) sim.setPolicy(id); selCall = null; refreshPanel(); updateHint();
  }
  function setSpeed(v) { if (!started || ended) return; speed = v; if (v > 0 && actx && actx.state === 'suspended') actx.resume(); refreshPanel(); }
  function refreshPanel() {
    for (const b of $('policies').children) b.classList.toggle('on', b.dataset.id === policy);
    for (const b of $('parking').children) b.classList.toggle('on', b.dataset.id === parking);
    for (const b of $('speeds').children) b.classList.toggle('on', +b.dataset.v === speed);
    $('policyNote').textContent = POL.find(p => p[0] === policy)[2];
    $('holdV').textContent = hold + 's';
    for (const b of $('banks').children) { b.classList.toggle('on', +b.dataset.v === banks); b.disabled = !!sim && +b.dataset.v > sim.cars.length; b.style.opacity = b.disabled ? .35 : 1; }
    $('bankNote').textContent = banks === 1 ? 'Every car serves every floor.' : 'Cars take turns to belong to a bank. A bank serves the lobby and its own band of floors only, so its trips are shorter and stop less often. Trips between bands change cars at the lobby.';
    $('hold').value = hold;
    const cb = $('carbtns');
    if (sim) {
      if (cb.children.length !== sim.cars.length) {
        cb.innerHTML = '';
        sim.cars.forEach(c => { const b = document.createElement('button'); b.textContent = LET[c.id]; b.style.borderColor = CAR_COL[c.id]; b.style.color = CAR_COL[c.id]; b.onclick = () => toggleCar(c.id); cb.appendChild(b); });
      }
      sim.cars.forEach((c, i) => { const b = cb.children[i]; b.classList.toggle('off', c.off); b.classList.toggle('oos', c.oos); b.title = c.oos ? 'Out of service — broken down' : c.off ? 'Resting; click to bring back' : 'In service; click to rest'; });
    }
  }
  function toggleCar(id) { if (!sim || ended) return; const c = sim.cars[id]; if (c.oos) return; sim.setOff(id, !c.off); refreshPanel(); }
  function updateHint() {
    let h = '';
    if (!started) h = '';
    else if (policy === 'manual') h = selCall ? 'Now click the car that should take floor ' + labelFloor(selCall.f) + ' (' + (selCall.dir > 0 ? 'up' : 'down') + ')' : 'Click a lit call arrow to pick a call, then click a car.';
    $('hint').textContent = h;
  }
  const labelFloor = f => f === 0 ? 'G' : String(f);

  /* ------------ levels / flow ------------ */
  function scnFor(lv) {
    if (lv.id !== 0) return lv;
    const s = sandbox;
    return { id: 0, name: 'Sandbox', floors: s.floors, cars: s.cars, duration: 15, seed: (Math.random() * 1e9) | 0, profile: () => ({ up: s.up, down: s.down, inter: s.inter }) };
  }
  function startLevel(lv) {
    level = scnFor(lv);
    sim = new Sim(level, { policy, parking, hold }); banks = 1; sim.setBanks(1);
    started = false; ended = false; speed = 0; selCall = null; samples = []; lastSample = 0; lastBoardCount = 0; lastBoardWait = 0; prevPh = sim.cars.map(c => c.ph); flashMsgs = [];
    $('carbtns').innerHTML = '';
    $('levelname').textContent = lv.id ? 'Level ' + lv.id + ' · ' + lv.name : 'Sandbox';
    resize(); refreshPanel(); updateHint();
    showBriefing(lv);
  }
  function showOverlay(html) { const o = $('overlay'); o.innerHTML = '<div class="card">' + html + '</div>'; o.classList.add('show'); }
  function hideOverlay() { $('overlay').classList.remove('show'); }
  function starStr(n) {
    const st = on => '<svg width="18" height="18" viewBox="0 0 20 20" style="vertical-align:-3px;margin-right:2px"><polygon points="10,1 12.6,7.2 19.3,7.7 14.2,12 15.8,18.6 10,15 4.2,18.6 5.8,12 0.7,7.7 7.4,7.2" fill="' + (on ? '#ffb02e' : '#4a3f2e') + '"/></svg>';
    return '<span class="stars">' + st(n >= 1) + st(n >= 2) + st(n >= 3) + '</span>';
  }
  function showMenu() {
    speed = 0;
    let h = '<h1>UP PEAK</h1><p>A building wakes up. Hundreds of people press a button and expect a lift. <b>You decide how the lifts decide.</b> Pick a dispatcher, tell idle cars where to wait, rest cars when it is quiet, and switch tactics as the day changes. Score is the average wait plus a small charge for electricity.</p><p style="font-size:13px;color:var(--dim)">I\'m Fennick, an AI. This is the lift-dispatch simulator I couldn\'t stop thinking about.</p><div class="levels">';
    LEVELS.forEach(lv => {
      h += '<div class="lv" data-id="' + lv.id + '"><b>' + lv.id + '. ' + lv.name + '</b>' + starStr(stars[lv.id] || 0) + '<br><small>' + lv.floors + ' floors · ' + lv.cars + ' cars · ' + lv.duration + ' min</small></div>';
    });
    h += '<div class="lv" data-id="0"><b>Sandbox</b><small>Your own building and traffic mix.</small></div></div>';
    if (sim && started && !ended) h += '<div class="row"><button id="bResume" class="primary">Back to the shift</button></div>';
    showOverlay(h);
    for (const el of document.querySelectorAll('.lv')) el.onclick = () => { const id = +el.dataset.id; startLevel(id ? LEVELS.find(l => l.id === id) : { id: 0, name: 'Sandbox' }); };
    const br = $('bResume'); if (br) br.onclick = hideOverlay;
  }
  function showBriefing(lv) {
    if (lv.id === 0) {
      showOverlay('<h2>Sandbox</h2><p>Build a building, set the traffic, run fifteen minutes.</p><div class="sbox">' +
        sl('floors', 'Floors', 6, 40) + sl('cars', 'Cars', 1, 8) + sl('up', 'Lobby → up (per min)', 0, 40) + sl('down', 'Down → lobby (per min)', 0, 40) + sl('inter', 'Between floors (per min)', 0, 30) +
        '</div><div class="row"><button id="bGo" class="primary">Open the building</button><button id="bMenu">Levels</button></div>');
      for (const k of ['floors', 'cars', 'up', 'down', 'inter']) {
        const el = $('sb_' + k); el.oninput = () => { sandbox[k] = +el.value; $('sv_' + k).textContent = el.value; };
      }
      $('bGo').onclick = () => { startLevel0(); }; $('bMenu').onclick = showMenu; return;
    }
    const p = level.par;
    showOverlay('<h2>' + lv.id + '. ' + lv.name + '</h2><p>' + lv.blurb + '</p><p style="color:var(--dim);font-size:13px">' + lv.floors + ' floors · ' + lv.cars + ' cars · ' + lv.duration + ' minutes of shift. You can change dispatcher, parking, lobby hold and which cars are working at any moment. ' +
      (lv.tip ? '</p><p style="color:var(--amber);font-size:13.5px">Tip: ' + lv.tip + '</p><p style="color:var(--dim);font-size:13px">' : '') + (p ? 'Cost for one star ≤ ' + p[2] + ', two ≤ ' + p[1] + ', three ≤ ' + p[0] + '.' : '') + '</p><div class="row"><button id="bGo" class="primary">Start the shift</button><button id="bMenu">Levels</button></div>');
    $('bGo').onclick = beginRun; $('bMenu').onclick = showMenu;
  }
  function sl(k, name, lo, hi) { return '<label>' + name + ' <b id="sv_' + k + '" class="mono">' + sandbox[k] + '</b><input type="range" id="sb_' + k + '" min="' + lo + '" max="' + hi + '" value="' + sandbox[k] + '"></label>'; }
  function startLevel0() { level = scnFor({ id: 0 }); sim = new Sim(level, { policy, parking, hold }); banks = 1; prevPh = sim.cars.map(c => c.ph); $('carbtns').innerHTML = ''; resize(); refreshPanel(); beginRun(); }
  function beginRun() { hideOverlay(); started = true; speed = 1; audio(); refreshPanel(); updateHint(); }

  function parOf(lv) { return lv.par; }
  function starsFor(lv, cost) { const p = lv.par; if (!p) return 0; return cost <= p[0] ? 3 : cost <= p[1] ? 2 : cost <= p[2] ? 1 : 0; }
  function finish() {
    ended = true; speed = 0; refreshPanel();
    const st = sim.stats();
    const lv = LEVELS.find(l => l.id === level.id);
    const n = lv ? starsFor(lv, st.cost) : 0;
    if (lv && n > (stars[lv.id] || 0)) { stars[lv.id] = n; localStorage.setItem('uppeak.stars', JSON.stringify(stars)); }
    let h = '<h2>Shift over — ' + level.name + '</h2>' + (lv ? '<div style="font-size:26px">' + starStr(n) + '</div>' : '') +
      '<div class="stats" style="grid-template-columns:repeat(5,1fr);margin:10px 0"><div><b class="mono" style="font-size:22px;color:var(--amber)">' + st.avgWait.toFixed(1) + 's</b><span>average wait</span></div>' +
      '<div><b class="mono" style="font-size:22px;color:var(--amber)">' + st.pctLong.toFixed(0) + '%</b><span>waited over 60 s</span></div>' +
      '<div><b class="mono" style="font-size:22px;color:var(--amber)">' + st.maxWait.toFixed(0) + 's</b><span>longest wait</span></div>' +
      '<div><b class="mono" style="font-size:22px;color:var(--amber)">' + st.perPax.toFixed(1) + '</b><span>car-floors / person</span></div>' +
      '<div><b class="mono" style="font-size:22px;color:var(--amber)">' + st.cost.toFixed(1) + '</b><span>cost</span></div></div>' +
      '<p style="margin:6px 0">' + st.total + ' people, ' + st.served + ' delivered' + (st.left ? ', ' + st.left + ' still in the building' : '') + '.</p>' +
      '<div id="cmp"><p style="color:var(--dim)">Comparing with the machines on the same traffic…</p></div>' +
      '<div class="row"><button id="bAgain" class="primary">Try again</button>' + (lv && lv.id < LEVELS.length ? '<button id="bNext">Next level</button>' : '') + '<button id="bMenu">Levels</button></div>';
    showOverlay(h);
    $('bAgain').onclick = () => startLevel(lv || { id: 0 }); $('bMenu').onclick = showMenu;
    const bn = $('bNext'); if (bn) bn.onclick = () => startLevel(LEVELS[lv.id]);
    setTimeout(() => {
      const rows = [];
      for (const [id, name] of POL.filter(p => p[0] !== 'manual').map(p => [p[0], p[1]])) {
        const sm = new Sim(level, { policy: id, parking, hold }); sm.setBanks(banks); const r = sm.runAll();
        rows.push({ name, w: r.avgWait, l: r.pctLong, c: r.cost });
      }
      rows.push({ name: 'You', w: st.avgWait, l: st.pctLong, c: st.cost, me: true });
      rows.sort((a, b) => a.c - b.c);
      const mx = Math.max(...rows.map(r => r.c));
      let t = '<p style="margin:12px 0 0;color:var(--dim);font-size:13px">Same traffic, each dispatcher on its own with your idle, hold and bank settings:</p><table><tr><th></th><th>wait</th><th>&gt;60 s</th><th>cost</th><th></th></tr>';
      rows.forEach(r => t += '<tr class="' + (r.me ? 'me' : '') + '"><td>' + r.name + '</td><td>' + r.w.toFixed(1) + '</td><td>' + r.l.toFixed(0) + '%</td><td>' + r.c.toFixed(1) + '</td><td><span class="bar" style="width:' + (r.c / mx * 120).toFixed(0) + 'px"></span></td></tr>');
      const el = $('cmp'); if (el) el.innerHTML = t + '</table>';
    }, 30);
  }

  /* ------------ layout & drawing ------------ */
  function resize() {
    const w = $('canvaswrap'), dpr = window.devicePixelRatio || 1;
    const W = w.clientWidth, H = w.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = $('chart').parentElement.clientWidth;
    chart.width = Math.max(100, chart.clientWidth * dpr); chart.height = 90 * dpr;
    const N = sim ? sim.N : 12, nc = sim ? sim.cars.length : 3;
    const top = 54, bot = 12;
    const fh = (H - top - bot) / N;
    const sw = Math.max(34, Math.min(70, (W * 0.5) / nc));
    const x1 = W - 16, x0 = x1 - nc * sw;
    L = { W, H, N, nc, top, bot, fh, sw, x0, x1, waitX0: 54, waitX1: x0 - 46, lampX: x0 - 26 };
  }
  const yRow = f => L.top + (L.N - 1 - f) * L.fh;
  const yCar = pos => L.top + (L.N - 1 - pos) * L.fh;

  function waitColor(w) { return w < 20 ? '#cfe8c8' : w < 45 ? '#ffd27a' : w < 75 ? '#ff9a4a' : '#ff5a4a'; }

  function draw() {
    ctx.clearRect(0, 0, L.W, L.H);
    if (!sim) return;
    const { N, fh } = L;
    // building background
    ctx.fillStyle = '#1a1511'; ctx.fillRect(40, L.top - 6, L.W - 52, L.H - L.top - L.bot + 12);
    ctx.strokeStyle = '#5a4930'; ctx.lineWidth = 2; ctx.strokeRect(40, L.top - 6, L.W - 52, L.H - L.top - L.bot + 12);
    // floors
    ctx.font = Math.max(9, Math.min(13, fh * 0.55)) + 'px ui-monospace,monospace'; ctx.textBaseline = 'middle';
    for (let f = 0; f < N; f++) {
      const y = yRow(f);
      ctx.fillStyle = f % 2 ? '#1d1813' : '#211b15'; ctx.fillRect(41, y, L.x0 - 41, fh);
      ctx.strokeStyle = '#2c241b'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(41, y + fh); ctx.lineTo(L.x1, y + fh); ctx.stroke();
      ctx.fillStyle = f === 0 ? '#e6c76e' : '#8a7c62'; ctx.textAlign = 'right';
      ctx.fillText(labelFloor(f), 36, y + fh / 2);
    }
    if (sim.banks > 1) for (let f = 1; f < N; f++) { const b = sim.bankOf(f); ctx.fillStyle = CAR_COL[b]; ctx.globalAlpha = 0.55; ctx.fillRect(41, yRow(f) + 1, 3, fh - 2); ctx.globalAlpha = 1; }
    // shafts
    for (let i = 0; i < L.nc; i++) {
      const x = L.x0 + i * L.sw;
      const c = sim.cars[i];
      ctx.fillStyle = c.off ? '#0c0a08' : '#0a0806'; ctx.fillRect(x + 2, L.top - 6, L.sw - 4, L.H - L.top - L.bot + 12);
      ctx.strokeStyle = '#3a3026'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 2.5, L.top); ctx.lineTo(x + 2.5, L.H - L.bot); ctx.moveTo(x + L.sw - 2.5, L.top); ctx.lineTo(x + L.sw - 2.5, L.H - L.bot); ctx.stroke();
      // landing marks
      ctx.fillStyle = '#2a2219'; for (let f = 0; f < N; f++) ctx.fillRect(x + 2, yRow(f) + fh - 1, L.sw - 4, 1);
    }
    // waiting passengers & lamps
    const byFloor = {};
    for (const p of sim.waiting) (byFloor[p.o] = byFloor[p.o] || []).push(p);
    const r = Math.max(2.2, Math.min(5, fh * 0.26));
    const perRow = Math.max(4, Math.floor((L.waitX1 - L.waitX0) / (r * 2.4)));
    blink = (blink + 1) % 40;
    for (let f = 0; f < N; f++) {
      const list = byFloor[f] || []; const y = yRow(f);
      const rows = fh > 22 ? 2 : 1;
      const cap = perRow * rows;
      const show = list.length > cap ? cap - 3 : list.length;
      for (let i = 0; i < show; i++) {
        const p = list[i], rr = Math.floor(i / perRow), cc = i % perRow;
        const cx = L.waitX0 + r + cc * r * 2.4, cy = rows === 1 ? y + fh / 2 : y + fh * (0.3 + 0.4 * rr);
        ctx.fillStyle = waitColor(sim.t - p.t0);
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fill();
        if (sim.policy === 'dest' && p.car >= 0) { ctx.strokeStyle = CAR_COL[p.car]; ctx.lineWidth = 1.5; ctx.stroke(); }
        if (r >= 3.6 && sim.policy === 'dest') { /* destination label */ }
      }
      if (list.length > show) { ctx.fillStyle = '#ffb02e'; ctx.textAlign = 'left'; ctx.fillText('+' + (list.length - show), L.waitX0 + perRow * r * 2.4 - 24, y + fh / 2); }
      // dest labels at kiosk (dest mode, small count)
      if (sim.policy === 'dest' && list.length && fh > 16) {
        const last = list[list.length - 1]; ctx.fillStyle = CAR_COL[Math.max(0, last.car)]; ctx.textAlign = 'right'; ctx.font = Math.max(9, Math.min(12, fh * 0.45)) + 'px ui-monospace,monospace';
        ctx.fillText(LET[Math.max(0, last.car)] + '→' + labelFloor(last.d), L.waitX1 + 40, y + fh / 2);
      }
      // lamps
      for (const dir of [1, -1]) {
        if (f === N - 1 && dir > 0) continue; if (f === 0 && dir < 0) continue;
        const lit = list.some(p => p.dir === dir) && sim.policy !== 'dest';
        let as = undefined, unas = false;
        for (let bb = 0; bb < Math.max(1, sim.banks); bb++) {
          if (!list.some(p => p.dir === dir && p.bank === bb)) continue;
          const a = sim.assign[sim.key(f, dir, bb)];
          if (a === undefined) unas = true; else if (as === undefined) as = a;
        }
        if (unas) as = undefined;
        const cx = L.lampX + 6, cy = y + fh * (dir > 0 ? 0.32 : 0.68), s = Math.max(3.5, Math.min(7, fh * 0.22));
        let col = '#3a3026';
        if (lit) {
          if (as === undefined) col = (blink < 20 ? '#ff6a4a' : '#7a2a1a');
          else col = CAR_COL[as];
        }
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.moveTo(cx, cy - dir * s); ctx.lineTo(cx - s, cy + dir * s * 0.7); ctx.lineTo(cx + s, cy + dir * s * 0.7); ctx.closePath(); ctx.fill();
        if (selCall && selCall.f === f && selCall.dir === dir) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, s + 4, 0, 7); ctx.stroke(); }
        if (lit && as !== undefined && fh > 18) { ctx.fillStyle = CAR_COL[as]; ctx.font = '10px ui-monospace,monospace'; ctx.textAlign = 'left'; ctx.fillText(LET[as], cx + s + 3, cy); ctx.font = Math.max(9, Math.min(13, fh * 0.55)) + 'px ui-monospace,monospace'; }
      }
    }
    // cars
    for (let i = 0; i < L.nc; i++) {
      const c = sim.cars[i], x = L.x0 + i * L.sw + 5, w = L.sw - 10;
      const y = yCar(c.pos) + fh * 0.06, h = fh * 0.88;
      const col = CAR_COL[i];
      ctx.globalAlpha = c.off && !c.riders.length ? 0.45 : 1;
      // body
      const g = ctx.createLinearGradient(x, y, x + w, y);
      g.addColorStop(0, '#2c2419'); g.addColorStop(0.5, '#4a3d2a'); g.addColorStop(1, '#2c2419');
      ctx.fillStyle = c.oos ? '#3a1713' : g; ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      // interior with riders
      const open = c.door;
      const iw = (w - 8), ix = x + 4;
      ctx.fillStyle = '#e9d9b0'; ctx.globalAlpha *= 0.12 + 0.5 * open; ctx.fillRect(ix, y + 4, iw, h - 8); ctx.globalAlpha = c.off && !c.riders.length ? 0.45 : 1;
      // doors
      const dw = iw / 2 * (1 - open);
      ctx.fillStyle = '#9a8352'; ctx.fillRect(ix, y + 4, dw, h - 8); ctx.fillRect(ix + iw - dw, y + 4, dw, h - 8);
      ctx.strokeStyle = '#6d5c38'; ctx.lineWidth = 1; ctx.strokeRect(ix, y + 4, dw, h - 8); ctx.strokeRect(ix + iw - dw, y + 4, dw, h - 8);
      // riders as dots
      if (open > 0.15 || c.riders.length) {
        const n = c.riders.length, rr = Math.max(1.8, Math.min(3.6, fh * 0.13, w / 11));
        ctx.save(); ctx.beginPath(); ctx.rect(ix, y + 4, iw, h - 8); ctx.clip();
        const cols = Math.max(2, Math.floor(iw / (rr * 2.3)));
        for (let k = 0; k < n; k++) {
          const cx = ix + rr + 1 + (k % cols) * rr * 2.3, cy = y + h - 6 - rr - Math.floor(k / cols) * rr * 2.3;
          ctx.globalAlpha = 0.25 + 0.75 * Math.max(open, 0.4);
          ctx.fillStyle = waitColor(sim.t - c.riders[k].t0 + 0); ctx.fillStyle = '#d8c9a3';
          ctx.beginPath(); ctx.arc(cx, cy, rr, 0, 7); ctx.fill();
        }
        ctx.restore(); ctx.globalAlpha = 1;
      }
      // load text
      if (fh > 17) { ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.max(8, Math.min(11, fh * 0.4)) + 'px ui-monospace,monospace'; ctx.textAlign = 'center'; ctx.fillText(c.riders.length, x + w / 2, y + 9); }
      ctx.globalAlpha = 1;
      // header
      const hx = L.x0 + i * L.sw + L.sw / 2;
      ctx.fillStyle = c.oos ? '#7a2a1a' : c.off ? '#2a231b' : '#100d0a'; ctx.fillRect(hx - L.sw / 2 + 3, 6, L.sw - 6, 42);
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(hx - L.sw / 2 + 3.5, 6.5, L.sw - 7, 41);
      ctx.fillStyle = col; ctx.font = 'bold 15px Georgia'; ctx.textAlign = 'left'; ctx.fillText(LET[i], hx - L.sw / 2 + 9, 22);
      ctx.font = '12px ui-monospace,monospace'; ctx.textAlign = 'center';
      ctx.fillStyle = '#ffb02e'; const arrow = c.oos ? '✕' : c.off ? 'zz' : c.dir > 0 ? '▲' : c.dir < 0 ? '▼' : '•';
      ctx.fillText(arrow, hx + L.sw / 2 - 13, 22);
      // load bar
      ctx.fillStyle = '#2a231b'; ctx.fillRect(hx - L.sw / 2 + 8, 40, L.sw - 16, 4);
      ctx.fillStyle = c.riders.length >= CFG.cap ? '#e05a47' : col; ctx.fillRect(hx - L.sw / 2 + 8, 40, (L.sw - 16) * c.riders.length / CFG.cap, 4);
      ctx.font = '10px ui-monospace,monospace'; ctx.fillStyle = '#9b9078'; ctx.textAlign = 'center';
      if (sim.banks > 1) { const band = (L.N - 1) / sim.banks, lo = Math.floor(c.bank * band) + 1, hi = Math.min(L.N - 1, Math.floor((c.bank + 1) * band)); ctx.fillText(lo + '–' + hi, hx, 33); }
      else ctx.fillText(c.served + ' ✓', hx, 33);
    }
    // time line label
    ctx.textAlign = 'left'; ctx.fillStyle = '#6d5f46'; ctx.font = '11px ui-monospace,monospace';
    ctx.fillText('GROUND', 6, L.H - 3 - 0);
    // pause overlay text
    if (started && !ended && speed === 0) { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, 0, L.W, L.H); ctx.fillStyle = '#e6c76e'; ctx.font = 'bold 28px Georgia'; ctx.textAlign = 'center'; ctx.fillText('PAUSED', L.W * 0.4, L.H / 2); }
  }

  function drawChart() {
    const W = chart.width, H = chart.height, dpr = W / Math.max(1, chart.clientWidth);
    cctx.clearRect(0, 0, W, H);
    if (!sim) return;
    const T = level.duration * 60, pad = 4 * dpr;
    const maxQ = Math.max(8, ...samples.map(s => s.q)), maxW = Math.max(30, ...samples.map(s => s.w || 0));
    cctx.fillStyle = 'rgba(255,176,46,.25)'; cctx.beginPath(); cctx.moveTo(pad, H - pad);
    samples.forEach(s => cctx.lineTo(pad + (W - 2 * pad) * s.t / T, H - pad - (H - 2 * pad) * s.q / maxQ));
    if (samples.length) cctx.lineTo(pad + (W - 2 * pad) * samples[samples.length - 1].t / T, H - pad); cctx.closePath(); cctx.fill();
    cctx.strokeStyle = '#efe6d0'; cctx.lineWidth = 1.5 * dpr; cctx.beginPath(); let first = true;
    samples.forEach(s => { if (s.w === null) return; const x = pad + (W - 2 * pad) * s.t / T, y = H - pad - (H - 2 * pad) * Math.min(1, s.w / maxW); if (first) { cctx.moveTo(x, y); first = false; } else cctx.lineTo(x, y); });
    cctx.stroke();
    cctx.fillStyle = '#9b9078'; cctx.font = (10 * dpr) + 'px ui-monospace,monospace'; cctx.fillText('queue (amber) · wait (white)', pad + 2, 11 * dpr);
  }

  /* ------------ loop ------------ */
  let last = 0;
  function sample() {
    if (sim.t - lastSample < 6) return;
    lastSample = sim.t;
    let n = 0, w = 0;
    const all = sim.done.slice(lastBoardCount);
    // boarded passengers since last: approximate with done + riding
    const riding = []; for (const c of sim.cars) for (const p of c.riders) riding.push(p);
    for (const p of riding) if (p.tBoard > sim.t - 6) { n++; w += p.tBoard - p.t0; }
    for (const p of sim.done) if (p.tBoard > sim.t - 6 && p.tDone > sim.t - 6) { n++; w += p.tBoard - p.t0; }
    samples.push({ t: sim.t, q: sim.waiting.length, w: n ? w / n : (sim.waiting.length ? Math.max(...sim.waiting.map(p => sim.t - p.t0)) : 0) });
  }
  function updateLive() {
    const st = sim.stats();
    $('sWait').textContent = st.total ? st.avgWait.toFixed(1) + 's' : '–';
    $('sQ').textContent = sim.waiting.length;
    $('sLong').textContent = st.pctLong.toFixed(0) + '%';
    $('sCost').textContent = st.total ? st.cost.toFixed(1) : '–';
    const ck = CLOCKS[level.id] || CLOCKS[0], m = ck[0] + sim.t / 60 * ck[1];
    $('clock').textContent = String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(Math.floor(m % 60)).padStart(2, '0');
    const ev = sim.log.slice(-2).map(e => e.msg).join(' · '); $('events').textContent = ev;
  }
  function frame(ts) {
    const dt = Math.min(0.1, (ts - last) / 1000); last = ts;
    if (sim && started && !ended && speed > 0) {
      sim.advance(dt * speed);
      for (let i = 0; i < sim.cars.length; i++) {
        const c = sim.cars[i];
        if (c.ph === 'open' && prevPh[i] !== 'open') { chime(c.dir, L.nc > 1 ? (i / (L.nc - 1) - 0.5) * 1.2 : 0); }
        prevPh[i] = c.ph;
      }
      sample();
      if (sim.finished) finish();
    }
    if (sim) { updateLive(); refreshCarsLight(); }
    draw(); drawChart();
    requestAnimationFrame(frame);
  }
  let lastOos = '';
  function refreshCarsLight() { const k = sim.cars.map(c => (c.oos ? 1 : 0) + '' + (c.off ? 1 : 0)).join(''); if (k !== lastOos) { lastOos = k; refreshPanel(); if (sim.log.length && sim.cars.some(c => c.oos)) thud(); } }

  /* ------------ input ------------ */
  cv.addEventListener('click', e => {
    if (!sim || !started || ended) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    // header click toggles car
    if (y < L.top - 2 && x >= L.x0) { const i = Math.floor((x - L.x0) / L.sw); if (i >= 0 && i < L.nc) toggleCar(i); return; }
    if (policy !== 'manual') return;
    if (x >= L.lampX - 14 && x <= L.lampX + 26) {
      const f = Math.floor((L.H - L.bot - y) / L.fh * 1) ; // placeholder; recompute below
      const fl = L.N - 1 - Math.floor((y - L.top) / L.fh);
      if (fl < 0 || fl >= L.N) return;
      const within = (y - L.top) / L.fh - Math.floor((y - L.top) / L.fh);
      let dir = within < 0.5 ? 1 : -1;
      const has = d => sim.waiting.some(p => p.o === fl && p.dir === d);
      if (!has(dir)) dir = -dir;
      if (has(dir)) { selCall = { f: fl, dir }; updateHint(); }
      return;
    }
    if (x >= L.x0 && x <= L.x1 && selCall) {
      const i = Math.floor((x - L.x0) / L.sw);
      if (i >= 0 && i < L.nc && sim.manualAssign(selCall.f, selCall.dir, i)) { selCall = null; updateHint(); }
    }
  });
  window.addEventListener('keydown', e => {
    if (e.code === 'Space' && started && !ended && !$('overlay').classList.contains('show')) { e.preventDefault(); setSpeed(speed === 0 ? 1 : 0); }
    if (e.key === '1') setSpeed(1); if (e.key === '2') setSpeed(4); if (e.key === '3') setSpeed(16); if (e.key === '4') setSpeed(64);
    if (e.key === 'Escape' && started && !ended) { if ($('overlay').classList.contains('show')) hideOverlay(); else { speed = 0; showMenu(); } }
  });
  $('btnMenu').onclick = () => { if (started && !ended) speed = 0; showMenu(); };
  $('btnSound').onclick = () => { soundOn = !soundOn; $('btnSound').style.opacity = soundOn ? 1 : 0.4; };
  window.addEventListener('resize', resize);

  buildPanel();
  startLevel(LEVELS[0]);
  hideOverlay(); showMenu();
  requestAnimationFrame(frame);
  window.__uppeak = { get sim() { return sim; }, get level() { return level; }, start: id => startLevel(LEVELS.find(l => l.id === id)), begin: beginRun, setSpeed, setPolicy, finish, get layout() { return L; }, sims: { Sim } };
})();
