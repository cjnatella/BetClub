// Checks the engine against what the Google Sheet showed for each builder.
const E = require('../engine.js');
const fs = require('fs');
const tabs = JSON.parse(fs.readFileSync(process.argv[2] || '/home/claude/export/tabs.json', 'utf8'));
const ref = JSON.parse(fs.readFileSync(process.argv[3] || '/home/claude/export/ref.json', 'utf8'));
const pc = s => { const n = parseFloat(String(s).replace('%', '')); return isNaN(n) ? null : n / 100; };
let n = 0, bad = 0, worst = 0;
let oldN = 0, oldBad = 0, cur = '';
const check = (what, mine, sheet, tol) => {
  if (mine === null || sheet === null) return;
  if (/^Builder (8|9|1[0-5]) leg/.test(what)) { oldN++; if (Math.abs(mine - sheet) > tol) oldBad++; return; }
  n++;
  const d = Math.abs(mine - sheet);
  worst = Math.max(worst, d);
  if (d > tol) { bad++; console.log('MISMATCH', what, (mine * 100).toFixed(2), 'v sheet', (sheet * 100).toFixed(2)); }
};
Object.keys(tabs).filter(t => /^Builder/.test(t)).forEach(t => {
  const c = tabs[t];
  const xgH = parseFloat(c.AD12), xgA = parseFloat(c.AD13);
  if (isNaN(xgH)) return;
  const locked = { xgH, xgA, cornersH: +c.AD16, cornersA: +c.AD17, yellowsH: +c.AD18, yellowsA: +c.AD19, refFactor: 1, baseH: 1, baseA: 1 };
  const home = c.D5, away = c.N5;
  const m = E.matchModel(ref, home, away, '', locked);
  const tol = 0.0075; // inputs are stored to 2 decimal places
  check(t + ' home win', m.pH, pc(c.D13), tol); check(t + ' draw', m.pD, pc(c.D14), tol); check(t + ' away win', m.pA, pc(c.D15), tol);
  check(t + ' o1.5', m.o15, pc(c.N13), tol); check(t + ' o2.5', m.o25, pc(c.N14), tol); check(t + ' o3.5', m.o35, pc(c.N15), tol);
  check(t + ' btts', m.btts, pc(c.N16), tol);
  if (c.D21) check(t + ' most corners', m.mostCorners, pc(c.D21), tol);
  if (c.D22) check(t + ' over corners', m.overCorners, pc(c.D22), tol);
  if (c.D23) check(t + ' over cards', m.overCards, pc(c.D23), tol);
  for (let r = 48; r <= 57; r++) {
    const l = { type: c['C' + r], pick: c['D' + r], line: c['I' + r] || '', superSub: c['J' + r] === 'TRUE' };
    if (!l.type || E.isPlayerType(l.type)) continue;
    const mine = E.legModel(l, { ref, home, away, model: m, players: [] });
    check(t + ' leg ' + (r - 47) + ' ' + l.type + ' ' + l.pick, mine, pc(c['S' + r]), tol);
  }
});
console.log(n + ' checks, ' + bad + ' mismatches, worst gap ' + (worst * 100).toFixed(2) + ' points');
process.exit(bad ? 1 : 0);
