# Preloaded ratings

Both shells use the same local [ratings library](../src/draft/ratings/index.cjs). Its 23 sets contain 95 event samples calculated from 18,201,068 games. The set list and each original archive event name live in the [manifest](../scripts/ratings-sets.json). The app includes only aggregate counts, dates and a compact card catalog. It never downloads game archives during setup.

| Event | Sets | Sampled packs meeting the live coverage threshold |
| --- | ---: | ---: |
| Premier Draft | 22 | 219,361 / 220,000 |
| Pick Two | 5 | 49,885 / 50,000 |
| Traditional Draft | 22 | 214,873 / 220,000 |
| Sealed | 23 | Pool and generated deck checks only |
| Traditional Sealed | 23 | Pool and generated deck checks only |
| Quick Draft | 0 | Personal ratings required |

Through the Omenpaths has Pick Two and both Sealed formats. Pick Two is also included for TRK, FRA, HOB and MSH. Each other set has Premier, Traditional and both Sealed formats. Check **Settings → Card ratings** for the actual game count, end date and rated card count. Low-sample events can still have large gaps, especially Traditional Sealed.

## How to interpret the checks

The [coverage report](ratings-coverage.csv) uses the first 10,000 eligible pick snapshots per draft archive after event filtering. Each row counts card copies in the visible pack, excluding the five ordinary basics. A pass means at least 90% have a usable rate in that single event sample. Of 490,000 snapshots, 484,119 passed. For packs containing one to five nonbasics, 178,393 of 180,450 passed. The lowest pass rate was Khans of Tarkir Traditional Draft at 87.7%. The check uses card names. It does not simulate log parsing, evaluate recommendation quality or estimate future win rates. Rows can come from the same draft and overlap the game sources.

## Calculation and attribution

See the [data notice](../src/draft/ratings/NOTICE.md), [17Lands public datasets](https://www.17lands.com/public_datasets) and [metric definitions](https://www.17lands.com/metrics_definitions). The input is one game archive per set and event. Combined archives include only rows for the declared event. Decks with fewer than 40 recorded cards are skipped. Blank per-card counts are excluded. Each card contributes its opening plus drawn copies to GIH, drawn copies to GD, deck copies to GP and the nonnegative remainder after opening, drawn and tutored copies to GNS. Winning games contribute the same weights to the numerators.

Pick 42 requires 100 observations per basis. It prefers GIH, then GD, then GP with the corresponding count. IIH requires independently usable GIH and GNS rates and uses their unrounded difference. Rates and differences are rounded to tenths of a percentage point. A shared personal import only applies where there is no exact slot. Untapped data stays personal. The synthetic Hobbit sample is separate from the live library.

## Maintainer refresh

1. Confirm the licensing and exact published filenames on the public datasets page. Update the manifest for new releases. Review bonus sheets and any missing group IDs. Never point this process at personal exports.
2. Use Node 22 or newer. From the repository root run the following commands in order.

```sh
npm run ratings:prepare -- --download
npm run ratings:build
npm run ratings:check -- dist/pack-check/*.csv.gz
npm test
npm run replay:check
npm run check
npm run build:web
```

The first command downloads missing public game archives, the public card helper and compact Scryfall metadata. It reuses existing files in the ignored dist/ratings-input directory. Move an older input aside before fetching a replacement. Omit the download flag to reprocess local files offline. The coverage command takes separately downloaded official draft_data_public.SET.Event.csv.gz files as arguments. Record the output in the coverage report after reviewing gaps.

For one replacement archive use `node scripts/aggregate-ratings.cjs path/to/game_data_public.SET.Event.csv.gz dist/counts` with the full set of other counts in place. The build checks the expected event list, count pairs and name mappings before replacing the library. The OM1 helper pairs printed card names with reviewed Arena group IDs. Only the generated library, attribution, manifest, tooling and aggregate check results belong in source control.
