/* Bet Club model engine.
 * A line-by-line translation of the Google Sheet's Builder and Acca template formulas,
 * so the app can work out every chance itself. Pure functions: no storage, no screen.
 * Works in the browser (window.BCE) and in node (module.exports) for the tests.
 */
(function (root) {
  'use strict';
  const E = {};

  /* ---------- small helpers ---------- */
  const num = x => {
    if (typeof x === 'number') return isFinite(x) ? x : null;
    if (x === null || x === undefined || x === '') return null;
    const s = String(x).replace(/[£,\s]/g, '');
    const pc = /%$/.test(s);
    const n = parseFloat(s.replace(/[%x]/g, ''));
    return isNaN(n) ? null : pc ? n / 100 : n;
  };
  E.num = num;
  const isNum = x => typeof x === 'number' && isFinite(x);
  E.isNum = isNum;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  E.pct0 = p => isNum(p) ? Math.round(p * 100) + '%' : '';
  E.pct1 = p => isNum(p) ? (p * 100).toFixed(1) + '%' : '';
  E.money = x => isNum(x) ? '£' + x.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '';
  E.round1 = x => isNum(x) ? x.toFixed(1) : '';

  function pmf(k, l) {
    if (l <= 0) return k === 0 ? 1 : 0;
    let p = Math.exp(-l);
    for (let i = 1; i <= k; i++) p *= l / i;
    return p;
  }
  function cdf(k, l) { let s = 0; for (let i = 0; i <= k; i++) s += pmf(i, l); return Math.min(1, s); }
  E.pmf = pmf; E.cdf = cdf;

  /* ---------- names ---------- */
  // Same replacements as the sheet's AK4:AL22 table, applied to lower-case text.
  const ACC = [[/[áàâäãåāă]/g, 'a'], [/[éèêëēėęě]/g, 'e'], [/[íìîïīı]/g, 'i'], [/[óòôöõøō]/g, 'o'], [/[úùûüūů]/g, 'u'], [/[ýÿ]/g, 'y'],
    [/[ñńň]/g, 'n'], [/[çćč]/g, 'c'], [/[šśş]/g, 's'], [/[žźż]/g, 'z'], [/[ł]/g, 'l'], [/[đð]/g, 'd'], [/[ř]/g, 'r'], [/[ť]/g, 't'],
    [/[ğ]/g, 'g'], [/[ß]/g, 'ss'], [/[æ]/g, 'ae'], [/[œ]/g, 'oe'], [/[’'`]/g, '']];
  E.key = s => ACC.reduce((a, r) => a.replace(r[0], r[1]), String(s || '').trim().toLowerCase());
  E.surnameKey = k => { const m = String(k).match(/([^ ]+)$/); return m ? m[1] : k; };
  E.surname = n => String(n || '').split(' ').pop();

  const CODES = { 'Manchester United': 'MUN', 'Manchester City': 'MCI', 'Aston Villa': 'AVL', 'Crystal Palace': 'CRY', 'Brighton & Hove Albion': 'BHA', 'Nottingham Forest': 'NFO', 'Tottenham Hotspur': 'TOT', 'Newcastle United': 'NEW', 'West Ham United': 'WHU' };
  E.code = t => t ? (CODES[t] || String(t).slice(0, 3).toUpperCase()) : '';

  /* ---------- odds ---------- */
  const ODDS = [['1/20', .05], ['1/16', .0625], ['1/12', .083333], ['1/10', .1], ['1/9', .111111], ['1/8', .125], ['1/7', .142857], ['1/6', .166667], ['1/5', .2], ['2/9', .222222], ['1/4', .25], ['2/7', .285714], ['3/10', .3], ['1/3', .333333], ['4/11', .363636], ['2/5', .4], ['4/9', .444444], ['1/2', .5], ['8/15', .533333], ['4/7', .571429], ['8/13', .615385], ['4/6', .666667], ['8/11', .727273], ['4/5', .8], ['5/6', .833333], ['10/11', .909091], ['evens', 1], ['11/10', 1.1], ['6/5', 1.2], ['5/4', 1.25], ['11/8', 1.375], ['6/4', 1.5], ['13/8', 1.625], ['7/4', 1.75], ['15/8', 1.875], ['2/1', 2], ['9/4', 2.25], ['5/2', 2.5], ['11/4', 2.75], ['3/1', 3], ['10/3', 3.333333], ['7/2', 3.5], ['4/1', 4], ['9/2', 4.5], ['5/1', 5], ['11/2', 5.5], ['6/1', 6], ['13/2', 6.5], ['7/1', 7], ['15/2', 7.5], ['8/1', 8], ['9/1', 9], ['10/1', 10], ['11/1', 11], ['12/1', 12], ['14/1', 14], ['16/1', 16], ['20/1', 20], ['25/1', 25], ['33/1', 33], ['40/1', 40], ['50/1', 50], ['66/1', 66], ['100/1', 100]];
  /** Profit per £1 from fractional odds text ("5/2", "evens", "6.57/1"). */
  E.frac = t => {
    t = String(t == null ? '' : t).trim().toLowerCase();
    if (!t) return null;
    if (t === 'evens' || t === 'evs' || t === 'even') return 1;
    const i = t.indexOf('/');
    if (i < 0) return null;
    const a = parseFloat(t.slice(0, i)), b = parseFloat(t.slice(i + 1));
    return isNaN(a) || isNaN(b) || !b ? null : a / b;
  };
  E.implied = t => { const f = E.frac(t); return isNum(f) ? 1 / (f + 1) : null; };
  E.potential = (stake, odds, free) => { const f = E.frac(odds), s = num(stake); return isNum(s) && isNum(f) ? s * (f + (free ? 0 : 1)) : null; };
  /** Nearest standard fractional price to a chance, like the sheet's Odds table lookup. */
  E.fair = p => {
    if (!isNum(p)) return '';
    if (p <= 0.005) return '100/1+';
    const x = (1 - p) / p, v = ODDS.map(o => o[1]);
    let lo = null, hi = null;
    v.forEach(y => { if (y <= x && (lo === null || y > lo)) lo = y; if (y >= x && (hi === null || y < hi)) hi = y; });
    if (lo === null) lo = Math.min(...v);
    if (hi === null) hi = Math.max(...v);
    const pick = x - lo <= hi - x ? lo : hi;
    return ODDS.find(o => o[1] === pick)[0];
  };
  /** Decimal-style "x/1" odds from a combined chance, used for totals. */
  E.read = p => !isNum(p) ? '' : p >= 0.75 ? 'Strong' : p >= 0.6 ? 'Likely' : p >= 0.45 ? 'Even' : p >= 0.3 ? 'Outside chance' : 'Long shot';

  /* ---------- reference data ---------- */
  // ref = { ratings: { base, homeAdv, teams: { name: { att, def, overall, games } } },
  //         teams: [ { team, P, W, D, L, GF, GA, gpg, btts, o25, o35, scoredIn, cleanSheet, xg, corners, yellows, reds, fouls, results } ],
  //         players: [ { name, key, shortKey, team, pos, status, chance, news, apps, starts, mins, goals, assists, yellows, reds, xg, xa, gamesScored, gamesGA, gamesBooked, gamesSB } ],
  //         referees: [ { name, games, cards, factor } ] }
  E.teamRow = (ref, t) => (ref.teams || []).find(r => r.team === t) || null;
  E.refFactor = (ref, name) => {
    if (!name) return 1;
    const r = (ref.referees || []).find(x => x.name === name);
    const f = r ? num(r.factor) : null;
    return isNum(f) ? f : 1;
  };

  /** Pre-match expected goals, corners and yellows (the sheet's AD12:AD19). */
  E.matchInputs = (ref, home, away, referee) => {
    const h = E.teamRow(ref, home), a = E.teamRow(ref, away);
    if (!h || !a) return null;
    const R = ref.ratings || {}, T = R.teams || {};
    let xgH = null, xgA = null;
    if (T[home] && T[away] && isNum(R.base) && isNum(R.homeAdv)) {
      xgH = R.base * R.homeAdv * T[home].att * T[away].def;
      xgA = R.base * T[away].att * T[home].def;
    }
    const all = ref.teams || [];
    const L = all.reduce((s, r) => s + (r.GF || 0), 0) / Math.max(1, all.reduce((s, r) => s + (r.P || 0), 0));
    const old = (att, dfn, mult) => {
      const k = 5, Ph = att.P, Pa = dfn.P;
      const ah = (att.GF / Ph + att.xg) / 2, da = dfn.GA / Pa;
      const A = (Ph * ah + k * L) / (Ph + k), D = (Pa * da + k * L) / (Pa + k);
      return A * D / L * mult;
    };
    if (!isNum(xgH)) xgH = old(h, a, 1.1);
    if (!isNum(xgA)) xgA = old(a, h, 0.9);
    const rf = E.refFactor(ref, referee);
    return {
      xgH, xgA,
      baseH: (h.GF / h.P + h.xg) / 2, baseA: (a.GF / a.P + a.xg) / 2,
      cornersH: h.corners, cornersA: a.corners,
      yellowsH: h.yellows * rf, yellowsA: a.yellows * rf,
      refFactor: rf
    };
  };

  /** 11 x 11 score grid with the Dixon-Coles low-score tweak (rho -0.1), normalised. */
  E.grid = (h, a) => {
    const r = -0.1, g = [];
    let s = 0;
    for (let i = 0; i <= 10; i++) {
      g.push([]);
      for (let j = 0; j <= 10; j++) {
        let adj = 1;
        if (i === 0 && j === 0) adj = 1 - h * a * r;
        else if (i === 0 && j === 1) adj = 1 + h * r;
        else if (i === 1 && j === 0) adj = 1 + a * r;
        else if (i === 1 && j === 1) adj = 1 - r;
        const v = pmf(i, h) * pmf(j, a) * adj;
        g[i].push(v); s += v;
      }
    }
    return g.map(row => row.map(v => v / s));
  };
  const gsum = (g, f) => { let s = 0; for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) if (f(i, j)) s += g[i][j]; return s; };
  E.gsum = gsum;
  /** Chance home count beats away count, plain Poisson up to 25 (the sheet's "ck"). */
  E.beats = (h, a) => { let s = 0; for (let i = 0; i <= 25; i++) for (let j = 0; j < i; j++) s += pmf(i, h) * pmf(j, a); return s; };

  /** Everything the scouting report and the legs need before kick-off. */
  E.matchModel = (ref, home, away, referee, locked) => {
    const fresh = E.matchInputs(ref, home, away, referee);
    const inp = locked && isNum(locked.xgH) ? Object.assign({ refFactor: 1, baseH: locked.xgH, baseA: locked.xgA }, fresh || {}, locked) : fresh;
    if (!inp) return null;
    const g = E.grid(inp.xgH, inp.xgA);
    const m = Object.assign({}, inp, { grid: g });
    m.pH = gsum(g, (i, j) => i > j); m.pD = gsum(g, (i, j) => i === j); m.pA = gsum(g, (i, j) => i < j);
    m.o15 = gsum(g, (i, j) => i + j > 1.5); m.o25 = gsum(g, (i, j) => i + j > 2.5); m.o35 = gsum(g, (i, j) => i + j > 3.5);
    m.btts = gsum(g, (i, j) => i > 0 && j > 0);
    m.hScores = gsum(g, i => i > 0); m.aScores = gsum(g, (i, j) => j > 0);
    const cells = [];
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) cells.push([i + '-' + j, g[i][j]]);
    m.likeliest = cells.sort((x, y) => y[1] - x[1]).slice(0, 4);
    m.cornerLine = Math.max(0.5, Math.round(inp.cornersH + inp.cornersA) - 1.5);
    m.cardLine = Math.max(0.5, Math.round(inp.yellowsH + inp.yellowsA) - 1.5);
    m.overCorners = 1 - cdf(Math.floor(m.cornerLine), inp.cornersH + inp.cornersA);
    m.overCards = 1 - cdf(Math.floor(m.cardLine), inp.yellowsH + inp.yellowsA);
    m.mostCornersSide = inp.cornersH >= inp.cornersA ? 'h' : 'a';
    m.mostCorners = inp.cornersH >= inp.cornersA ? E.beats(inp.cornersH, inp.cornersA) : E.beats(inp.cornersA, inp.cornersH);
    return m;
  };

  /* ---------- players ---------- */
  /** Every player's chances in this match (the sheet's BV20 table), best scorers first. */
  E.playerModel = (ref, home, away, m) => {
    if (!m) return [];
    const out = [];
    (ref.players || []).forEach((p, id) => {
      if ((p.team !== home && p.team !== away) || !(p.mins > 0)) return;
      const ch = p.chance === '' || p.chance === null || p.chance === undefined ? (p.status === 'Available' ? 1 : 0) : num(p.chance);
      const em = (p.apps ? Math.min(p.mins / p.apps, 90) : 0) / 90;
      const tf = Math.sqrt(p.team === home ? m.xgH / m.baseH : m.xgA / m.baseA);
      const dn = Math.max(p.mins, 270);
      const gr = (p.goals + p.xg) / 2 / dn * 90 * tf;
      const ar = (p.assists + p.xa) / 2 / dn * 90 * tf;
      const cr = (p.yellows + p.reds + 0.5) / Math.max(p.mins, 450) * 90 * m.refFactor;
      out.push({ id, name: p.name, team: p.team, score: ch * (1 - Math.exp(-gr * em)), sa: ch * (1 - Math.exp(-(gr + ar) * em)),
        card: ch * (1 - Math.exp(-cr * em)), sc: ch * (1 - Math.exp(-(gr + cr) * em)), status: p.status, chance: p.chance, mins: p.mins });
    });
    return out.sort((a, b) => b.score - a.score);
  };
  /** Finds a player in Player data by name, like the sheet's AJ column (full key, then surname). */
  E.findPlayer = (ref, home, away, name) => {
    const k = E.key(name), sk = E.surnameKey(k), ps = ref.players || [];
    const inMatch = p => p.team === home || p.team === away;
    let i = ps.findIndex(p => inMatch(p) && p.key === k);
    if (i < 0) {
      const re = new RegExp('(^| )' + sk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)');
      i = ps.findIndex(p => inMatch(p) && (p.shortKey === sk || re.test(p.key)));
    }
    return i;
  };

  /* ---------- legs ---------- */
  E.PLAYER_TYPES = ['Anytime scorer', 'To score or assist', 'To be carded', 'To score or be carded', 'Shots on target'];
  E.isPlayerType = t => E.PLAYER_TYPES.indexOf(t) >= 0;
  E.describe = (l) => {
    const t = l.type, P = l.pick, ln = l.line;
    if (!t || !P) return '';
    const has = ln !== '' && ln !== null && ln !== undefined;
    const map = {
      'Anytime scorer': P + ' to score', 'To score or assist': P + ' to score or assist', 'To be carded': P + ' to be carded',
      'To score or be carded': P + ' to score or be carded', 'Shots on target': P + ' ' + (has ? ln + '+ ' : '') + 'shots on target',
      'Match result': String(P).toLowerCase() === 'draw' ? 'Draw' : P + ' to win', 'Both teams score': 'Both teams to score: ' + String(P).toLowerCase(),
      'Total goals': P + ' ' + ln + ' goals', 'Team goals': P + ' over ' + ln + ' goals', 'Total corners': P + ' ' + ln + ' corners',
      'Total cards': P + ' ' + ln + ' cards', 'Most corners': P + ' most corners', 'Most cards': P + ' most cards'
    };
    return (map[t] || P) + (l.superSub ? ' (super sub)' : '');
  };
  /** Line, under/over and which side a leg is about, worked out from its pick like the sheet does. */
  E.legParts = (l, home, away) => {
    const P = E.key(l.pick);
    const lineN = num(l.line);
    let lineV = isNum(lineN) ? lineN : null;
    if (lineV === null) { const mm = P.match(/[0-9]+(?:[.][0-9]+)?/); if (mm) lineV = parseFloat(mm[0]); }
    const un = P.indexOf('under') >= 0;
    let side = '';
    if (/(^| )home( |$)/.test(P) || (home && P.indexOf(home.toLowerCase()) >= 0)) side = 'h';
    else if (/(^| )away( |$)/.test(P) || (away && P.indexOf(away.toLowerCase()) >= 0)) side = 'a';
    else if (P === 'draw') side = 'd';
    return { P, lineV, un, side };
  };

  /** Model chance before kick-off (the sheet's S column). */
  E.legModel = (l, ctx) => {
    const m = ctx.model;
    if (!l.type || !l.pick || !m) return null;
    const { P, lineV, un, side } = E.legParts(l, ctx.home, ctx.away);
    const g = m.grid, t = l.type, flip = x => un ? 1 - x : x;
    const pl = key => {
      const id = E.findPlayer(ctx.ref, ctx.home, ctx.away, l.pick);
      const r = (ctx.players || []).find(x => x.id === id);
      return r ? r[key] : null;
    };
    switch (t) {
      case 'Match result': return side === 'h' ? m.pH : side === 'a' ? m.pA : side === 'd' ? m.pD : null;
      case 'Both teams score': return P === 'no' ? 1 - m.btts : m.btts;
      case 'Total goals': return lineV === null ? null : flip(gsum(g, (i, j) => i + j > lineV));
      case 'Team goals': return lineV === null || !(side === 'h' || side === 'a') ? null : side === 'h' ? gsum(g, i => i > lineV) : gsum(g, (i, j) => j > lineV);
      case 'Most corners': return side === 'h' ? E.beats(m.cornersH, m.cornersA) : side === 'a' ? E.beats(m.cornersA, m.cornersH) : null;
      case 'Most cards': return side === 'h' ? E.beats(m.yellowsH, m.yellowsA) : side === 'a' ? E.beats(m.yellowsA, m.yellowsH) : null;
      case 'Total corners': return lineV === null ? null : flip(1 - cdf(Math.floor(lineV), m.cornersH + m.cornersA));
      case 'Total cards': return lineV === null ? null : flip(1 - cdf(Math.floor(lineV), m.yellowsH + m.yellowsA));
      case 'Anytime scorer': return pl('score');
      case 'To score or assist': return pl('sa');
      case 'To be carded': return pl('card');
      case 'To score or be carded': return pl('sc');
      default: return null;
    }
  };

  /* ---------- the match as it stands, from the logged events ---------- */
  /** Folds a bet's events into per-player counts, scores, corners, cards and who replaced whom. */
  E.matchState = (bet) => {
    const st = { h: {}, a: {}, goals: { h: 0, a: 0 }, og: { h: 0, a: 0 }, corners: { h: 0, a: 0 }, cards: { h: 0, a: 0 }, reds: { h: 0, a: 0 }, subs: { h: [], a: [] } };
    const P = (s, n) => st[s][n] || (st[s][n] = { g: [], a: [], sot: [], y: [], r: [], off: null, by: null, on: null, for: null });
    (bet.events || []).forEach(e => {
      const s = e.side === 'h' || e.side === 'home' ? 'h' : 'a', mn = e.minute || '';
      switch (e.kind) {
        case 'goal': P(s, e.player).g.push(mn); st.goals[s]++; if (e.assist) P(s, e.assist).a.push(mn); break;
        case 'owngoal': st.og[s]++; st.goals[s]++; break;
        case 'yellow': case 'card': P(s, e.player).y.push(mn); st.cards[s]++; break;
        case 'red': P(s, e.player).r.push(mn); st.cards[s]++; st.reds[s]++; break;
        case 'sot': P(s, e.player).sot.push(mn); break;
        case 'corner': st.corners[s] += e.count || 1; break;
        case 'sub': { const o = P(s, e.off), n = P(s, e.on); o.off = mn; o.by = e.on; n.on = mn; n.for = e.off; st.subs[s].push(e); break; }
      }
    });
    return st;
  };
  /** Who is on the pitch now for one side, following subs from the starting XI. */
  E.current = (bet, side) => {
    const st = E.matchState(bet), lu = (bet.lineups || {})[side === 'h' ? 'home' : 'away'] || {};
    return (lu.xi || []).map(n => { let x = n, guard = 0; while (guard++ < 6 && st[side][x] && st[side][x].by) x = st[side][x].by; return x; });
  };

  E.effectiveStatus = (bet, now) => {
    const c = bet.clock || {};
    if (c.ft || bet.status === 'Ended') return 'Ended';
    if (c.ko || bet.status === 'Underway') return 'Underway';
    const ko = bet.match && bet.match.kickoff ? Date.parse(bet.match.kickoff) : NaN;
    if (!isNaN(ko) && bet.match.kickoffTimed !== false && (now || Date.now()) >= ko) return 'Underway';
    return 'Not started';
  };
  /** Match minutes played, for the model (the sheet's AR46). */
  E.minutePlayed = (bet, now) => {
    now = now || Date.now();
    const c = bet.clock || {}, add2 = isNum(num(c.added)) ? num(c.added) : 5, add1 = 2;
    const status = E.effectiveStatus(bet, now);
    if (status === 'Not started') return 0;
    if (status === 'Ended') return 90 + add2;
    if (c.sh) return Math.min(90 + add2, 45 + (now - c.sh) / 60000);
    if (c.ht) return 45;
    if (c.ko) return Math.min(45, (now - c.ko) / 60000);
    const ko = Date.parse(bet.match.kickoff);
    if (isNaN(ko)) return 45;
    const x = (now - ko) / 60000;
    return x <= 45 + add1 ? Math.min(x, 45) : x < 60 + add1 ? 45 : Math.min(90 + add2, 45 + (x - 60 - add1));
  };
  E.timeLeft = (bet, now) => {
    const c = bet.clock || {}, tot = 90 + (isNum(num(c.added)) ? num(c.added) : 5);
    return Math.max(0, 1 - Math.min(tot, E.minutePlayed(bet, now)) / tot);
  };

  /** Counts for a player leg, adding the replacement's numbers for a super sub (the sheet's AO/AP). */
  E.playerCounts = (bet, st, l) => {
    const home = bet.match.home, away = bet.match.away;
    const k = E.key(l.pick), sk = E.surnameKey(k);
    const find = () => {
      for (const s of ['h', 'a']) {
        const lu = (bet.lineups || {})[s === 'h' ? 'home' : 'away'] || {};
        const names = (lu.xi || []).concat(lu.subs || []);
        let n = names.find(x => E.key(x) === k);
        if (!n) n = names.find(x => E.surnameKey(E.key(x)) === sk);
        if (n) return { s, n };
      }
      return null;
    };
    const f = find();
    if (!f) return null;
    const rec = st[f.s][f.n] || { g: [], a: [], sot: [], y: [], r: [] };
    const c = { side: f.s, name: f.n, g: rec.g.length, a: rec.a.length, sot: rec.sot.length, y: rec.y.length, r: rec.r.length, sub: false };
    if (l.superSub && rec.by) {
      const rr = st[f.s][rec.by];
      if (rr) { c.g += rr.g.length; c.a += rr.a.length; c.sot += rr.sot.length; c.y += rr.y.length; c.r += rr.r.length; c.sub = true; }
    }
    return c;
  };

  /** Leg status from the match so far: pending, winning, losing, won or lost (the sheet's L column). */
  E.legStatus = (bet, l, st, status) => {
    if (!l.type || !l.pick) return '';
    if (status === 'Not started') return 'pending';
    const fin = status === 'Ended', t = l.type;
    const { P, lineV, un, side } = E.legParts(l, bet.match.home, bet.match.away);
    const hg = st.goals.h, ag = st.goals.a;
    const pc = E.isPlayerType(t) ? E.playerCounts(bet, st, l) : null;
    const g = pc ? pc.g : 0, as = pc ? pc.a : 0, so = pc ? pc.sot : 0, cd = pc ? pc.y + pc.r : 0, rc = pc ? pc.r : 0;
    const achp = ok => ok ? 'won' : (fin || rc > 0) ? 'lost' : 'losing';
    const ach = ok => ok ? 'won' : fin ? 'lost' : 'losing';
    const hold = bad => bad ? 'lost' : fin ? 'won' : 'winning';
    const cmp = ok => ok ? (fin ? 'won' : 'winning') : (fin ? 'lost' : 'losing');
    const lnx = x => un ? hold(x > lineV) : ach(x > lineV);
    switch (t) {
      case 'Anytime scorer': return achp(g >= 1);
      case 'To score or assist': return achp(g + as >= 1);
      case 'To be carded': return ach(cd >= 1);
      case 'To score or be carded': return ach(g + cd >= 1);
      case 'Shots on target': return achp(so >= (lineV === null ? 1 : lineV === Math.floor(lineV) ? lineV : Math.floor(lineV) + 1));
      case 'Match result': return side === 'h' ? cmp(hg > ag) : side === 'a' ? cmp(ag > hg) : side === 'd' ? cmp(hg === ag) : '';
      case 'Both teams score': return P === 'no' ? hold(hg > 0 && ag > 0) : ach(hg > 0 && ag > 0);
      case 'Total goals': return lineV === null ? '' : lnx(hg + ag);
      case 'Team goals': return lineV === null || !(side === 'h' || side === 'a') ? '' : lnx(side === 'h' ? hg : ag);
      case 'Total corners': return lineV === null ? '' : lnx(st.corners.h + st.corners.a);
      case 'Total cards': return lineV === null ? '' : lnx(st.cards.h + st.cards.a);
      case 'Most corners': return side === 'h' ? cmp(st.corners.h > st.corners.a) : side === 'a' ? cmp(st.corners.a > st.corners.h) : '';
      case 'Most cards': return side === 'h' ? cmp(st.cards.h > st.cards.a) : side === 'a' ? cmp(st.cards.a > st.cards.h) : '';
      default: return '';
    }
  };

  /** The "count" line under each leg (the sheet's Q column). */
  E.legCount = (bet, l, st, status) => {
    if (status === 'Not started' || !l.type) return '';
    const t = l.type, hc = E.code(bet.match.home), ac = E.code(bet.match.away);
    const { lineV, un, side } = E.legParts(l, bet.match.home, bet.match.away);
    const hg = st.goals.h, ag = st.goals.a;
    const lnt = (x, u) => lineV === null ? x + ' ' + u : un ? x + ' ' + u + ' (max ' + (lineV === Math.floor(lineV) ? lineV - 1 : Math.floor(lineV)) + ')' : x + ' of ' + (Math.floor(lineV) + 1) + ' ' + u;
    if (E.isPlayerType(t)) {
      const c = E.playerCounts(bet, st, l);
      if (!c) return 'Not in lineup';
      return c.g + ' G   ' + c.a + ' A   ' + (c.y + c.r) + ' C' + (t === 'Shots on target' ? '   ' + c.sot + ' SOT' : '') + (c.r > 0 ? '  (sent off)' : '') + (c.sub ? '  (incl. sub)' : '');
    }
    switch (t) {
      case 'Match result': case 'Both teams score': return hc + ' ' + hg + ' - ' + ag + ' ' + ac;
      case 'Total goals': return lnt(hg + ag, 'goals');
      case 'Team goals': return side === 'h' ? hc + ' ' + lnt(hg, 'goals') : ac + ' ' + lnt(ag, 'goals');
      case 'Total corners': return lnt(st.corners.h + st.corners.a, 'corners');
      case 'Total cards': return lnt(st.cards.h + st.cards.a, 'cards');
      case 'Most corners': return side === 'a' ? ac + ' ' + st.corners.a + ' v ' + st.corners.h + ' ' + hc : hc + ' ' + st.corners.h + ' v ' + st.corners.a + ' ' + ac;
      case 'Most cards': return side === 'a' ? ac + ' ' + st.cards.a + ' v ' + st.cards.h + ' ' + hc : hc + ' ' + st.cards.h + ' v ' + st.cards.a + ' ' + ac;
      default: return '';
    }
  };

  /** Red cards change the goal and corner rates for the rest of the match (the sheet's AR38:AR42). */
  E.redAdjust = st => {
    const adv = clamp(st.reds.a - st.reds.h, -2, 2);
    return { gh: adv >= 0 ? 1 + 0.25 * adv : 1 + 0.3 * adv, ga: adv <= 0 ? 1 - 0.25 * adv : 1 - 0.3 * adv, ch: 1 + 0.25 * adv, ca: 1 - 0.25 * adv };
  };

  /** Chance a leg comes in from here (the sheet's AR column). */
  E.legLive = (bet, l, st, status, pre, model, now) => {
    if (!l.type || !l.pick) return null;
    const s = l.status;
    if (s === 'won') return 1;
    if (s === 'lost') return 0;
    if (status === 'Not started') return isNum(pre) ? pre : null;
    if (!model) return null;
    const rm = E.timeLeft(bet, now), t = l.type, m = isNum(pre) ? pre : 0;
    const { P, lineV, un, side } = E.legParts(l, bet.match.home, bet.match.away);
    const hg = st.goals.h, ag = st.goals.a, x = E.redAdjust(st);
    const lh = model.xgH * rm * x.gh + 1e-6, la = model.xgA * rm * x.ga + 1e-6;
    const ch = model.cornersH * rm * x.ch + 1e-6, ca = model.cornersA * rm * x.ca + 1e-6;
    const yh = model.yellowsH * rm + 1e-6, ya = model.yellowsA * rm + 1e-6;
    const gr = (a, b, f) => { let v = 0; for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) if (f(i, j)) v += pmf(i, a) * pmf(j, b); return v; };
    const ovr = (cur, lam) => { const k = lineV - cur, o = k < 0 ? 1 : 1 - cdf(Math.floor(k), lam); return un ? 1 - o : o; };
    let r;
    switch (t) {
      case 'Match result': r = side === 'h' ? gr(lh, la, (i, j) => hg + i > ag + j) : side === 'a' ? gr(lh, la, (i, j) => ag + j > hg + i) : side === 'd' ? gr(lh, la, (i, j) => hg + i === ag + j) : m; break;
      case 'Both teams score': { const y = (hg > 0 ? 1 : 1 - Math.exp(-lh)) * (ag > 0 ? 1 : 1 - Math.exp(-la)); r = P === 'no' ? 1 - y : y; break; }
      case 'Total goals': r = lineV === null ? m : ovr(hg + ag, lh + la); break;
      case 'Team goals': r = lineV === null || !(side === 'h' || side === 'a') ? m : side === 'h' ? ovr(hg, lh) : ovr(ag, la); break;
      case 'Total corners': r = lineV === null ? m : ovr(st.corners.h + st.corners.a, ch + ca); break;
      case 'Total cards': r = lineV === null ? m : ovr(st.cards.h + st.cards.a, yh + ya); break;
      case 'Most corners': r = side === 'h' ? gr(ch, ca, (i, j) => st.corners.h + i > st.corners.a + j) : side === 'a' ? gr(ch, ca, (i, j) => st.corners.a + j > st.corners.h + i) : m; break;
      case 'Most cards': r = side === 'h' ? gr(yh, ya, (i, j) => st.cards.h + i > st.cards.a + j) : side === 'a' ? gr(yh, ya, (i, j) => st.cards.a + j > st.cards.h + i) : m; break;
      default: {
        const card = t === 'To be carded' || t === 'To score or be carded';
        const pc = E.playerCounts(bet, st, l);
        const f = card ? 1 : pc ? (pc.side === 'h' ? x.gh : x.ga) : 1;
        r = 1 - Math.pow(1 - Math.min(m, 0.999), rm * f);
      }
    }
    return clamp(r, 0, 1);
  };

  /** Story vector (home on top, open game, cards) for each leg, used to link legs (the sheet's AS:AU). */
  E.legVector = (l, ctx) => {
    if (!l.type || !l.pick) return [0, 0, 0];
    const t = l.type, { P, un, side } = E.legParts(l, ctx.home, ctx.away), sg = un ? -1 : 1;
    let ps = 0;
    if (E.isPlayerType(t)) {
      const id = E.findPlayer(ctx.ref, ctx.home, ctx.away, l.pick);
      if (id >= 0) ps = ctx.ref.players[id].team === ctx.home ? 1 : -1;
    }
    const sideN = side === 'h' ? 1 : side === 'a' ? -1 : 0;
    let h = 0, g = 0, c = 0;
    if (t === 'Match result') h = sideN; else if (t === 'Team goals') h = (side === 'h' ? 0.5 : side === 'a' ? -0.5 : 0) * sg;
    else if (t === 'Most corners') h = sideN; else if (t === 'Most cards') h = -sideN;
    else if (t === 'Anytime scorer' || t === 'To score or assist' || t === 'Shots on target') h = 0.5 * ps;
    else if (t === 'To be carded') h = -0.5 * ps; else if (t === 'To score or be carded') h = 0.25 * ps;
    if (t === 'Match result') g = side === 'd' ? -0.5 : 0; else if (t === 'Both teams score') g = P === 'no' ? -1 : 1;
    else if (t === 'Total goals') g = sg; else if (t === 'Team goals') g = 0.5 * sg; else if (t === 'Total corners') g = 0.5 * sg;
    else if (t === 'Anytime scorer' || t === 'To score or assist' || t === 'Shots on target') g = 0.5; else if (t === 'To score or be carded') g = 0.25;
    if (t === 'Total cards') c = sg; else if (t === 'Most cards') c = side ? 0.5 : 0; else if (t === 'To be carded') c = 1; else if (t === 'To score or be carded') c = 0.5;
    return [h, g, c];
  };
  E.linkScore = vs => { let s = 0; for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) s += vs[i][0] * vs[j][0] + vs[i][1] * vs[j][1] + vs[i][2] * vs[j][2]; return s; };
  E.linkFactor = s => clamp(1 + 0.08 * s, 0.5, 2);
  E.storyCheck = (legs, vs, ctx, pre) => {
    if (legs.length < 2) return '';
    const clash = [];
    for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) {
      const d = vs[i][0] * vs[j][0] + vs[i][1] * vs[j][1] + vs[i][2] * vs[j][2];
      if (d <= -0.5) clash.push('leg ' + (i + 1) + ' and leg ' + (j + 1));
    }
    const hs = vs.reduce((s, v) => s + v[0], 0), gs = vs.reduce((s, v) => s + v[1], 0), cs = vs.reduce((s, v) => s + v[2], 0);
    const sto = [hs >= 1 ? ctx.home + ' on top' : hs <= -1 ? ctx.away + ' on top' : '', gs >= 0.75 ? 'an open game' : gs <= -0.75 ? 'a cagey game' : '', cs >= 0.75 ? 'plenty of cards' : cs <= -0.75 ? 'few cards' : ''].filter(Boolean).join(', ');
    const up = pre.reduce((p, x) => p * (isNum(x) ? x : 0), 1);
    const link = E.linkScore(vs);
    let s = clash.length ? 'Story check: clash between ' + clash.join(', ') + '. Those legs pull against each other, so they rarely land together.'
      : link >= 1 ? 'Story check: joined up' + (sto ? ', backing ' + sto : '') + '. These legs tend to land together.' : 'Story check: mostly unrelated legs.';
    if (up > 0) s += ' Treated as unrelated, the chance would be ' + E.pct1(up) + '.';
    return s;
  };

  /** Chance the whole bet lands from leg chances, letting one leg fail with a ghost leg. */
  E.combine = (ps, ghost) => {
    const n = ps.length;
    if (!n) return 0;
    const all = ps.reduce((a, b) => a * b, 1);
    if (!ghost) return all;
    let s = all;
    for (let q = 0; q < n; q++) { let p = 1 - ps[q]; for (let i = 0; i < n; i++) if (i !== q) p *= ps[i]; s += p; }
    return s;
  };

  /* ---------- season rates (the sheet's T column) ---------- */
  const resultsOf = row => String((row && row.results) || '').split(',').filter(Boolean).map(x => { const m = x.match(/(\d+)\D+(\d+)/); return m ? [Number(m[1]), Number(m[2])] : null; }).filter(Boolean);
  E.resultsOf = resultsOf;
  E.seasonRate = (l, ctx) => {
    if (!l.type || !l.pick) return '';
    const t = l.type, ref = ctx.ref, pc = x => E.pct0(x);
    if (E.isPlayerType(t)) {
      if (!(ref.players || []).length) return 'Player data not loaded';
      const id = E.findPlayer(ref, ctx.home, ctx.away, l.pick);
      if (id < 0) return 'Not found in FPL data';
      const p = ref.players[id], ap = p.apps;
      const av = p.status === 'Available' ? '' : p.status + (isNum(num(p.chance)) ? ' (' + E.pct0(num(p.chance)) + ')' : '') + '. ';
      if (t === 'Shots on target') return av + 'No shots data';
      if (!ap) return av + 'No appearances yet';
      return av + (t === 'Anytime scorer' ? p.gamesScored + ' of ' + ap + ' games scored' : t === 'To score or assist' ? p.gamesGA + ' of ' + ap + ' scored or assisted'
        : t === 'To be carded' ? p.gamesBooked + ' of ' + ap + ' booked' : p.gamesSB + ' of ' + ap + ' scored or booked');
    }
    const h = E.teamRow(ref, ctx.home), a = E.teamRow(ref, ctx.away);
    if (!h || !a) return '';
    const { P, lineV, un, side } = E.legParts(l, ctx.home, ctx.away);
    const rtx = (row, k) => { const rs = resultsOf(row); return rs.length ? rs.filter(r => k === 't' ? r[0] + r[1] > lineV : r[0] > lineV).length / rs.length : 0; };
    switch (t) {
      case 'Both teams score': { const x = (h.btts + a.btts) / 2; return (P === 'no' ? pc(1 - x) : pc(x)) + ' of their games'; }
      case 'Total goals': if (lineV === null) return 'Add a line'; { const x = (rtx(h, 't') + rtx(a, 't')) / 2; return (un ? pc(1 - x) : pc(x)) + ' of their games'; }
      case 'Team goals': return side === '' || side === 'd' || lineV === null ? 'Pick a team and line' : pc(rtx(side === 'h' ? h : a, 'f')) + ' of their games';
      case 'Match result': if (!side) return ''; if (side === 'd') return pc((h.D / h.P + a.D / a.P) / 2) + ' draw rate'; { const r = side === 'h' ? h : a; return pc(r.W / r.P) + ' win rate'; }
      case 'Most corners': return h.corners.toFixed(1) + ' v ' + a.corners.toFixed(1) + ' a game';
      case 'Most cards': return h.yellows.toFixed(1) + ' v ' + a.yellows.toFixed(1) + ' a game';
      case 'Total corners': return (h.corners + a.corners).toFixed(1) + ' a game';
      case 'Total cards': return (h.yellows + a.yellows).toFixed(1) + ' a game';
      default: return '';
    }
  };

  /* ---------- suggestions (the sheet's CY4) ---------- */
  E.suggest = (ctx) => {
    const m = ctx.model, P = ctx.players || [], ref = ctx.ref;
    if (!m) return [];
    const h = ctx.home, a = ctx.away, hr = E.teamRow(ref, h), ar = E.teamRow(ref, a);
    const gl = [['Over', 1.5, m.o15], ['Over', 2.5, m.o25], ['Under', 2.5, 1 - m.o25], ['Over', 3.5, m.o35], ['Under', 3.5, 1 - m.o35]];
    const gs = gl.slice().sort((x, y) => Math.abs(x[2] - 0.7) - Math.abs(y[2] - 0.7))[0];
    const wh = (p, k, lab) => { const r = ref.players[p.id]; return 'In ' + r.apps + ' games: ' + r[k] + ' ' + lab; };
    const exp = 'Expected score ' + m.xgH.toFixed(1) + ' v ' + m.xgA.toFixed(1);
    const bt = (hr.btts + ar.btts) / 2;
    const c = [];
    c.push(m.pH >= m.pA ? { type: 'Match result', pick: h, line: '', chance: m.pH, why: exp } : { type: 'Match result', pick: a, line: '', chance: m.pA, why: exp });
    c.push({ type: 'Total goals', pick: gs[0], line: gs[1], chance: gs[2], why: 'Expected ' + (m.xgH + m.xgA).toFixed(1) + ' goals in total' });
    c.push(m.btts >= 0.5 ? { type: 'Both teams score', pick: 'Yes', line: '', chance: m.btts, why: 'Both score in ' + E.pct0(bt) + ' of their games' }
      : { type: 'Both teams score', pick: 'No', line: '', chance: 1 - m.btts, why: 'One side fails to score in ' + E.pct0(1 - bt) + ' of their games' });
    c.push({ type: 'Most corners', pick: m.cornersH >= m.cornersA ? h : a, line: '', chance: m.mostCorners, why: 'Corners a game: ' + m.cornersH.toFixed(1) + ' v ' + m.cornersA.toFixed(1) });
    c.push({ type: 'Total cards', pick: 'Over', line: m.cardLine, chance: m.overCards, why: 'Yellows a game: ' + m.yellowsH.toFixed(1) + ' v ' + m.yellowsA.toFixed(1) });
    if (P.length) {
      const sc = P.slice().sort((x, y) => y.score - x.score)[0];
      const sa = P.filter(x => x.team !== sc.team).sort((x, y) => y.sa - x.sa)[0];
      const cp = P.slice().sort((x, y) => y.card - x.card)[0];
      c.push({ type: 'Anytime scorer', pick: sc.name, line: '', chance: sc.score, why: wh(sc, 'gamesScored', 'scored') });
      if (sa) c.push({ type: 'To score or assist', pick: sa.name, line: '', chance: sa.sa, why: wh(sa, 'gamesGA', 'scored or assisted') });
      c.push({ type: 'To be carded', pick: cp.name, line: '', chance: cp.card, why: wh(cp, 'gamesBooked', 'booked') });
    }
    return c.sort((x, y) => y.chance - x.chance);
  };

  /* ---------- acca fixtures ---------- */
  E.fixtureModel = (ref, home, away) => {
    const inp = E.matchInputs(ref, home, away, '');
    if (!inp) return null;
    const g = E.grid(inp.xgH, inp.xgA);
    const pH = gsum(g, (i, j) => i > j), pD = gsum(g, (i, j) => i === j), pA = gsum(g, (i, j) => i < j);
    const mx = Math.max(pH, pD, pA), sorted = [pH, pD, pA].sort((x, y) => y - x), gap = mx - sorted[1];
    return {
      xgH: inp.xgH, xgA: inp.xgA, pH, pD, pA,
      modelPick: pH === mx ? home : pA === mx ? away : 'Draw',
      confidence: pD >= 0.3 && mx < 0.45 ? 'Draw risk' : mx >= 0.6 ? 'Strong' : mx >= 0.5 ? 'Solid' : gap >= 0.1 ? 'Lean' : 'Coin flip',
      fair: E.fair(mx)
    };
  };
  E.accaValue = (p, odds) => {
    if (!isNum(p)) return '';
    const f = E.frac(odds);
    if (!isNum(f)) return E.pct0(p) + ' chance';
    const imp = 1 / (f + 1);
    if (Math.abs(p - imp) > 0.15) return 'Big gap: model ' + E.pct0(p) + ', odds ' + E.pct0(imp);
    const e = p * (f + 1) - 1;
    return e > 0.05 ? 'Value +' + E.pct0(e) : e > -0.05 ? 'Fair price' : 'Short ' + E.pct0(e);
  };
  /** Live chance for one acca pick from the score and an estimate of the minute (the sheet's AI column). */
  E.accaLive = (fx, now) => {
    if (fx.result === 'won') return 1;
    if (fx.result === 'lost') return 0;
    const pre = fx.pick === 'Home' ? fx.pH : fx.pick === 'Draw' ? fx.pD : fx.pick === 'Away' ? fx.pA : null;
    if (fx.result === 'pending') return isNum(pre) ? pre : null;
    if (!isNum(fx.xgH)) return isNum(pre) ? pre : null;
    const ko = Date.parse(fx.ko);
    const x = isNaN(ko) ? 45 : ((now || Date.now()) - ko) / 60000;
    const el = fx.status === 'Ended' ? 95 : x > 60 ? Math.max(45, x - 15) : Math.min(x, 45);
    const rm = Math.max(0, 1 - Math.min(95, el) / 95);
    const lh = fx.xgH * rm + 1e-6, la = fx.xgA * rm + 1e-6, d = fx.hg, a = fx.ag;
    let s = 0;
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
      const ok = fx.pick === 'Home' ? d + i > a + j : fx.pick === 'Away' ? d + i < a + j : d + i === a + j;
      if (ok) s += pmf(i, lh) * pmf(j, la);
    }
    return s;
  };

  /* ---------- just for fun: play the rest of the match many times ---------- */
  function rpois(l, rnd) { const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; }
  /** Simulates the rest of a builder's match n times from where it stands. Legs need .status and ._live set. */
  E.simulate = (bet, legs, model, n, now, rnd) => {
    rnd = rnd || Math.random;
    const st = E.matchState(bet), status = E.effectiveStatus(bet, now), rm = status === 'Ended' ? 0 : E.timeLeft(bet, now), x = E.redAdjust(st);
    const lh = model.xgH * rm * x.gh, la = model.xgA * rm * x.ga, ch = model.cornersH * rm * x.ch, ca = model.cornersA * rm * x.ca, yh = model.yellowsH * rm, ya = model.yellowsA * rm;
    const parts = legs.map(l => E.legParts(l, bet.match.home, bet.match.away));
    let hits = 0;
    const scores = {}, fails = legs.map(() => 0), alone = legs.map(() => 0);
    for (let k = 0; k < n; k++) {
      const hg = st.goals.h + rpois(lh, rnd), ag = st.goals.a + rpois(la, rnd);
      const cH = st.corners.h + rpois(ch, rnd), cA = st.corners.a + rpois(ca, rnd), kH = st.cards.h + rpois(yh, rnd), kA = st.cards.a + rpois(ya, rnd);
      const ok = legs.map((l, i) => {
        if (l.status === 'won') return true;
        if (l.status === 'lost') return false;
        const { P, lineV, un, side } = parts[i], over = v => un ? v < lineV : v > lineV;
        switch (l.type) {
          case 'Match result': return side === 'h' ? hg > ag : side === 'a' ? ag > hg : hg === ag;
          case 'Both teams score': return P === 'no' ? !(hg > 0 && ag > 0) : hg > 0 && ag > 0;
          case 'Total goals': return over(hg + ag);
          case 'Team goals': return over(side === 'h' ? hg : ag);
          case 'Total corners': return over(cH + cA);
          case 'Total cards': return over(kH + kA);
          case 'Most corners': return side === 'h' ? cH > cA : cA > cH;
          case 'Most cards': return side === 'h' ? kH > kA : kA > kH;
          default: return rnd() < (isNum(l._live) ? l._live : 0);
        }
      });
      const bad = ok.filter(v => !v).length;
      const win = bet.ghost ? bad <= 1 : bad === 0;
      if (win) hits++;
      ok.forEach((v, i) => { if (!v) { fails[i]++; if (bad === 1) alone[i]++; } });
      const sk = hg + '-' + ag; scores[sk] = (scores[sk] || 0) + 1;
    }
    return { n, p: hits / n, scores: Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, c]) => [s, c / n]), fails: fails.map(f => f / n), alone: alone.map(a => a / n) };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = E;
  else root.BCE = E;
})(typeof window !== 'undefined' ? window : this);
