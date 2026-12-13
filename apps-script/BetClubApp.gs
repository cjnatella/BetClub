/**
 * Bet Club app: web service for the phone app.
 *
 * Add this as a NEW file in the sheet's Apps Script project
 * (Extensions > Apps Script > + > Script, name it BetClubApp).
 * It does not touch the existing "Acca" menu script.
 *
 * Setup (once):
 *   1. Run bcSetup from the toolbar and allow access. It creates your app key
 *      and shows it in a pop-up in the sheet.
 *   2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   3. Copy the web app URL. Paste the URL and the key into the app's Settings.
 *
 * Every request must carry the key, so nobody else can read or change the sheet.
 */

var BC_LEG_FIRST = 48;
var BC_LEG_LAST = 57;
var BC_PLAYER_TYPES = ['Anytime scorer', 'To score or assist', 'To be carded', 'To score or be carded', 'Shots on target'];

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
  ping: function () { return { sheet: SpreadsheetApp.getActive().getName(), time: new Date().toISOString() }; },
  home: bcHome_,
  builder: function (p) { return bcBuilder_(p.tab); },
  acca: function (p) { return bcAcca_(p.tab); },
  teams: bcTeams_,
  tracker: bcTracker_,
  trophy: bcTrophy_,
  ratings: bcRatings_,
  referees: bcReferees_,
  fetchLineups: bcFetchLineups_,
  players: bcPlayers_,
  team: bcTeam_,
  playerIndex: bcPlayerIndex_,
  insights: function () {
    var sh = SpreadsheetApp.getActive().getSheetByName('Insights');
    if (!sh) return { rows: [] };
    var rows = sh.getRange('B1:J' + Math.min(sh.getLastRow(), 260)).getDisplayValues();
    while (rows.length && !rows[rows.length - 1].join('')) rows.pop();
    return { rows: rows };
  }
};

