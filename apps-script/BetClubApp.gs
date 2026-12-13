/**
 * Bet Club app: the backend for the phone app.
 *
 * Since December 2026 the app keeps the bets itself and works out every chance on the phone.
 * This script only does what a phone can't:
 *   - fetches football data (FPL, Premier League line-ups, ESPN) for the app
 *   - serves the reference data (ratings, team and player numbers, referees) from the sheet's
 *     data tabs, which the morning triggers keep up to date
 *   - keeps a backup copy of every bet in the hidden "App data" tab
 *
 * Setup (once):
 *   1. Run bcSetup from the toolbar and allow access. It creates your app key.
 *   2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   3. Copy the web app URL. Paste the URL and the key into the app's Settings.
 *
 * Every request must carry the key, so nobody else can read or change anything.
 */

/* ---------- setup ---------- */

function bcSetup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('BC_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    props.setProperty('BC_KEY', key);
  }
  var msg = 'Your Bet Club app key is: ' + key + '\n\nNext: Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone), then paste the URL and this key into the app.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return key;
}

function bcResetKey() {
  PropertiesService.getScriptProperties().deleteProperty('BC_KEY');
  return bcSetup();
}

/* ---------- web entry points ---------- */

function doGet(e) { return bcHandle_((e && e.parameter) || {}); }

function doPost(e) {
  var p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) {}
  return bcHandle_(p);
}


var BC_READ = {
  ping: function () { return { sheet: SpreadsheetApp.getActive().getName(), time: new Date().toISOString(), backend: 2 }; },
  reference: bcReference_,
  loadAll: bcLoadAll_,
  fetchLineups: bcFetchLineups_,
  players: bcPlayers_,
  ratings: bcRatings_
};

var BC_WRITE = {
  saveDocs: bcSaveDocs_,
  deleteDoc: bcDeleteDoc_,
  refreshModel: function () { return bcRefreshRatings(); }
};

