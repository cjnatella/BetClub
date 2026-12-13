// Re-settles each imported builder from its events and compares with the sheet's final leg results.
const E = require('../engine.js');
const fs = require('fs');
const data = JSON.parse(fs.readFileSync(process.argv[2] || '/home/claude/export/import.json', 'utf8'));
let n = 0, bad = 0;
data.bets.filter(b => b.type === 'builder' && b.legs && b.legs.length && b.events).forEach(b => {
  const st = E.matchState(b);
  b.legs.forEach((l, i) => {
    if (!l.final) return;
    n++;
    const mine = E.legStatus(b, l, st, 'Ended');
    if (mine !== l.final) { bad++; console.log('DIFF', b.id, 'leg', i + 1, l.type, l.pick, 'engine', mine, 'sheet', l.final, '|', E.legCount(b, l, st, 'Ended')); }
  });
});
console.log(n + ' legs re-settled, ' + bad + ' differ');
process.exit(bad ? 1 : 0);
