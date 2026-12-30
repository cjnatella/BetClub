/* Bet Club local layer.
 * The bets live on the phone (IndexedDB) and every number is worked out here with engine.js.
 * The Apps Script backend is only used to fetch football data and to keep a backup copy.
 * LOCAL[action](params) returns the same shapes the old sheet-reading script returned,
 * so the screens did not have to change.
 */
(function () {
  'use strict';
  const E = window.BCE;
  const L = window.LOCAL = {};
  const S = L.state = { docs: {}, ref: null, refAt: 0, dirty: new Set(), lastSync: 0, ready: null, syncing: false, syncError: '' };

  /* ================= storage ================= */
  const DB = 'betclub', OS = 'kv';
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(OS);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idb(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction(OS, mode), st = tx.objectStore(OS);
      const out = fn(st);
      tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
      tx.onerror = () => rej(tx.error);
    });
  }
  const kvGet = k => idb('readonly', st => st.get(k));
  const kvSet = (k, v) => idb('readwrite', st => st.put(v, k));
  const kvAll = () => idb('readonly', st => {
    const out = {};
    const req = st.openCursor();
    req.onsuccess = () => { const c = req.result; if (c) { out[c.key] = c.value; c.continue(); } };
    return { get result() { return out; } };
  });

  const clone = x => JSON.parse(JSON.stringify(x));
  L.bets = () => Object.values(S.docs).filter(d => d && d.id && !/^_/.test(d.id) && !d.deleted);
  L.bet = id => { const b = S.docs[id]; if (!b || b.deleted) throw new Error('No bet called ' + id); return b; };
  L.settings = () => S.docs._settings || (S.docs._settings = { id: '_settings', weeklyLimit: 15 });

  /** Saves a document on the phone at once and queues it for the backup. */
  async function put(doc) {
    doc.updatedAt = Date.now();
    S.docs[doc.id] = doc;
    S.dirty.add(doc.id);
    await kvSet('doc:' + doc.id, doc);
    await kvSet('meta:dirty', [...S.dirty]);
    L.onChange && L.onChange(doc.id);
    clearTimeout(put._t);
    put._t = setTimeout(() => L.sync().catch(() => {}), 800);
  }
  L.put = put;

  /* ================= start-up and backup sync ================= */
  L.init = function (remote) {
    L.remote = remote;
    S.ready = (async () => {
      try {
        const all = await kvAll();
        Object.keys(all).forEach(k => {
          if (k.startsWith('doc:')) S.docs[k.slice(4)] = all[k];
        });
        S.dirty = new Set(all['meta:dirty'] || []);
        S.lastSync = all['meta:lastSync'] || 0;
        S.ref = all['meta:ref'] || null;
        S.refAt = all['meta:refAt'] || 0;
      } catch (e) { console.warn('IndexedDB unavailable', e); }
      if (!L.bets().length) await L.pull(true);
      else L.pull(false).catch(() => {});
      if (!S.ref) await L.refreshRef(true); else if (Date.now() - S.refAt > 6 * 3600e3) L.refreshRef(false).catch(() => {});
    })();
    return S.ready;
  };
  L.ready = () => S.ready || Promise.resolve();

  /** Gets new or changed documents from the backup. On a new phone this restores everything. */
  L.pull = async function (first) {
    if (!L.remote) return;
    let r;
    try { r = await L.remote('loadAll', { since: first ? 0 : S.lastSync }); }
    catch (e) { S.syncError = e.message; if (first) throw e; return; }
    for (const d of r.docs || []) {
      if (d.id === '_import') continue;
      const mine = S.docs[d.id];
      if (mine && S.dirty.has(d.id) && (mine.updatedAt || 0) >= d.updatedAt) continue;
      if (d.deleted) { delete S.docs[d.id]; await kvSet('doc:' + d.id, { id: d.id, deleted: true }); continue; }
      const doc = Object.assign({}, d.data, { id: d.id, updatedAt: d.updatedAt });
      S.docs[d.id] = doc;
      await kvSet('doc:' + d.id, doc);
    }
    const imp = (r.docs || []).find(d => d.id === '_import');
    if (imp && !L.bets().length) await importHistory(imp.data);
    S.lastSync = r.at || Date.now();
    await kvSet('meta:lastSync', S.lastSync);
    S.syncError = '';
    if (S.dirty.size) L.sync().catch(() => {});
  };

  /** The history exported from the Google Sheet arrives once, gzipped, and becomes one document per bet. */
  async function importHistory(data) {
    let json = data;
    if (data && data.gz) {
      const bin = Uint8Array.from(atob(data.gz), c => c.charCodeAt(0));
      const ds = new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip')));
      json = JSON.parse(await ds.text());
    }
    for (const b of json.bets || []) await put(Object.assign(b, { id: b.id }));
    await put({ id: '_legtracker', rows: json.legTracker || [] });
    await put(Object.assign({ id: '_settings' }, json.settings || {}));
  }

  /** Sends changed documents to the backup. Runs in the background; the screen never waits on it. */
  L.sync = async function () {
    if (!L.remote || S.syncing || !S.dirty.size) return;
    S.syncing = true;
    try {
      const ids = [...S.dirty].slice(0, 25);
      const docs = ids.map(id => { const d = S.docs[id]; return d ? { id, updatedAt: d.updatedAt || Date.now(), data: d } : null; }).filter(Boolean);
      const r = await L.remote('saveDocs', { docs });
      (r.saved || []).concat(r.newer || []).forEach(id => S.dirty.delete(id));
      ids.filter(id => !S.docs[id]).forEach(id => S.dirty.delete(id));
      await kvSet('meta:dirty', [...S.dirty]);
      S.lastBackup = Date.now();
      await kvSet('meta:lastBackup', S.lastBackup);
      S.syncError = '';
      if (S.dirty.size) setTimeout(() => L.sync().catch(() => {}), 200);
    } catch (e) {
      S.syncError = e.message;
      throw e;
    } finally { S.syncing = false; }
  };
  L.syncStatus = () => ({ pending: S.dirty.size, error: S.syncError, lastBackup: S.lastBackup || 0, refAt: S.refAt });

  L.refreshRef = async function (wait) {
    if (!L.remote) return;
    try {
      const r = await L.remote('reference', {});
      S.ref = r; S.refAt = Date.now();
      await kvSet('meta:ref', r); await kvSet('meta:refAt', S.refAt);
      L.onChange && L.onChange('_ref');
    } catch (e) { if (wait && !S.ref) throw e; }
  };
  const ref = () => S.ref || { ratings: { teams: {} }, teams: [], players: [], referees: [], table: [], squads: {} };

  /* ================= formatting ================= */
  const fmtMoney = x => E.isNum(x) ? (x < 0 ? '-' : '') + '£' + Math.abs(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '';
  L.fmtMoney = fmtMoney;
  const fmtPct0 = p => E.isNum(p) ? Math.round(p * 100) + '%' : '';
  const fmtPct1 = p => E.isNum(p) ? (p * 100).toFixed(1) + '%' : '';
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const d2 = n => String(n).padStart(2, '0');
  const fmtDate = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); };
  const fmtKo = iso => { const d = new Date(iso); return isNaN(d) ? '' : DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ', ' + d2(d.getHours()) + ':' + d2(d.getMinutes()); };
  L.fmtDate = fmtDate;
  const dayKey = iso => { const d = new Date(iso); return d.getFullYear() + '-' + d2(d.getMonth() + 1) + '-' + d2(d.getDate()); };

  /* ================= builder: everything the Bet, Match, Lineups and Scouting screens show ================= */
  function ctxFor(b) {
    const R = ref(), home = b.match.home, away = b.match.away;
    const status = E.effectiveStatus(b);
    const locked = b.locked && E.isNum(b.locked.xgH) ? b.locked : null;
    const model = home && away ? E.matchModel(R, home, away, b.match.referee, status === 'Not started' ? null : locked) : null;
    const players = model ? E.playerModel(R, home, away, model) : [];
    return { ref: R, home, away, model, players, status };
  }
  L.ctxFor = ctxFor;

  function legPre(b, l, ctx) {
    if (ctx.status !== 'Not started' && E.isNum(l.model)) return l.model;
    if (ctx.status !== 'Not started' && b.locked && b.imported) return E.isNum(l.model) ? l.model : null;
    return E.legModel(l, ctx);
  }

  /** Everything about a builder right now, in one pass. */
  function computeBuilder(b, now) {
    now = now || Date.now();
    const ctx = ctxFor(b), st = E.matchState(b), status = ctx.status;
    const legs = (b.legs || []).filter(l => l.type && l.pick);
    legs.forEach(l => {
      l._pre = legPre(b, l, ctx);
      l.status = status === 'Ended' && b.imported && l.final ? l.final : E.legStatus(b, l, st, status);
      l._live = E.legLive(b, l, st, status, l._pre, ctx.model, now);
    });
    const n = legs.length, c = k => legs.filter(l => l.status === k).length;
    const won = c('won'), lost = c('lost'), winning = c('winning'), losing = c('losing'), pending = c('pending');
    const ghostAllow = b.ghost ? 1 : 0;
    const cashed = b.cashout && E.isNum(b.cashout.cashed) ? b.cashout.cashed : null;
    const core = n === 0 ? 'Not started' : pending === n ? 'Not started' : lost > ghostAllow ? 'Lost' : won + lost === n ? 'Won' : 'Live';
    const potential = E.potential(b.stake, b.odds, b.free);
    const stakeOwn = b.free ? 0 : (E.num(b.stake) || 0);
    const outcome = cashed !== null ? ((b.free ? cashed > 0 : cashed >= stakeOwn) ? 'Won' : 'Lost') : core;
    const ret = cashed !== null ? cashed : outcome === 'Won' ? potential : outcome === 'Lost' ? 0 : null;
    const ps = legs.map(l => l._live).filter(E.isNum);
    const pch = ps.length ? E.combine(ps, b.ghost) : 0;
    const pres = legs.map(l => l._pre);
    const vs = legs.map(l => E.legVector(l, ctx));
    const linkF = E.linkFactor(E.linkScore(vs));
    const preAll = pres.filter(E.isNum);
    const modelLinked = n && preAll.length ? Math.min(0.99, preAll.reduce((a, x) => a * x, 1) * linkF) : null;
    const modelGhost = n && preAll.length ? Math.min(0.99, E.combine(preAll, b.ghost) * linkF) : null;
    const implied = E.implied(b.odds);
    return { ctx, st, status, legs, n, won, lost, winning, losing, pending, ghostAllow, cashed, core, outcome, potential, stakeOwn, ret, pch, ps, linkF, vs, pres, modelLinked, modelGhost, implied, now };
  }
  L.computeBuilder = computeBuilder;

  function banner(K) {
    const { n, won, lost, winning, losing, pending, ghostAllow, cashed, core, potential } = K;
    if (cashed !== null) return 'Cashed out for ' + fmtMoney(cashed) + (core === 'Won' ? ': every leg landed, ' + fmtMoney(Math.max(0, (potential || 0) - cashed)) + ' left on the table' : core === 'Lost' ? ': good call, the bet went on to lose' : ': legs still running');
    if (!n) return 'No legs added yet';
    if (pending === n) return 'Not started: ' + n + ' legs waiting for kick-off';
    if (lost > ghostAllow) return 'Busted: ' + lost + ' of ' + n + ' legs lost';
    if (won + lost === n) return 'Won: all ' + n + ' legs in' + (lost > 0 ? ' (ghost leg used)' : '');
    if (losing + Math.max(0, lost - ghostAllow) > 0) return 'Losing: ' + (losing + lost) + ' of ' + n + ' legs not there yet';
    return 'Winning: ' + (won + winning) + ' of ' + n + ' legs on track';
  }

  function eventDesc(b, e) {
    const sn = E.surname, team = e.side === 'h' ? b.match.home : b.match.away, m = e.minute || '';
    switch (e.kind) {
      case 'goal': return m + ' Goal: ' + sn(e.player) + (e.assist ? ' (assist ' + sn(e.assist) + ')' : '');
      case 'owngoal': return m + " Own goal in " + team + "'s favour";
      case 'yellow': case 'card': return m + ' Yellow card: ' + sn(e.player);
      case 'red': return m + ' Red card: ' + sn(e.player);
      case 'sot': return m + ' Shot on target: ' + sn(e.player);
      case 'corner': return (m ? m + ' ' : '') + 'Corner' + (e.count > 1 ? 's (' + e.count + ')' : '') + ': ' + team;
      case 'sub': return m + ' Sub: ' + sn(e.on) + ' on for ' + sn(e.off);
      case 'assist': return m + ' Assist: ' + sn(e.player);
      default: return m + ' ' + e.kind;
    }
  }
  L.eventDesc = eventDesc;

  function sideView(b, st, side) {
    const lu = (b.lineups || {})[side === 'h' ? 'home' : 'away'] || { xi: [], subs: [] };
    const rec = n => st[side][n] || { g: [], a: [], sot: [], y: [], r: [] };
    const j = a => a.join(', ');
    const sot = a => a.filter(Boolean).length === a.length ? j(a) : (a.length ? String(a.length) : '');
    const starters = [], subs = [];
    for (let i = 0; i < 11; i++) {
      const n = (lu.xi || [])[i] || '', r = rec(n);
      starters.push({ name: n, g: n ? j(r.g) : '', a: n ? j(r.a) : '', sot: n ? sot(r.sot) : '', yc: n ? j(r.y) : '', rc: n ? j(r.r) : '', off: n && r.off ? String(r.off).replace(/'?$/, "'") : '', replacedBy: n && r.by ? r.by : '' });
    }
    for (let i = 0; i < 9; i++) {
      const n = (lu.subs || [])[i] || '', r = rec(n);
      subs.push({ name: n, g: n ? j(r.g) : '', a: n ? j(r.a) : '', sot: n ? sot(r.sot) : '', yc: n ? j(r.y) : '', rc: n ? j(r.r) : '', on: n && r.on ? String(r.on).replace(/'?$/, "'") : '', forName: n && r.for ? r.for : '' });
    }
    return { starters, subs, corners: String(st.corners[side]), ownGoals: String(st.og[side] || ''), nums: lu.nums || {} };
  }

  function cashReview(K, b) {
    const off = b.cashout && E.isNum(b.cashout.offer) ? b.cashout.offer : null, co = K.cashed, ret = K.potential, stk = K.stakeOwn, core = K.core, pch = K.pch;
    if (co !== null) {
      return 'Cashed out for ' + fmtMoney(co) + (co >= stk ? ' (' + fmtMoney(co - stk) + ' profit). ' : ' (' + fmtMoney(stk - co) + ' down on the stake). ') +
        (core === 'Won' ? 'Every leg went on to land, so ' + fmtMoney(Math.max(0, (ret || 0) - co)) + ' was left on the table.' : core === 'Lost' ? 'The bet went on to lose, so cashing out rescued ' + fmtMoney(co) + '. Good call.'
          : E.isNum(ret) ? 'The legs are still running. Holding would pay ' + fmtMoney(ret) + ' if they all land (' + fmtPct0(pch) + ' chance now).' : 'The legs are still running.');
    }
    if (off === null) return !K.ps.length ? '' : 'Type the cash out offer and the app will tell you whether to take it.' + (E.isNum(ret) ? ' Your minimum is ' + fmtMoney(Math.max(10, 0.25 * ret)) + ' (the greater of £10 and 25% of the potential return).' : '') + ' If you take it, put the amount in Cashed out for.';
    if (!E.isNum(ret)) return 'Add your stake and odds first.';
    const fv = ret * pch, mn = Math.max(10, 0.25 * ret);
    if (off < mn && pch > 0 && pch < 0.999) return 'Let it ride. The offer of ' + fmtMoney(off) + ' is below your minimum of ' + fmtMoney(mn) + ' (the greater of £10 and 25% of the ' + fmtMoney(ret) + ' potential return).' + (pch > 0 ? ' The bet is worth about ' + fmtMoney(fv) + ' right now.' : '');
    if (pch <= 0) return 'The bet has already lost, so any offer is a bonus. Take it.';
    if (pch >= 0.999) return 'Every leg has landed. Do not cash out: the full ' + fmtMoney(ret) + ' is yours.';
    const rt = off / fv;
    return (rt >= 1 ? 'Take it. ' : rt >= 0.85 ? 'Close call. ' : 'Let it ride. ') + 'Offer ' + fmtMoney(off) + ' against a fair value of about ' + fmtMoney(fv) + ' (' + fmtPct0(pch) + ' chance of landing ' + fmtMoney(ret) +
      (K.status === 'Underway' ? ', around minute ' + Math.round(E.minutePlayed(b, K.now)) : '') + '). ' +
      (rt >= 1 ? 'The offer is worth more than the bet is right now.' : rt >= 0.85 ? 'It is ' + fmtPct0(rt) + ' of fair value, so take it only if you want the certainty.' : 'It is only ' + fmtPct0(rt) + ' of what the bet is worth, so holding is the better value.');
  }

  function scouting(b, ctx) {
    const m = ctx.model, R = ctx.ref, P = ctx.players, home = ctx.home, away = ctx.away, hc = E.code(home), ac = E.code(away);
    const row3 = (lab, p) => [lab, fmtPct0(p), E.fair(p), E.read(p)];
    const empty = { note: home && away ? 'Waiting for the team data to load.' : 'Pick both teams to load the scouting report.', result: [], goals: [], cornersCards: [], perGame: [], scorers: [], carders: [], suggested: [] };
    if (!m) return empty;
    const cd = n => n === home ? hc : ac;
    const tag = p => p.name + '  (' + cd(p.team) + ')' + (p.status !== 'Available' ? '  [' + p.status + ']' : '');
    const sug = b.suggestedLocked && ctx.status !== 'Not started' ? b.suggested : E.suggest(ctx).slice(0, 6);
    const top3 = sug.slice(0, 3).reduce((a, x) => a * (E.isNum(x.chance) ? x.chance : 0), 1);
    const out = (R.players || []).filter(p => (p.team === home || p.team === away) && p.status !== 'Available' && p.status && p.mins >= 270);
    return {
      note: 'Model built from this season\'s results, xG, corners and cards, plus FPL player data. Fair odds are what each bet is worth to the model: a bookie price bigger than that is value.' + (ctx.status !== 'Not started' ? '  The match model and leg chances are now locked at their kick-off values.' : ''),
      result: [row3(home + ' win', m.pH), row3('Draw', m.pD), row3(away + ' win', m.pA)],
      expected: home + '  ' + m.xgH.toFixed(1) + '   v   ' + m.xgA.toFixed(1) + '  ' + away,
      likeliest: m.likeliest.map(x => x[0] + '  (' + fmtPct0(x[1]) + ')').join('     '),
      goals: [row3('Over 1.5 goals', m.o15), row3('Over 2.5 goals', m.o25), row3('Over 3.5 goals', m.o35), row3('Both teams score', m.btts), row3(home + ' to score', m.hScores), row3(away + ' to score', m.aScores)],
      cornersCards: [row3('Most corners: ' + (m.cornersH >= m.cornersA ? home : away), m.mostCorners), row3('Over ' + m.cornerLine + ' corners', m.overCorners), row3('Over ' + m.cardLine + ' cards', m.overCards)],
      perGame: [['Corners a game', m.cornersH.toFixed(1) + '   v   ' + m.cornersA.toFixed(1)], ['Yellows a game', m.yellowsH.toFixed(1) + '   v   ' + m.yellowsA.toFixed(1)]],
      teamNews: out.length ? out.map(p => p.name + '  (' + cd(p.team) + ')   ' + p.status + (E.isNum(E.num(p.chance)) && p.chance !== '' ? ', ' + fmtPct0(E.num(p.chance)) + ' chance of playing' : '')).join('\n') : 'No regular starters missing for either side.',
      scorers: P.slice(0, 8).map(p => [tag(p), fmtPct0(p.score), E.fair(p.score), fmtPct0(p.sa), E.fair(p.sa)]),
      carders: P.slice().sort((x, y) => y.card - x.card).slice(0, 8).map(p => { const r = R.players[p.id]; return [tag(p), fmtPct0(p.card), E.fair(p.card), 'Booked in ' + r.gamesBooked + ' of ' + r.apps + ' games']; }),
      suggested: sug.map(x => ({ type: x.type, pick: x.pick, line: x.line === '' || x.line === undefined ? '' : String(x.line), chance: fmtPct0(x.chance), fair: x.fair || E.fair(x.chance), why: x.why })),
      topThree: sug.length >= 3 ? 'Top three together: ' + fmtPct0(top3) + ' (fair odds ' + E.fair(top3) + '). Legs in the same match are linked, so treat combined chances as a rough guide.' : ''
    };
  }

  /** The oldest bets came across from the sheet as results only, so their screens show just that. */
  function legacyStub(b) {
    const sm = summary(b);
    return Object.assign({}, b, { match: { home: '', away: '', kickoff: b.date ? b.date + 'T12:00:00' : '' }, legs: [], fixtures: [], events: [], lineups: { home: {}, away: {} }, clock: { ft: true }, status: 'Ended',
      _legacyBanner: sm.status + '. This is one of your first bets, from before the current layout, so only its result came across: ' + sm.legs + ' legs, ' + (sm.wonLegs || 0) + ' won, ' + fmtMoney(sm.pl) + '.' });
  }
  function builderView(b) {
    if (b.legacy) { const v = builderView(legacyStub(Object.assign({}, b, { legacy: false }))); v.banner = legacyStub(b)._legacyBanner; v.money.ret = fmtMoney(b.potential); v.money.review = ''; v.money.chanceNow = ''; v.money.range = ''; v.commentary = ''; return v; }
    const K = computeBuilder(b), ctx = K.ctx, st = K.st, R = ref();
    const home = b.match.home, away = b.match.away;
    const legRows = [];
    for (let i = 0; i < 10; i++) {
      const l = K.legs[i];
      if (!l) { legRows.push({ n: i + 1, type: '', pick: '', line: '', superSub: false, status: '', chanceNow: '', count: '', model: '', season: '', desc: '' }); continue; }
      legRows.push({
        n: i + 1, type: l.type, pick: l.pick, line: l.line === '' || l.line == null ? '' : String(l.line), superSub: !!l.superSub, status: l.status,
        chanceNow: !l.status || l.status === 'pending' ? '' : l.status === 'won' ? 'Won' : l.status === 'lost' ? 'Lost' : fmtPct0(l._live),
        count: E.legCount(b, l, st, K.status), model: fmtPct0(l._pre), season: E.seasonRate(l, ctx), desc: E.describe(l)
      });
    }
    const mm = E.minutePlayed(b);
    const mt = mm > 90 ? '90+' + Math.round(mm - 90) : Math.round(mm);
    const k = K.n;
    const chanceNow = !k ? '' : K.core === 'Won' ? '100% (landed)' : K.core === 'Lost' ? '0% (bet lost)' : !K.ps.length ? 'Waiting for leg ratings'
      : (K.pch < 0.01 ? (K.pch * 100).toFixed(2) + '%' : fmtPct1(K.pch)) + (K.ps.length < k ? '  from ' + K.ps.length + ' of ' + k + ' legs' : '') + (K.status === 'Underway' ? '  ·  about minute ' + mt : K.status === 'Not started' ? '  ·  pre-match' : '');
    const fv = E.isNum(K.potential) ? K.potential * K.pch : 0;
    const range = !k ? '' : !E.isNum(K.potential) ? 'Add stake and odds to see it' : K.cashed !== null ? 'Already cashed out' : K.core === 'Lost' ? 'Bet lost: any offer is a bonus' : K.core === 'Won' ? "Don't cash out: it's landed"
      : !K.ps.length ? 'Waiting for leg ratings' : '£' + (0.85 * fv).toFixed(2) + ' to £' + fv.toFixed(2) + '  ·  take anything over £' + fv.toFixed(2);
    const preCount = K.pres.filter(E.isNum).length;
    const modelLinked = !k ? '' : preCount < k ? fmtPct1(K.modelLinked) + ' from ' + preCount + ' of ' + k + ' legs' : fmtPct1(K.modelLinked);
    const verdict = E.isNum(K.modelGhost) && E.isNum(K.implied) ? (K.modelGhost > K.implied * 1.05 ? 'Good price: the model rates it above the odds' : K.modelGhost >= K.implied * 0.85 ? 'About a fair price' : 'Short price: the odds are stingier than the model') + (b.ghost ? ' (ghost leg counted: ' + fmtPct1(K.modelGhost) + ' chance of a payout)' : '') : k ? 'Add the odds to compare' : '';
    const didPay = K.cashed === null ? '' : K.core === 'Won' ? 'No: keeping the bet would have paid ' + fmtMoney(Math.max(0, (K.potential || 0) - K.cashed)) + ' more' : K.core === 'Lost' ? 'Yes: the bet lost, so you saved ' + fmtMoney(K.cashed) : 'Too early to say: legs still running';
    const lists = s => K.legs.filter(l => l.status === s).map(l => E.describe(l)).join(', ');
    const commentary = !k ? 'Add your legs above. The scouting report has ideas.' : [
      K.status === 'Not started' ? 'Waiting for kick-off' + (b.match.kickoff ? ': ' + fmtKo(b.match.kickoff).replace(/ \d{4},/, ',') : '') + '.' : home + ' ' + st.goals.h + ' - ' + st.goals.a + ' ' + away + (K.status === 'Ended' ? ', full time.' : ', in play.'),
      lists('won') && 'Landed: ' + lists('won') + '.', lists('winning') && 'On track: ' + lists('winning') + '.', lists('losing') && 'Still needed: ' + lists('losing') + '.',
      lists('lost') && 'Lost: ' + lists('lost') + '.', lists('pending') && 'Waiting: ' + lists('pending') + '.',
      E.isNum(K.potential) ? (K.outcome === 'Lost' ? "That's the bet gone." : K.outcome === 'Won' ? 'Paid out: ' + fmtMoney(K.potential) + '.' : 'Potential return: ' + fmtMoney(K.potential) + '.') : ''
    ].filter(Boolean).join('\n');
    const squads = R.squads || {};
    const sq = t => {
      const list = (squads[t] || []).slice();
      (R.players || []).filter(p => p.team === t).sort((x, y) => y.mins - x.mins).forEach(p => { if (list.indexOf(p.name) < 0) list.push(p.name); });
      return list;
    };
    const picks = [home || 'Home', away || 'Away', 'Draw', 'Yes', 'No', 'Over', 'Under'].concat(home ? (R.players || []).filter(p => p.team === home).sort((x, y) => y.mins - x.mins).map(p => p.name) : [])
      .concat(away ? (R.players || []).filter(p => p.team === away).sort((x, y) => y.mins - x.mins).map(p => p.name) : []);
    return {
      tab: b.id, banner: banner(K), home, away,
      kickoffText: b.match.kickoff ? fmtKo(b.match.kickoff) : '', kickoffIso: b.match.kickoff || '',
      status: K.status, added1: '', added2: b.clock && b.clock.added ? b.clock.added + ' mins' : '', minute: String(Math.round(mm)),
      score: { home: String(st.goals.h), away: String(st.goals.a), cornersHome: String(st.corners.h), cornersAway: String(st.corners.a), cardsHome: String(st.cards.h), cardsAway: String(st.cards.a) },
      legs: legRows,
      money: {
        stake: E.isNum(E.num(b.stake)) ? fmtMoney(E.num(b.stake)) : '', odds: b.odds || '', ghost: !!b.ghost, free: !!b.free, ret: fmtMoney(K.potential),
        offer: b.cashout && E.isNum(b.cashout.offer) ? fmtMoney(b.cashout.offer) : '', cashed: K.cashed !== null ? fmtMoney(K.cashed) : '', review: cashReview(K, b), didPay,
        chanceNow, range, modelLinked, implied: fmtPct1(K.implied), verdict, story: E.storyCheck(K.legs, K.vs, ctx, K.pres)
      },
      referee: b.match.referee || '', referees: (R.referees || []).map(r => ({ name: r.name, games: String(r.games), cards: String(r.cards), factor: E.isNum(r.factor) ? r.factor.toFixed(2) + 'x' : '' })),
      commentary,
      lineups: { home: sideView(b, st, 'h'), away: sideView(b, st, 'a') },
      squads: { [home]: sq(home), [away]: sq(away) },
      picks, scouting: scouting(b, ctx), clock: b.clock || {}, shape: b.shape || null,
      heartbeat: heartbeat(b, K), events: (b.events || []).slice(-12).map(e => ({ t: e.t, desc: eventDesc(b, e) })),
      free: !!b.free, linked: twinsOf(b).map(t => t.id), feedsAccas: accasFor(b).filter(a => { const l = feederOf(a, accaFixture(a, b)); return l && l.id === b.id; }).map(a => a.id)
    };
  }

  /** Records one "chance it comes in" reading per minute while the match is on. Only ever moves forward in time. */
  function heartbeat(b, K) {
    const hb = (b.heartbeat || []).slice().sort((x, y) => x[0] - y[0]);
    if (K.status === 'Underway' && K.ps.length && K.core !== 'Lost' && K.core !== 'Won') {
      const m = Math.round(E.minutePlayed(b) * 10) / 10, pc = Math.round(K.pch * 1000) / 10;
      const last = hb[hb.length - 1];
      if (!last || m >= last[0] + 1) {
        hb.push([m, pc]);
        b.heartbeat = hb.slice(-140);
        put(b);
      } else if (last && m > last[0] && Math.abs(last[1] - pc) > 0.05) { last[1] = pc; b.heartbeat = hb; }
    }
    return hb;
  }

  /* ================= accas ================= */
  function computeAcca(b, now) {
    now = now || Date.now();
    const R = ref();
    const fx = (b.fixtures || []).map((f, i) => {
      const x = Object.assign({}, f);
      x.row = f.row || i + 5;
      if (!b.imported || !E.isNum(f.pH)) {
        const mdl = E.fixtureModel(R, f.home, f.away);
        if (mdl) Object.assign(x, { pH: mdl.pH, pD: mdl.pD, pA: mdl.pA, xgH: mdl.xgH, xgA: mdl.xgA });
      }
      const mx = Math.max(x.pH || 0, x.pD || 0, x.pA || 0);
      if (E.isNum(x.pH)) {
        const sorted = [x.pH, x.pD, x.pA].sort((a, c) => c - a), gap = mx - sorted[1];
        x.modelPick = x.pH === mx ? f.home : x.pA === mx ? f.away : 'Draw';
        x.confidence = x.pD >= 0.3 && mx < 0.45 ? 'Draw risk' : mx >= 0.6 ? 'Strong' : mx >= 0.5 ? 'Solid' : gap >= 0.1 ? 'Lean' : 'Coin flip';
        x.fair = E.fair(mx);
      }
      const cnt = s => { s = String(s || '').trim(); if (!s) return 0; if (/^\d+$/.test(s)) return Number(s); return s.split(',').filter(t => t.trim()).length; };
      x.hg = f.homeScorers !== undefined && f.homeScorers !== '' ? cnt(f.homeScorers) : (f.hg || 0);
      x.ag = f.awayScorers !== undefined && f.awayScorers !== '' ? cnt(f.awayScorers) : (f.ag || 0);
      const ko = Date.parse(f.ko);
      x.eff = f.status === 'Ended' ? 'Ended' : f.status === 'Underway' || (!isNaN(ko) && now >= ko) ? 'Underway' : 'Not started';
      if (!f.pick) x.result = '';
      else if (f.settled) x.result = 'won';
      else if (x.eff !== 'Underway' && x.eff !== 'Ended') x.result = 'pending';
      else { const d = x.hg - x.ag, ok = f.pick === 'Home' ? d > 0 : f.pick === 'Away' ? d < 0 : d === 0; x.result = ok ? (x.eff === 'Ended' ? 'won' : 'winning') : (x.eff === 'Ended' ? 'lost' : 'losing'); }
      if (b.imported && f.final) x.result = f.final;
      x.chosen = f.pick === 'Home' ? x.pH : f.pick === 'Draw' ? x.pD : f.pick === 'Away' ? x.pA : null;
      x.live = f.pick ? E.accaLive(Object.assign({}, x, { status: x.eff }), now) : null;
      x.value = f.pick ? E.accaValue(x.chosen, f.odds) : '';
      return x;
    });
    const picked = fx.filter(x => x.pick), n = picked.length, c = k => picked.filter(x => x.result === k).length;
    const won = c('won'), lost = c('lost'), winning = c('winning'), losing = c('losing'), pending = c('pending');
    const core = n === 0 ? 'Not started' : lost > 0 ? 'Lost' : won === n ? 'Won' : pending === n ? 'Not started' : 'Live';
    const cashed = b.cashout && E.isNum(b.cashout.cashed) ? b.cashout.cashed : null;
    const stakeOwn = b.free ? 0 : (E.num(b.stake) || 0);
    const outcome = cashed !== null ? ((b.free ? cashed > 0 : cashed >= stakeOwn) ? 'Won' : 'Lost') : core;
    const potential = E.potential(b.stake, b.odds, b.free);
    const ret = cashed !== null ? cashed : outcome === 'Won' ? potential : outcome === 'Lost' ? 0 : null;
    const ps = picked.map(x => x.live).filter(E.isNum);
    const pch = ps.length ? ps.reduce((a, x) => a * x, 1) : 0;
    const model = picked.filter(x => E.isNum(x.chosen)).length ? picked.filter(x => E.isNum(x.chosen)).reduce((a, x) => a * x.chosen, 1) : null;
    return { fx, picked, n, won, lost, winning, losing, pending, core, cashed, stakeOwn, outcome, potential, ret, ps, pch, model, implied: E.implied(b.odds), now };
  }
  L.computeAcca = computeAcca;

  function accaBanner(K) {
    const { n, won, lost, winning, losing, pending, cashed, core, potential } = K;
    if (cashed !== null) return 'Cashed out for ' + fmtMoney(cashed) + (core === 'Won' ? ': every pick landed, ' + fmtMoney(Math.max(0, (potential || 0) - cashed)) + ' left on the table' : core === 'Lost' ? ': good call, the acca went on to lose' : ': picks still running');
    if (!n) return 'No picks made';
    if (lost > 0) return 'Busted: ' + lost + ' of ' + n + ' lost';
    if (won === n) return 'Won: all ' + n + ' picks in';
    if (pending === n) return 'Not started: ' + n + ' picks yet to kick off';
    if (losing > 0) return 'Losing: ' + losing + ' of ' + n + ' not ahead' + (pending ? ', ' + pending + ' yet to kick off' : '');
    if (pending > 0) return 'Live: ' + (won + winning) + ' of ' + n + ' in front, ' + pending + ' yet to kick off';
    return 'Winning: all ' + n + ' ahead';
  }

  function accaView(b) {
    if (b.legacy) { const st = legacyStub(b), v = accaView(Object.assign({}, st, { legacy: false, imported: false, fixtures: [] })); v.banner = st._legacyBanner; v.money.ret = fmtMoney(b.potential); v.commentary = ''; v.money.review = ''; v.money.verdict = ''; return v; }
    const K = computeAcca(b), R = ref();
    const lab = x => x.pick === 'Home' ? x.home + ' ' + x.hg + '-' + x.ag : x.pick === 'Away' ? x.away + ' ' + x.ag + '-' + x.hg : x.pick === 'Draw' ? 'Draw in ' + x.home + ' v ' + x.away + ' ' + x.hg + '-' + x.ag : '';
    const list = s => K.picked.filter(x => x.result === s).map(lab).join(', ');
    const pendL = K.picked.filter(x => x.result === 'pending').map(x => x.pick === 'Home' ? x.home : x.pick === 'Away' ? x.away : x.home + ' v ' + x.away + ' draw').join(', ');
    const still = K.winning + K.losing + K.pending;
    const commentary = !K.n ? (K.fx.length ? 'The model has rated the games. Choose Home, Draw or Away to build the acca.' : 'Add the fixtures and the model will rate every game.') : [
      K.lost > 0 ? "That's the acca gone. " + K.lost + ' of ' + K.n + ' picks have failed.' : K.won === K.n ? "And that's it! All " + K.n + ' picks have come good.' : K.pending === K.n ? 'Nothing has kicked off yet. ' + K.n + ' picks waiting on the first whistle.'
        : K.losing > 0 ? 'Trouble for the acca. ' + K.losing + ' of ' + K.n + ' picks are not in front right now.' : 'So far, so good. Every pick that has kicked off is in front.',
      list('lost') && 'Out of luck: ' + list('lost') + '.', list('won') && 'In the bank: ' + list('won') + '.', list('winning') && 'In front: ' + list('winning') + '.',
      list('losing') && 'Chasing the game: ' + list('losing') + '.', pendL && 'Yet to kick off: ' + pendL + '.', still === 0 ? "That's all the football played." : still + (still === 1 ? ' pick' : ' picks') + ' still to finish.'
    ].filter(Boolean).join('\n');
    const off = b.cashout && E.isNum(b.cashout.offer) ? b.cashout.offer : null, co = K.cashed, ret = K.potential, pch = K.pch;
    let review = '';
    if (co !== null) review = 'Cashed out for ' + fmtMoney(co) + (co >= K.stakeOwn ? ' (' + fmtMoney(co - K.stakeOwn) + ' profit). ' : ' (' + fmtMoney(K.stakeOwn - co) + ' down on the stake). ') + (K.core === 'Won' ? 'Every pick went on to land, so ' + fmtMoney(Math.max(0, (ret || 0) - co)) + ' was left on the table.' : K.core === 'Lost' ? 'The acca went on to lose, so cashing out rescued ' + fmtMoney(co) + '. Good call.' : 'Picks are still running.');
    else if (off === null) review = K.n ? 'Type the cash out offer and the app will tell you whether to take it.' + (E.isNum(ret) ? ' Your minimum is ' + fmtMoney(Math.max(10, 0.25 * ret)) + '.' : '') : '';
    else if (!E.isNum(ret)) review = 'Add your stake and odds first.';
    else {
      const fv = ret * pch, mn = Math.max(10, 0.25 * ret);
      if (off < mn && pch > 0 && pch < 0.999) review = 'Let it ride. The offer of ' + fmtMoney(off) + ' is below your minimum of ' + fmtMoney(mn) + '. The acca is worth about ' + fmtMoney(fv) + ' right now.';
      else if (pch <= 0) review = 'The acca has already lost, so any offer is a bonus. Take it.';
      else if (pch >= 0.999) review = 'Every pick has landed. Do not cash out: the full ' + fmtMoney(ret) + ' is yours.';
      else { const rt = off / fv; review = (rt >= 1 ? 'Take it. ' : rt >= 0.85 ? 'Close call. ' : 'Let it ride. ') + 'Offer ' + fmtMoney(off) + ' against a fair value of about ' + fmtMoney(fv) + ' (' + fmtPct0(pch) + ' chance of landing ' + fmtMoney(ret) + ', using the live scores and time left in each game).'; }
    }
    const teams = []; K.fx.forEach(f => teams.push(f.home, f.away));
    const squads = {}; teams.forEach(t => squads[t] = ((R.squads || {})[t] || []).slice());
    return {
      tab: b.id, banner: accaBanner(K),
      fixtures: K.fx.map(x => ({ row: x.row, ko: x.ko ? d2(new Date(x.ko).getHours()) + ':' + d2(new Date(x.ko).getMinutes()) : '', koIso: x.ko || '', home: x.home, hg: String(x.hg), ag: String(x.ag), away: x.away,
        pH: fmtPct0(x.pH), pD: fmtPct0(x.pD), pA: fmtPct0(x.pA), modelPick: x.modelPick || '', confidence: x.confidence || '', fair: x.fair || '', pick: x.pick || '', odds: x.odds || '', value: x.value,
        status: x.status || 'Not started', result: x.result, homeScorers: x.homeScorers || '', awayScorers: x.awayScorers || '', settled: !!x.settled, live: fmtPct0(x.live), fedBy: (feederOf(b, b.fixtures.find(y => y.id === x.id) || x) || {}).id || '' })),
      squads, dateIso: b.date ? new Date(b.date).toISOString() : '',
      money: { date: fmtDate(b.date), stake: E.isNum(E.num(b.stake)) ? fmtMoney(E.num(b.stake)) : '', free: !!b.free, odds: b.odds || '', ret: fmtMoney(K.potential), model: fmtPct1(K.model), implied: fmtPct1(K.implied),
        verdict: E.isNum(K.model) && E.isNum(K.implied) ? (K.model > K.implied * 1.05 ? 'Good price: model rates it above the odds' : K.model >= K.implied * 0.9 ? 'About a fair price' : 'Short price: the odds are stingier than the model') + ' (' + fmtPct1(K.model) + ' v ' + fmtPct1(K.implied) + ')' : K.n ? 'Add the acca odds to compare' : '',
        offer: off !== null ? fmtMoney(off) : '', review, cashed: co !== null ? fmtMoney(co) : '',
        didPay: co === null ? '' : K.core === 'Won' ? 'No: keeping it would have paid ' + fmtMoney(Math.max(0, (ret || 0) - co)) + ' more' : K.core === 'Lost' ? 'Yes: the acca lost, so you saved ' + fmtMoney(co) : 'Too early to say: picks still running' },
      commentary, events: (b.events || []).slice(-12).map(e => ({ t: e.t, desc: e.desc }))
    };
  }

  /* ================= a summary row for every bet (what the Dashboard tab used to hold) ================= */
  const MARKETS = ['Anytime scorer', 'To score or assist', 'Shots on target', 'To be carded', 'Match result', 'Both teams score', 'Total goals', 'Total cards', 'Total corners', 'Most corners', 'Most cards', 'Acca pick', 'To score or be carded', 'Team goals'];
  L.MARKETS = MARKETS;
  function summary(b) {
    if (b.legacy || (b.imported && !b.legs?.length && !b.fixtures?.length)) {
      return { tab: b.id, type: b.type === 'acca' ? 'Acca' : 'Builder', date: b.date, outcome: b.outcome, status: b.outcome === 'Won' ? 'Won' : 'Busted: ' + b.lostLegs + ' of ' + b.legsCount + ' lost',
        legs: b.legsCount, onTrack: b.onTrack, stake: b.stake, odds: b.odds, potential: b.potential, ret: b.ret, pl: E.isNum(b.ret) && E.isNum(b.stake) ? b.ret - (b.free ? 0 : b.stake) : b.pl, wonLegs: b.wonLegs, lostLegs: b.lostLegs,
        ghostSaved: b.ghostSaved, nearMiss: b.nearMiss, markets: b.markets || {}, cashed: b.cashed, fullReturn: b.fullReturn, model: null, imported: true };
    }
    if (b.type === 'acca') {
      const K = computeAcca(b);
      const markets = {}; MARKETS.forEach(m => markets[m] = [0, 0]);
      markets['Acca pick'] = [K.won, K.lost];
      const settled = K.outcome === 'Won' || K.outcome === 'Lost';
      return { tab: b.id, type: 'Acca', date: b.date, outcome: K.outcome, status: accaBanner(K), legs: K.n, onTrack: K.won + K.winning, stake: E.num(b.stake), odds: b.odds, potential: K.potential,
        ret: settled ? K.ret : null, pl: settled ? (K.ret || 0) - K.stakeOwn : null, wonLegs: K.won, lostLegs: K.lost, ghostSaved: 0, nearMiss: K.core === 'Lost' && K.lost === 1 ? 1 : 0, markets,
        cashed: K.cashed, fullReturn: K.cashed !== null ? (K.core === 'Won' ? K.potential : K.core === 'Lost' ? 0 : 'pending') : null, model: K.model, imported: !!b.imported, freeBet: !!b.free };
    }
    const K = computeBuilder(b);
    const markets = {}; MARKETS.forEach(m => markets[m] = [0, 0]);
    K.legs.forEach(l => { if (!markets[l.type]) return; if (l.status === 'won') markets[l.type][0]++; if (l.status === 'lost') markets[l.type][1]++; });
    const settled = K.outcome === 'Won' || K.outcome === 'Lost';
    return { tab: b.id, type: 'Builder', date: b.date, outcome: K.outcome, status: banner(K), legs: K.n, onTrack: K.won + K.winning + Math.min(K.ghostAllow, K.lost + K.losing), stake: E.num(b.stake), odds: b.odds,
      potential: K.potential, ret: settled ? K.ret : null, pl: settled ? (K.ret || 0) - K.stakeOwn : null, wonLegs: K.won, lostLegs: K.lost, ghostSaved: K.core === 'Won' && K.lost > 0 ? 1 : 0,
      nearMiss: K.core === 'Lost' && K.lost - K.ghostAllow === 1 ? 1 : 0, markets, cashed: K.cashed, fullReturn: K.cashed !== null ? (K.core === 'Won' ? K.potential : K.core === 'Lost' ? 0 : 'pending') : null,
      model: K.modelGhost, imported: !!b.imported, freeBet: !!b.free, legsDetail: K.legs.map(l => ({ type: l.type, pre: l._pre, status: l.status })) };
  }
  L.summary = summary;
  L.summaries = () => L.bets().map(summary).sort((a, b) => String(b.date).localeCompare(String(a.date)) || num(b.tab) - num(a.tab));
  const num = s => Number(String(s).replace(/\D/g, '')) || 0;

  /* ================= reads ================= */
  const R_ = {};
  R_.builder = p => builderView(L.bet(p.tab));
  R_.acca = p => accaView(L.bet(p.tab));
  R_.teams = () => ref().teams.map(t => t.team);
  R_.referees = () => (ref().referees || []).map(r => ({ name: r.name, games: String(r.games), cards: E.isNum(r.cards) ? r.cards.toFixed(1) : '', factor: E.isNum(r.factor) ? r.factor.toFixed(2) + 'x' : '' }));
  R_.ratings = () => {
    const rt = ref().ratings || { teams: {} };
    const rows = Object.keys(rt.teams).map(t => [t, rt.teams[t].att.toFixed(2), rt.teams[t].def.toFixed(2), rt.teams[t].overall.toFixed(2), String(rt.teams[t].games)]).sort((a, b) => b[3] - a[3]);
    return { rows, info: [['Away side base goals', E.isNum(rt.base) ? rt.base.toFixed(3) : ''], ['Home advantage (goals multiplier)', E.isNum(rt.homeAdv) ? rt.homeAdv.toFixed(3) : ''], ['Matches used', String(rt.matches || '')]] };
  };
  R_.playerIndex = () => (ref().players || []).map(p => [p.name, p.team, p.pos]);
  R_.team = p => {
    const Rf = ref(), name = String(p.name || '');
    const calc = Rf.teams.find(t => t.team === name) || Rf.teams.find(t => E.key(t.team).indexOf(E.key(name)) >= 0);
    if (!calc) throw new Error('No team called ' + name);
    const team = calc.team, head = Rf.table[0] || [], row = Rf.table.find(r => r[1] === team), stats = {};
    if (row) head.forEach((k, i) => { if (k && i < 22) stats[k] = row[i]; });
    const rt = (Rf.ratings.teams || {})[team];
    const form = E.resultsOf(calc).slice(0, 6).map(s => ({ score: s[0] + '–' + s[1], r: s[0] > s[1] ? 'W' : s[0] < s[1] ? 'L' : 'D' }));
    const pl = Rf.players.filter(x => x.team === team);
    const out = pl.filter(x => x.status && x.status !== 'Available').map(x => ({ name: x.name, status: x.status, chance: x.chance === '' ? '' : fmtPct0(x.chance), news: x.news, mins: x.mins }));
    const top = pl.slice().sort((a, b) => (b.goals + b.assists) - (a.goals + a.assists) || b.xg - a.xg).slice(0, 6);
    const bets = L.bets().filter(b => b.match && (b.match.home === team || b.match.away === team)).map(b => ({ tab: b.id, match: b.match.home + ' v ' + b.match.away }));
    return { team, stats, rating: rt ? [team, rt.att.toFixed(2), rt.def.toFixed(2), rt.overall.toFixed(2)] : null, form, out, top, bets };
  };
  /** Every bet on one match, for the match screen's bet cards and bottom bar. */
  R_.fixture = p => {
    const b = L.bet(p.tab);
    const all = [b].concat(twinsOf(b)).sort((x, y) => String(x.id).localeCompare(String(y.id), undefined, { numeric: true }));
    return {
      home: b.match.home, away: b.match.away, tabs: all.map(x => x.id),
      bets: all.map(x => {
        const v = builderView(x), K = computeBuilder(x), legs = v.legs.filter(l => l.type);
        return { tab: x.id, stake: v.money.stake, odds: v.money.odds, free: v.money.free, ret: v.money.ret, chance: v.money.chanceNow, banner: v.banner, outcome: K.outcome,
          cashed: v.money.cashed, legs: legs.map(l => ({ desc: l.desc, status: l.status })), onTrack: legs.filter(l => /^(won|winning)$/.test(l.status)).length, n: legs.length };
      })
    };
  };
  L.reads = R_;

  /* ================= writes ================= */
  const W_ = {};
  const nextId = kind => { let mx = 0; Object.keys(S.docs).forEach(id => { const m = id.match(new RegExp('^' + kind + ' (\\d+)$')); if (m) mx = Math.max(mx, Number(m[1])); }); return kind + ' ' + (mx + 1); };
  const evId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  W_.newBuilder = async p => {
    const teams = R_.teams();
    if (teams.length && (teams.indexOf(p.home) < 0 || teams.indexOf(p.away) < 0)) throw new Error('Pick both teams from the list');
    if (p.home === p.away) throw new Error('Pick two different teams');
    const id = nextId('Builder');
    const ko = p.kickoff ? new Date(p.kickoff) : null;
    await put({ id, type: 'builder', createdAt: new Date().toISOString(), date: dayKey(ko && !isNaN(ko) ? ko : new Date()), match: { home: p.home, away: p.away, kickoff: ko && !isNaN(ko) ? ko.toISOString() : '', referee: '' },
      legs: [], stake: '', odds: '', ghost: false, free: false, cashout: {}, lineups: { home: { xi: [], subs: [], nums: {} }, away: { xi: [], subs: [], nums: {} } }, events: [], clock: {}, heartbeat: [] });
    const tw = twinsOf(L.bet(id));
    if (tw.length) await mirror(tw[0], 'join');
    return { tab: id, linked: tw.map(t => t.id) };
  };
  /** Fixes the teams or kick-off of a builder that hasn't started. Moving it onto a match you already follow joins it to that match. */
  W_.editMatch = async p => {
    const b = L.bet(p.tab);
    if (b.type !== 'builder' || b.legacy) throw new Error('Only bet builders can be changed here');
    if ((b.clock && b.clock.ko) || (b.events || []).length) throw new Error('This match has kicked off, so its teams and kick-off are fixed. Reset the clock on the Match tab first.');
    const teams = R_.teams(), home = p.home || b.match.home, away = p.away || b.match.away;
    if (teams.length && (teams.indexOf(home) < 0 || teams.indexOf(away) < 0)) throw new Error('Pick both teams from the list');
    if (home === away) throw new Error('Pick two different teams');
    const ko = p.kickoff ? new Date(p.kickoff) : null;
    if (!ko || isNaN(ko)) throw new Error('Enter the kick-off date and time');
    const oldH = b.match.home, oldA = b.match.away, teamsChanged = home !== oldH || away !== oldA;
    (b.legs || []).forEach(l => { if (l.pick === oldH) l.pick = home; else if (l.pick === oldA) l.pick = away; });
    if (teamsChanged) { b.lineups = { home: { xi: [], subs: [], nums: {} }, away: { xi: [], subs: [], nums: {} } }; delete b.shape; b.match.referee = ''; }
    b.match.home = home; b.match.away = away; b.match.kickoff = ko.toISOString(); b.date = dayKey(ko);
    delete b.feed; delete b.suggested; delete b.suggestedLocked;
    await put(b);
    const tw = twinsOf(b);
    if (tw.length) await mirror(tw[0], 'join');
    return { saved: true, linked: tw.map(t => t.id) };
  };
  W_.legs = async p => {
    const b = L.bet(p.tab);
    const old = b.legs || [];
    b.legs = (p.legs || []).slice(0, 10).map(l => {
      const nl = { type: l.type, pick: l.pick, line: l.line === '' || l.line == null ? '' : Number(l.line), superSub: E.isPlayerType(l.type) ? !!l.superSub : false };
      // An unchanged leg keeps its frozen kick-off chance and, for imported bets, the sheet's result.
      const same = old.find(o => o.type === nl.type && o.pick === nl.pick && String(o.line ?? '') === String(nl.line) && !!o.superSub === nl.superSub);
      if (same) { if ('model' in same) nl.model = same.model; if ('final' in same) nl.final = same.final; }
      return nl;
    });
    if (p.stake !== undefined) b.stake = p.stake === '' ? '' : Number(p.stake);
    if (p.odds !== undefined) b.odds = String(p.odds || '');
    if (p.ghost !== undefined) b.ghost = !!p.ghost;
    if (p.free !== undefined) b.free = !!p.free;
    const refChanged = p.referee !== undefined && String(p.referee || '') !== String(b.match.referee || '');
    if (p.referee !== undefined) b.match.referee = String(p.referee || '');
    await put(b);
    if (refChanged) await mirror(b, 'referee');
    return { saved: b.legs.length };
  };
  W_.cashout = async p => {
    const b = L.bet(p.tab);
    b.cashout = b.cashout || {};
    if (p.offer !== undefined) b.cashout.offer = p.offer === '' ? null : Number(p.offer);
    if (p.cashed !== undefined) b.cashout.cashed = p.cashed === '' ? null : Number(p.cashed);
    await put(b);
    return { review: b.type === 'acca' ? accaView(b).money.review : builderView(b).money.review };
  };
  W_.lineup = async p => {
    const b = L.bet(p.tab);
    const used = side => new Set((b.events || []).filter(e => e.side === side).flatMap(e => [e.player, e.assist, e.on, e.off]).filter(Boolean));
    ['home', 'away'].forEach(k => {
      const s = k === 'home' ? 'h' : 'a', inc = p[k];
      if (!inc) return;
      const names = new Set((inc.xi || []).concat(inc.subs || []));
      const lost = [...used(s)].filter(n => !names.has(n));
      if (lost.length) throw new Error(lost[0] + ' has events logged against him, so he can\'t be taken out of the line-up. Delete those entries first.');
      const lu = b.lineups[k] || (b.lineups[k] = { nums: {} });
      lu.xi = (inc.xi || []).slice(0, 11); lu.subs = (inc.subs || []).slice(0, 9);
      lu.nums = lu.nums || {};
    });
    if (p.shape) {
      b.shape = { home: p.shape.home, away: p.shape.away, source: p.shape.source };
      ['home', 'away'].forEach(k => {
        const sh = p.shape[k]; if (!sh) return;
        const nums = b.lineups[k].nums || (b.lineups[k].nums = {});
        (sh.rows || []).flat().concat(sh.subs || []).forEach(x => { if (x && x.name && x.num) nums[x.name] = String(x.num); });
      });
    }
    await put(b);
    await mirror(b, 'lineup');
    return { saved: true, linked: twinsOf(b).map(t => t.id) };
  };

  /** Freezes the pre-match model, leg chances and suggestions at kick-off, so the Leg tracker grades what was suggested. */
  function lockAtKickoff(b) {
    if (b.locked && E.isNum(b.locked.xgH)) return;
    const ctx = ctxFor(Object.assign({}, b, { clock: {} , status: 'Not started' }));
    if (!ctx.model) return;
    const m = ctx.model;
    b.locked = { xgH: m.xgH, xgA: m.xgA, cornersH: m.cornersH, cornersA: m.cornersA, yellowsH: m.yellowsH, yellowsA: m.yellowsA, refFactor: m.refFactor, baseH: m.baseH, baseA: m.baseA };
    (b.legs || []).forEach(l => { l.model = E.legModel(l, ctx); });
    b.suggested = E.suggest(ctx).slice(0, 6).map(x => ({ type: x.type, pick: x.pick, line: x.line, chance: x.chance, fair: E.fair(x.chance), why: x.why }));
    b.suggestedLocked = true;
  }
  /** Half time is often tapped late, so it gives way to the real start of the second half, never the other way round. */
  function tidyClock(c) {
    if (c.sh && c.ht > c.sh) c.ht = c.sh;
    if (c.ht && c.ko > c.ht) c.ko = c.ht - 45 * 60000;
  }
  W_.clock = async p => {
    const b = L.bet(p.tab), c = b.clock || {};
    let now = Number(p.at) || Date.now();
    if (Math.abs(now - Date.now()) > 3 * 3600e3) now = Date.now();
    switch (p.phase) {
      case 'ko': lockAtKickoff(b); b.clock = { ko: now }; b.status = 'Underway'; break;
      case 'ht': if (!c.ko) throw new Error('Start the match first'); c.ht = now; b.clock = c; break;
      case 'sh': if (!c.ht) throw new Error('Tap Half time first'); c.sh = now; tidyClock(c); b.clock = c; break;
      case 'nudge': {
        const k = c.ft ? '' : c.sh ? 'sh' : c.ht ? '' : c.ko ? 'ko' : '';
        if (!k) throw new Error('The clock is not running');
        c[k] = Math.min(Date.now(), c[k] - Number(p.mins) * 60000);
        tidyClock(c); b.clock = c; break;
      }
      /* The slider: the minute on the TV clock now, in the half being played. */
      case 'set': {
        const second = p.half === '2h', m = Number(p.minute);
        if (!isFinite(m)) throw new Error('Pick a minute first');
        if (c.ft) throw new Error('The match is over. Reopen it first');
        if (!c.ko) { lockAtKickoff(b); b.status = 'Underway'; }
        const t = Date.now() - Math.max(0, m - (second ? 45 : 0)) * 60000;
        if (second) { c.sh = t; if (!c.ht) c.ht = t; if (!c.ko) c.ko = t - 62 * 60000; } else c.ko = t;
        tidyClock(c); b.clock = c; break;
      }
      case 'added': c.added = Number(p.mins) || ''; b.clock = c; break;
      case 'ft': c.ft = now; b.clock = c; b.status = 'Ended'; settleBuilder(b); break;
      case 'reopen': delete c.ft; b.clock = c; b.status = 'Underway'; delete b.settledAt; break;
      case 'reset': b.clock = {}; b.status = 'Not started'; delete b.locked; delete b.suggestedLocked; (b.legs || []).forEach(l => delete l.model); b.heartbeat = []; break;
      default: throw new Error('Unknown clock phase');
    }
    await put(b);
    await mirror(b, p.phase);
    return b.clock;
  };
  function settleBuilder(b) {
    b.settledAt = new Date().toISOString();
    const K = computeBuilder(b);
    (b.suggested || []).forEach(s => {
      const l = { type: s.type, pick: s.pick, line: s.line, superSub: false };
      s.result = E.legStatus(b, l, K.st, 'Ended');
      if (E.isPlayerType(s.type) && !E.playerCounts(b, K.st, l)) s.result = 'void';
    });
  }


  /* ----- one match, several bets: builders on the same game share one match feed, and accas with that game take its score ----- */
  const feedKey = b => b.match.home + '|' + b.match.away + '|' + b.date;
  function twinsOf(b) {
    if (!b || b.type !== 'builder' || b.legacy || !b.match || !b.match.home) return [];
    return L.bets().filter(x => x.id !== b.id && x.type === 'builder' && !x.legacy && x.match && x.match.home === b.match.home && x.match.away === b.match.away && x.date === b.date);
  }
  function accaFixture(a, b) {
    if (a.type !== 'acca' || a.legacy) return null;
    return (a.fixtures || []).find(f => f.home === b.match.home && f.away === b.match.away && (f.ko ? dayKey(f.ko) === b.date : a.date === b.date)) || null;
  }
  const accasFor = b => b && b.type === 'builder' && !b.legacy && b.match && b.match.home ? L.bets().filter(a => accaFixture(a, b)) : [];
  /** The builder that feeds an acca game, if there is one. */
  function feederOf(a, f) {
    return L.bets().filter(b => b.type === 'builder' && !b.legacy && b.match && b.match.home === f.home && b.match.away === f.away && accaFixture(a, b) === f)
      .sort((x, y) => String(x.id).localeCompare(String(y.id), undefined, { numeric: true }))[0] || null;
  }
  const evSig = e => [e.kind, e.side, e.player || '', e.assist || '', e.on || '', e.off || '', String(e.minute || '').replace(/'+$/, '')].join('|');
  const luSize = x => ['home', 'away'].reduce((n, k) => n + (((x.lineups || {})[k] || {}).xi || []).length, 0);

  /** The first time two bets on one match meet, their logs are merged so nothing either had is lost. After that the bet you update leads. */
  async function joinFeed(b, tw) {
    const key = feedKey(b);
    if (![b].concat(tw).some(x => x.feed !== key)) return;
    const all = (b.events || []).slice(), seen = new Set(all.map(evSig));
    tw.forEach(t => (t.events || []).forEach(e => { const g = evSig(e); if (!seen.has(g)) { seen.add(g); all.push(clone(e)); } }));
    b.events = all.sort((x, y) => x.t - y.t);
    const best = [b].concat(tw).reduce((a, x) => luSize(x) > luSize(a) ? x : a, b);
    if (best !== b) { b.lineups = clone(best.lineups); if (best.shape) b.shape = clone(best.shape); }
    ['home', 'away'].forEach(k => { const lu = b.lineups[k] || (b.lineups[k] = { xi: [], subs: [], nums: {} }); lu.nums = lu.nums || {}; tw.forEach(t => Object.assign(lu.nums, Object.assign({}, ((t.lineups || {})[k] || {}).nums || {}, lu.nums))); });
    if (!(b.clock && b.clock.ko)) { const c = tw.find(x => x.clock && x.clock.ko); if (c) { lockAtKickoff(b); b.clock = clone(c.clock); b.status = c.status; if (b.clock.ft && !b.settledAt) settleBuilder(b); } }
    if (!b.match.referee) { const r = tw.find(x => x.match.referee); if (r) b.match.referee = r.match.referee; }
    b.feed = key;
    await put(b);
  }

  /** Copies the match (line-ups, clock, log, referee) from b to every other bet on the same game. Each bet keeps its own legs, money, chances and settlement. */
  async function mirror(b, phase) {
    if (!b || b.type !== 'builder' || b.legacy || !b.match || !b.match.home) return;
    const tw = twinsOf(b);
    if (tw.length && phase !== 'reset') await joinFeed(b, tw);
    const key = feedKey(b);
    for (const t of tw) {
      t.events = clone(b.events || []);
      t.lineups = clone(b.lineups || { home: { xi: [], subs: [], nums: {} }, away: { xi: [], subs: [], nums: {} } });
      if (b.shape) t.shape = clone(b.shape); else delete t.shape;
      if (b.match.referee) t.match.referee = b.match.referee;
      if (b.match.kickoff && !t.match.kickoff) t.match.kickoff = b.match.kickoff;
      const c = clone(b.clock || {});
      if (phase === 'reset') { delete t.locked; delete t.suggestedLocked; (t.legs || []).forEach(l => delete l.model); t.heartbeat = []; delete t.settledAt; }
      else if (c.ko) lockAtKickoff(t);
      t.clock = c; t.status = b.status;
      if (c.ft) { if (phase === 'ft' || !t.settledAt) settleBuilder(t); } else delete t.settledAt;
      t.feed = key;
      await put(t);
      try { heartbeat(t, computeBuilder(t)); } catch (e) {}
    }
    for (const a of accasFor(b)) {
      const f = accaFixture(a, b), lead = feederOf(a, f);
      if (lead && feedKey(lead) !== key) continue;
      (a.events || []).filter(e => e.src === key && e.fixture === f.id).forEach(e => {
        const k = e.side === 'h' ? 'homeScorers' : 'awayScorers', parts = String(f[k] || '').split(', ').filter(Boolean), j = parts.lastIndexOf(e.entry);
        if (j >= 0) parts.splice(j, 1);
        f[k] = parts.join(', ');
      });
      a.events = (a.events || []).filter(e => !(e.src === key && e.fixture === f.id));
      (b.events || []).filter(e => e.kind === 'goal' || e.kind === 'owngoal').forEach(e => {
        const who = e.kind === 'owngoal' ? 'Own goal' : E.surname(e.player), m = String(e.minute || '').replace(/'+$/, '');
        const entry = m && m !== '?' ? who + ' (' + m + "')" : who, k = e.side === 'h' ? 'homeScorers' : 'awayScorers';
        f[k] = f[k] ? f[k] + ', ' + entry : entry;
        a.events.push({ id: 'x' + e.id, t: e.t, kind: 'goal', fixture: f.id, side: e.side, entry, desc: 'Goal for ' + (e.side === 'h' ? f.home : f.away) + ': ' + entry, src: key });
      });
      a.events.sort((x, y) => x.t - y.t);
      const c = b.clock || {};
      f.status = c.ft ? 'Ended' : c.ko ? 'Underway' : phase === 'reset' ? 'Not started' : f.status;
      const picked = a.fixtures.filter(x => x.pick);
      if (picked.length && picked.every(x => x.status === 'Ended')) a.settledAt = a.settledAt || new Date().toISOString(); else delete a.settledAt;
      await put(a);
    }
  }
  L.twinsOf = twinsOf;

  function findName(b, side, name) {
    const lu = b.lineups[side === 'h' ? 'home' : 'away'] || {};
    if ((lu.xi || []).indexOf(name) >= 0) return 'xi';
    if ((lu.subs || []).indexOf(name) >= 0) return 'sub';
    throw new Error(name + ' is not in the ' + (side === 'h' ? b.match.home : b.match.away) + ' line-up');
  }
  W_.event = async p => {
    const b = L.bet(p.tab), side = p.side === 'h' ? 'h' : 'a', minute = String(p.minute || '').trim() || '?';
    const e = { id: evId(), t: Date.now(), kind: p.kind === 'card' ? 'yellow' : p.kind, side, minute };
    switch (e.kind) {
      case 'goal': findName(b, side, p.player); e.player = p.player; if (p.assist) { findName(b, side, p.assist); e.assist = p.assist; } break;
      case 'yellow': case 'red': case 'sot': findName(b, side, p.player); e.player = p.player; break;
      case 'owngoal': case 'corner': break;
      case 'sub': {
        const st = E.matchState(b);
        if (findName(b, side, p.on) !== 'sub') throw new Error(p.on + ' is not on the bench');
        if (st[side][p.on] && st[side][p.on].on) throw new Error(p.on + ' has already come on');
        const offIs = findName(b, side, p.off);
        if (offIs === 'sub' && !(st[side][p.off] && st[side][p.off].on)) throw new Error(p.off + ' has not come on yet');
        if (st[side][p.off] && st[side][p.off].off) throw new Error(p.off + ' has already gone off');
        e.on = p.on; e.off = p.off; break;
      }
      default: throw new Error('Unknown event');
    }
    b.events = (b.events || []).concat(e);
    await put(b);
    await mirror(b, 'event');
    return { desc: eventDesc(b, e), linked: twinsOf(b).map(t => t.id) };
  };
  W_.undo = async p => {
    const b = L.bet(p.tab);
    if (!(b.events || []).length) throw new Error('Nothing to undo');
    if (b.type === 'acca') { const l = b.events[b.events.length - 1]; if (l.src) throw new Error(fedMsg(b, l)); }
    const e = b.events.pop();
    await put(b);
    await mirror(b, 'event');
    return { undone: b.type === 'acca' ? e.desc : eventDesc(b, e) };
  };
  W_.editEvent = async p => {
    const b = L.bet(p.tab);
    const i = (b.events || []).findIndex(e => String(e.t) === String(p.t));
    if (i < 0) throw new Error('That entry is no longer in the log');
    const e = b.events[i];
    if (b.type === 'acca' && e.src) throw new Error(fedMsg(b, e));
    if (p.op === 'minute') {
      const m = String(p.minute || '').trim().replace(/'+$/, '');
      if (!m) throw new Error('Enter the new minute');
      e.minute = m + "'";
      if (b.type === 'acca') e.desc = e.desc.replace(/\(([^)]*)\)$/, '(' + e.minute + ')');
      await put(b);
      await mirror(b, 'event');
      return { done: 'Changed: ' + (b.type === 'acca' ? e.desc : eventDesc(b, e)) };
    }
    if (e.kind === 'sub') {
      const later = b.events.slice(i + 1).some(x => x.side === e.side && (x.player === e.on || x.assist === e.on || x.off === e.on));
      if (later) throw new Error(E.surname(e.on) + ' has later entries. Delete those first.');
    }
    if (b.type === 'acca' && e.fixture) {
      const f = b.fixtures.find(x => x.id === e.fixture);
      if (f) { const k = e.side === 'h' ? 'homeScorers' : 'awayScorers'; const parts = String(f[k] || '').split(', '); const j = parts.lastIndexOf(e.entry); if (j >= 0) parts.splice(j, 1); f[k] = parts.join(', '); }
    }
    b.events.splice(i, 1);
    await put(b);
    await mirror(b, 'event');
    return { done: 'Deleted: ' + (b.type === 'acca' ? e.desc : eventDesc(b, e)) };
  };
  W_.deleteDraft = async p => {
    const b = L.bet(p.tab);
    const empty = b.type === 'acca' ? !(b.fixtures || []).some(f => f.pick) && !E.num(b.stake) : !(b.legs || []).length && !E.num(b.stake);
    if (!empty) throw new Error('Only bets with no legs and no stake can be deleted');
    delete S.docs[b.id];
    S.dirty.delete(b.id);
    await kvSet('doc:' + b.id, { id: b.id, deleted: true });
    try { await L.remote('deleteDoc', { id: b.id }); } catch (e) {}
    return { deleted: true };
  };
  W_.stakeLimit = async p => { const s = L.settings(); s.weeklyLimit = Number(p.limit) || 0; await put(s); return { saved: true }; };

  /* ----- accas ----- */
  function checkFixtures(rows) {
    if (!rows.length) throw new Error('Add at least one game');
    const teams = R_.teams();
    rows.forEach(r => {
      if (teams.length && (teams.indexOf(r.home) < 0 || teams.indexOf(r.away) < 0)) throw new Error('Pick the teams from the list');
      if (r.home === r.away) throw new Error(r.home + ' cannot play itself');
    });
  }
  const toFixtures = (rows, date) => rows.slice(0, 12).sort((a, b) => String(a.ko || '').localeCompare(String(b.ko || ''))).map((r, i) => {
    let ko = r.ko ? new Date(r.ko) : null;
    if (ko && isNaN(ko)) ko = null;
    if (!ko && r.time && date) ko = new Date(date + 'T' + r.time);
    return { id: 'f' + (i + 5), row: i + 5, home: r.home, away: r.away, ko: ko ? ko.toISOString() : '', pick: r.pick || '', odds: r.odds || '', status: 'Not started', homeScorers: '', awayScorers: '', settled: false };
  });
  W_.newAcca = async p => {
    const rows = (p.fixtures || []).filter(r => r && r.home);
    checkFixtures(rows);
    const id = nextId('Acca');
    const fx = toFixtures(rows);
    const d = p.date ? new Date(p.date) : fx[0].ko ? new Date(fx[0].ko) : new Date();
    await put({ id, type: 'acca', createdAt: new Date().toISOString(), date: dayKey(d), fixtures: fx, stake: '', odds: '', free: false, cashout: {}, events: [] });
    return { tab: id };
  };
  W_.accaSlip = async p => {
    const b = L.bet(p.tab);
    if (p.rewrite) {
      if ((b.fixtures || []).some(f => f.status && f.status !== 'Not started')) throw new Error('Games have kicked off, so the fixtures are locked. You can still change the stake and odds.');
      const rows = (p.rows || []).filter(r => r && r.home);
      checkFixtures(rows);
      const old = b.fixtures || [];
      b.fixtures = toFixtures(rows).map(f => { const o = old.find(x => x.home === f.home && x.away === f.away); return o && !f.pick ? Object.assign(f, { pick: o.pick, odds: o.odds }) : f; });
    } else if (p.picks) {
      p.picks.forEach(x => {
        const f = b.fixtures.find(y => Number(y.row) === Number(x.row));
        if (!f) return;
        if (['', 'Home', 'Draw', 'Away'].indexOf(x.pick || '') < 0) throw new Error('Bad pick');
        f.pick = x.pick || ''; f.odds = x.odds ? String(x.odds) : '';
      });
    }
    if (p.stake !== undefined) b.stake = p.stake === '' ? '' : Number(p.stake);
    if (p.odds !== undefined) b.odds = String(p.odds || '');
    if (p.free !== undefined) b.free = !!p.free;
    await put(b);
    return { saved: true };
  };
  W_.accaEvent = async p => {
    const b = L.bet(p.tab), f = b.fixtures.find(x => Number(x.row) === Number(p.row));
    if (!f) throw new Error('Bad fixture row');
    const lead = feederOf(b, f);
    if (lead) throw new Error(f.home + ' v ' + f.away + ' is being followed in ' + lead.id + ', so its goals come from there. Log the goal in ' + lead.id + '.');
    const who = String(p.scorer || '').trim() || 'Goal', minute = String(p.minute || '').trim();
    const entry = minute ? who + ' (' + minute + ')' : who, k = p.side === 'h' ? 'homeScorers' : 'awayScorers';
    f[k] = f[k] ? f[k] + ', ' + entry : entry;
    const desc = 'Goal for ' + (p.side === 'h' ? f.home : f.away) + ': ' + entry;
    b.events = (b.events || []).concat({ id: evId(), t: Date.now(), kind: 'goal', fixture: f.id, side: p.side, entry, desc });
    await put(b);
    return { desc };
  };
  W_.accaStatus = async p => {
    const b = L.bet(p.tab), f = b.fixtures.find(x => Number(x.row) === Number(p.row));
    if (!f) throw new Error('Bad fixture row');
    if (['Not started', 'Underway', 'Ended'].indexOf(p.status) < 0) throw new Error('Bad status');
    const lead = feederOf(b, f);
    if (lead) throw new Error(f.home + ' v ' + f.away + ' is being followed in ' + lead.id + ', so it kicks off and finishes there.');
    f.status = p.status;
    if (p.status === 'Ended' && b.fixtures.filter(x => x.pick).every(x => x.status === 'Ended')) b.settledAt = new Date().toISOString();
    await put(b);
    return { status: p.status };
  };
  function fedMsg(a, e) { const f = (a.fixtures || []).find(x => x.id === e.fixture), lead = f && feederOf(a, f); return 'That goal came from ' + (lead ? lead.id : 'a bet builder on the same game') + '. Change it there and the acca follows.'; }
  W_.refreshModel = async () => { const r = await L.remote('refreshModel', {}); await L.refreshRef(true); return r; };
  L.writes = W_;

  /** The app's single entry point: local when the action is local, the backend otherwise. */
  L.call = async function (action, params) {
    await L.ready();
    if (R_[action]) return clone(R_[action](params || {}));
    if (L.extraReads && L.extraReads[action]) return clone(L.extraReads[action](params || {}));
    if (W_[action]) return clone(await W_[action](params || {}));
    if (action === 'fetchLineups' && params && params.tab) {
      const b = L.bet(params.tab);
      return L.remote('fetchLineups', { home: b.match.home, away: b.match.away, kickoff: b.match.kickoff });
    }
    return L.remote(action, params);
  };
})();
