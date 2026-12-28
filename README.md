# Pick 42

Pick 42 is a local-first MTG Arena Draft and Sealed companion from **Leeloo Labs LLC**. It turns Arena's visible draft and game logs into transparent pick recommendations, 40-card limited builds, and conservative post-game analysis.

The current product flow is:

1. **Draft** — compare contextual and in-a-vacuum card rankings.
2. **Decks** — build and visually reproduce a 40-card Arena deck from a Draft or Sealed pool.
3. **Review** — review mana variance, IIH draw quality, visible contributions, and repeated signals across games.

Pick 42 is advisory. It does not connect to private Arena services, reveal hidden cards, automate game input, scrape 17Lands or Untapped, or upload your `Player.log`.

Pick 42 is proprietary software owned by Leeloo Labs LLC. Official builds are free for personal, non-commercial use; the source is published for inspection. See [LICENSE](LICENSE).

## Download

The latest macOS build (Apple Silicon) is on the [releases page](https://github.com/leeloo-labs/pick-42/releases). Unzip it and drag **Pick 42** into Applications. The build is not yet notarized, so macOS refuses it on first launch: approve it once under System Settings → Privacy & Security → Open Anyway.

`npm run release:mac` cuts a new release from a clean checkout: it bumps the version, runs the suite, rebuilds the distributable (`scripts/package-mac.sh`), and publishes it so the latest-release download stays current.

## Run Pick 42 from source

Requirements: Node.js 22 or newer and npm.

```bash
npm install
npm run draft
```

On macOS, `npm run make:launcher` creates a double-clickable **Pick 42.app** in `/Applications` (with the Pick 42 icon) that launches this checkout — drag it to the Dock or ⌥⌘-drag a Desktop alias. It always runs the current code, so `git pull` is the only update step.

Enable Arena logging under **Options → Account → Detailed Logs**, then restart Arena. Pick 42 automatically watches the standard `Player.log` location when it can find it. The **Arena connection** control shows the connection state and opens a status menu with the watched path, the time of the last log activity, a rescan of the standard location, and a file picker for non-standard installs.

Standard locations:

- macOS: `~/Library/Logs/Wizards Of The Coast/MTGA/Player.log`
- Windows: `%USERPROFILE%\AppData\LocalLow\Wizards Of The Coast\MTGA\Player.log`
- Linux/Proton: the Arena Steam prefix under `AppData/LocalLow/Wizards Of The Coast/MTGA/Player.log`

The original live match-overlay prototype remains available with `npm start`, but active development is focused on limited drafting, deck construction, and post-game review.

### Sealed deck building

Open your Sealed or Traditional Sealed event in Arena while Pick 42 follows `Player.log`. Pick 42 reads the event's full card pool automatically and opens **DECKS**. It compares all ten two-color builds, presents up to three choices, and considers a splash when it improves a rated build and meets the modeled mana targets. The existing card board and Recipe Mode provide the 40-card list and quantity instructions.

**POOL** shows every opened card. Marking a card **OUT** removes all its copies from generated builds for that event. Sealed has no pack/pick display or drafting lane controls.

To add personal data in **Settings**, select the set and **Sealed** or **Traditional Sealed** before importing ratings. Each has its own slot; only an explicitly shared fallback import is reused when its exact slot is absent. Builds with insufficient ratings remain visibly limited or unrated. Unresolved Arena card identities pause deck generation. Standard Sealed and Traditional Sealed event records, trophy imports, and portable backups retain their distinct formats.

### Web shell (experimental)

The same companion also runs in a Chromium browser with no install:

```bash
npm run web
```

This builds `dist/web` and serves it at `http://localhost:4242` (`npm run build:web` produces the deployable static files). The renderer is byte-identical to the desktop app's; only the platform layer differs: settings, reviews, imports, and the Scryfall cache persist in browser storage, CSV/corpus imports use the browser file picker, and the Arena log is connected by **dragging `Player.log` onto the window** — Chromium's file picker refuses the folders Arena writes into (`~/Library` on macOS, `AppData` on Windows), but a dropped file hands over a live handle that is then polled for appended bytes. The remembered file resumes on the next visit, silently where the browser kept the permission and otherwise with one click on **Reconnect Player.log**. The Arena connection menu shows exactly where `Player.log` lives, with a copy-path button for Finder's ⇧⌘G. The drop target also accepts trophy-corpus files — including the desktop app's `manual-archetype-corpus.json` and 17Lands game-data exports (`.csv.gz`), which are processed in the browser via `DecompressionStream`.

The web shell includes Arena group IDs for the preloaded sets. If a card has no known ID, drag the desktop app’s `arena-card-catalog.json` into the browser. The imported catalog persists locally. A browser that can only read the log once shows **Snapshot** and requires a fresh drop for updates.

Web-shell limits today: Chromium-only (Firefox and Safari lack the File System Access API) and no always-on-top compact panel. Everything stays local: the only network request either shell makes is the public Scryfall set download.

## Product principles

- **Local first:** logs, imported statistics, trophy decks, recipe progress, and game reviews stay on the computer.
- **Visible information only:** no hidden opponent cards or private Arena endpoints.
- **Inspectable rankings:** source metrics and every material contextual adjustment remain visible.
- **Fail closed:** real recommendations pause when imported data is incomplete or does not match the active set.
- **Advisory, never automatic:** Pick 42 recommends; the player makes every draft and gameplay decision.

## Draft

### Source data

Enable **Detailed Logs** in Arena once and restart Arena. Open Pick 42 and enter your event. The desktop app checks the standard log paths automatically, including when Arena opens later. The live event selects its own set and format. **Draft** shows the current pick or pair. Expand a card for its evidence. **Decks** opens when the pool is complete. **Start recipe** gives quantity steps, and **Review → Draft decisions** shows saved advice.

Pick 42 includes [ratings for 23 sets and 95 event combinations](docs/PRELOADED_RATINGS.md) derived from [17Lands public game data](https://www.17lands.com/public_datasets) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Open **Settings** to check dates and coverage. Quick Draft requires a personal import. To try the interface without a log, choose **Premier** or **Pick Two** on the welcome screen. **Next Pick** advances and deals in one step. **Skip to decks** completes the sample pool.

**Add ratings** opens the relevant set and event. You can also choose **Settings → Manage personal ratings**. Assign each 17Lands or Untapped CSV to the event used for its export. A personal exact import takes priority, followed by built-in exact ratings, then an explicitly shared fallback. A mismatched exact import blocks substitution. Legacy files retain their unassigned label. Use **More sets** to refresh the public Scryfall catalog or enter a code. Files and settings save locally, with pending saves and retry in the footer.

Rankings require one source to cover at least 90% of nonbasic cards in the visible pack. **Partial data** identifies single-source coverage. Full coverage requires both rates on at least 90% of the cards. Otherwise the app keeps pack order and withholds ranks and scores. Missing identities also pause rankings. Blank statistics never count. Each live pack is checked separately.

Card images and trophy decks are optional. Trophy advice needs four matching trophies in one archetype and two distinguishing pool cards. The app uses local files and public Scryfall metadata. It never scrapes 17Lands or Untapped.

### Contextual and raw rankings

Every pack exposes two views:

- **Contextual** answers “What should I pick?” using the manual lane, active pool, draft timing, curve, interaction, synergy, duplicate pressure, splash burden, IIH, and matching trophy patterns.
- **Raw Data** answers “How strong is this card in a vacuum?” using only the confidence-adjusted 17Lands and Untapped blend.

Both ranks and scores stay visible so a contextual move can be inspected rather than accepted as a black box.

IIH is shrunk toward zero based on sample confidence before it changes a recommendation. Reliable extremes surface as **High Impact**, **Positive IIH**, **Draw Liability**, or **Negative IIH**. Weak samples are labeled **Low-Sample IIH** instead of receiving a confident adjustment.

### Lane commitment and active pool

Pick 42 waits for at least six active cards, support for both colors and 55% lane confidence before showing a lean. Once committed or locked, trophy comparisons use only the matching color pair. You can choose a lane policy from the menu.

1. Lock the inferred lane with no splash.
2. Lock the lane while remaining open to a light premium splash.
3. Stay open.

A locked lane gates ordinary off-color cards. Only a truly exceptional, data-backed bomb can overcome it. When no card in the pack realistically fits, Pick 42 still identifies the best fallback but labels it **Likely Sideboard**, **Speculative Splash**, or **Speculative Pick** instead of pretending it belongs in the deck.

The active-pool panel is an abbreviated deck list. Marking a card **OUT** keeps it visible but removes it from lane inference, recommendations, and deck construction. That choice carries forward when another copy appears later in the same draft, unless strong new evidence provides an explicit reason to reconsider.

### Pick Two drafts

Pick Two drafts have seven two-card selections per pack. Contextual compares every rated pair in both orders. It averages the two combined scores, then adjusts for shared colors, mana burden and direct interactions. Lane restrictions still apply. Pin either card to see up to three partners. Pins clear each round and only change the comparison on screen. Individual scores use the pool before either selection. The final two cards are recorded as a forced selection.

Automatic commitment needs at least 16 active cards in Pick Two and a lead based on the pool itself. Stay Open removes inferred lane and trophy adjustments. Pair fit can still flag a color missing from the pool. Decks checks both base pairs and their splashes. The build score measures spells. The default favors meeting mana targets before comparing those scores.

Both samples on the empty draft view deal **three randomly generated packs** from a 43-card sample set with real booster rarity slots (one rare — mythic one time in eight — three uncommons, ten commons; wheeled packs shrink and decay in quality). Each Next pick takes the live recommendation — the pair in Pick Two — and a finished sample registers its 42-card pool so the deck builder produces builds from it. Every run is a different draft.

### Synergy Spotter

Choose **Settings → Synergies, trophy decks and images → Browse synergies** and select **Tarkir: Dragonstorm**, **Wilds of Eldraine** or **Star Trek**. A supported live event opens its own library. Browsing another set shows library entries only. The spotter leaves ratings, coverage gates, pick order and deck construction unchanged.

#### Tarkir: Dragonstorm Premier Draft

Search for **Narset’s Rebuke** to see how its mana pays for Monastery Messenger and how often both spells were first cast on the same turn. Search **Skimming Strike** to find an Omen by name. The library screens all 39,340 pairs across 271 nonbasic [Tarkir: Dragonstorm cards](https://scryfall.com/sets/tdm) and ten Special Guests. Each of the 13 Omens shares a deck slot with its Dragon but has its own spell ID for replay timing. Rules references include the [Tarkir: Dragonstorm release notes](https://magic.wizards.com/en/news/feature/tarkir-dragonstorm-release-notes).

The 17Lands Premier Draft game and replay exports each cover 552,428 games from April 8 through May 14, 2025. These samples overlap. The game table groups games by cards seen and the replay table compares the first cast of each specified spell. Neither shows which targets were chosen. Interactions that depend on a land play, renew activation or harmonize payment can omit cast counts.

**Draft choices** counts offers in both directions. With one card already in the pool, how often did a drafter take the partner when offered? Of 4,255,566 picks, 3,951,589 offered at least two different cards. Each opportunity counts once, including later passes of the same pack. Pick number, colors and alternatives affect the rate. It is descriptive and has no effect on ranks.

The historical evidence is built in. **Import games**, **Import replays** and **Import picks** replace the corresponding TDM Premier sample locally from the matching 17Lands CSV or CSV.gz. To rebuild from the original five downloads, run `node scripts/analyze-tdm.cjs <folder>` with the three public TDM Premier exports and the 17Lands and Untapped card ratings CSVs. The script checks both card lists, then saves aggregate evidence only. Ratings remain separate PREP imports.

#### Wilds of Eldraine Premier Draft

Search for **Burn Together** to see how Twisted Fealty works with the Adventure on Callous Sell-Sword. **Replay timing** distinguishes the Adventure from the creature spell. The library uses Scryfall text for 261 draftable nonbasic [Wilds of Eldraine cards](https://scryfall.com/sets/woe) and 63 [Enchanting Tales](https://scryfall.com/sets/wot). It screens all 52,326 distinct pairs. A published play can be a timing trick, a caution, or a sequence that calls for a third card.

The bundled WOE game and replay files each cover 1,024,028 Premier games from August 31 through October 15, 2023. They describe historical play. Treat them as overlapping samples when preparing for a flashback draft. The game table groups games by cards seen. Replay counts use the first recorded cast of each specified spell by the player in games with both cards in the main deck. A repeated cast contributes no additional games. The importer reads up to 30 turns per player, accounts for who played first, and includes the player's instants and sorceries cast on opposing turns. Casts outside those fields can be missed.

For some interactions, Pick 42 also checks whether a permanent was on the player's side at the end of the turn before the second spell and whether it was absent by the end of the next turn. The snapshots use card IDs, so different copies can look identical. The summaries omit targets, exact costs and order within a turn. For example, a missing Hatching Plans is consistent with bargain but cannot identify the payment. The counts establish neither a specific combo resolution nor a win-rate effect.

**Import replays** under WOE accepts the downloaded 17Lands `replay_data_public.WOE.PremierDraft.csv.gz` directly or as an uncompressed CSV. **Import games** takes the separate `game_data_public` file. Each replaces only that type of evidence locally. The draft pick export is a different file. **17L** handles card ratings and **META** handles trophy decks. No reimport is needed to use the bundled historical counts. The desktop app and the web shell in Chrome or Edge stream files locally and save aggregate counts. To rebuild the bundled reports, run `node scripts/analyze-woe.cjs <game.csv.gz> <replay.csv.gz>` with the downloaded file paths.

#### Star Trek

Open **SYNERGIES** in the status bar to search the Star Trek library, read the cards and see the timing of a play. **Cautions** covers interactions where a rule or timing restriction can spoil a play. For example, Ghost of Illyria can reset The Measure of a Man after chapter II resolves. Waiting until chapter III triggers leaves the return ability on the stack.

During a Star Trek draft, **Pack** shows plays completed by the visible pack and your active pool. Pick Two can use both picks in the same pack. **Pool** shows completed combinations, including in Sealed. In **DECKS**, switch builds to compare the interactions in each main deck and ones that would need one of its cuts. Cards marked **OUT** are excluded. The same live filters apply to Wilds of Eldraine and Tarkir: Dragonstorm.

The library uses Oracle text from Scryfall's [Star Trek](https://scryfall.com/sets/trk) and [Stardates](https://scryfall.com/sets/sds) sets. It screens all 56,280 distinct pairs across 336 nonbasic cards in both directions. The library combines individually reviewed plays, including selected three-card sequences, with specific text patterns. Screening a card does not guarantee a published interaction.

Game, replay and pick counts across these sets are adapted from the [17Lands public datasets](https://www.17lands.com/public_datasets) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Premier, Pick Two and Traditional Draft have separate samples. The combined Premier export also contains Contender games, which the spotter excludes. During a live event, only its exact format supplies game evidence. Other formats and three-card plays use card text alone.

For games with both cards in the main deck, the table reports wins and games by which cards were in the kept opening hand or drawn later. Each game contributes once per pair, regardless of copies. A row needs 50 games to show a rate. These observations can reflect game length, player strength and deck composition. They cannot establish whether a sequence occurred or what caused a win.

**Import games** accepts one downloaded Star Trek game CSV or CSV.gz at a time. A valid file replaces the sample for its format locally. Only aggregate game counts and sample metadata persist. This import is independent of the trophy corpus and ratings. To regenerate bundled samples during development, run `node scripts/analyze-trk-games.cjs <premier.csv.gz> <pick-two.csv.gz> <traditional.csv.gz>` with the downloaded file paths. The script also prints candidate pairs for manual review based on outcomes within similar games. These exploratory scores stay outside the app.

##### Pick Two draft and replay evidence

In **SYNERGIES**, select **Star Trek** and **Pick Two**. The bundled game and replay files each cover 111,815 games from November 10 through December 25, 2026. The new game file replaces the earlier 72,485-game sample. The two files describe overlapping games. The game table measures cards seen, and the replay table compares the first recorded casts. Land plays and interactions that put a card straight onto the battlefield can lack a cast comparison.

For Kobayashi Maru Scenario or Malfunctioning Holodeck with Rules of Acquisition, Pick 42 compares the end of the previous turn to the end of the turn when Rules was first cast. It counts the card disappearing from the player’s side and newly appearing among the opponent’s noncreature permanents. The snapshots identify cards by Arena ID. Copies can look identical, and the snapshots omit chosen modes and targets.

**Pick Two choices** shows how often both cards were taken when offered together. Each pack decision counts once, whichever card was selected first. The two directional counts use the pool before either selection. The 686,096 rows include 588,092 decisions with a choice. Three rows listed two picks of a single available copy and were excluded first. The other 98,001 exclusions were forced selections. Offer rates reflect the other cards available and the stage of the draft. They do not change recommendations.

**Import replays** and **Import picks** accept the corresponding PickTwoDraft files locally. For a full offline rebuild run `node scripts/analyze-trk-pick-two.cjs <game.csv.gz> <replay.csv.gz> <draft.csv.gz>`. The script checks each file’s set and event and preserves the Premier and Traditional reports.

### Trophy-deck corpus

Open **Settings → Synergies, trophy decks and images → Manage trophy decks** to build the trophy corpus two ways:

- **Process a 17Lands public dataset.** Once the set appears in the [17Lands public datasets](https://www.17lands.com/public_datasets), download its game-data file and choose it through **Import Data File**. Pick 42 streams the file offline, derives each event's record from its game rows, keeps the most recent trophy runs with their final builds, and saves a small normalized corpus locally. No scraping, no API calls.
- **Paste individual trophy decks** copied from 17Lands deck pages, useful before the public dataset exists. The set and format carry over from Settings; paste the list and save. Record, date, rank, archetype, and source URL are under **Optional details**. A blank record saves a user-declared trophy with unknown wins and losses; an entered record is checked against the format’s trophy threshold. Pick 42 validates the main deck, infers primary colors from fixed mana requirements and the mana base, distinguishes splashes from true three-color decks, and stores the result locally.

Hybrid payment options do not create phantom colors. Corpus examples are filtered to the active set and draft format before they affect a recommendation. See [docs/ARCHETYPE_CORPUS.md](docs/ARCHETYPE_CORPUS.md) for the full workflow and normalized CSV/JSON schema.

## Decks

Once the latest draft contains at least 23 playable nonbasic cards, Pick 42 generates complete 40-card suggestions. The current manual lane is the primary build, followed by viable splash or alternate-color options.

Each build includes:

- 23 selected spells and explicit on-color cuts;
- 17 lands by default, dropping to 16 only for a genuinely low curve with card flow;
- creature and effective-body counts, interaction density, average mana value, and spell curve;
- color-source targets that count drafted fixing and dual lands;
- explicit warnings when a splash cannot meet its modeled mana requirements.

Hybrid mana can be paid by either color. Gold cards require every listed color. Hard subtype requirements, premium removal, duplicate pressure, real synergy enablers, and splash burden are modeled directly.

### Arena-style deck board

The full **DECKS** view uses Arena's seven-column ordering: one through five mana, six-plus, and lands. Cards stack like the Arena client, quantities remain visible, colors stay grouped, and hover or keyboard focus opens an enlarged preview.

Public Scryfall set data enriches the local Arena card identity with Oracle text, card images, art crops, and artist attribution. The data is cached in Electron's user-data directory. If Scryfall is unavailable, Pick 42 falls back to Arena's local card text and color-framed placeholders.

The interface uses a pinned local [Lucide](https://lucide.dev) package for navigation, actions, lane state, card types, and review cues. It does not load icon assets from a CDN.

### Recipe Mode

Open **Start recipe** in **Decks**. The starting point at the top of the panel determines which quantities appear.

- **From saved Arena deck** shows changes from the last complete main deck in the event log. Unsaved edits in Arena are invisible to Pick 42.
- **From full draft pool** assumes every drafted nonbasic card starts in the main deck. It skips unchanged cards and includes cuts, trims and final basic land counts.
- **Full checklist** shows all cuts and target quantities. This is the default for Sealed without a saved deck and is available if you started editing elsewhere.

**Copy Name** puts the card name on the clipboard. Make the change in Arena, then select **Done + Next**. **Skip** leaves a step for review and **Undo** restores the previous step, including the last one. Progress is saved locally for the current event and build.

Recipe Mode does not inspect card positions or depend on Arena's grid ordering. The earlier positional OCR overlay remains experimental and disabled during normal startup.

Keyboard shortcuts:

- `Cmd/Ctrl + Shift + C` — copy the current card name
- `Cmd/Ctrl + Shift + Right` — complete the current instruction
- `Cmd/Ctrl + Shift + Left` — undo the previous instruction
- `Cmd/Ctrl + Shift + D` — hide or restore Pick 42

## Review

Leave `npm run draft` open while playing the drafted deck, then open **Review**. Pick 42 only reviews a game when Arena's registered deck size and opening-hand evidence match the current limited deck. An unrelated constructed or limited game is ignored.

The report intentionally focuses on evidence that can change a decision:

- a compact result, play/draw, game-turn, mulligan, and game-shape summary;
- a game history grouped by draft: the live event stays expanded with its record and format-aware state (gold trophy at 7 wins for Premier/Quick, 4 for Pick Two, 3-0 for Traditional; ENDED at the loss cap), while previous events collapse into compact record pills that expand on demand, grouped under a divider per set once you have drafted more than one and capped at the newest eight until you ask for the full list;
- early concessions (a loss conceded within the first few of your turns) are labeled on the game, receive a LIMITED EVIDENCE verdict instead of deck conclusions, and stay out of series-level card evidence while still counting toward the event record;
- low, moderate, or high mana-variance analysis for both players;
- the deck's four highest reliable 17Lands IIH cards, each marked drawn or not drawn;
- additional reliable negative-IIH cards only when they were actually drawn;
- MVP candidates supported by attributable recorded damage;
- LVP candidates only when concrete negative evidence exists;
- a build-vs-model note when the registered deck differs from the recommended Pick 42 build, listing exactly what was added and cut;
- a plain-language verdict recommending whether to run it back or test a reversible change. When a loss's clearest negative evidence points at a card the player added over the model, the verdict suggests the specific reversible swap back; a deviation alone is context, never evidence.
- Once the event is decided, the final game's verdict becomes a **Draft wrap-up** instead of advice about a deck with no next game: a trophy celebration or a completion summary with the run's repeatable signals, framed as reads for the next draft.

Games from the exact same deck version are combined into a series verdict. Changing the deck version starts a new evidence series rather than mixing incompatible results.

Each completed review preserves its draft format and the matching 17Lands rows used at game time. Importing another set or format later cannot rewrite an older game’s IIH analysis. History retention also keeps complete draft events together rather than displaying a silently truncated record.

Game shape distinguishes **Close**, **Competitive**, **Decisive**, and conservative wire-to-wire **Blowout** wins using life, board, power, hand pressure, lead changes, and contested turns—not final life totals alone. A turning-point section appears only when a logged tactical action and the immediately following lethal line meet a deliberately high confidence threshold.

IIH remains historical correlation, not causal credit. Hidden opponent cards remain excluded, and Pick 42 will not call a support card bad merely because it dealt no damage or died.

## Development

```bash
npm test
npm run check
```

The test suite covers log reconstruction, draft restoration, source normalization and coverage gates, contextual ranking regressions, Pick Two timing, trophy-corpus inference, deck building, Recipe Mode, game matching, game shape, turning points, event history, and series verdicts.

Important paths:

- `src/core/` — Arena log streaming and visible match-state reconstruction
- `src/draft/blend-engine.cjs` — confidence-aware source blend and contextual recommendation engine
- `src/draft/draft-log-parser.cjs` — active and completed draft reconstruction
- `src/draft/archetype-corpus.cjs` — manual trophy-deck normalization and matching
- `src/draft/pool-plan.cjs` — persisted active-pool exclusions
- `src/draft/deck-builder.cjs` — limited builds and mana-base modeling
- `src/draft/game-review.cjs` — conservative single-game and series analysis
- `src/draft-renderer/` — Draft, Decks, Review, Recipe Mode, and local Lucide integration
- `fixtures/` — deterministic sanitized Arena-log fixtures
- `test/` — Node test suite and recommendation regressions

## Current limitations

- Arena does not publish or version the `Player.log` schema, so new client shapes require sanitized fixtures and parser updates.
- Statistical quality depends on current, correctly matched 17Lands and Untapped exports.
- Trophy decks are imported manually; Pick 42 does not crawl trophy pages.
- Tactical review is deliberately conservative and cannot know hidden cards, player intent, or unlogged decision alternatives.
- The positional OCR deck-builder overlay is experimental and disabled because Arena reorders and virtualizes its card grid.

## Privacy

Arena logs can contain display names, account identifiers, session metadata, machine paths, and credentials. Pick 42 reads them locally and does not upload them. Never commit or attach a raw `Player.log`; add only minimal sanitized fixtures for newly observed log shapes.


### Recorded decisions

Open **Review → Draft decisions** to compare advice with the selection Arena recorded. The view keeps raw and contextual scores, their adjustments, source measurements, lane policy, OUT choices, and the prior pool. Pick Two decisions preserve the pair recommendation, including the second card's conditional score.

Advice freezes after its selection is observed. Later imports do not change old comparisons. Historical log scans do not reconstruct advice that Pick 42 did not capture. The latest ten live drafts are retained locally; bookmarks follow that limit. Sample decisions are session-only. A score difference is not a predicted win-rate change.


### Recommendation evaluation

`npm run replay:check` runs the offline regression benchmark and writes a report of recommendation changes. See [the replay guide](docs/REPLAY_BENCHMARK.md) for scenario maintenance, baseline review, and the initial confidence sensitivity evaluation. This is a developer tool, not a win-rate validation claim.

### Local backups

Open **Settings → Local backup → EXPORT BACKUP** to save a portable JSON file containing ratings imports, trophy libraries, completed reviews and manual records, recorded decisions, portable preferences, and recipe progress. The browser requests a download; the desktop app opens a save dialog. Raw Arena logs, file paths/permissions, and image caches are excluded.

On either version, use **Settings → Local backup → CHOOSE BACKUP**, inspect the addition counts, then **ADD MISSING DATA**. Existing entries win on conflicts; the normal ten-draft decision and event-aware review retention limits still apply. Backups are limited to 50 MB. If the app reports unsaved data, use **RETRY SAVES** before closing. Reconnect Arena's log separately on a new device.