function bcHandle_(p) {
  var out;
  try {
    var key = PropertiesService.getScriptProperties().getProperty('BC_KEY');
    if (!key) throw new Error('Run bcSetup in Apps Script first');
    if (String(p.key || '') !== key) throw new Error('Wrong app key');
    var action = String(p.action || '');
    if (BC_READ[action]) {
      out = { ok: true, data: BC_READ[action](p) };
    } else if (BC_WRITE[action]) {
      var lock = LockService.getDocumentLock();
      lock.waitLock(25000);
      try {
        var res = BC_WRITE[action](p);
        SpreadsheetApp.flush();
        out = { ok: true, data: res };
      } finally {
        lock.releaseLock();
      }
    } else {
      throw new Error('Unknown action: ' + action);
    }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- helpers ---------- */

function bcProps_() { return PropertiesService.getDocumentProperties(); }


function bcGetJson_(name, fallback) {
  var v = bcProps_().getProperty(name);
  if (!v) return fallback;
  try { return JSON.parse(v); } catch (e) { return fallback; }
}

function bcSetJson_(name, value) { bcProps_().setProperty(name, JSON.stringify(value)); }

function bcIso_(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString();
  return '';
}

function bcTrim_(rows) {
  return rows.map(function (r) { return r.map(function (c) { return String(c); }); });
}

function bcSquads_(teams) {
  var sh = SpreadsheetApp.getActive().getSheetByName('Squads');
  var out = {};
  if (!sh) return out;
  var v = sh.getRange(1, 1, Math.min(sh.getMaxRows(), 70), sh.getLastColumn()).getDisplayValues();
  teams.forEach(function (t) {
    var c = v[0].indexOf(t);
    out[t] = c < 0 ? [] : v.slice(1).map(function (r) { return r[c]; }).filter(function (n) { return n && n !== 'Loading'; });
  });
  return out;
}

function bcTeams_() {
  return SpreadsheetApp.getActive().getSheetByName('Team calc').getRange('A2:A21').getDisplayValues().map(function (r) { return r[0]; }).filter(String);
}

/* ---------- match model: opponent-adjusted team ratings ----------
 * Rates every team's attack and defence from this season's results, using a blend of
 * expected goals (70%) and actual goals (30%) from the Fantasy Premier League data, and
 * adjusting for the opponents faced. Recent matches count more (half-life 120 days), and
 * ratings are pulled gently towards average while the season is young.
 * Expected goals for a match: home = base x home advantage x home attack x away defence,
 *                             away = base x away attack x home defence.
 */
var BC_MODEL = { wXg: 0.7, halfLifeDays: 120, ridge: 3, sheet: 'Model ratings' };
var BC_FPL_NAMES = { 'Brighton': 'Brighton & Hove Albion', 'Leeds': 'Leeds United', 'Man City': 'Manchester City', 'Man Utd': 'Manchester United', 'Newcastle': 'Newcastle United', "Nott'm Forest": 'Nottingham Forest', 'Spurs': 'Tottenham Hotspur', 'Wolves': 'Wolverhampton Wanderers', 'West Ham': 'West Ham United', 'Hull': 'Hull City', 'Coventry': 'Coventry City', 'Ipswich': 'Ipswich Town', 'Leicester': 'Leicester City' };

function bcFplName_(n, sheetTeams) {
  if (BC_FPL_NAMES[n]) return BC_FPL_NAMES[n];
  if (sheetTeams.indexOf(n) >= 0) return n;
  for (var i = 0; i < sheetTeams.length; i++) if (sheetTeams[i].indexOf(n) === 0) return sheetTeams[i];
  return n;
}

function bcFetchJson_(url) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (r.getResponseCode() !== 200) throw new Error('FPL ' + r.getResponseCode() + ' for ' + url);
  return JSON.parse(r.getContentText());
}

/* Pure fitting step, kept separate so it can be tested on its own.
 * matches: [{h, a, hs, as, hxg, axg, t}] with h/a team indexes and t = days before now. */
function bcFitRatings_(matches, nTeams, opt) {
  opt = opt || BC_MODEL;
  var att = [], dfn = [], i, s, sweep;
  for (i = 0; i < nTeams; i++) { att.push(0); dfn.push(0); }
  var mu = Math.log(1.3), hm = 0.15;
  var M = matches.map(function (m) {
    return { h: m.h, a: m.a, w: Math.pow(0.5, m.t / opt.halfLifeDays), yh: opt.wXg * m.hxg + (1 - opt.wXg) * m.hs, ya: opt.wXg * m.axg + (1 - opt.wXg) * m.as };
  });
  var lam = function () {
    return M.map(function (m) { return [Math.exp(mu + hm + att[m.h] + dfn[m.a]), Math.exp(mu + att[m.a] + dfn[m.h])]; });
  };
  var cap = function (x) { return Math.max(-1, Math.min(1, x)); };
  for (sweep = 0; sweep < 500; sweep++) {
    var step = 0, L, g, hh;
    // 1. overall goal level
    L = lam(); g = 0; hh = 0;
    M.forEach(function (m, k) { g += m.w * (m.yh - L[k][0] + m.ya - L[k][1]); hh += m.w * (L[k][0] + L[k][1]); });
    mu += cap(g / hh); step = Math.max(step, Math.abs(g / hh));
    // 2. home advantage
    L = lam(); g = 0; hh = 0;
    M.forEach(function (m, k) { g += m.w * (m.yh - L[k][0]); hh += m.w * L[k][0]; });
    hm += cap(g / hh); step = Math.max(step, Math.abs(g / hh));
    // 3. attack ratings (independent of each other given the rest), with the pull towards average
    L = lam();
    var gA = att.map(function (v) { return -2 * opt.ridge * v; }), hA = att.map(function () { return 2 * opt.ridge; });
    M.forEach(function (m, k) { gA[m.h] += m.w * (m.yh - L[k][0]); hA[m.h] += m.w * L[k][0]; gA[m.a] += m.w * (m.ya - L[k][1]); hA[m.a] += m.w * L[k][1]; });
    for (i = 0; i < nTeams; i++) { att[i] += cap(gA[i] / hA[i]); step = Math.max(step, Math.abs(gA[i] / hA[i])); }
    // 4. defence ratings
    L = lam();
    var gD = dfn.map(function (v) { return -2 * opt.ridge * v; }), hD = dfn.map(function () { return 2 * opt.ridge; });
    M.forEach(function (m, k) { gD[m.a] += m.w * (m.yh - L[k][0]); hD[m.a] += m.w * L[k][0]; gD[m.h] += m.w * (m.ya - L[k][1]); hD[m.h] += m.w * L[k][1]; });
    for (i = 0; i < nTeams; i++) { dfn[i] += cap(gD[i] / hD[i]); step = Math.max(step, Math.abs(gD[i] / hD[i])); }
    // keep ratings centred so 1.00 means average (the goal level absorbs the shift)
    var ma = att.reduce(function (x, y) { return x + y; }, 0) / nTeams, md = dfn.reduce(function (x, y) { return x + y; }, 0) / nTeams;
    for (i = 0; i < nTeams; i++) { att[i] -= ma; dfn[i] -= md; }
    mu += ma + md;
    if (step < 1e-9 && sweep > 10) break;
  }
  return { mu: mu, home: hm, att: att, dfn: dfn, sweeps: sweep };
}

/* Fetches this season's results and expected goals, fits the ratings and writes the Model ratings tab. */
function bcRefreshRatings() {
  var ss = SpreadsheetApp.getActive();
  var sheetTeams = bcTeams_();
  var base = 'https://fantasy.premierleague.com/api/';
  var boot = bcFetchJson_(base + 'bootstrap-static/');
  var fixtures = bcFetchJson_(base + 'fixtures/');
  var teamName = {}, teamIdx = {}, names = [];
  boot.teams.forEach(function (t, i) { teamName[t.id] = bcFplName_(t.name, sheetTeams); teamIdx[t.id] = i; names.push(teamName[t.id]); });
  // per-match team expected goals = sum of each player's expected goals in that match
  var players = boot.elements.filter(function (e) { return e.minutes > 0; });
  var xg = {};
  for (var b = 0; b < players.length; b += 40) {
    var batch = players.slice(b, b + 40);
    var res = UrlFetchApp.fetchAll(batch.map(function (e) { return { url: base + 'element-summary/' + e.id + '/', muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } }; }));
    res.forEach(function (r, k) {
      if (r.getResponseCode() !== 200) return;
      var team = batch[k].team;
      (JSON.parse(r.getContentText()).history || []).forEach(function (row) {
        if (!row.minutes) return;
        var key = row.fixture + '_' + team;
        xg[key] = (xg[key] || 0) + parseFloat(row.expected_goals || 0);
      });
    });
    Utilities.sleep(150);
  }
  var now = Date.now(), matches = [];
  fixtures.forEach(function (f) {
    if (!f.finished || f.team_h_score === null) return;
    var hx = xg[f.id + '_' + f.team_h], ax = xg[f.id + '_' + f.team_a];
    if (hx === undefined || ax === undefined) return;
    matches.push({ h: teamIdx[f.team_h], a: teamIdx[f.team_a], hs: f.team_h_score, as: f.team_a_score, hxg: hx, axg: ax, t: (now - new Date(f.kickoff_time).getTime()) / 86400000 });
  });
  if (matches.length < 20) throw new Error('Only ' + matches.length + ' matches with expected goals, so the ratings were not updated');
  var fit = bcFitRatings_(matches, names.length);
  var games = names.map(function () { return 0; });
  matches.forEach(function (m) { games[m.h]++; games[m.a]++; });
  var rows = names.map(function (n, i) { return [n, Math.exp(fit.att[i]), Math.exp(fit.dfn[i]), Math.exp(fit.att[i] - fit.dfn[i]), games[i]]; });
  rows.sort(function (x, y) { return y[3] - x[3]; });

  var sh = ss.getSheetByName(BC_MODEL.sheet) || ss.insertSheet(BC_MODEL.sheet);
  sh.clear();
  sh.getRange('A1').setValue('MODEL RATINGS').setFontWeight('bold').setFontSize(14);
  sh.getRange('A2').setValue('Opponent-adjusted team ratings from this season: 70% expected goals, 30% actual goals, recent matches weighted more. 1.00 is average. Attack above 1 scores more; defence below 1 concedes less. Refreshed every morning by the Bet Club script.').setWrap(true);
  sh.getRange('A4:E4').setValues([['TEAM', 'ATTACK', 'DEFENCE', 'OVERALL', 'GAMES']]).setFontWeight('bold');
  sh.getRange(5, 1, rows.length, 5).setValues(rows);
  sh.getRange(5, 2, rows.length, 3).setNumberFormat('0.00');
  sh.getRange('G4:H9').setValues([
    ['Away side base goals', Math.exp(fit.mu)],
    ['Home advantage (goals multiplier)', Math.exp(fit.home)],
    ['Matches used', matches.length],
    ['Updated', new Date()],
    ['Expected goals weight', BC_MODEL.wXg],
    ['Pull towards average', BC_MODEL.ridge]
  ]);
  sh.getRange('H4:H5').setNumberFormat('0.000');
  sh.getRange('H7').setNumberFormat('d mmm yyyy hh:mm');
  sh.getRange('G4:G9').setFontWeight('bold');
  sh.setColumnWidth(1, 190); sh.setColumnWidth(7, 230);
  sh.setFrozenRows(4);
  return { matches: matches.length, updated: new Date().toISOString(), top: rows[0][0] };
}