var BC_WRITE = {
  event: bcEvent_,
  undo: bcUndo_,
  editEvent: bcEditEvent_,
  stakeLimit: bcStakeLimit_,
  deleteDraft: bcDeleteDraft_,
  clock: bcClock_,
  legs: bcLegs_,
  lineup: bcLineup_,
  cashout: bcCashout_,
  newBuilder: bcNewBuilder_,
  accaEvent: bcAccaEvent_,
  accaStatus: bcAccaStatus_,
  newAcca: bcNewAcca_,
  accaSlip: bcAccaSlip_,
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

function bcSheet_(tab) {
  var sh = SpreadsheetApp.getActive().getSheetByName(String(tab || ''));
  if (!sh) throw new Error('No tab called ' + tab);
  return sh;
}

function bcMatchCentreRow_(sh) {
  var col = sh.getRange('B1:B140').getDisplayValues();
  for (var i = 0; i < col.length; i++) if (col[i][0] === 'MATCH CENTRE') return i + 1;
  throw new Error('This tab has no match centre (old layout?)');
}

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

/** Records the previous values of cells before an event changes them, for undo. */
function bcRecorder_(sh) {
  var changes = [];
  return {
    set: function (a1, value, asText) {
      var rg = sh.getRange(a1);
      changes.push({ a1: a1, prev: rg.getFormula() || rg.getValue(), fmt: rg.getNumberFormat() });
      if (asText) rg.setNumberFormat('@');
      rg.setValue(value);
    },
    changes: changes
  };
}

function bcPushEvent_(tab, desc, changes) {
  var name = 'BC_EV_' + tab;
  var list = bcGetJson_(name, []);
  list.push({ t: Date.now(), desc: desc, changes: changes });
  while (list.length > 40) list.shift();
  var json = JSON.stringify(list);
  while (json.length > 8500 && list.length > 1) { list.shift(); json = JSON.stringify(list); }
  bcProps_().setProperty(name, json);
}

function bcEventLog_(tab) {
  return bcGetJson_('BC_EV_' + tab, []).map(function (e) { return { t: e.t, desc: e.desc }; });
}

function bcAppendMinute_(current, minute) {
  var cur = String(current == null ? '' : current).trim();
  if (cur === '' || cur === '0') return minute;
  if (/^\d+$/.test(cur)) {
    var arr = [];
    for (var i = 0; i < Number(cur); i++) arr.push('?');
    cur = arr.join(', ');
  }
  return cur + ', ' + minute;
}

/* ---------- reads ---------- */

function bcHome_() {
  var ss = SpreadsheetApp.getActive();
  var dash = ss.getSheetByName('Dashboard');
  var stats = dash.getRange('B3:L4').getDisplayValues();
  var pl = dash.getRange('O3').getDisplayValue();
  var rows = dash.getRange('B7:M90').getDisplayValues();
  var bets = [];
  rows.forEach(function (r) {
    if (!r[0]) return;
    bets.push({ tab: r[0], date: r[1], type: r[2], outcome: r[3], status: r[4], legs: r[5], onTrack: r[6], stake: r[7], odds: r[8], potential: r[9], ret: r[10], pl: r[11] });
  });
  var form = dash.getRange('O20:O24').getDisplayValues().map(function (r) { return r[0]; }).filter(String);
  var names = ss.getSheets().map(function (s) { return s.getName(); });
  var builders = names.filter(function (n) { return /^Builder \d+$/.test(n); });
  var accas = names.filter(function (n) { return /^Acca \d+$/.test(n); });
  var md = {};
  try { md = bcMatchday_(bets); } catch (e) {}
  var stake = null;
  try { stake = bcStakeInfo_(); } catch (e) {}
  return {
    matchday: md,
    stake: stake,
    stats: { labels: stats[0], values: stats[1] },
    plText: pl,
    form: form,
    bets: bets,
    builders: builders,
    accas: accas
  };
}

function bcBuilder_(tab) {
  var sh = bcSheet_(tab);
  var v = sh.getRange('A1:T110').getDisplayValues();
  var cell = function (a1r, c) { return v[a1r - 1][c - 1]; };
  var mc = bcMatchCentreRow_(sh);
  var helper = sh.getRange('AD30:AD35').getDisplayValues().map(function (r) { return r[0]; });
  var desc = sh.getRange('AC' + BC_LEG_FIRST + ':AC' + BC_LEG_LAST).getDisplayValues();
  var minute = sh.getRange('AR46').getDisplayValue();

  var legs = [];
  for (var r = BC_LEG_FIRST; r <= BC_LEG_LAST; r++) {
    var row = v[r - 1];
    legs.push({
      n: r - BC_LEG_FIRST + 1,
      type: row[2], pick: row[3], line: row[8], superSub: row[9] === 'TRUE',
      status: row[11], chanceNow: row[15], count: row[16], model: row[18], season: row[19],
      desc: desc[r - BC_LEG_FIRST][0]
    });
  }

  var side = function (nameCol) {
    var starters = [], subs = [];
    for (var i = 0; i < 11; i++) {
      var rr = v[mc + 4 + i];
      starters.push({ name: rr[nameCol - 1], g: rr[nameCol], a: rr[nameCol + 1], sot: rr[nameCol + 2], yc: rr[nameCol + 3], rc: rr[nameCol + 4], off: rr[nameCol + 5], replacedBy: rr[nameCol + 6] });
    }
    for (var j = 0; j < 9; j++) {
      var sr = v[mc + 16 + j];
      subs.push({ name: sr[nameCol - 1], g: sr[nameCol], a: sr[nameCol + 1], sot: sr[nameCol + 2], yc: sr[nameCol + 3], rc: sr[nameCol + 4], on: sr[nameCol + 5], forName: sr[nameCol + 6] });
    }
    return { starters: starters, subs: subs, corners: v[mc + 1][nameCol], ownGoals: v[mc + 2][nameCol] };
  };

  var home = cell(5, 4), away = cell(5, 14);
  var picks = sh.getRange('CM4:CM160').getDisplayValues().map(function (r) { return r[0]; }).filter(String);

  var scouting = {
    note: cell(11, 2),
    result: [13, 14, 15].map(function (r) { return [cell(r, 3), cell(r, 4), cell(r, 6), cell(r, 8)]; }),
    expected: cell(16, 4), likeliest: cell(17, 4),
    goals: [13, 14, 15, 16, 17, 18].map(function (r) { return [cell(r, 13), cell(r, 14), cell(r, 16), cell(r, 18)]; }),
    cornersCards: [21, 22, 23].map(function (r) { return [cell(r, 3), cell(r, 4), cell(r, 6), cell(r, 8)]; }),
    perGame: [[cell(24, 3), cell(24, 4)], [cell(25, 3), cell(25, 4)]],
    teamNews: cell(21, 13),
    scorers: [28, 29, 30, 31, 32, 33, 34, 35].map(function (r) { return [cell(r, 3), cell(r, 4), cell(r, 6), cell(r, 8), cell(r, 10)]; }),
    carders: [28, 29, 30, 31, 32, 33, 34, 35].map(function (r) { return [cell(r, 13), cell(r, 14), cell(r, 16), cell(r, 18)]; }),
    suggested: [38, 39, 40, 41, 42, 43].map(function (r) { return { type: cell(r, 3), pick: cell(r, 4), line: cell(r, 9), chance: cell(r, 10), fair: cell(r, 12), why: cell(r, 14) }; }),
    topThree: cell(44, 2)
  };

  var ko = sh.getRange('D6').getValue();
  return {
    tab: tab,
    banner: cell(1, 2),
    home: home, away: away,
    kickoffText: cell(6, 4), kickoffIso: bcIso_(ko),
    status: cell(6, 14),
    added1: cell(7, 4), added2: cell(7, 14),
    minute: minute,
    score: { home: helper[0], away: helper[1], cornersHome: helper[2], cornersAway: helper[3], cardsHome: helper[4], cardsAway: helper[5] },
    legs: legs,
    money: {
      stake: cell(59, 4), odds: cell(59, 14), ghost: cell(60, 4) === 'TRUE', free: cell(60, 9) === 'TRUE', ret: cell(60, 14),
      offer: cell(61, 4), cashed: cell(62, 4), review: cell(63, 4), didPay: cell(62, 14),
      chanceNow: cell(64, 4), range: cell(64, 14),
      modelLinked: cell(66, 4), implied: cell(67, 4), verdict: cell(68, 4), story: cell(69, 3)
    },
    referee: /^Referee/.test(cell(26, 3)) ? cell(26, 4) : null,
    referees: bcReferees_(),
    commentary: cell(66, 13),
    lineups: { home: side(3), away: side(13) },
    squads: bcSquads_([home, away]),
    picks: picks,
    scouting: scouting,
    clock: bcGetJson_('BC_CLOCK_' + tab, {}),
    shape: bcGetJson_('BC_SHAPE_' + tab, null),
    heartbeat: bcHeartbeat_(tab, cell(6, 14), minute, cell(64, 4)),
    events: bcEventLog_(tab).slice(-12)
  };
}

/* Keeps one "chance it comes in" reading per match minute while the match is on, for the app's chart. */
function bcHeartbeat_(tab, status, minute, chance) {
  var name = 'BC_HB_' + tab, hb = bcGetJson_(name, []);
  if (status === 'Underway') {
    var m = Math.round(parseFloat(minute)), pc = parseFloat(String(chance).replace('%', ''));
    if (!isNaN(m) && !isNaN(pc) && (!hb.length || hb[hb.length - 1][0] !== m)) {
      hb.push([m, pc]);
      while (JSON.stringify(hb).length > 8000) hb.shift();
      bcSetJson_(name, hb);
    }
  }
  return hb;
}

function bcReferees_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Referees');
  if (!sh) return [];
  return sh.getRange('A6:F60').getDisplayValues().filter(function (r) { return r[0] && !/^Waiting/.test(r[0]); })
    .map(function (r) { return { name: r[0], games: r[1], cards: r[4], factor: r[5] }; });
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

function bcAcca_(tab) {
  var sh = bcSheet_(tab);
  var v = sh.getRange('A1:U30').getDisplayValues();
  var koRaw = sh.getRange('B5:B16').getValues(), dateRaw = sh.getRange('C19').getValue();
  var fixtures = [];
  for (var r = 5; r <= 16; r++) {
    var x = v[r - 1];
    if (!x[2] && !x[6]) continue;
    fixtures.push({ row: r, ko: x[1], koIso: bcIso_(koRaw[r - 5][0]), home: x[2], hg: x[3], ag: x[5], away: x[6], pH: x[7], pD: x[8], pA: x[9], modelPick: x[10], confidence: x[11], fair: x[12], pick: x[13], odds: x[14], value: x[15], status: x[16], result: x[17], homeScorers: x[18], awayScorers: x[19], settled: x[20] === 'TRUE' });
  }
  var teams = [];
  fixtures.forEach(function (f) { teams.push(f.home, f.away); });
  return {
    tab: tab,
    banner: v[0][1],
    fixtures: fixtures,
    squads: bcSquads_(teams),
    dateIso: bcIso_(dateRaw),
    money: { date: v[18][2], stake: v[19][2], free: v[19][6] === 'TRUE', odds: v[20][2], ret: v[21][2], model: v[22][2], implied: v[23][2], verdict: v[24][2], offer: v[25][2], review: v[25][8], cashed: v[26][2], didPay: v[27][2] },
    commentary: v[18][8],
    events: bcEventLog_(tab).slice(-12)
  };
}

function bcTracker_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Leg tracker');
  if (!sh) throw new Error('No Leg tracker tab');
  var edge = SpreadsheetApp.getActive().getSheetByName('Edge check');
  return { edge: edge ? bcEdge_(edge) : null, summary: bcTrim_(sh.getRange('B4:K26').getDisplayValues()), ledger: bcTrim_(sh.getRange('B30:K90').getDisplayValues()).filter(function (r) { return r[0]; }) };
}

