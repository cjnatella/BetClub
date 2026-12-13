# Bet Club app

A home-screen app for Bet Club. Since 13 December 2026 the app is the whole thing: your bets live on your phone and every chance, settlement, chart and trophy is worked out on the phone, so screens open instantly and logging works without signal. The Google Sheet is no longer used for bets.

A small Apps Script web app does the jobs a phone can't:

- fetches the football data (FPL stats, Premier League and ESPN line-ups) and serves the reference data the model needs (team ratings, team and player numbers, referees), which the existing morning triggers keep fresh in the sheet's data tabs
- keeps a backup copy of every bet in a hidden "App data" tab, so a new phone restores everything

How the code is split:

- `engine.js`: the model, translated formula by formula from the old Builder and Acca templates (score grid, every market, player chances, live chance, red-card effects, linked legs, settlement).
- `local.js`: storage on the phone (IndexedDB), the background backup, and every screen's data.
- `analytics.js`: Today, Edge check, suggested-leg hit rates, Insights and the Trophy room.
- `apps-script/BetClubApp.gs`: the thin backend.
- `test/parity.js` and `test/settle.js`: check the engine against numbers exported from the sheet (`node test/parity.js tabs.json ref.json`). The exported data is personal, so it is not in this public repo.

## What it does

Four tabs:

- **Today**: a countdown to your next kick-off, profit and record, this week's stakes against your weekly limit (tap to change the limit), live bets as swipeable cards with a dot per leg, what is coming up and the last result.
- **Bets**: every bet, filtered to Open, Settled or All. Each bet opens in sections along the top:
  - Builders: **Bet** (legs, stake, odds, more options for ghost leg, free bet and referee, the value check and suggested legs), **Match** (clock, chance now, legs, logging, cash out check, commentary, post-match review), **Lineups** and **Scouting**.
  - Accas: **Picks and stake**, and **Live**.
