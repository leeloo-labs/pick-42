# Pick 42 UX audit and proposed release plan

**Goal** — An Arena player with Detailed Logs enabled opens Pick 42 and starts a supported event. The first eligible recommendation appears with zero setup clicks inside the Mac app. The player never has to open PREP.

## Audit

I compared the [published Mac build, v0.1.17](https://github.com/leeloo-labs/pick-42/releases/tag/v0.1.17) with the working tree. The local release ZIP matched GitHub’s SHA-256 digest. I inspected the packaged files, exercised the current shared renderer in a fresh web session at 1020 × 620 and 1280 × 840, and traced desktop startup, Sealed and review handling in code. The walkthrough used synthetic picks. Live Arena testing and observation of new players remain open.

| Stage | What gets in the way | Priority |
| --- | --- | --- |
| Install | The Mac build uses ad-hoc signing. The documented path includes a trip to Privacy & Security before the player ever sees Pick 42. | First |
| Connect | Desktop already finds standard logs. When it finds none, it opens a realistic sample with 14/14 coverage. The small LOG control reports the actual problem. A connected, idle player can still see instructions to choose a log. | First |
| Prepare | The release includes two HOB sample CSVs and no live ratings. A new profile starts on HOB with three bundled set identities. Checking for sets retrieves names, leaving the ratings task untouched. | First |
| Import | PREP and separate source menus duplicate controls. The first “event type” is a storage policy, “Shared ratings (fallback)”. Live set detection updates the set while the import format can stay on a previous choice. The 17Lands link specifies the set alone. | First |
| Verify | PREP compares imported rows with cached Scryfall names. Half the names matching and one usable rate can qualify a source. That measures file compatibility. It cannot establish coverage of a future pack. Optional art loading also supplies the names used for verification. | First |
| Draft | At 1020 × 620 the first pick showed two complete ranking rows, including the winner again. With a lane visible, even the first row was cut off. Inspecting a row replaces the headline recommendation. | Next |
| Build | At 1020 × 620 the preview and Copy Name control were clipped. “Collapse to side panel” starts Recipe Mode manually. Desktop can also enter it automatically. A blank Decks view still offers the control. | Next |
| Review | The sample says review is off while the empty state invites the player to play a game. Completed reviews have useful evidence, but the top-level label “Play” gives little indication this is the history and review destination. | Next |

The Premier sample takes **84 Next Pick actions** to reach completion. Each selection and the following deal are separate. A seeded Node run measured three calls to the shared view model at 20 cards at about 1 ms each and at 42 cards at 351–353 ms each. These timings exclude rendering. The session computes deck options even on the Draft screen and currently caches only Sealed builds. Profile that path before changing scoring.

### Resolve the coverage discrepancy first

The release totals cards covered by either source. The working tree also explicitly allows a limited ranking for a single rated card in a three-card pack. Both can diverge from the project rule requiring one source to cover at least 90% of nonbasics. The working tree has tests for the more permissive behavior. Treat the correction as an explicit product change.

Count each matching source separately. At 13/14 from one source, show the pick with **Partial data**. At 12/14 from each with different gaps and 14/14 combined, show pack contents and measured data with rankings paused. Full coverage requires at least 90% covered by both together. Validate the set before replacing a working file. Preserve the player’s last working data and explain any conflict.

## Proposed experience

Keep **Draft · Decks · Review** and one connection indicator. Sealed opens Decks with Pool in place of Draft. Put data management, backup, optional trophy tools and samples in Settings. Keep save failures and recovery visible everywhere.

| Situation | Main message | Action |
| --- | --- | --- |
| Mac cannot find the log | “Waiting for Arena. Enable Detailed Logs in Options → Account, then restart Arena.” | Retry automatically. Offer “Choose Player.log” for custom locations. |
| Browser needs permission | “Drop Player.log here to follow Arena.” | Show the local path and reconnect action. Distinguish a one-time read from live monitoring. |
| Connected, idle | “Following Arena. Open a Draft or Sealed event.” | None. Offer a secondary “Check a set” link before entry. |
| Supported pack | “Star Trek · Pick Two · Pack 1, Pick 1” | Show both picks together, the strongest reason and actual coverage. |
| Missing ratings | “No Quick Draft ratings for this set.” | One “Add ratings” flow with set and format filled in. Ask only about ambiguous fields. |
| Draft complete | “42 cards drafted” | Show the recommended build and “Start recipe”. Preserve manual navigation. |

Pin the top pick or pair. Keep both ranks and scores together in a compact list. Put repeated source metrics and longer explanations in row details. Keep lane controls, OUT, uncertainty and meaningful synergy cues in context. Move Decisions to history and the full synergy library to details. Make the sample optional with one action per pick and a shortcut to a completed pool. Keep Recipe Mode’s quantity steps and undo. On Review, lead with result, record and evidence, then disclose detailed comparisons and manual records on demand.

## Preloaded data

The local public game exports cover eight distinct combinations after grouping duplicate downloads. Premier has BLB, DFT, SOS, TDM and WOE. Pick Two has FRA and TRK. Traditional has TRK. Of the seven 2026 Premier targets, SOS is the only one already present in that inventory.

I checked all 72,485 rows in the available TRK Pick Two snapshot. It spans November 10 through December 5, 2026. Of 336 card columns excluding the five ordinary basics, 307 had at least 100 opening-hand or draw observations. That count illustrates sample variation. It is neither a proposed suppression threshold nor a measured pack pass rate. Refresh this file before release.

Use the [17Lands public datasets](https://www.17lands.com/public_datasets) where [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) applies. Credit the source, link the license, describe modifications and exclude the data from proprietary redistribution restrictions. Keep [Untapped](https://untapped.gg/legal/terms-of-service) imports personal unless separate redistribution rights are confirmed. Keep individual site exports, personal backups and raw game records out of releases.

1. Pilot **TRK Pick Two** and **TDM Premier** with downloaded game exports. Validate event rows, separate combined events, deduplicate overlapping exports by choosing one snapshot and preserve bonus-sheet identities. Check copy weighting, counts, exclusions and IIH against the [metric definitions](https://www.17lands.com/metrics_definitions). Label results as Pick 42 calculations with source, event and dates. A snapshot can differ from current site ratings.
2. Target **TRK, FRA, HOB, MSH, SOS, TMT and ECL** for 2026 Premier first, filtering TRK’s combined file. Add exact Pick Two for TRK, FRA, HOB and MSH. Extend to Traditional and Sealed separately, then older flashbacks. The recent public listings reviewed lack Quick Draft game files. Keep manual import and explicit shared fallback available.
3. Ship small versioned aggregates and a verification index in both shells. Keep player imports authoritative, show the active source and date, and never silently replace a mismatched exact import. Keep installed data separate from personal backups. Missing images must not block verified ratings. Pause when identities or coverage are insufficient.

## Release order and checks

1. **Trust and coverage** — Test the gate, mismatched files, missing identities, offline startup and two pilot datasets. Start [Developer ID signing and notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/) in parallel.
2. **First launch** — Replace automatic demo startup and remove PREP from the primary navigation. Test with fresh and existing profiles, absent logs, reconnects, a new event and an unsupported format. Verify no existing imports or history are lost.
3. **During play** — Fit the recommendation and at least two alternatives at 1020 × 620 when available. Verify keyboard focus, a full Pick Two pair, a usable narrow deck board, recipe resume and a completed review. Avoid recomputing unchanged decks. Recheck timings and recommendation replays.
4. **Expand and publish** — Verify each set and format against representative early and late packs, including bonus cards. Report pack pass rates separately from card counts. Test the downloaded Mac ZIP on a clean profile and the web permission path. Publish only the combinations that pass.
