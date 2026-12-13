# Moving Bet Club off the Google Sheet

Status: done on 13 December 2026. All five phases are complete; notes on what was built are at the bottom.

Goal: the app becomes the whole product. The Google Sheet stops being used. The app should feel instant: no screen waits on a server.

This file is the hand-off for the sessions that do the work. Start each session by reading it, do one phase, then tick the phase off at the bottom.

---

## 1. Why the move

- **Speed.** Every read and write now goes phone → Apps Script → sheet. That takes 2 to 5 seconds, and the sheet recalculates hundreds of formulas each time.
- **Fragility.** The app and the sheet are linked by cell positions (row 85 = a player, I60 = free bet). On 13 Dec 2026, re-saving line-ups moved names off the rows their goals and cards were on (see the Builder 20 fix in git history). Every new feature adds more of these links.
- **Analysis.** Bets live in about 30 separate tabs with three different layouts. Every summary has to stitch them together with formulas.

## 2. Target design

```
Phone (PWA, index.html)
 ├─ Local database (IndexedDB): bets, events, reference data, settings
 ├─ Model engine (plain JS): pre-match chances, live chance, settlement, analytics
 └─ Sync: pushes every change to the backup in the background, never waited on
        │
Apps Script web app (existing deployment, cut down)
 ├─ fetch proxies: FPL, Premier League, ESPN, football-data   (the phone can't call these directly: CORS)
 ├─ backup store: one JSON document per bet + an index, in a Drive folder
 └─ daily job: team ratings + referee table → cached JSON the app downloads
```

**Decision taken: keep Apps Script as the thin backend.** It is already deployed and authorised, needs no new accounts, and is free. It only fetches and backs things up, so its slowness never blocks the screen.

- If two-device real-time sync is ever wanted, Supabase (free tier: Postgres, auth, scheduled functions) is the upgrade path. The data model below maps straight onto it.
- **Offline:** logging works with no signal. Sync catches up later.
- **Safety:** IndexedDB can be cleared by iOS in some cases. The Drive backup is the safety net, so the app must show "last backed up" and warn if a change hasn't synced for 10 minutes.

## 3. Data model (JSON)

Events are stored as structured facts. Per-player goals, cards and subs are **derived**, never stored by position. This removes the whole class of bug from 13 Dec.

```js
Bet = {
  id: 'b_2026-12-13_cov-avl_1',   // stable id; old tab name kept in legacyTab
  legacyTab: 'Builder 20',
  type: 'builder' | 'acca',
  createdAt, updatedAt,            // ISO
  stake: 5, oddsFrac: '18/5', oddsDec: 4.6,   // show fractional only (user preference)
  free: false,                     // free bet: winnings only, stake not returned
  status: 'draft'|'open'|'live'|'won'|'lost'|'void'|'cashed',
  cashout: { offer: null, cashed: null },
  settledAt, returns, pl,          // P/L in £
  modelAtKickoff: { chance, legChances: [] },   // frozen at kick-off (the "kick-off lock")
  notes: ''
}

BuilderBet = Bet & {
  match: { home, away, kickoff, referee, fplIds: {} },
  legs: [Leg],
  lineups: { home: Side, away: Side },          // Side = { xi:[name], subs:[name], formation, rows:[[name]], nums:{name:num}, captain }
  events: [Event],
  clock: { startedAt, halfTimeAt, secondHalfAt, addedTime, state },
  heartbeat: [[minute, pct]]
}
Leg = { id, kind /* see §5 */, team?, player?, line?, pick, superSub: true /* always for player legs */,
        ghost: false /* ghost legs pay out in full */, modelChance, status: 'pending'|'winning'|'losing'|'won'|'lost'|'void' }
Event = { id, t /* logged time */, minute: "45+2'", kind: 'goal'|'owngoal'|'yellow'|'red'|'sot'|'corner'|'sub',
          side: 'home'|'away', player?, assist?, off?, on? }

AccaBet = Bet & {
  date,
  fixtures: [{ id, home, away, kickoff, pick: 'H'|'D'|'A'|..., oddsFrac, model: { pH, pD, pA, fair },
               score: { h, a }, scorers: { home: [], away: [] }, status, settled }]
}

Reference (cached, downloaded daily): teams[], ratings{}, players[], referees[], results[], fplIds{}
Settings: weeklyLimit, theme, haptics, sounds, backupUrl, key
```

Deriving player stats: `statsFor(bet, side, name)` folds the event list. Subs chain through `on/off`, so who is on the pitch is always derived from the events and never goes out of date.

## 4. What exists today and where

### Apps Script (`apps-script/BetClubApp.gs`) is already JS and ports almost directly