- **Insights**: the luck-or-judgement headline, then Charts (running profit, profit by number of legs, builders v accas, where bets die, model calibration and profit by market, with date, type and free-bet filters), and pages for the Edge check, suggested legs, the leg ledger, team ratings, referees, and trends and records (market scorecard, near misses, weekly stake limit, killer legs, team and player trends, card watch, key absences, cash out record).
- **Trophy**: the Trophy room.
- **Team pages**: tap a team name anywhere for its table position, form, model rating, season numbers, injuries, key players and your bets on them.
- **Search** (magnifying glass, top right): any team or Premier League player.
- **Settings**: light, dark or match-phone appearance, vibration when logging (Android only), and Your data: how many bets are on the phone, when they were last backed up, and buttons to back up or refresh the football data now.
- **Just for fun**: **Simulate the rest of the match** (on a live builder's Match section) plays the rest of the game 10,000 times from the current score and shows how often the bet lands, the likeliest final scores and the leg most likely to let you down. **Your season, wrapped** (Trophy room and Insights) is your betting so far in eight swipe-through cards.

On the Match section the four most used events (goal, yellow, corner, sub) are always on screen; red card, shot on target, own goal and undo are under More. Tap any timeline entry to change its minute or delete it. Reset the clock is under Match options.

## Setup

The backend is already set up. If you ever need to do it again:

1. Open the Bet Club sheet, **Extensions > Apps Script**, and paste `apps-script/BetClubApp.gs` into the BetClubApp file. Save.
2. Run **bcSetup** once to create the app key (it shows in a pop-up and in the Execution log).
3. **Deploy > New deployment > Web app**, Execute as **Me**, Who has access **Anyone**. Copy the URL.
4. In the app's Settings, paste the URL and key and tap **Save and test**.

A new phone: add the app to the home screen, enter the URL and key, and your bets come back from the backup.

## If you change the script later

Apps Script keeps serving the old version until you publish a new one: **Deploy > Manage deployments > pencil icon > Version: New version > Deploy**. The URL stays the same.

## Good to know

- **Clock**: tap **Match started** at kick-off. If you are late, pick "1 / 2 / 5 / 10 min ago" first. If you never started the clock, the app estimates the minute from the kick-off time. Second-half added time is optional: without it the model assumes 5.
- **Kick-off lock**: when you tap Match started, the app freezes the match model, each leg's chance and the suggested legs, so the suggested-leg tracker always grades what was actually suggested.
- **Lineups first**: goals and cards are logged against named players, so add both lineups before kick-off. Once the teams are announced (about an hour before kick-off), open the builder's Lineups section and tap **Get line-ups**: it pulls them from the Premier League's own match centre (ESPN as a backup), matches each name to the FPL player list and shows you the result to tick before saving. Nothing is fetched until you press it. Saving line-ups again later is safe: events are stored against the player, not a position, so nothing moves. Subs keep their shirt numbers on the pitch.
- **Pitch view**: in the Match section, tap a player on the pitch to log a goal, card, shot or sub for him.
- **Adding from Scouting**: the + buttons on Scouting add a leg to a slip at the bottom of the screen; save it to the builder from there.
- **Undo** reverses the last entry, one at a time, as far back as you like. To fix an older entry, tap it in the timeline to change its minute or delete it; later entries are kept.
- **Speed and signal**: everything is on the phone, so screens open instantly and you can log a match with no signal. Changes back up in the background as soon as there is a connection; Settings shows anything still waiting.
- **Privacy**: the web app URL and key are stored only on your phone. The app's code (this public repo) holds no betting data.
- **Older bets**: Builders 9 onwards and Accas 4 onwards came across in full. Builders 1 to 8 and Accas 1 to 3 used older sheet layouts, so they came across as results only (stake, odds, legs won and lost by market, P/L). They still count in every chart, trend and trophy.
- New accas are still made with the Acca menu in the sheet. Once made, they appear in the app to follow live.
- To make a new key (for example if you shared it by mistake), run **bcResetKey** in Apps Script and enter the new key in the app's Settings.

## Sound credits

All recordings come from Freesound and were trimmed and levelled for the app.

- Goal: "Football-crowd-GOAL.wav" by paulw2k, https://freesound.org/s/196461/, licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)
- Own goal: "To_Be_Booed_ses1.wav" by freesound, https://freesound.org/s/25271/, CC0
- Whistle: "Referee whistle blow, gymnasium.wav" by SpliceSound, https://freesound.org/s/218318/, CC0
- Shot on target: "Soccer stadium Oehh.wav", https://freesound.org/s/494362/, CC0
- Corner: "Millerntor Stadium Crowd Reaction Mood Waves 01", Philipp Feit, Sound Of Sankt Pauli, https://freesound.org/s/829456/, CC0
- Sub: "Crowd Applause 7", https://freesound.org/s/875909/, CC0

## Fonts

Barlow Condensed (Jeremy Tribby) and Inter (Rasmus Andersson) are bundled in `fonts/` under the SIL Open Font License 1.1; the licence texts are alongside them.

## Match model

Since 2 December 2026, builders and accas use opponent-adjusted team ratings. Each morning at about 6am the script (`bcRefreshRatings`) pulls this season's results and every player's match-by-match expected goals from the Fantasy Premier League API. It rates each team's attack and defence on a blend of 70% expected goals and 30% actual goals, adjusted for the opponents faced, with recent matches weighted more and ratings pulled gently towards average early in the season. Home advantage is measured from the season's results. The ratings are written to the **Model ratings** tab and shown on the app's Tracker tab, where they can also be refreshed by hand.

Expected goals for a match are base × home advantage × home attack × away defence, and base × away attack × home defence. If the ratings tab is ever missing, the templates fall back to the previous goals-and-xG model. Bets made before the switch keep their original numbers.

In a walk-forward test on gameweeks 5 to 12 (each prediction made only from earlier results) the new model scored a log loss of 1.034 against 1.052 for the old one. That is an improvement, but 80 matches is a small sample. Where the model and the bookie differ by more than 15 points, the app and the acca Value column say so instead of calling it value or short.
