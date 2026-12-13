# Bet Club app

A home-screen app for the Bet Club sheet. The sheet stays the engine: every number in the app comes from the sheet, and everything you tap in the app is written back into the same cells you would fill in by hand.

## What it does

Four tabs:

- **Today**: a countdown to your next kick-off, profit and record, this week's stakes against your weekly limit (tap to change the limit), live bets as swipeable cards with a dot per leg, what is coming up and the last result.
- **Bets**: every bet, filtered to Open, Settled or All. Each bet opens in sections along the top:
  - Builders: **Bet** (legs, stake, odds, more options for ghost leg, free bet and referee, the value check and suggested legs), **Match** (clock, chance now, legs, logging, cash out check, commentary, post-match review), **Lineups** and **Scouting**.
  - Accas: **Picks and stake**, and **Live**.
- **Insights**: the luck-or-judgement headline, then Charts (running profit, profit by number of legs, builders v accas, where bets die, model calibration and profit by market, with date, type and free-bet filters), and pages for the Edge check, suggested legs, the leg ledger, team ratings, referees, and every section of the sheet's Insights tab (market scorecard, near misses, weekly stake limit, killer legs, team and player trends, card watch, key absences, cash out record).
- **Trophy**: the Trophy room.
- **Team pages**: tap a team name anywhere for its table position, form, model rating, season numbers, injuries, key players and your bets on them.
- **Search** (magnifying glass, top right): any team or Premier League player.
- **Settings**: light, dark or match-phone appearance, and vibration when logging (Android only).

On the Match section the four most used events (goal, yellow, corner, sub) are always on screen; red card, shot on target, own goal and undo are under More. Tap any timeline entry to change its minute or delete it. Reset the clock is under Match options.

## Setup (about five minutes, once)

### 1. Add the script to the sheet

1. Open the Bet Club sheet. Go to **Extensions > Apps Script**.
2. Next to **Files**, click **+ > Script**. Name it `BetClubApp`.
3. Delete what is in the new file, paste in all of `apps-script/BetClubApp.gs`, and click **Save**.
   Leave your existing Acca script exactly as it is.
4. Choose **bcSetup** in the function menu at the top and click **Run**. Google will ask for permission the first time: choose your account, then **Advanced > Go to project (unsafe) > Allow**. (Google calls any personal script "unsafe" because it has not been reviewed. It only runs on your sheet.)
5. Switch back to the sheet tab: a pop-up shows your **app key** (it is also in the Execution log at the bottom of Apps Script). Copy it.

### 2. Publish it as a web app

1. In Apps Script, click **Deploy > New deployment**.
2. Click the gear next to **Select type** and choose **Web app**.
3. Set **Execute as: Me** and **Who has access: Anyone**.
4. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

"Anyone" means the link is reachable, but every request must carry your app key, so nobody can read or change the sheet without both.

### 3. Connect the app

1. Open the app link on your phone.
2. Paste the web app URL and the app key, then tap **Save and test**. You should see "Connected to Bet Club: Premier League".
3. Add it to your home screen: in Safari tap **Share > Add to Home Screen**; in Chrome tap **⋮ > Add to Home screen**.

## If you change the script later

Apps Script keeps serving the old version until you publish a new one: **Deploy > Manage deployments > pencil icon > Version: New version > Deploy**. The URL stays the same.

## Good to know

- **Clock**: tap **Match started** at kick-off. If you are late, pick "1 / 2 / 5 / 10 min ago" first. If the match is already running in the sheet, the app offers to pick the clock up from the sheet's minute. Second-half added time is optional: without it the model assumes 5.
- **Kick-off lock**: when you tap Match started, the app freezes the pre-match suggested legs as plain values, so the Leg tracker always grades what was actually suggested.
- **Lineups first**: goals and cards are written against players in the match centre, so add both lineups before kick-off. Once the teams are announced (about an hour before kick-off), open the builder's Lineups section and tap **Get line-ups**: it pulls them from the Premier League's own match centre (ESPN as a backup), matches each name to the sheet's player list and shows you the result to tick before saving. Nothing is fetched until you press it. Saving line-ups again later is safe: a player already listed keeps his row, so his goals, cards and subs stay with him.
- **Pitch view**: in the Match section, tap a player on the pitch to log a goal, card, shot or sub for him.
- **Adding from Scouting**: the + buttons on Scouting add a leg to a slip at the bottom of the screen; save it to the builder from there.
- **Undo** reverses the last entry logged from the app on that tab, one at a time (up to 40 back). To fix an older entry, tap it in the timeline to change its minute or delete it; later entries are kept.
- **Speed**: the sheet usually answers in two to five seconds. The app shows the last data it had straight away and refreshes in the background, and refreshes live screens every minute.
- **Privacy**: the web app URL and key are stored only on your phone. The app's code holds no betting data.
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