/* Run once from the editor: refreshes the ratings every morning at about 6am. */
function bcInstallModelTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'bcRefreshRatings') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('bcRefreshRatings').timeBased().everyDays(1).atHour(6).create();
  return bcRefreshRatings();
}

function bcRatings_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(BC_MODEL.sheet);
  if (!sh) return { rows: [], info: [] };
  return { rows: bcTrim_(sh.getRange('A5:E24').getDisplayValues()).filter(function (r) { return r[0]; }), info: bcTrim_(sh.getRange('G4:H9').getDisplayValues()) };
}

/* ---------- line-ups, names and FPL ---------- */

function bcNorm_(x) {
  return String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function bcTeamKey_(x) {
  var n = bcNorm_(x).replace(/\bmanchester city\b|\bman city\b/, 'mancity').replace(/\bmanchester united\b|\bman united\b|\bman utd\b/, 'manutd');
  return n.replace(/\b(afc|fc|and|hove albion|hotspur|wanderers|united|city|town)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

function bcSameTeam_(a, b) {
  var x = bcTeamKey_(a), y = bcTeamKey_(b);
  if (!x || !y) return false;
  if (x === y || x.indexOf(y) === 0 || y.indexOf(x) === 0) return true;
  var alias = { 'man utd': 'manchester', 'man united': 'manchester', 'spurs': 'tottenham', 'nottm forest': 'nottingham forest', 'wolves': 'wolverhampton' };
  return (alias[x] || x) === (alias[y] || y);
}

function bcMatchName_(raw, squad) {
  var r = bcNorm_(raw), rt = r.split(' ');
  var best = [], i;
  for (i = 0; i < squad.length; i++) {
    var c = bcNorm_(squad[i]), ct = c.split(' '), sc = 0;
    if (c === r) sc = 100;
    else if (rt.every(function (t) { return ct.indexOf(t) >= 0; }) || ct.every(function (t) { return rt.indexOf(t) >= 0; })) sc = 92;
    else if (rt[rt.length - 1] === ct[ct.length - 1] && rt[0].charAt(0) === ct[0].charAt(0)) sc = 88;
    else if (rt[rt.length - 1] === ct[ct.length - 1]) sc = 82;
    else if (rt.some(function (t) { return t.length > 3 && ct.indexOf(t) >= 0; })) sc = 70;
    else {
      var a = rt[rt.length - 1], b = ct[ct.length - 1], same = 0;
      for (var k = 0; k < Math.min(a.length, b.length); k++) if (a.charAt(k) === b.charAt(k)) same++;
      sc = Math.round(60 * same / Math.max(a.length, b.length));
    }
    best.push({ name: squad[i], sc: sc });
  }
  best.sort(function (x, y) { return y.sc - x.sc; });
  var top = best[0] || { sc: 0 };
  var sure = top.sc >= 82 && (!best[1] || best[1].sc < top.sc);
  return { raw: raw, name: sure ? top.name : '', options: best.slice(0, 4).filter(function (b) { return b.sc >= 40; }).map(function (b) { return b.name; }) };
}

function bcHttpJson_(url, headers) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: headers || { 'User-Agent': 'Mozilla/5.0' } });
  if (r.getResponseCode() !== 200) throw new Error(r.getResponseCode() + ' from ' + url.split('/')[2]);
  return JSON.parse(r.getContentText());
}