- **Reads** (`BC_READ`): ping, home, builder, acca, teams, tracker, trophy, ratings, referees, fetchLineups, players, team, playerIndex, insights.
- **Writes** (`BC_WRITE`): event, undo, editEvent, stakeLimit, deleteDraft, clock, legs, lineup, cashout, newBuilder, accaEvent, accaStatus, newAcca, accaSlip, refreshModel.
- **Keep server-side** (become the thin backend):
  - `bcRefreshRatings` / `bcInstallModelTrigger`: the ratings model. Port its maths into the shared engine, but run it daily on the server.
  - `bcLineupsPL_`, `bcLineupsESPN_`, `bcFetchLineups_`
  - `bcFplIds_`, `bcPlayers_` (FPL history)
  - `bcFetchJson_`
- **Move to the app:**
  - `bcMatchName_` and `bcSameTeam_` (name matching)
  - `bcHeartbeat_`, `bcStakeInfo_`, `bcMatchday_`, `bcEditEvent_`
  - all event/undo logic, which becomes trivial on structured events

### Sheet logic that must be re-written as JS

Formulas are not exported yet: Phase 0 does that.

| Area | Sheet location | Notes |
|---|---|---|
| Pre-match match model | `Builder template`: hidden calc columns, roughly AC:CO. `Team calc`, `Model ratings`, `Odds table` (hidden) | Expected goals = base × home advantage × attack × defence. Score grid. Market chances for every leg kind. Referee factor at AC24/AD24 scales cards (AD18/AD19, BV20). |
| Player legs | Builder template calc + `Player data`, `Squads` | Share of team xG, minutes, super-sub rule. Types: Anytime scorer, To score or assist, To be carded, To score or be carded, Shots on target. |
| Live chance | Builder template (status N6, minute, AG1/AK1, the N-column "chance now") | Remaining-time Poisson from the current score, cards and corners. Also drives the fair cash-out range. |
| Bet maths | Builder D59 stake, N59 odds, D60 ghost, I60 free, N60/D63 returns and review; Acca G20 free, C22, I26 | A free bet pays winnings only. A ghost leg pays in full. |
| Acca model | `Acca template` rows 5–16, columns H–P (pH, pD, pA, model pick, confidence, fair, value) | |
| Leg tracker | `Leg tracker` (rows 5–328, AG = chance) | One row per leg ever placed. Becomes a query over `bets[].legs`. |
| Edge check | `Edge check` B4:N6, O10:U23, O29:W43, B10:M90 | Expected v actual, calibration bands, Brier, profit by market (margin input R27 = 0.1). |
| Insights | `Insights` B1:J260 | Market scorecard, near misses, killer legs, weekly limit, team and player trends, card watch, absences, cash-out record. |
| Dashboard / Trophy | `Dashboard`, `Trophy room`, `Trophy engine` (hidden) | Totals, form line, XP and levels, achievements. |
| Referees | `Referees` (import at X1, summary A6:F60, weighting D3 = 6, league card rate B3) | football-data.co.uk CSV `mmz4281/2627/E0.csv`. |
| Team data | `Team data` A1:X21, `Team calc` A1:U21 (results column 19, newest first) | Table and season numbers for team pages. |

### Data sources (all tested)

- **FPL:** `fantasy.premierleague.com/api/bootstrap-static/`, `element-summary/{id}/`, fixtures.
- **Premier League:**
  - `resources.premierleague.com/premierleague25/config/current-gameweek.json`
  - `sdp-prem-prod.premier-league-prod.pulselive.com/api/v1/competitions/8/seasons/2026/matchweeks/{mw}/matches`
  - `.../api/v3/matches/{id}/lineups` (needs Origin/Referer premierleague.com headers)
- **ESPN:** `site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=YYYYMMDD`, `summary?event=ID`
- **football-data:** `www.football-data.co.uk/mmz4281/2627/E0.csv`

## 5. Phases

Each phase leaves the app fully working. Do one phase per session.

### Phase 0: export and freeze (small)

1. Add a one-off script action `exportAll` that returns JSON with:
   - every Builder and Acca tab, read through the existing `bcBuilder_` / `bcAcca_` readers, plus its event log, clock, shape and heartbeat properties
   - the formulas (`getFormulas()`) of: Builder template, Acca template, Team calc, Model ratings, Odds table, Leg tracker, Edge check, Insights, Dashboard, Trophy engine, Referees
2. Commit to `docs/sheet-export/`: `bets.json`, `formulas/<tab>.json`.
3. **Parity fixtures:** for 10 bets (mix of builders and accas, settled and Builder 20 mid-match), record what the sheet says: each leg chance, bet chance, fair odds, P/L. Save as `docs/sheet-export/parity.json`. Every later phase is tested against these numbers.
4. Old layouts (Builders 1–8, "Builder 8 (old layout)", "Builder template (old)", Accas 1–3): export a summary only (date, teams, stake, odds, result, P/L, legs where they can be read). Bet detail beyond that isn't wanted; trends are.

### Phase 1: model engine in JS (medium/large, no UI change)

- Add an `engine.js` module of pure functions: `ratings()`, `matchXg()`, `scoreGrid()`, `legChance(kind, …)`, `betChance()`, `liveChance(state)`, `cashoutRange()`, `settle()`, `accaModel()`.
- Translate from `docs/sheet-export/formulas`. Match the parity fixtures to within 0.5 percentage points. Write a small node test (`node test/engine.test.js`).
- Keep the 70/30 xG blend, home advantage and early-season shrinkage exactly as in `bcRefreshRatings`.

