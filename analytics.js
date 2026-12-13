/* Bet Club analytics: Today, the bet list, Edge check, suggested-leg hit rates, Insights and the Trophy room,
 * all worked out from the bets on the phone. Replaces the Dashboard, Leg tracker, Edge check, Insights,
 * Trophy room and Trophy engine tabs of the old Google Sheet.
 */
(function () {
  'use strict';
  const E = window.BCE, L = window.LOCAL;
  const R_ = L.extraReads = {};
  const fm = x => L.fmtMoney(x), fd = d => L.fmtDate(d);
  const p0 = p => E.isNum(p) ? Math.round(p * 100) + '%' : '', p1 = p => E.isNum(p) ? (p * 100).toFixed(1) + '%' : '';
  const ref = () => L.state.ref || { teams: [], players: [], ratings: { teams: {} }, table: [] };
  const num = s => Number(String(s).replace(/\D/g, '')) || 0;
  const MON = d => { const x = new Date(d + (String(d).length === 10 ? 'T12:00:00' : '')); const k = (x.getDay() + 6) % 7; x.setDate(x.getDate() - k); x.setHours(0, 0, 0, 0); return x; };
  const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const short = d => { const x = new Date(d); return x.getDate() + ' ' + MONTHS[x.getMonth()].slice(0, 3); };

  const settled = s => s.outcome === 'Won' || s.outcome === 'Lost';
  const chrono = list => list.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.type === b.type ? num(a.tab) - num(b.tab) : a.type < b.type ? -1 : 1));
  const stakeOwn = s => s.freeBet ? 0 : (s.stake || 0);

  /* ================= Today ================= */
  function stakeInfo(sum) {
    const lim = Number(L.settings().weeklyLimit) || 0;
    const wk = MON(new Date()), end = new Date(wk); end.setDate(end.getDate() + 6);
    const staked = sum.filter(s => s.date && new Date(s.date + 'T12:00:00') >= wk && new Date(s.date + 'T12:00:00') <= new Date(end.getTime() + 86399e3)).reduce((a, s) => a + stakeOwn(s), 0);
    const share = lim ? staked / lim : 0;
    return { limit: fm(lim), staked: fm(staked), week: short(wk) + ' to ' + short(end) + ' ' + end.getFullYear(),
      text: !lim ? 'Set a weekly limit to start tracking your stakes.' : staked > lim ? 'Over your limit by ' + fm(staked - lim) + ' this week.' : fm(staked) + ' of ' + fm(lim) + ' used (' + p0(share) + '). ' + fm(lim - staked) + ' left.' };
  }
  function results(sum) { return chrono(sum.filter(settled)).map(s => s.outcome); }
  function runs(res) { const w = []; res.forEach((r, i) => w.push(i && r === res[i - 1] ? w[i - 1] + 1 : 1)); return w; }
  function heat(res) {
    if (!res.length) return { len: 0, type: '', label: 'NO RUN YET' };
    const w = runs(res), len = w[w.length - 1], type = res[res.length - 1];
    const label = type === 'Won' ? (len >= 5 ? 'ON FIRE' : len >= 3 ? 'HOT STREAK' : 'WARMING UP') : (len >= 5 ? 'FROZEN' : len >= 3 ? 'ICE COLD' : 'COOLING OFF');
    return { len, type, label };
  }

  R_.home = () => {
    const sum = L.summaries();
    const set = sum.filter(settled), won = set.filter(s => s.outcome === 'Won').length, lost = set.length - won;
    const stakedSet = set.reduce((a, s) => a + stakeOwn(s), 0), pl = set.reduce((a, s) => a + (s.pl || 0), 0);
    const live = sum.filter(s => s.outcome === 'Live').length;
    const dates = set.map(s => s.date).filter(Boolean).sort();
    const res = results(sum), ht = heat(res);
    const md = {};
    L.bets().forEach(b => {
      const s = sum.find(x => x.tab === b.id);
      if (!s || settled(s)) return;
      if (b.type === 'acca') {
        const K = L.computeAcca(b);
        const kos = K.fx.map(f => f.ko).filter(Boolean).sort();
        md[b.id] = { ko: kos[0] || '', legs: K.fx.filter(f => f.pick).map(f => f.result) };
      } else {
        const K = L.computeBuilder(b);
        md[b.id] = { home: b.match.home, away: b.match.away, ko: b.match.kickoff || '', legs: K.legs.map(l => l.status) };
      }
    });
    const bets = sum.map(s => ({ tab: s.tab, date: fd(s.date), type: s.type, outcome: s.outcome, status: s.status, legs: String(s.legs), onTrack: String(s.onTrack),
      stake: s.freeBet ? '£0.00' : fm(s.stake), odds: s.odds || '', potential: fm(s.potential), ret: E.isNum(s.ret) ? fm(s.ret) : '', pl: E.isNum(s.pl) ? fm(s.pl) : '', iso: s.date }));
    return {
      matchday: md, stake: stakeInfo(sum),
      stats: { labels: ['BETS', '', 'LIVE', '', 'WON - LOST', '', 'WIN RATE', '', 'STAKED (SETTLED)', '', 'PROFIT / LOSS'],
        values: [String(sum.length), '', String(live), '', won + ' - ' + lost, '', set.length ? p0(won / set.length) : '-', '', fm(stakedSet), '', fm(pl)] },
      plText: stakedSet ? 'From ' + fd(dates[0]) + ' to ' + fd(dates[dates.length - 1]) + ", you're " + p0(Math.abs(pl) / stakedSet) + (pl < 0 ? ' down' : ' up') : 'No settled bets yet',
      form: [ht.len ? ht.label + '   |   ' + ht.len + ' ' + (ht.type === 'Won' ? (ht.len === 1 ? 'WIN' : 'WINS') : (ht.len === 1 ? 'LOSS' : 'LOSSES')) + ' IN A ROW' : 'NO RUN YET', res.length ? 'LAST 5:   ' + res.slice(-5).map(r => r === 'Won' ? 'W' : 'L').join('  ') : ''].filter(Boolean),
      bets, builders: L.bets().filter(b => b.type === 'builder').map(b => b.id), accas: L.bets().filter(b => b.type === 'acca').map(b => b.id)
    };
  };

  /* ================= suggested legs (the Leg tracker) ================= */
  function legTracker() {
    const rows = ((L.state.docs._legtracker || {}).rows || []).map(r => Object.assign({}, r, { result: cap(r.result) }));
    const have = new Set(rows.map(r => r.tab));
    L.bets().filter(b => b.type === 'builder' && !have.has(b.id) && b.suggestedLocked && (b.suggested || []).length).forEach(b => {
      b.suggested.forEach((s, i) => rows.push({ tab: b.id, n: i + 1, type: s.type, pick: s.pick, line: s.line, chance: s.chance, fair: s.fair, date: b.date, match: b.match.home + ' v ' + b.match.away,
        result: s.result ? cap(s.result) : 'Pending' }));
    });
    return rows;
  }
  const cap = s => { s = String(s || ''); return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : ''; };
  L.legTracker = legTracker;
  const verdictOf = (n, hit, exp) => n < 5 ? 'Too few yet' : hit - exp >= 0.1 ? 'Strong: beating the model' : hit - exp >= 0.03 ? 'Ahead of the model' : exp - hit >= 0.1 ? 'Weak: behind the model' : exp - hit >= 0.03 ? 'A little behind' : 'In line';
  function trackerSummary(rows) {
    const s = rows.filter(r => r.result === 'Won' || r.result === 'Lost'), w = s.filter(r => r.result === 'Won').length;
    const hit = s.length ? w / s.length : null, exp = s.length ? s.reduce((a, r) => a + (r.chance || 0), 0) / s.length : null;
    const tabs = [...new Set(rows.map(r => r.tab))];
    let trW = 0, trL = 0, trE = 0;
    tabs.forEach(t => {
      const top = rows.filter(r => r.tab === t && r.n <= 3);
      if (top.length < 3 || top.some(r => r.result === 'Pending' || !r.result)) return;
      if (top.some(r => r.result === 'Void')) return;
      if (top.every(r => r.result === 'Won')) trW++; else trL++;
      trE += top.reduce((a, r) => a * (r.chance || 0), 1);
    });
    const M = [];
    M.push(['SETTLED LEGS', '', 'WON', '', 'HIT RATE', 'MODEL EXPECTED', '', 'TOP-3 TREBLES WON', '', 'VOID / PENDING']);
    M.push([String(s.length), '', String(w), '', p0(hit), p0(exp), '', trW + ' of ' + (trW + trL) + '  (expected ' + trE.toFixed(1) + ')', '', rows.filter(r => r.result === 'Void').length + ' / ' + rows.filter(r => r.result === 'Pending').length]);
    M.push([!s.length ? 'No settled legs yet.' : (hit - exp >= 0.05 ? 'Beating the model by ' + Math.round((hit - exp) * 100) + ' points' : exp - hit >= 0.05 ? 'Behind the model by ' + Math.round((exp - hit) * 100) + ' points' : 'In line with the model') + ' across ' + s.length + ' legs. ' + (s.length < 100 ? 'Still a small sample: around 100 settled legs is where this becomes reliable.' : "That's a big enough sample to take seriously.")]);
    M.push([]);
    M.push(['BY MARKET', '', '', 'LEGS', 'WON', 'HIT RATE', 'EXPECTED', 'VERDICT']);
    L.MARKETS.filter(m => m !== 'Acca pick').forEach(m => {
      const x = s.filter(r => r.type === m), ww = x.filter(r => r.result === 'Won').length;
      const h = x.length ? ww / x.length : null, e = x.length ? x.reduce((a, r) => a + (r.chance || 0), 0) / x.length : null;
      M.push([m, '', '', String(x.length), String(ww), p0(h), p0(e), x.length ? verdictOf(x.length, h, e) : '']);
    });
    M.push([]); M.push(['BY CONFIDENCE', '', '', 'LEGS', 'WON', 'HIT RATE', 'EXPECTED', 'VERDICT']);
    [['70% and up', .7, 1.01], ['50% to 70%', .5, .7], ['Under 50%', 0, .5]].forEach(([lab, lo, hi]) => {
      const x = s.filter(r => (r.chance || 0) >= lo && (r.chance || 0) < hi), ww = x.filter(r => r.result === 'Won').length;
      const h = x.length ? ww / x.length : null, e = x.length ? x.reduce((a, r) => a + (r.chance || 0), 0) / x.length : null;
      M.push([lab, '', '', String(x.length), String(ww), p0(h), p0(e), x.length ? verdictOf(x.length, h, e) : '']);
    });
    return M;
  }

  /* ================= Edge check ================= */
  function edge() {
    const sum = chrono(L.summaries().filter(s => settled(s) && E.isNum(s.model) && !(s.legacy)));
    let exp = 0, act = 0, ew = 0, aw = 0, sumModel = 0, sumBook = 0;
    const run = sum.map(s => {
      const e = s.model * (s.potential || 0) - stakeOwn(s);
      exp += e; act += s.pl || 0; ew += s.model; if (s.outcome === 'Won') aw++;
      sumModel += s.model; const imp = E.implied(s.odds); sumBook += E.isNum(imp) ? imp : 0;
      return { tab: s.tab, exp: fm(exp), act: fm(act) };
    });
    const n = sum.length, luck = act - exp;
    // calibration of single legs: suggested ones from the leg tracker, and your own legs
    const sug = legTracker().filter(r => (r.result === 'Won' || r.result === 'Lost') && E.isNum(r.chance) && r.chance > 0).map(r => ({ p: r.chance, y: r.result === 'Won' ? 1 : 0, m: r.type }));
    const yours = [];
    L.bets().filter(b => b.type === 'builder' && (b.legs || []).length).forEach(b => {
      const K = L.computeBuilder(b);
      K.legs.forEach(l => { if ((l.status === 'won' || l.status === 'lost') && E.isNum(l._pre) && l._pre > 0) yours.push({ p: l._pre, y: l.status === 'won' ? 1 : 0, m: l.type }); });
    });
    const bandsDef = [['Under 30%', 0.001, .3], ['30% to 40%', .3, .4], ['40% to 50%', .4, .5], ['50% to 60%', .5, .6], ['60% to 70%', .6, .7], ['70% to 80%', .7, .8], ['80% and up', .8, 1.01], ['All legs', 0, 1.01]];
    const band = (list, lo, hi) => { const x = list.filter(r => r.p >= lo && r.p < hi); return { n: x.length, model: x.length ? x.reduce((a, r) => a + r.p, 0) / x.length : null, hit: x.length ? x.reduce((a, r) => a + r.y, 0) / x.length : null }; };
    const bands = bandsDef.map(([lab, lo, hi]) => { const a = band(sug, lo, hi), b = band(yours, lo, hi); return { band: lab, sugN: String(a.n), sugModel: p0(a.model), sugIn: p0(a.hit), yourN: String(b.n), yourModel: p0(b.model), yourIn: p0(b.hit) }; });
    const skill = list => {
      if (list.length < 5) return '';
      const base = list.reduce((a, r) => a + r.y, 0) / list.length;
      const bs = list.reduce((a, r) => a + (r.p - r.y) ** 2, 0) / list.length, br = list.reduce((a, r) => a + (base - r.y) ** 2, 0) / list.length;
      return br ? (1 - bs / br >= 0 ? '+' : '') + (1 - bs / br).toFixed(2) : '';
    };
    const margin = 0.1;
    const mk = (list, m) => { const x = list.filter(r => !m || r.m === m); const fair = x.reduce((a, r) => a + (r.y ? 1 / r.p - 1 : -1), 0), mar = x.reduce((a, r) => a + (r.y ? 1 / (r.p * (1 + margin)) - 1 : -1), 0); return { n: x.length, fair, mar }; };
    const markets = L.MARKETS.filter(m => m !== 'Acca pick').map(m => { const a = mk(sug, m), b = mk(yours, m); return { market: m, sugN: String(a.n), sugFair: a.n ? fm(a.fair) : '', sugMargin: a.n ? fm(a.mar) : '', yourN: String(b.n), yourFair: b.n ? fm(b.fair) : '', yourMargin: b.n ? fm(b.mar) : '' }; })
      .filter(m => Number(m.sugN) || Number(m.yourN));
    const ta = mk(sug), tb = mk(yours);
    const sk = skill(sug), sy = skill(yours);
    return {
      tiles: [['Bets rated', String(n)], ['Expected wins', ew.toFixed(2)], ['Actual wins', String(aw)], ['Expected P/L', fm(exp)], ['Actual P/L', fm(act)], ['Luck', fm(luck)], ['Average chance', n ? 'model ' + p1(sumModel / n) + ' v bookie ' + p1(sumBook / n) : '']],
      verdict: !n ? 'No settled bets with a model chance yet.' : 'Across ' + n + ' rated bets the model expected ' + ew.toFixed(1) + ' wins and ' + fm(exp) + '; you got ' + aw + ' and ' + fm(act) + '. ' +
        (Math.abs(luck) < 5 ? 'Results are close to what the model said, so luck has not been a big factor.' : luck < 0 ? 'Luck accounts for ' + fm(-luck) + ' of the gap: the bets did worse than their chances.' : 'Luck has added ' + fm(luck) + ': the bets did better than their chances.') +
        ' With so few bets, one win would change the picture.',
      bands, skill: { sug: sk, yours: sy },
      calNote: (sk || sy) ? 'Skill score: above zero means the model\'s chances beat simply guessing the average hit rate. Suggested legs ' + (sk || 'n/a') + ', your legs ' + (sy || 'n/a') + '.' : 'Not enough settled legs to score the model yet.',
      markets, marketTotal: ['All markets', String(ta.n), '', fm(ta.fair), fm(ta.mar), String(tb.n), '', fm(tb.fair), fm(tb.mar)], run
    };
  }
  L.edge = edge;

  R_.tracker = () => {
    const rows = legTracker();
    const ledger = rows.slice().sort((a, b) => num(b.tab) - num(a.tab) || a.n - b.n).map(r => [r.tab, '', (r.date ? fd(r.date) + ' · ' : '') + (r.match || ''), String(r.n), r.type, r.pick, r.line === '' || r.line == null ? '' : String(r.line), p0(r.chance), r.fair || E.fair(r.chance), r.result]);
    return { edge: edge(), summary: trackerSummary(rows), ledger };
  };

  /* ================= Insights ================= */
  R_.insights = () => {
    const sum = L.summaries(), set = sum.filter(settled), R = ref(), rows = [];
    const add = r => rows.push(r);
    // market scorecard
    add(['MARKET SCORECARD']); add(['MARKET', 'WON', 'LOST', 'SETTLED', 'HIT RATE']);
    const tot = {};
    L.MARKETS.forEach(m => { tot[m] = [0, 0]; sum.forEach(s => { const x = (s.markets || {})[m]; if (x) { tot[m][0] += x[0]; tot[m][1] += x[1]; } }); });
    let best = null;
    L.MARKETS.forEach(m => { const [w, l] = tot[m], n = w + l; add([m === 'Acca pick' ? 'Acca pick (to win)' : m, String(w), String(l), String(n), n ? p0(w / n) : '']); if (n && (!best || w / n > best[1])) best = [m, w / n, n]; });
    add([best ? 'Best market so far: ' + best[0] + ' (' + p0(best[1]) + ' of ' + best[2] + ' settled). Hit rates count every leg on every bet, including the older ones.' : 'No settled legs yet. Hit rates appear once bets finish.']);
    // near misses
    const nm = set.filter(s => s.nearMiss), gh = set.filter(s => s.ghostSaved);
    add(['NEAR MISSES AND GHOST LEG']); add(['LOST BY ONE LEG', 'WOULD HAVE PAID', 'GHOST LEG SAVES', 'PAID OUT BY GHOST LEG']);
    add([String(nm.length), fm(nm.reduce((a, s) => a + (s.potential || 0), 0)), String(gh.length), fm(gh.reduce((a, s) => a + (s.ret || 0), 0))]);
    add([nm.length ? 'Lost by one leg: ' + nm.map(s => s.tab).join(', ') + '. A near miss is a bet that went down to a single failed leg.' : 'No near misses yet. A bet lost by exactly one leg will show up here.']);
    // acca v builder
    add(['ACCA VS BUILDER']); add(['TYPE', 'BETS', 'SETTLED', 'WON', 'LOST', 'WIN RATE', 'STAKED', 'PROFIT / LOSS']);
    const grp = t => { const a = sum.filter(s => !t || s.type === t), st = a.filter(settled), w = st.filter(s => s.outcome === 'Won').length; return [t || 'All bets', String(a.length), String(st.length), String(w), String(st.length - w), st.length ? p0(w / st.length) : '-', fm(st.reduce((x, s) => x + stakeOwn(s), 0)), fm(st.reduce((x, s) => x + (s.pl || 0), 0))]; };
    add(grp('Acca')); add(grp('Builder')); add(grp(''));
    // weekly stake limit
    const si = stakeInfo(sum);
    add(['WEEKLY STAKE LIMIT']); add(['Weekly limit (£)', si.limit.replace('£', '')]); add(['This week', si.week]); add(['Staked this week', si.staked]); add([si.text + ' Change the limit from the stakes bar on Today.']);
    // killer legs
    add(['KILLER LEGS   |   THE MARKETS THAT SINK YOUR BETS']); add(['MARKET', 'KILLER LEGS', 'SHARE', 'NEAR-MISS KILLS', 'FAIL RATE']);
    const lostBets = set.filter(s => s.outcome === 'Lost');
    const kills = L.MARKETS.map(m => { const k = lostBets.reduce((a, s) => a + ((s.markets || {})[m] || [0, 0])[1], 0), nmk = lostBets.filter(s => s.nearMiss).reduce((a, s) => a + ((s.markets || {})[m] || [0, 0])[1], 0); const [w, l] = tot[m]; return [m, k, nmk, w + l ? l / (w + l) : null]; });
    const allK = kills.reduce((a, k) => a + k[1], 0);
    kills.sort((a, b) => b[1] - a[1]).forEach(k => { if (k[1] || (tot[k[0]][0] + tot[k[0]][1])) add([k[0] === 'Acca pick' ? 'Acca pick (to win)' : k[0], String(k[1]), allK ? p0(k[1] / allK) : '', String(k[2]), p0(k[3])]); });
    const bk = kills.filter(k => k[0] !== 'Acca pick')[0];
    add([allK ? 'Biggest builder-killer: ' + bk[0] + ' (' + bk[1] + ' of ' + kills.filter(k => k[0] !== 'Acca pick').reduce((a, k) => a + k[1], 0) + ' failed builder legs). A killer leg is one that lost on a bet that lost.' : 'No lost bets yet. Killer legs appear once a bet goes down.']);
    // team trends
    const T = R.teams || [];
    const top3 = (vals, fmt, asc) => { const s = vals.filter(v => E.isNum(v[1])).sort((a, b) => asc ? a[1] - b[1] : b[1] - a[1]).slice(0, 3); return s.map(v => v[0] + '\n' + fmt(v[1])); };
    add(["TEAM TRENDS   |   THIS SEASON'S PREMIER LEAGUE NUMBERS, BEST THREE IN EACH"]); add(['TREND', '1ST', '2ND', '3RD']);
    const tt = (lab, f, fmt, asc) => add([lab].concat(top3(T.map(t => [t.team, f(t)]), fmt, asc)));
    tt('Highest-scoring games', t => t.gpg, v => v.toFixed(1) + ' goals'); tt('Both teams score most', t => t.btts, p0); tt('Over 2.5 goals most often', t => t.o25, p0); tt('Under 2.5 goals most often', t => 1 - t.o25, p0);
    tt('Clean sheet kings', t => t.cleanSheet, p0); tt('Always find the net', t => t.scoredIn, p0); tt('Fail to score most often', t => 1 - t.scoredIn, p0);
    tt('Meanest defence', t => t.GA / t.P, v => v.toFixed(1) + ' conceded', true); tt('Leakiest defence', t => t.GA / t.P, v => v.toFixed(1) + ' conceded');
    tt('Most corners won', t => t.corners, v => v.toFixed(1) + ' a game'); tt('Most yellow cards', t => t.yellows, v => v.toFixed(1) + ' a game');
    tt('Scoring above their xG', t => t.GF / t.P - t.xg, v => '+' + v.toFixed(2) + ' a game'); tt('Scoring below their xG', t => t.xg - t.GF / t.P, v => v.toFixed(2) + ' short a game');
    add(['From the same team stats the builder model uses. Scoring above xG often cools off; scoring below it often picks up. Overs and BTTS rates are a guide for goals markets, corners and cards rates for the specials.']);
    // player trends
    const P = R.players || [], P5 = P.filter(p => p.apps >= 5), P3 = P.filter(p => p.apps >= 3);
    add(['PLAYER TRENDS   |   FROM FPL DATA, BEST THREE IN EACH']); add(['TREND', '1ST', '2ND', '3RD']);
    const pt = (lab, list, f, fmt) => add([lab].concat(top3(list.map(p => [p.name, f(p)]).filter(v => v[1] > 0), fmt)));
    pt('Top scorers', P, p => p.goals, v => v + ' goals'); pt('Most reliable scorers', P5, p => p.gamesScored / p.apps, v => p0(v) + ' of games');
    pt('Score or assist most often', P5, p => p.gamesGA / p.apps, v => p0(v) + ' of games'); pt('Top creators', P, p => p.assists, v => v + ' assists');
    pt('Card magnets', P5, p => p.gamesBooked / p.apps, v => p0(v) + ' of games'); pt('Most yellow cards', P, p => p.yellows, v => v + ' yellows');
    pt('Due a goal (xG above goals)', P3, p => p.xg - p.goals, v => '+' + v.toFixed(1) + ' xG'); pt('Running hot (goals above xG)', P3, p => p.goals - p.xg, v => '+' + v.toFixed(1) + ' goals');
    add(['Rates only count players with at least 5 appearances, so a one-off does not top the list. xG is FPL\'s expected goals: a big gap above goals means chances are coming but not going in yet.']);
    const avail = p => p.status === 'Available' || p.status === 'Doubtful';
    const code = t => E.code(t);
    add(['BUILDER SHORTLIST   |   MOST RELIABLE GOAL INVOLVEMENTS (AVAILABLE OR DOUBTFUL)']); add(['PLAYER', 'TEAM', 'APPS', 'SCORED IN', 'SCORE/ASSIST IN', 'GOALS + ASSISTS', 'XG + XA', 'STATUS']);
    P5.filter(avail).sort((a, b) => b.gamesGA / b.apps - a.gamesGA / a.apps).slice(0, 12).forEach(p => add([p.name, code(p.team), String(p.apps), p0(p.gamesScored / p.apps), p0(p.gamesGA / p.apps), String(p.goals + p.assists), (p.xg + p.xa).toFixed(1), p.status]));
    add(['IMPACT SUBS AND ONES TO WATCH   |   BIG XG + XA PER 90 IN LIMITED MINUTES']); add(['PLAYER', 'TEAM', 'MINUTES', 'XG + XA PER 90', 'GOALS + ASSISTS', 'STATUS']);
    P.filter(p => avail(p) && p.mins >= 180 && p.mins < 900).map(p => Object.assign({ per: (p.xg + p.xa) / p.mins * 90 }, p)).sort((a, b) => b.per - a.per).slice(0, 10).forEach(p => add([p.name, code(p.team), String(p.mins), p.per.toFixed(2), String(p.goals + p.assists), p.status]));
    add(['CARD WATCH   |   MOST OFTEN BOOKED (AVAILABLE OR DOUBTFUL)']); add(['PLAYER', 'TEAM', 'APPS', 'BOOKED IN', 'BOOKING RATE', 'YELLOWS', 'REDS', 'STATUS']);
    P5.filter(avail).sort((a, b) => b.gamesBooked / b.apps - a.gamesBooked / a.apps).slice(0, 12).forEach(p => add([p.name, code(p.team), String(p.apps), String(p.gamesBooked), p0(p.gamesBooked / p.apps), String(p.yellows), String(p.reds), p.status]));
    add(['MOST EFFICIENT   |   MINUTES PER GOAL OR ASSIST (450+ MINUTES)']); add(['PLAYER', 'TEAM', 'MINUTES', 'GOALS + ASSISTS', 'MINS PER G/A']);
    P.filter(p => p.mins >= 450 && p.goals + p.assists > 0).sort((a, b) => a.mins / (a.goals + a.assists) - b.mins / (b.goals + b.assists)).slice(0, 10).forEach(p => add([p.name, code(p.team), String(p.mins), String(p.goals + p.assists), String(Math.round(p.mins / (p.goals + p.assists)))]));
    add(['KEY ABSENCES   |   REGULARS WHO ARE INJURED, SUSPENDED OR DOUBTFUL']); add(['PLAYER', 'TEAM', 'STATUS', 'CHANCE', 'NEWS']);
    P.filter(p => p.mins >= 450 && p.status && p.status !== 'Available').sort((a, b) => b.mins - a.mins).forEach(p => add([p.name, code(p.team), p.status, p.chance === '' ? '' : p0(p.chance), p.news || '']));
    add(['FIREPOWER MISSING   |   XG + XA OF EACH TEAM\'S INJURED, SUSPENDED OR UNLIKELY PLAYERS']); add(['TEAM', 'PLAYERS OUT', 'XG + XA MISSING']);
    const outT = {};
    P.filter(p => p.status === 'Injured' || p.status === 'Suspended' || p.status === 'Unavailable' || (p.status === 'Doubtful' && E.isNum(p.chance) && p.chance <= 0.25)).forEach(p => { const o = outT[p.team] || (outT[p.team] = [0, 0]); o[0]++; o[1] += p.xg + p.xa; });
    Object.keys(outT).sort((a, b) => outT[b][1] - outT[a][1]).forEach(t => add([t, String(outT[t][0]), outT[t][1].toFixed(1)]));
    add(['Regulars means 450 or more Premier League minutes this season. Status and news come from FPL and refresh every morning.']);
    // cash outs
    const co = sum.filter(s => E.isNum(s.cashed));
    add(['CASH OUT RECORD   |   EVERY BET YOU SETTLED EARLY, JUDGED AGAINST HOLDING']); add(['BET', 'DATE', 'STAKE', 'CASHED FOR', 'FULL BET PAID', 'VERDICT']);
    co.forEach(s => add([s.tab, fd(s.date), fm(s.stake), fm(s.cashed), s.fullReturn === 'pending' ? 'Still running' : fm(s.fullReturn), s.fullReturn === 'pending' ? 'Wait and see' : s.cashed > (s.fullReturn || 0) ? 'Good call: +' + fm(s.cashed - (s.fullReturn || 0)) : 'Cost you ' + fm((s.fullReturn || 0) - s.cashed)]));
    add([co.length ? 'A cash out counts as a settled bet: the amount you take is the return. Taking at least your stake back counts as a win.' : 'No cash outs yet. A cash out counts as a settled bet at the amount you take, and taking back at least your stake counts as a win.']);
    return { rows };
  };

  /* ================= Trophy room ================= */
  const CABINET = [
    ['ROOKIE NUMBERS', 'Bets tracked', [1, 10, 25, 50], 'n', 0], ['REGULAR', 'Different days you have placed bets', [3, 7, 14, 30], 'n', 0], ['WEEKLY HABIT', 'Weeks with at least one bet', [1, 4, 8, 16], 'n', 0],
    ['OFF THE MARK', 'Bets won', [1, 5, 15, 30], 'n', 1], ['STREAK BUILDER', 'Longest run of winning bets', [2, 3, 5, 8], 'n', 1], ['COMEBACK KID', 'Win straight after two losses', [1, 2, 4, 8], 'n', 1],
    ['SHARP', 'Hit rate over settled bets (needs 10 or more)', [0.25, 0.4, 0.5, 0.6], '%', 1], ['GREEN WEEKS', 'Weeks that finish in profit', [1, 3, 6, 12], 'n', 1], ['BIG RETURN', 'Largest single return', [10, 50, 250, 1000], '£', 1],
    ['BIG PROFIT', 'Best profit on a single bet', [5, 25, 100, 500], '£', 1], ['LONGSHOT', 'Biggest price on a winning bet', [4, 9, 19, 49], 'odds', 1], ['IN THE GREEN', 'Total profit across all bets', [1, 25, 100, 500], '£', 1],
    ['ACCA ARTIST', 'Most picks in a winning acca', [4, 6, 8, 10], 'n', 1], ['BUILDER BOSS', 'Most legs in a winning bet builder', [3, 5, 7, 9], 'n', 1], ['LEG COLLECTOR', 'Winning legs across all your bets', [5, 25, 75, 150], 'n', 1],
    ['MARKSMAN', 'Scorer, assist and shots on target legs won', [1, 5, 15, 30], 'n', 1], ['SET-PIECE SPECIALIST', 'Corners and cards legs won', [1, 5, 15, 30], 'n', 1], ['ALL-ROUNDER', 'Different markets you have won in', [2, 4, 7, 10], 'n', 1],
    ['GHOST RIDER', 'Bets rescued by the ghost leg', [1, 3, 5, 10], 'n', 1], ['HEARTBREAK CLUB', 'Bets lost by exactly one leg', [1, 3, 5, 10], 'n', 0], ['DISCIPLINED', 'Weeks staked within your weekly limit', [1, 4, 8, 12], 'n', 0]
  ];
  const SECRETS = [['LUCKY SEVEN', 'Place a bet with exactly 7 legs', 0], ['PENNY DREAM', 'Place a bet at 49/1 or longer', 0], ['PERFECTIONIST', 'Win a 6+ leg bet without the ghost leg', 1],
    ['PHOENIX', 'Win straight after three losses in a row', 1], ['DOUBLE DAY', 'Place 4 or more bets on one day', 0], ['FIVE ALIVE', 'Have 5 bets in play at the same time', 0]];
  const BADGES = [['First bet', 'Track your first bet'], ['Off the mark', 'Win a bet'], ['Hat-trick', 'Win three bets in a row'], ['Ghost buster', 'Get saved by the ghost leg'], ['So close', 'Lose a bet by one leg'],
    ['Perfect acca', 'Win an acca with 4 or more picks'], ['Builder master', 'Win a builder with 4 or more legs'], ['In the green', 'Be in profit overall'], ['Double figures', 'Track 10 bets'], ['Big dreamer', 'Line up a £100 potential return'],
    ['Weekender', 'Bet on three different days'], ['Sharpshooter', 'Win a scorer, assist or shots leg']];
  const RANKS = [0, 3, 8, 15, 25, 40, 60, 80, 100], RANK_NAMES = ['Newcomer', 'Prospect', 'Contender', 'Challenger', 'Specialist', 'Expert', 'Master', 'Champion', 'Legend'];
  const TITLES = ['Rookie', 'Punter', 'Tipster', 'Analyst', 'Sharp', 'Veteran', 'Pro', 'Specialist', 'Master', 'Legend'];
  const QUESTS = [['GET ON THE BOARD', 'Win a bet this week', 50], ['DOUBLE UP', 'Win 2 bets this week', 50], ['LEG WORK', 'Land 5 winning legs this week', 20], ['GREEN WEEK', 'Finish the week in profit', 40], ['WIN IN CONTROL', 'Win a bet and keep stakes within your weekly limit', 30]];

  R_.trophy = () => {
    const sum = L.summaries(), set = chrono(sum.filter(settled)), lim = Number(L.settings().weeklyLimit) || 0;
    const won = set.filter(s => s.outcome === 'Won'), res = set.map(s => s.outcome), rn = runs(res);
    const mk = m => sum.reduce((a, s) => a + ((s.markets || {})[m] || [0, 0])[0], 0);
    const winLegs = sum.reduce((a, s) => a + (s.wonLegs || 0), 0), ghost = sum.reduce((a, s) => a + (s.ghostSaved || 0), 0), near = sum.reduce((a, s) => a + (s.nearMiss || 0), 0);
    const totalPL = set.reduce((a, s) => a + (s.pl || 0), 0);
    // weeks
    const weekOf = s => iso(MON(s.date));
    const weeks = {};
    sum.filter(s => s.date).forEach(s => { const w = weekOf(s), o = weeks[w] || (weeks[w] = { bets: 0, wins: 0, stakes: 0, pl: 0, legs: 0 }); o.bets++; if (s.outcome === 'Won') o.wins++; o.stakes += stakeOwn(s); o.pl += s.pl || 0; o.legs += s.wonLegs || 0; });
    Object.values(weeks).forEach(o => { o.quests = [o.wins >= 1, o.wins >= 2, o.legs >= 5, o.pl > 0, lim > 0 && o.wins > 0 && o.stakes <= lim]; o.xp = o.quests.reduce((a, q, i) => a + (q ? QUESTS[i][2] : 0), 0); o.perfect = o.quests.every(Boolean); });
    const wkKeys = Object.keys(weeks).sort();
    const questXP = wkKeys.reduce((a, k) => a + weeks[k].xp, 0);
    let bestStreak = 0, cur = 0; wkKeys.forEach(k => { cur = weeks[k].perfect ? cur + 1 : 0; bestStreak = Math.max(bestStreak, cur); });
    const comeback = res.filter((r, i) => i > 1 && r === 'Won' && res[i - 1] === 'Lost' && res[i - 2] === 'Lost').length;
    const measures = [
      sum.length, new Set(sum.map(s => s.date).filter(Boolean)).size, wkKeys.filter(k => weeks[k].bets > 0).length,
      won.length, Math.max(0, ...rn.filter((x, i) => res[i] === 'Won'), 0), comeback,
      set.length >= 10 ? won.length / set.length : 0, wkKeys.filter(k => weeks[k].pl > 0).length, Math.max(0, ...set.map(s => s.ret || 0)),
      Math.max(0, ...set.map(s => s.pl || 0)), Math.max(0, ...won.filter(s => s.stake > 0 && !s.freeBet).map(s => (s.ret || 0) / s.stake - 1)), Math.max(0, totalPL),
      Math.max(0, ...won.filter(s => s.type === 'Acca').map(s => s.legs)), Math.max(0, ...won.filter(s => s.type === 'Builder').map(s => s.legs)), winLegs,
      mk('Anytime scorer') + mk('To score or assist') + mk('Shots on target'), mk('Total cards') + mk('Total corners') + mk('Most corners') + mk('Most cards'),
      L.MARKETS.filter(m => mk(m) > 0).length, ghost, near, lim ? wkKeys.filter(k => weeks[k].bets > 0 && weeks[k].stakes <= lim).length : 0
    ];
    const live = sum.filter(s => s.outcome === 'Live' || s.outcome === 'Not started').length;
    const perDay = {}; sum.forEach(s => { if (s.date) perDay[s.date] = (perDay[s.date] || 0) + 1; });
    const secrets = [sum.some(s => s.legs === 7), sum.some(s => s.stake > 0 && (s.potential || 0) / s.stake >= 50), won.some(s => s.legs >= 6 && !s.ghostSaved),
      res.some((r, i) => i > 2 && r === 'Won' && res[i - 1] === 'Lost' && res[i - 2] === 'Lost' && res[i - 3] === 'Lost'), Math.max(0, ...Object.values(perDay)) >= 4, live >= 5];
    const cab = CABINET.map((c, i) => {
      const v = measures[i], tier = c[2].filter(t => v >= t).length, next = tier >= 4 ? null : c[2][tier], prev = tier ? c[2][tier - 1] : 0;
      const prog = tier >= 4 ? 1 : Math.max(0, Math.min(1, (v - prev) / (next - prev)));
      const fmtV = x => c[3] === '£' ? fm(x) : c[3] === '%' ? p0(x) : c[3] === 'odds' ? (Math.round(x * 10) / 10) + '/1' : String(x);
      return { name: c[0], how: c[1], tiers: c[2].map(t => c[3] === '£' ? '£' + t : c[3] === '%' ? p0(t) : c[3] === 'odds' ? t + '/1' : String(t)), value: fmtV(v), tier, progress: prog,
        toNext: tier >= 4 ? 'Complete' : fmtV(v) + ' / ' + (c[3] === '£' ? '£' + next : c[3] === '%' ? p0(next) : c[3] === 'odds' ? next + '/1' : next), scores: !!c[4] };
    });
    const sc = cab.filter(c => c.scores);
    const secretsWin = (secrets[2] ? 1 : 0) + (secrets[3] ? 1 : 0);
    const points = sc.reduce((a, c) => a + (c.tier >= 1) + (c.tier >= 2) + (c.tier >= 3) + 2 * (c.tier >= 4), 0) + 3 * secretsWin;
    const trophyXP = sc.reduce((a, c) => a + 20 * (c.tier >= 1) + 30 * (c.tier >= 2) + 50 * (c.tier >= 3) + 100 * (c.tier >= 4), 0) + 40 * secretsWin;
    // seasons: calendar months
    const months = {};
    sum.filter(s => s.date).forEach(s => { const k = s.date.slice(0, 7), o = months[k] || (months[k] = { bets: 0, settled: 0, wins: 0, legs: 0, ghost: 0, pl: 0, quest: 0 }); o.bets++; if (settled(s)) o.settled++; if (s.outcome === 'Won') o.wins++; o.legs += s.wonLegs || 0; o.ghost += s.ghostSaved || 0; o.pl += s.pl || 0; });
    wkKeys.forEach(k => { const m = k.slice(0, 7); if (months[m]) months[m].quest += weeks[k].xp; });
    Object.values(months).forEach(o => { o.score = Math.round(100 * o.wins + 5 * o.legs + 25 * o.ghost + o.quest + 10 * o.pl); });
    const nowK = iso(new Date()).slice(0, 7), past = Object.keys(months).filter(k => k < nowK).sort();
    const record = past.length ? Math.max(...past.map(k => months[k].score)) : 0, recordK = past.find(k => months[k].score === record);
    const seasonBonus = 25 * past.length + (past.length ? 75 : 0);
    const xp = 100 * won.length + 25 * ghost + 5 * winLegs + questXP + trophyXP + seasonBonus;
    const level = Math.floor(Math.sqrt(xp / 50)) + 1, base = 50 * (level - 1) ** 2, nextXP = 50 * level ** 2;
    let rankN = 0; RANKS.forEach((r, i) => { if (points >= r) rankN = i; });
    const mName = k => { const [y, m] = k.split('-'); return MONTHS[Number(m) - 1] + ' ' + y; };
    const thisWeek = weeks[iso(MON(new Date()))] || { wins: 0, legs: 0, pl: 0, stakes: 0, quests: [false, false, false, false, false], xp: 0 };
    const qProg = [Math.min(1, thisWeek.wins) + ' / 1', Math.min(2, thisWeek.wins) + ' / 2', Math.min(5, thisWeek.legs) + ' / 5', fm(thisWeek.pl), lim ? fm(thisWeek.stakes) + ' of ' + fm(lim) : 'Set a weekly limit'];
    const endM = new Date(); endM.setMonth(endM.getMonth() + 1, 0);
    const curS = months[nowK] || { bets: 0, wins: 0, pl: 0, score: 0 };
    const badges = [sum.length >= 1, won.length >= 1, Math.max(0, ...rn.filter((x, i) => res[i] === 'Won'), 0) >= 3, ghost >= 1, near >= 1, won.some(s => s.type === 'Acca' && s.legs >= 4), won.some(s => s.type === 'Builder' && s.legs >= 4),
      set.length >= 1 && totalPL > 0, sum.length >= 10, Math.max(0, ...sum.map(s => s.potential || 0)) >= 100, new Set(sum.map(s => s.date)).size >= 3, mk('Anytime scorer') + mk('To score or assist') + mk('Shots on target') >= 1];
    const ht = heat(res);
    // results calendar for this month
    const cal = {};
    set.forEach(s => { if (s.date && s.date.slice(0, 7) === nowK) cal[s.date] = (cal[s.date] || 0) + (s.pl || 0); });
    sum.filter(s => s.outcome === 'Live' && s.date && s.date.slice(0, 7) === nowK).forEach(s => { if (!(s.date in cal)) cal[s.date] = 'live'; });
    return {
      level, title: TITLES[Math.min(level, 10) - 1], rank: RANK_NAMES[rankN], nextRank: rankN >= 8 ? 'Legend' : RANK_NAMES[rankN + 1], points, toNextRank: rankN >= 8 ? 0 : RANKS[rankN + 1] - points,
      xp, levelBase: base, nextXP, trophies: cab.reduce((a, c) => a + c.tier, 0), secretsFound: secrets.filter(Boolean).length,
      records: [['Current streak', ht.len ? ht.len + (ht.type === 'Won' ? ' W' : ' L') : '-'], ['Best win streak', String(Math.max(0, ...rn.filter((x, i) => res[i] === 'Won'), 0))], ['Worst losing run', String(Math.max(0, ...rn.filter((x, i) => res[i] === 'Lost'), 0))],
        ['Biggest stake', fm(Math.max(0, ...sum.map(s => s.stake || 0)))], ['Biggest return', fm(Math.max(0, ...set.map(s => s.ret || 0)))], ['Total P/L', fm(totalPL)]],
      heat: ht.label, cabinet: cab,
      secrets: SECRETS.map((s, i) => ({ name: s[0], how: s[1], found: secrets[i] })),
      badges: BADGES.map((b, i) => ({ name: b[0], how: b[1], got: badges[i] })),
      week: { range: short(MON(new Date())) + ' to ' + short(new Date(MON(new Date()).getTime() + 6 * 864e5)), done: thisWeek.quests.filter(Boolean).length, xp: thisWeek.xp, streak: cur, best: bestStreak,
        quests: QUESTS.map((q, i) => ({ name: q[0], how: q[1], xp: q[2], done: thisWeek.quests[i], progress: qProg[i] })) },
      season: { name: mName(nowK), score: curS.score, daysLeft: Math.max(0, Math.ceil((endM - new Date()) / 864e5)), record, recordName: recordK ? mName(recordK) : '', target: record || 300, progress: Math.max(0, Math.min(1, curS.score / (record || 300))) },
      seasons: Object.keys(months).sort().reverse().map(k => ({ name: mName(k), bets: months[k].bets, wins: months[k].wins, pl: fm(months[k].pl), score: months[k].score, best: k !== nowK && months[k].score === record && record > 0 })),
      hall: won.slice().sort((a, b) => (b.pl || 0) - (a.pl || 0)).slice(0, 5).map(s => ({ tab: s.tab, date: fd(s.date), stake: fm(s.stake), ret: fm(s.ret), pl: fm(s.pl) })),
      next: cab.filter(c => c.tier < 4).sort((a, b) => b.progress - a.progress).slice(0, 3),
      calendar: { month: mName(nowK), days: cal }
    };
  };
})();