function bcLineupsPL_(home, away, ko) {
  var hdr = { 'User-Agent': 'Mozilla/5.0', 'Origin': 'https://www.premierleague.com', 'Referer': 'https://www.premierleague.com/' };
  var base = 'https://sdp-prem-prod.premier-league-prod.pulselive.com/api/';
  var mw = 0;
  try { mw = Number(bcHttpJson_('https://resources.premierleague.com/premierleague25/config/current-gameweek.json', hdr).matchweek) || 0; } catch (e) {}
  var season = ko ? (ko.getMonth() >= 6 ? ko.getFullYear() : ko.getFullYear() - 1) : new Date().getFullYear();
  var weeks = mw ? [mw, mw + 1, mw - 1, mw + 2] : [];
  var match = null;
  for (var i = 0; i < weeks.length && !match; i++) {
    if (weeks[i] < 1) continue;
    var j;
    try { j = bcHttpJson_(base + 'v1/competitions/8/seasons/' + season + '/matchweeks/' + weeks[i] + '/matches', hdr); } catch (e) { continue; }
    (j.data || []).forEach(function (m) { if (!match && bcSameTeam_(m.homeTeam.name, home) && bcSameTeam_(m.awayTeam.name, away)) match = m; });
  }
  if (!match) throw new Error('Match not found on the Premier League feed');
  var lu = bcHttpJson_(base + 'v3/matches/' + match.matchId + '/lineups', hdr);
  var side = function (t) {
    if (!t || !t.players || !t.players.length || !t.formation || !t.formation.lineup) return null;
    var byId = {};
    t.players.forEach(function (p) { byId[p.id] = { name: p.knownName || (p.firstName + ' ' + p.lastName), num: p.shirtNum, pos: p.position, captain: !!p.isCaptain }; });
    var rows = t.formation.lineup.map(function (row) { return row.map(function (id) { return byId[id]; }).filter(Boolean); });
    return { formation: t.formation.formation, rows: rows, subs: (t.formation.subs || []).map(function (id) { return byId[id]; }).filter(Boolean) };
  };
  return { source: 'Premier League', home: side(lu.home_team), away: side(lu.away_team) };
}