function bcEdge_(sh) {
  var top = sh.getRange('B4:N6').getDisplayValues();
  var cal = sh.getRange('O10:U23').getDisplayValues();
  var mk = sh.getRange('O29:W43').getDisplayValues();
  var bets = sh.getRange('B10:M90').getDisplayValues().filter(function (r) { return r[0] && r[5]; });
  return {
    tiles: [[top[0][0], top[1][0]], [top[0][2], top[1][2]], [top[0][4], top[1][4]], [top[0][6], top[1][6]], [top[0][8], top[1][8]], [top[0][10], top[1][10]], [top[0][12], top[1][12]]],
    verdict: top[2][0],
    bands: cal.slice(0, 9).map(function (r) { return { band: r[0], sugN: r[1], sugModel: r[2], sugIn: r[3], yourN: r[4], yourModel: r[5], yourIn: r[6] }; }),
    skill: { sug: cal[12][1], yours: cal[12][4] },
    calNote: cal[13][0],
    markets: mk.slice(0, 13).map(function (r) { return { market: r[0], sugN: r[1], sugFair: r[3], sugMargin: r[4], yourN: r[5], yourFair: r[7], yourMargin: r[8] }; }).filter(function (m) { return Number(m.sugN) || Number(m.yourN); }),
    marketTotal: mk[13],
    run: bets.map(function (r) { return { tab: r[0], exp: r[9], act: r[10] }; })
  };
}

function bcTrophy_() {
  var ss = SpreadsheetApp.getActive();
  return {
    room: bcTrim_(ss.getSheetByName('Trophy room').getRange('B1:M110').getDisplayValues()),
    dash: bcTrim_(ss.getSheetByName('Dashboard').getRange('B3:L4').getDisplayValues()),
    dashText: ss.getSheetByName('Dashboard').getRange('O3:O32').getDisplayValues().map(function (r) { return r[0]; })
  };
}

/* ---------- writes: builder ---------- */

function bcFindPlayer_(sh, mc, side, name) {
  var nameCol = side === 'h' ? 3 : 13;
  var v = sh.getRange(mc + 5, nameCol, 21, 1).getDisplayValues();
  for (var i = 0; i < v.length; i++) {
    if (i === 11) continue;
    if (v[i][0] && v[i][0] === name) return { row: mc + 5 + i, col: nameCol, isSub: i > 11 };
  }
  throw new Error(name + ' is not in the lineup');
}

function bcA1_(row, col) {
  var s = '', c = col;
  while (c > 0) { var m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); }
  return s + row;
}