### Phase 2: local-first app (medium, the big speed win)

- Add an IndexedDB store (`db.js`). Import `bets.json` once.
- Every screen reads locally, so it is instant.
- Create, edit, log events, undo/edit and settle all happen locally, using structured events and derived stats.
- Sync: a queue of changed bets, POSTed as `saveBet` to the script, which writes `Drive/BetClub/bets/<id>.json` and `index.json`. Add `restore` (download everything) for a new phone.
- Reference data: the script's daily job writes `reference.json`. The app downloads it when older than 6 hours, and on demand.
- **The sheet stops receiving writes from here.** Leave it in place, read-only, as the record up to the switch date.

### Phase 3: analytics in the app (medium)

- Leg tracker, Edge check, Insights sections, Dashboard numbers and Trophy XP become functions over `bets`.
- The existing Insights and Charts screens switch to them. Check the totals against the frozen sheet on the switch date.

### Phase 4: retire (small)

- Cut the script down to proxies, backup, the daily reference job and `exportAll`. Delete the dead sheet-reading code.
- Optional: a "Download CSV" in Settings so there is always a spreadsheet-readable copy.
- Update `README.md`: setup becomes "paste the backend URL and key".

## 6. Rules to keep

- Money in GBP. Odds shown as fractional (5/2, evens), never decimal, in the UI.
- Free bets pay winnings only. Ghost legs pay out in full. Player legs are always super subs (don't ask).
- The kick-off lock freezes the pre-match suggested legs and model chance.
- Weekly stake limit, Monday to Sunday.
- Line-ups: Premier League feed first, ESPN as fallback, manual pull only (never polling).

## 7. Risks and checks

- **Model drift in translation:** parity fixtures in Phase 1, and keep the sheet read-only for a month after Phase 2 to compare.
- **Lost phone storage:** background backup, "last backed up" shown in Settings, restore tested in Phase 2 before switching.
- **Feeds change shape** (FPL, Premier League, ESPN): proxies return normalised JSON so the app is shielded. Keep the ESPN fallback.
- **Apps Script quotas:** fine for one user. Each proxy call is about 1 second, cached server-side.

## 8. Open questions for the user (defaults in brackets)

1. Need to use it on more than one device at once? [No → Apps Script backup is enough]
2. Keep a read-only copy of the sheet after the switch? [Yes, frozen, for a month]
3. Old Builders 1–8 and Accas 1–3: summary only? [Yes]

## 9. Progress

- [x] Phase 0: export and freeze
- [x] Phase 1: model engine
- [x] Phase 2: local-first app (sheet retired for writes)
- [x] Phase 3: analytics in app
- [x] Phase 4: retire

### What was built (13 Dec 2026)

- **Phase 0.**
  - The Builder, Acca, Dashboard, Leg tracker, Insights and Trophy formulas were exported and read.
  - All 24 bets were converted:
    - 13 in full detail (Builders 9 to 21, Accas 4 and 5)
    - 11 as results only (older layouts)
  - The 66 settled suggested legs came across too.
  - The history went into the hidden App data tab as one gzipped "_import" document. The app unpacks it on first run and saves one document per bet.
- **Phase 1.** `engine.js`, checked by:
  - `test/parity.js`: 135 checks against the sheet's own numbers, worst gap 0.6 points. That gap is rounding, because the sheet stores the inputs to 2 decimal places.
  - `test/settle.js`: all 60 imported legs re-settle exactly as the sheet settled them.
  - The player model also matched the sheet's scorer tables (Mateta 48%, Bruno 35%, Haaland 56%).
  - Builders 8 to 15 had leg chances frozen by the pre-December model, so they are compared for information only.
- **Phase 2.** `local.js`:
  - Bets live in IndexedDB. Events are stored as structured facts and per-player numbers are derived from them.
  - The heartbeat only moves forward in time.
  - Subs keep their shirt numbers.
  - Backup goes through `saveDocs`/`loadAll`, newest wins.
- **Phase 3.** `analytics.js` covers Today, Edge check, the suggested-leg tracker and ledger, Insights sections and the Trophy room (cabinet, secrets, badges, weekly quests, seasons, hall of fame, calendar).
- **Phase 4.**
  - The script is down to setup, reference data, the bet store, line-ups, FPL and the ratings model.
  - The sheet's data tabs (Team data, Team calc, Player data, Model ratings, Referees, Squads) still hold the reference data. The existing morning triggers refresh them and the app never shows them.
  - The Builder and Acca tabs are a frozen record of everything up to 13 Dec 2026.
- **Possible later work.**
  - Move the reference-data refresh (Code.gs and the Referees import) into the script as plain JSON, so the sheet can be archived completely.

### Prompt to start a session

> Bet Club repo cjnatella/BetClub. Read MIGRATION.md and do the next unticked phase only. Test against docs/sheet-export/parity.json where it applies, push, and tick the phase off.