function bcLineupsESPN_(home, away, ko) {
  var d = ko || new Date();
  var ymd = Utilities.formatDate(d, 'Europe/London', 'yyyyMMdd');
  var sb = bcHttpJson_('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=' + ymd);
  var ev = null;
  (sb.events || []).forEach(function (e) {
    var c = e.competitions[0].competitors, h = c.filter(function (x) { return x.homeAway === 'home'; })[0], a = c.filter(function (x) { return x.homeAway === 'away'; })[0];
    if (!ev && h && a && bcSameTeam_(h.team.displayName, home) && bcSameTeam_(a.team.displayName, away)) ev = e;
  });
  if (!ev) throw new Error('Match not found on ESPN');
  var sm = bcHttpJson_('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=' + ev.id);
  var side = function (teamName) {
    var r = (sm.rosters || []).filter(function (x) { return bcSameTeam_(x.team.displayName, teamName); })[0];
    if (!r || !r.roster || !r.roster.length) return null;
    var pl = r.roster.map(function (p) { return { name: p.athlete.displayName, num: p.jersey, pos: p.position ? p.position.displayName : '', starter: p.starter, place: Number(p.formationPlace) || 99 }; });
    var xi = pl.filter(function (p) { return p.starter; }).sort(function (x, y) { return x.place - y.place; });
    var shape = String(r.formation || '').split('-').map(Number).filter(Boolean), rows = [[xi[0]]], k = 1;
    shape.forEach(function (n) { rows.push(xi.slice(k, k + n)); k += n; });
    if (k < xi.length || !shape.length) rows = [xi];
    return { formation: r.formation || '', rows: rows, subs: pl.filter(function (p) { return !p.starter; }) };
  };
  return { source: 'ESPN', home: side(home), away: side(away) };
}