function bcEvent_(p) {
  var tab = p.tab, sh = bcSheet_(tab), mc = bcMatchCentreRow_(sh);
  var rec = bcRecorder_(sh);
  var minute = String(p.minute || '').trim() || '?';
  var sideCol = p.side === 'h' ? 4 : 14;
  var teamName = sh.getRange(p.side === 'h' ? 'D5' : 'N5').getDisplayValue();
  var desc = '';
  var appendTo = function (pl, offset) {
    var a1 = bcA1_(pl.row, pl.col + offset);
    rec.set(a1, bcAppendMinute_(sh.getRange(a1).getDisplayValue(), minute), true);
  };
  var surname = function (n) { return String(n).split(' ').pop(); };

  switch (p.kind) {
    case 'goal': {
      var sc = bcFindPlayer_(sh, mc, p.side, p.player);
      appendTo(sc, 1);
      desc = minute + ' Goal: ' + surname(p.player);
      if (p.assist) { appendTo(bcFindPlayer_(sh, mc, p.side, p.assist), 2); desc += ' (assist ' + surname(p.assist) + ')'; }
      break;
    }
    case 'owngoal': {
      var og = bcA1_(mc + 3, sideCol);
      rec.set(og, (Number(sh.getRange(og).getValue()) || 0) + 1);
      desc = minute + ' Own goal in ' + teamName + "'s favour";
      break;
    }
    case 'card': case 'red': {
      appendTo(bcFindPlayer_(sh, mc, p.side, p.player), p.kind === 'card' ? 4 : 5);
      desc = minute + (p.kind === 'card' ? ' Yellow card: ' : ' Red card: ') + surname(p.player);
      break;
    }
    case 'sot': {
      appendTo(bcFindPlayer_(sh, mc, p.side, p.player), 3);
      desc = minute + ' Shot on target: ' + surname(p.player);
      break;
    }
    case 'corner': {
      var cc = bcA1_(mc + 2, sideCol);
      rec.set(cc, (Number(sh.getRange(cc).getValue()) || 0) + 1);
      desc = minute + ' Corner: ' + teamName;
      break;
    }
    case 'sub': {
      var off = bcFindPlayer_(sh, mc, p.side, p.off);
      var on = bcFindPlayer_(sh, mc, p.side, p.on);
      if (!on.isSub) throw new Error(p.on + ' is not on the bench');
      if (String(sh.getRange(bcA1_(on.row, on.col + 6)).getDisplayValue()).trim()) throw new Error(p.on + ' has already come on');
      var minNum = String(minute).replace(/'/g, '');
      // A starter's row has OFF and REPLACED BY. A sub's row only has ON and FOR, so when a sub
      // is taken off his own row is left alone: the incoming sub's FOR cell records it, and the
      // sheet works out who replaced him from that.
      if (!off.isSub) {
        rec.set(bcA1_(off.row, off.col + 6), minNum + "'", true);
        rec.set(bcA1_(off.row, off.col + 7), p.on);
      } else if (!String(sh.getRange(bcA1_(off.row, off.col + 6)).getDisplayValue()).trim()) {
        throw new Error(p.off + ' has not come on yet');
      }
      rec.set(bcA1_(on.row, on.col + 6), minNum + "'", true);
      rec.set(bcA1_(on.row, on.col + 7), p.off);
      desc = minute + ' Sub: ' + surname(p.on) + ' on for ' + surname(p.off);
      break;
    }
    default:
      throw new Error('Unknown event');
  }
  bcPushEvent_(tab, desc, rec.changes);
  return { desc: desc };
}

function bcUndo_(p) {
  var tab = p.tab, sh = bcSheet_(tab);
  var name = 'BC_EV_' + tab;
  var list = bcGetJson_(name, []);
  if (!list.length) throw new Error('Nothing to undo');
  var last = list.pop();
  for (var i = last.changes.length - 1; i >= 0; i--) {
    var ch = last.changes[i], rg = sh.getRange(ch.a1);
    if (ch.fmt) rg.setNumberFormat(ch.fmt);
    if (typeof ch.prev === 'string' && ch.prev.charAt(0) === '=') rg.setFormula(ch.prev);
    else rg.setValue(ch.prev === null ? '' : ch.prev);
  }
  bcSetJson_(name, list);
  return { undone: last.desc };
}

/* Deletes any logged entry, or changes its minute, even if later entries touched the same cells.
 * Minutes in a cell are a comma list ("12', 67'"), counters are numbers and sub cells hold one value.
 * The change is applied to the cell now and to the "before" values later entries kept for undo,
 * so undoing those later entries still works afterwards. */
function bcEditEvent_(p) {
  var tab = p.tab, sh = bcSheet_(tab), name = 'BC_EV_' + tab;
  var list = bcGetJson_(name, []);
  var idx = -1;
  for (var i = 0; i < list.length; i++) if (idx < 0 && String(list[i].t) === String(p.t)) idx = i;
  if (idx < 0) throw new Error('That entry is no longer in the log');
  var ev = list[idx], later = list.slice(idx + 1), op = p.op === 'minute' ? 'minute' : 'delete';
  var norm = function (x) { return String(x).replace(/['\s]/g, ''); };
  var items = function (x) { return String(x == null ? '' : x).split(',').map(function (y) { return y.trim(); }).filter(String); };
  var oldMin = String(ev.desc).split(' ')[0];
  var newMin = String(p.minute || '').trim().replace(/'+$/, '');
  if (op === 'minute') {
    if (!newMin) throw new Error('Enter the new minute');
    newMin += "'";
  }
  ev.changes.forEach(function (c) {
    var rg = sh.getRange(c.a1);
    var after = [];
    later.forEach(function (e) { e.changes.forEach(function (lc) { if (lc.a1 === c.a1) after.push(lc); }); });
    var cur = rg.getFormula() || rg.getValue();
    var mine = after.length ? after[0].prev : cur;
    var T;
    if (op === 'delete') {
      if (!after.length) {
        if (c.fmt) rg.setNumberFormat(c.fmt);
        if (typeof c.prev === 'string' && c.prev.charAt(0) === '=') rg.setFormula(c.prev);
        else rg.setValue(c.prev === null ? '' : c.prev);
        return;
      }
      if (typeof mine === 'number' || (mine !== '' && !isNaN(Number(mine)) && !isNaN(Number(c.prev || 0)))) {
        var delta = Number(mine) - Number(c.prev || 0);
        T = function (x) { return (Number(x) || 0) - delta; };
      } else {
        var before = items(c.prev), added = items(mine);
        before.forEach(function (b) { var k = added.indexOf(b); if (k >= 0) added.splice(k, 1); });
        var token = added[0];
        T = function (x) {
          var a = items(x), k = -1;
          for (var j = 0; j < a.length; j++) if (k < 0 && norm(a[j]) === norm(token)) k = j;
          if (k >= 0) a.splice(k, 1);
          return a.join(', ');
        };
      }
    } else {
      if (typeof mine === 'number') return;
      T = function (x) {
        if (typeof x === 'number') return x;
        if (String(x).charAt(0) === '=') return x;
        var a = items(x), k = -1;
        for (var j = a.length - 1; j >= 0; j--) if (k < 0 && norm(a[j]) === norm(oldMin)) k = j;
        if (k >= 0) a[k] = newMin;
        return a.join(', ');
      };
    }
    var next = T(cur);
    if (String(next) !== String(cur)) {
      if (typeof next === 'string') rg.setNumberFormat('@');
      rg.setValue(next);
    }
    after.forEach(function (lc) { lc.prev = T(lc.prev); });
  });
  if (op === 'delete') list.splice(idx, 1);
  else ev.desc = newMin + String(ev.desc).slice(oldMin.length);
  bcSetJson_(name, list);
  return { done: op === 'delete' ? 'Deleted: ' + ev.desc : 'Changed: ' + ev.desc };
}

function bcClock_(p) {
  var tab = p.tab, sh = bcSheet_(tab);
  var name = 'BC_CLOCK_' + tab;
  var c = bcGetJson_(name, {});
  // The phone sends its own time so the app clock and the sheet agree.
  var now = Number(p.at) || Date.now();
  if (Math.abs(now - Date.now()) > 3 * 3600000) now = Date.now();
  switch (p.phase) {
    case 'ko':
      // Freeze the pre-match suggested legs as plain values before the status changes,
      // so the Leg tracker always grades what was actually suggested.
      if (sh.getRange('N6').getDisplayValue() === 'Not started') {
        var sug = sh.getRange('C38:N43');
        sug.copyTo(sug, { contentsOnly: true });
      }
      c = { ko: now };
      sh.getRange('D6').setValue(new Date(now));
      sh.getRange('D7').clearContent();
      sh.getRange('N7').clearContent();
      sh.getRange('N61').clearContent();
      sh.getRange('N6').setValue('Underway');
      break;
    case 'ht':
      if (!c.ko) throw new Error('Start the match first');
      c.ht = now;
      // 20 is the most the sheet allows: it holds the sheet's clock on 45 for the break.
      sh.getRange('D7').setValue(20);
      break;
    case 'sh': {
      if (!c.ht) throw new Error('Tap Half time first');
      c.sh = now;
      // The sheet treats minute x after kick-off as 45 + (x - 60 - D7) in the second half.
      // Pick D7 (0 to 20) and, if needed, nudge the kick-off time so that equals 45 right now.
      var x = (now - c.ko) / 60000;
      var add = Math.min(20, Math.max(0, Math.round(x - 60)));
      sh.getRange('D7').setValue(add);
      sh.getRange('D6').setValue(new Date(now - (60 + add) * 60000));
      break;
    }
    case 'added':
      c.added = Number(p.mins) || '';
      sh.getRange('N7').setValue(c.added);
      break;
    case 'ft':
      c.ft = now;
      sh.getRange('N6').setValue('Ended');
      break;
    case 'reopen':
      delete c.ft;
      sh.getRange('N6').setValue('Underway');
      break;
    case 'reset':
      c = {};
      sh.getRange('D7').clearContent();
      sh.getRange('N7').clearContent();
      sh.getRange('N6').setValue('Not started');
      break;
    default:
      throw new Error('Unknown clock phase');
  }
  bcSetJson_(name, c);
  return c;
}

function bcLegs_(p) {
  var sh = bcSheet_(p.tab);
  var legs = (p.legs || []).slice(0, 10);
  var cd = [], ij = [];
  for (var i = 0; i < 10; i++) {
    var l = legs[i];
    if (l) {
      var player = BC_PLAYER_TYPES.indexOf(l.type) >= 0;
      cd.push([l.type, l.pick]);
      ij.push([l.line === '' || l.line == null ? '' : Number(l.line), player ? !!l.superSub : false]);
    } else {
      cd.push(['', '']);
      ij.push(['', false]);
    }
  }
  sh.getRange('C' + BC_LEG_FIRST + ':D' + BC_LEG_LAST).setValues(cd);
  sh.getRange('I' + BC_LEG_FIRST + ':J' + BC_LEG_LAST).setValues(ij);
  if (p.stake !== undefined) sh.getRange('D59').setValue(p.stake === '' ? '' : Number(p.stake));
  if (p.odds !== undefined) { var o = sh.getRange('N59'); o.setNumberFormat('@'); o.setValue(String(p.odds || '')); }
  if (p.ghost !== undefined) sh.getRange('D60').setValue(!!p.ghost);
  if (p.free !== undefined) sh.getRange('I60').setValue(!!p.free);
  if (p.referee !== undefined && sh.getRange('C26').getFormula()) sh.getRange('D26').setValue(String(p.referee || ''));
  return { saved: legs.length };
}

function bcLineup_(p) {
  var sh = bcSheet_(p.tab), mc = bcMatchCentreRow_(sh);
  // Goals, cards and subs sit on the same row as the player's name, so a player who is
  // already listed keeps his row. New names only go into rows that are free or whose
  // player has dropped out, and a row with anything logged against it is never reused.
  var put = function (col, team) {
    if (!team) return;
    var blocks = [[mc + 5, 11, (team.xi || []).slice(0, 11)], [mc + 17, 9, (team.subs || []).slice(0, 9)]];
    var cur = blocks.map(function (b) { return sh.getRange(b[0], col, b[1], 1).getDisplayValues().map(function (r) { return r[0]; }); });
    var stats = blocks.map(function (b) { return sh.getRange(b[0], col + 1, b[1], 7).getFormulas().map(function (f, i) { return f; }); });
    var vals = blocks.map(function (b) { return sh.getRange(b[0], col + 1, b[1], 7).getDisplayValues(); });
    var used = function (bi, i) { for (var k = 0; k < 7; k++) if (!stats[bi][i][k] && String(vals[bi][i][k]).trim()) return true; return false; };
    var key = function (n) { return bcNorm_(n); };
    var incoming = {};
    blocks.forEach(function (b, bi) { b[2].forEach(function (n) { if (n) incoming[key(n)] = bi; }); });
    blocks.forEach(function (b, bi) {
      var out = cur[bi].slice(), want = b[2].filter(String), placed = {};
      // Keep players who are already in this block.
      out.forEach(function (n, i) {
        if (n && incoming[key(n)] === bi) placed[key(n)] = true;
        else if (n && used(bi, i)) throw new Error(n + ' has events logged against him, so he can\'t be taken out of the line-up. Delete those entries first.');
        else out[i] = '';
      });
      want.forEach(function (n) {
        if (placed[key(n)]) return;
        var i = out.indexOf('');
        if (i < 0) throw new Error('Too many players for the ' + (bi ? 'bench' : 'starting XI'));
        out[i] = n; placed[key(n)] = true;
      });
      sh.getRange(b[0], col, b[1], 1).setValues(out.map(function (n) { return [n]; }));
    });
  };
  put(3, p.home);
  put(13, p.away);
  if (p.shape) bcSaveShape_(p.tab, p.shape);
  return { saved: true };
}

function bcCashout_(p) {
  var sh = bcSheet_(p.tab);
  var acca = /^Acca /.test(p.tab);
  var offerCell = acca ? 'C26' : 'D61', cashedCell = acca ? 'C27' : 'D62';
  if (p.offer !== undefined) sh.getRange(offerCell).setValue(p.offer === '' ? '' : Number(p.offer));
  if (p.cashed !== undefined) sh.getRange(cashedCell).setValue(p.cashed === '' ? '' : Number(p.cashed));
  SpreadsheetApp.flush();
  return { review: sh.getRange(acca ? 'I26' : 'D63').getDisplayValue() };
}

function bcNewBuilder_(p) {
  var ss = SpreadsheetApp.getActive();
  var tpl = ss.getSheetByName('Builder template');
  if (!tpl) throw new Error('No Builder template tab');
  var teams = bcTeams_();
  if (teams.indexOf(p.home) < 0 || teams.indexOf(p.away) < 0) throw new Error('Pick both teams from the list');
  if (p.home === p.away) throw new Error('Pick two different teams');
  var max = 0;
  ss.getSheets().forEach(function (s) {
    var m = s.getName().match(/^Builder (\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  var name = 'Builder ' + (max + 1);
  var sh = tpl.copyTo(ss).setName(name);
  ss.setActiveSheet(sh);
  ss.moveActiveSheet(1);
  sh.getRange('D5').setValue(p.home);
  sh.getRange('N5').setValue(p.away);
  if (p.kickoff) sh.getRange('D6').setValue(new Date(p.kickoff));
  sh.getRange('N6').setValue('Not started');
  return { tab: name };
}

/* ---------- writes: acca ---------- */

function bcAccaEvent_(p) {
  var sh = bcSheet_(p.tab);
  var row = Number(p.row);
  if (row < 5 || row > 16) throw new Error('Bad fixture row');
  var rec = bcRecorder_(sh);
  var a1 = (p.side === 'h' ? 'S' : 'T') + row;
  var who = String(p.scorer || '').trim() || 'Goal';
  var minute = String(p.minute || '').trim();
  var entry = minute ? who + ' (' + minute + ')' : who;
  var cur = sh.getRange(a1).getDisplayValue();
  rec.set(a1, cur ? cur + ', ' + entry : entry, true);
  var team = sh.getRange((p.side === 'h' ? 'C' : 'G') + row).getDisplayValue();
  var desc = 'Goal for ' + team + ': ' + entry;
  bcPushEvent_(p.tab, desc, rec.changes);
  return { desc: desc };
}

function bcAccaStatus_(p) {
  var sh = bcSheet_(p.tab);
  var row = Number(p.row);
  if (row < 5 || row > 16) throw new Error('Bad fixture row');
  if (['Not started', 'Underway', 'Ended'].indexOf(p.status) < 0) throw new Error('Bad status');
  sh.getRange('Q' + row).setValue(p.status);
  return { status: p.status };
}

/* ---------- acca building ---------- */

function bcNextTab_(prefix) {
  var max = 0;
  SpreadsheetApp.getActive().getSheets().forEach(function (s) {
    var m = s.getName().match(new RegExp('^' + prefix + ' (\\d+)$'));
    if (m) max = Math.max(max, Number(m[1]));
  });
  return prefix + ' ' + (max + 1);
}

function bcCheckFixtures_(rows) {
  var teams = bcTeams_();
  if (!rows.length) throw new Error('Add at least one fixture');
  if (rows.length > 12) throw new Error('Twelve fixtures is the most the sheet takes');
  rows.forEach(function (r, i) {
    if (teams.indexOf(r.home) < 0 || teams.indexOf(r.away) < 0) throw new Error('Fixture ' + (i + 1) + ': pick both teams from the list');
    if (r.home === r.away) throw new Error('Fixture ' + (i + 1) + ': pick two different teams');
  });
}

/* Writes fixtures (and any picks and odds) into rows 5-16, clearing the rest. */
function bcWriteFixtures_(sh, rows) {
  var b = [], cg = [], no = [], q = [], st = [], u = [];
  for (var i = 0; i < 12; i++) {
    var r = rows[i];
    if (r) {
      b.push([r.ko ? new Date(r.ko) : '']);
      cg.push([r.home, '', '', '', r.away]);
      no.push([r.pick || '', r.odds ? String(r.odds) : '']);
    } else {
      b.push(['']); cg.push(['', '', '', '', '']); no.push(['', '']);
    }
    q.push(['Not started']); st.push(['', '']); u.push([false]);
  }
  sh.getRange('B5:B16').setValues(b);
  // C (home) and G (away); D-F hold the score formulas and the 'v', so write C and G separately
  sh.getRange('C5:C16').setValues(cg.map(function (x) { return [x[0]]; }));
  sh.getRange('G5:G16').setValues(cg.map(function (x) { return [x[4]]; }));
  sh.getRange('N5:O16').setNumberFormat('@').setValues(no);
  sh.getRange('Q5:Q16').setValues(q);
  sh.getRange('S5:T16').setValues(st);
  sh.getRange('U5:U16').setValues(u);
}

function bcNewAcca_(p) {
  var ss = SpreadsheetApp.getActive();
  var tpl = ss.getSheetByName('Acca template');
  if (!tpl) throw new Error('No Acca template tab');
  var rows = (p.fixtures || []).filter(function (r) { return r && r.home; });
  bcCheckFixtures_(rows);
  rows.sort(function (a, b) { return String(a.ko || '').localeCompare(String(b.ko || '')); });
  var name = bcNextTab_('Acca');
  var sh = tpl.copyTo(ss).setName(name);
  ss.setActiveSheet(sh);
  ss.moveActiveSheet(1);
  bcWriteFixtures_(sh, rows);
  var d = p.date ? new Date(p.date) : (rows[0].ko ? new Date(rows[0].ko) : new Date());
  d.setHours(0, 0, 0, 0);
  sh.getRange('C19').setValue(d);
  sh.getRange('C20').clearContent();
  sh.getRange('C21').setNumberFormat('@').clearContent();
  sh.getRange('C26:C27').clearContent();
  return { tab: name };
}

/* Saves picks, odds, stake and acca odds. With rewrite, also replaces the fixtures (before kick-off only). */
function bcAccaSlip_(p) {
  var sh = bcSheet_(p.tab);
  if (p.rewrite) {
    var started = sh.getRange('Q5:Q16').getDisplayValues().some(function (r) { return r[0] && r[0] !== 'Not started'; });
    if (started) throw new Error('Games have kicked off, so the fixtures are locked. You can still change the stake and odds.');
    var rows = (p.rows || []).filter(function (r) { return r && r.home; });
    bcCheckFixtures_(rows);
    rows.sort(function (a, b) { return String(a.ko || '').localeCompare(String(b.ko || '')); });
    bcWriteFixtures_(sh, rows);
  } else if (p.picks) {
    p.picks.forEach(function (x) {
      var row = Number(x.row);
      if (row < 5 || row > 16) return;
      if (['', 'Home', 'Draw', 'Away'].indexOf(x.pick || '') < 0) throw new Error('Bad pick');
      sh.getRange('N' + row + ':O' + row).setNumberFormat('@').setValues([[x.pick || '', x.odds ? String(x.odds) : '']]);
    });
  }
  if (p.stake !== undefined) sh.getRange('C20').setValue(p.stake === '' ? '' : Number(p.stake));
  if (p.odds !== undefined) { var o = sh.getRange('C21'); o.setNumberFormat('@'); o.setValue(String(p.odds || '')); }
  if (p.free !== undefined) sh.getRange('G20').setValue(!!p.free);
  return { saved: true };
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


/* ================= line-ups, players, teams, matchday ================= */

/* Strips accents, punctuation and common club words so names from different sources can be compared. */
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

/* Matches a name from the feed to a name in the sheet's squad list: exact, then all words, then surname, then closest spelling. */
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

/* Premier League's own feed: official line-ups with each formation row. */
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

/* ESPN's feed as a fallback. */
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
  var sh = bcSheet_(p.tab);
  var home = sh.getRange('D5').getDisplayValue(), away = sh.getRange('N5').getDisplayValue();
  if (!home || !away) throw new Error('Choose both teams first');
  var ko = sh.getRange('D6').getValue();
  ko = ko instanceof Date ? ko : null;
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

/* Saves the formation rows so the app can draw the pitch. */
function bcSaveShape_(tab, shape) { bcSetJson_('BC_SHAPE_' + tab, shape); }

/* Player data tab as objects. */
function bcPlayerRows_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Player data');
  if (!sh) return [];
  var v = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 22).getDisplayValues();
  return v.filter(function (r) { return r[0]; }).map(function (r) {
    return { name: r[0], team: r[3], pos: r[4], status: r[5], chance: r[6], news: r[7], apps: Number(r[8]) || 0, starts: Number(r[9]) || 0, mins: Number(r[10]) || 0, goals: Number(r[11]) || 0, assists: Number(r[12]) || 0, yellows: Number(r[13]) || 0, reds: Number(r[14]) || 0, xg: Number(r[15]) || 0, xa: Number(r[16]) || 0, gamesScored: Number(r[17]) || 0, gamesGA: Number(r[18]) || 0, gamesBooked: Number(r[19]) || 0 };
  });
}

function bcPlayerIndex_() {
  return bcPlayerRows_().map(function (r) { return [r.name, r.team, r.pos]; });
}

/* FPL ids for the player names, cached for six hours. */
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

/* Season stats for each named player, plus their last five matches from FPL. */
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

/* A team's season numbers, rating, form, injuries and the bets you've had on them. */
function bcTeam_(p) {
  var ss = SpreadsheetApp.getActive(), name = String(p.name || '');
  var td = ss.getSheetByName('Team data').getRange('A1:X21').getDisplayValues();
  var tc = ss.getSheetByName('Team calc').getRange('A1:U21').getDisplayValues();
  var row = td.filter(function (r) { return bcSameTeam_(r[1], name); })[0];
  var calc = tc.filter(function (r) { return bcSameTeam_(r[0], name); })[0];
  if (!row && !calc) throw new Error('No team called ' + name);
  var team = row ? row[1] : calc[0];
  var head = td[0], stats = {};
  if (row) head.forEach(function (k, i) { if (k && i < 22) stats[k] = row[i]; });
  var rat = (bcRatings_().rows || []).filter(function (r) { return r[0] === team; })[0] || null;
  var res = calc ? String(calc[19] || '').split(',').filter(String) : [];
  var form = res.slice(0, 6).map(function (x) { var s = x.split(/[–-]/).map(Number); return { score: x, r: s[0] > s[1] ? 'W' : s[0] < s[1] ? 'L' : 'D' }; });
  var players = bcPlayerRows_().filter(function (r) { return r.team === team; });
  var out = players.filter(function (r) { return r.status && r.status !== 'Available'; }).map(function (r) { return { name: r.name, status: r.status, chance: r.chance, news: r.news, mins: r.mins }; });
  var top = players.slice().sort(function (a, b) { return (b.goals + b.assists) - (a.goals + a.assists) || b.xg - a.xg; }).slice(0, 6);
  var bets = [];
  ss.getSheets().forEach(function (sh) {
    var n = sh.getName();
    if (!/^Builder \d+$/.test(n)) return;
    var h = sh.getRange('C5:N5').getDisplayValues()[0];
    if (h[0] !== 'Home team') return;
    if (bcSameTeam_(h[1], team) || bcSameTeam_(h[11], team)) bets.push({ tab: n, match: h[1] + ' v ' + h[11] });
  });
  return { team: team, stats: stats, rating: rat, form: form, out: out, top: top, bets: bets };
}

function bcStakeLimit_(p) {
  var sh = SpreadsheetApp.getActive().getSheetByName('Insights');
  var v = sh.getRange('B1:B120').getDisplayValues();
  for (var i = 0; i < v.length; i++) if (v[i][0] === 'Weekly limit (£)') { sh.getRange(i + 1, 3).setValue(Number(p.limit) || 0); return { saved: true }; }
  throw new Error('No weekly limit row on the Insights tab');
}

function bcStakeInfo_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Insights');
  if (!sh) return null;
  var v = sh.getRange('B1:C120').getDisplayValues(), o = {};
  v.forEach(function (r, i) {
    if (r[0] === 'Weekly limit (£)') o.limit = r[1];
    if (r[0] === 'Staked this week') o.staked = r[1];
    if (r[0] === 'This week') o.week = r[1];
    if (/ used \(/.test(r[0])) o.text = r[0];
  });
  return o.limit ? o : null;
}

/* Deletes a builder or acca that never had a bet on it. */
function bcDeleteDraft_(p) {
  var ss = SpreadsheetApp.getActive(), sh = bcSheet_(p.tab);
  if (!/^(Builder|Acca) \d+$/.test(p.tab)) throw new Error('Only numbered builders and accas can be deleted');
  var acca = /^Acca /.test(p.tab);
  var stake = sh.getRange(acca ? 'C20' : 'D59').getValue();
  var legs = acca ? sh.getRange('N5:N16').getDisplayValues().some(function (r) { return r[0]; }) : sh.getRange('C48:C57').getDisplayValues().some(function (r) { return r[0]; });
  if (stake || legs) throw new Error('This one has a bet on it, so it stays');
  ss.deleteSheet(sh);
  return { deleted: p.tab };
}

/* Extra matchday details for the Today screen: kick-off times, leg dots and the stake limit. */
function bcMatchday_(bets) {
  var ss = SpreadsheetApp.getActive(), out = {};
  bets.forEach(function (b) {
    if (/^(won|lost|void)/i.test(b.outcome)) return;
    var sh = ss.getSheetByName(b.tab);
    if (!sh) return;
    if (/^Builder /.test(b.tab)) {
      var top = sh.getRange('D5:N6').getValues();
      var legs = sh.getRange('C48:L57').getDisplayValues().filter(function (r) { return r[0]; }).map(function (r) { return r[9]; });
      out[b.tab] = { home: String(top[0][0]), away: String(top[0][10]), ko: top[1][0] instanceof Date ? top[1][0].toISOString() : '', legs: legs };
    } else {
      var ko = sh.getRange('B5:B16').getValues().map(function (r) { return r[0]; }).filter(function (x) { return x instanceof Date; }).sort(function (a, c) { return a - c; })[0];
      var res = sh.getRange('N5:R16').getDisplayValues().filter(function (r) { return r[0]; }).map(function (r) { return r[4]; });
      out[b.tab] = { ko: ko ? ko.toISOString() : '', legs: res };
    }
  });
  return out;
}