function bcFetchLineups_(p) {
  var home = String(p.home || ''), away = String(p.away || '');
  if (!home || !away) throw new Error('Choose both teams first');
  var ko = p.kickoff ? new Date(p.kickoff) : null;
  if (ko && isNaN(ko)) ko = null;
  var got = null, notes = [];
  try { got = bcLineupsPL_(home, away, ko); } catch (e) { notes.push(String(e.message || e)); }
  if (!got || !got.home || !got.away) {
    try { var es = bcLineupsESPN_(home, away, ko); if (es.home && es.away) got = es; } catch (e) { notes.push(String(e.message || e)); }
  }
  if (!got || !got.home || !got.away) return { announced: false, note: 'Line-ups are not out yet. They usually come about an hour before kick-off.' + (notes.length ? ' (' + notes.join('; ') + ')' : '') };
  var squads = bcSquads_([home, away]);
  var pdata = bcPlayerRows_();
  var fit = function (team, side) {
    var squad = (squads[team] || []).slice();
    pdata.forEach(function (r) { if (r.team === team && squad.indexOf(r.name) < 0) squad.push(r.name); });
    var mapP = function (pl) { var m = bcMatchName_(pl.name, squad); m.num = pl.num; m.pos = pl.pos; m.captain = pl.captain; return m; };
    return { formation: side.formation, rows: side.rows.map(function (row) { return row.map(mapP); }), subs: side.subs.slice(0, 9).map(mapP), squad: squad };
  };
  return { announced: true, source: got.source, home: fit(home, got.home), away: fit(away, got.away) };
}

function bcPlayerRows_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Player data');
  if (!sh) return [];
  var v = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 22).getDisplayValues();
  return v.filter(function (r) { return r[0]; }).map(function (r) {
    return { name: r[0], team: r[3], pos: r[4], status: r[5], chance: r[6], news: r[7], apps: Number(r[8]) || 0, starts: Number(r[9]) || 0, mins: Number(r[10]) || 0, goals: Number(r[11]) || 0, assists: Number(r[12]) || 0, yellows: Number(r[13]) || 0, reds: Number(r[14]) || 0, xg: Number(r[15]) || 0, xa: Number(r[16]) || 0, gamesScored: Number(r[17]) || 0, gamesGA: Number(r[18]) || 0, gamesBooked: Number(r[19]) || 0 };
  });
}

function bcFplIds_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('BC_FPLIDS');
  if (hit) return JSON.parse(hit);
  var boot = bcFetchJson_('https://fantasy.premierleague.com/api/bootstrap-static/');
  var teams = {}; boot.teams.forEach(function (t) { teams[t.id] = t.short_name; });
  var map = {};
  boot.elements.forEach(function (e) { map[bcNorm_(e.first_name + ' ' + e.second_name)] = [e.id, teams[e.team]]; });
  var tshort = {}; boot.teams.forEach(function (t) { tshort[t.id] = t.short_name; });
  var json = JSON.stringify({ map: map, teams: tshort });
  if (json.length < 95000) cache.put('BC_FPLIDS', json, 21600);
  return { map: map, teams: tshort };
}

function bcPlayers_(p) {
  var names = (p.names || []).slice(0, 30);
  var rows = bcPlayerRows_(), byName = {};
  rows.forEach(function (r) { byName[bcNorm_(r.name)] = r; });
  var out = {}, need = [];
  var ids = null;
  try { ids = bcFplIds_(); } catch (e) {}
  var cache = CacheService.getScriptCache();
  names.forEach(function (n) {
    var r = byName[bcNorm_(n)];
    if (!r) { var m = bcMatchName_(n, rows.map(function (x) { return x.name; })); if (m.name) r = byName[bcNorm_(m.name)]; }
    if (!r) return;
    out[n] = JSON.parse(JSON.stringify(r));
    var id = ids && ids.map[bcNorm_(r.name)];
    if (!id) return;
    var c = cache.get('BC_FORM_' + id[0]);
    if (c) out[n].form = JSON.parse(c); else need.push({ n: n, id: id[0] });
  });
  if (need.length && ids) {
    var res = UrlFetchApp.fetchAll(need.map(function (x) { return { url: 'https://fantasy.premierleague.com/api/element-summary/' + x.id + '/', muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } }; }));
    res.forEach(function (r, k) {
      if (r.getResponseCode() !== 200) return;
      var hist = (JSON.parse(r.getContentText()).history || []).slice(-5).map(function (h) {
        return { opp: ids.teams[h.opponent_team] || '', home: h.was_home, min: h.minutes, g: h.goals_scored, a: h.assists, y: h.yellow_cards, r: h.red_cards, xg: Number(h.expected_goals || 0), ko: h.kickoff_time };
      });
      out[need[k].n].form = hist;
      cache.put('BC_FORM_' + need[k].id, JSON.stringify(hist), 10800);
    });
  }
  return out;
}

/* ---------- reference data for the app ---------- */

/* Everything the phone's model needs, read once from the data tabs the morning triggers keep fresh. */
function bcReference_() {
  var ss = SpreadsheetApp.getActive();
  var get = function (name, a1) { var sh = ss.getSheetByName(name); return sh ? sh.getRange(a1).getValues() : []; };
  var n = function (x) { return typeof x === 'number' ? x : (x === '' || x === null ? 0 : Number(x) || 0); };
  var teams = get('Team calc', 'A2:U21').filter(function (r) { return r[0]; }).map(function (r) {
    return { team: r[0], P: n(r[1]), W: n(r[2]), D: n(r[3]), L: n(r[4]), GF: n(r[5]), GA: n(r[6]), gpg: n(r[7]), btts: n(r[8]), o25: n(r[9]), o35: n(r[10]),
      scoredIn: n(r[11]), cleanSheet: n(r[12]), xg: n(r[13]), corners: n(r[14]), yellows: n(r[15]), reds: n(r[16]), fouls: n(r[17]), results: String(r[19] || ''), games: n(r[20]) };
  });
  var rat = { teams: {} };
  get('Model ratings', 'A5:E24').forEach(function (r) { if (r[0]) rat.teams[r[0]] = { att: n(r[1]), def: n(r[2]), overall: n(r[3]), games: n(r[4]) }; });
  get('Model ratings', 'G4:H9').forEach(function (r) {
    if (r[0] === 'Away side base goals') rat.base = n(r[1]);
    if (r[0] === 'Home advantage (goals multiplier)') rat.homeAdv = n(r[1]);
    if (r[0] === 'Matches used') rat.matches = n(r[1]);
    if (r[0] === 'Updated' && r[1] instanceof Date) rat.updated = r[1].toISOString();
  });
  var players = get('Player data', 'A2:U800').filter(function (r) { return r[0]; }).map(function (r) {
    return { name: r[0], key: r[1], shortKey: r[2], team: r[3], pos: r[4], status: r[5], chance: r[6] === '' ? '' : n(r[6]), news: String(r[7] || ''),
      apps: n(r[8]), starts: n(r[9]), mins: n(r[10]), goals: n(r[11]), assists: n(r[12]), yellows: n(r[13]), reds: n(r[14]), xg: n(r[15]), xa: n(r[16]),
      gamesScored: n(r[17]), gamesGA: n(r[18]), gamesBooked: n(r[19]), gamesSB: n(r[20]) };
  });
  var referees = [];
  try { referees = bcRefereesFetch_(); } catch (e) {}
  if (!referees.length) referees = get('Referees', 'A6:F60').filter(function (r) { return r[0] && !/^Waiting/.test(r[0]); }).map(function (r) {
    return { name: r[0], games: n(r[1]), yellows: n(r[2]), reds: n(r[3]), cards: n(r[4]), factor: n(r[5]) };
  });
  var tsh = ss.getSheetByName('Team data');
  var table = tsh ? tsh.getRange('A1:V21').getDisplayValues().filter(function (r) { return r[1]; }) : [];
  var teamNames = teams.map(function (t) { return t.team; });
  return { fetchedAt: new Date().toISOString(), ratings: rat, teams: teams, players: players, referees: referees, table: table, squads: bcSquads_(teamNames) };
}

/* Cards by referee from football-data.co.uk, worked out here because the sheet's IMPORTDATA formula
   only refreshes while someone has the sheet open. Factor = cards a game, pulled towards the league
   average by 6 games of weighting, divided by the league average (as on the old Referees tab). */
function bcRefereesFetch_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('BC_REFS');
  if (hit) return JSON.parse(hit);
  var now = new Date(), y = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  var season = String(y % 100) + String((y + 1) % 100);
  var res = UrlFetchApp.fetch('https://www.football-data.co.uk/mmz4281/' + season + '/E0.csv', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('football-data ' + res.getResponseCode());
  var rows = Utilities.parseCsv(res.getContentText());
  var h = rows[0], ix = function (k) { return h.indexOf(k); };
  var cR = ix('Referee'), cHY = ix('HY'), cAY = ix('AY'), cHR = ix('HR'), cAR = ix('AR');
  if (cR < 0 || cHY < 0) throw new Error('football-data columns changed');
  var by = {}, totalCards = 0, games = 0;
  rows.slice(1).forEach(function (r) {
    if (!r[cR]) return;
    var y1 = Number(r[cHY]) + Number(r[cAY]), r1 = Number(r[cHR]) + Number(r[cAR]);
    if (isNaN(y1)) return;
    var o = by[r[cR]] || (by[r[cR]] = { g: 0, y: 0, r: 0 });
    o.g++; o.y += y1; o.r += r1 || 0; totalCards += y1 + (r1 || 0); games++;
  });
  var L = games ? totalCards / games : 4, W = 6;
  var out = Object.keys(by).map(function (k) {
    var o = by[k], cards = (o.y + o.r) / o.g;
    return { name: k, games: o.g, yellows: o.y / o.g, reds: o.r / o.g, cards: cards, factor: ((o.g * cards + W * L) / (o.g + W)) / L };
  }).sort(function (a, b) { return b.games - a.games || a.name.localeCompare(b.name); });
  try { cache.put('BC_REFS', JSON.stringify(out), 21600); } catch (e) {}
  return out;
}

/* ---------- the bet store: one row per document in the hidden "App data" tab ---------- */

var BC_STORE = 'App data';
var BC_CHUNK = 45000;

function bcStore_() {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(BC_STORE);
  if (!sh) {
    sh = ss.insertSheet(BC_STORE);
    sh.getRange(1, 1, 1, 4).setValues([['ID', 'UPDATED', 'DELETED', 'JSON (continues across columns)']]);
    sh.hideSheet();
  }
  return sh;
}

function bcStoreRows_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var w = Math.max(4, sh.getLastColumn());
  return sh.getRange(2, 1, last - 1, w).getValues();
}

/* Every stored document. The app sends "since" to get only what changed after its last sync. */
function bcLoadAll_(p) {
  var since = Number(p.since) || 0, out = [];
  bcStoreRows_(bcStore_()).forEach(function (r) {
    if (!r[0]) return;
    var up = Number(r[1]) || 0;
    if (up <= since) return;
    if (r[2] === true) { out.push({ id: String(r[0]), updatedAt: up, deleted: true }); return; }
    var json = r.slice(3).join('');
    try { out.push({ id: String(r[0]), updatedAt: up, data: JSON.parse(json) }); } catch (e) {}
  });
  return { docs: out, at: Date.now() };
}

/* Saves documents. A document already stored with a newer time is left alone and returned instead. */
function bcSaveDocs_(p) {
  var sh = bcStore_(), rows = bcStoreRows_(sh), idx = {}, saved = [], newer = [];
  rows.forEach(function (r, i) { if (r[0]) idx[String(r[0])] = i + 2; });
  (p.docs || []).forEach(function (d) {
    if (!d || !d.id) return;
    var row = idx[d.id], up = Number(d.updatedAt) || Date.now();
    if (row) {
      var cur = Number(sh.getRange(row, 2).getValue()) || 0;
      if (cur > up) { newer.push(d.id); return; }
    } else {
      row = sh.getLastRow() + 1;
      idx[d.id] = row;
    }
    var json = JSON.stringify(d.data || {}), parts = [];
    for (var i = 0; i < json.length; i += BC_CHUNK) parts.push(json.slice(i, i + BC_CHUNK));
    if (!parts.length) parts.push('{}');
    var width = Math.max(sh.getLastColumn(), 3 + parts.length);
    var vals = [d.id, up, false].concat(parts);
    while (vals.length < width) vals.push('');
    var rg = sh.getRange(row, 1, 1, width);
    rg.setNumberFormat('@');
    sh.getRange(row, 2).setNumberFormat('0');
    rg.setValues([vals]);
    saved.push(d.id);
  });
  return { saved: saved, newer: newer, at: Date.now() };
}

function bcDeleteDoc_(p) {
  var sh = bcStore_(), rows = bcStoreRows_(sh);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(p.id)) {
      var w = rows[i].length, vals = [p.id, Date.now(), true];
      while (vals.length < w) vals.push('');
      sh.getRange(i + 2, 1, 1, w).setValues([vals]);
      return { deleted: true };
    }
  }
  return { deleted: false };
}
