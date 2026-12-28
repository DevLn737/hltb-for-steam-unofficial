# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [2.2.9] - 2026-12-28

### Fixed

- Resolve ambiguous live HowLongToBeat matches using the Steam App ID and keep lookups usable when the network or local cache fails.
- Restore the card when Steam rebuilds the page. Apply display settings to the open card and format snapshot calendar dates consistently.
- Prefer the newer snapshot revision and repair incomplete locally stored snapshots.
- Validate SQLite checkpoints before replacement and respect pending retries during catalog discovery.
- Use consistent title bucketing across the collector and extension. Check titles and Steam mappings when validating catalog changes.
- Identify the snapshot updater with a non-browser User-Agent so HowLongToBeat's bot challenge serves game pages again, and report a `Client Challenge` page as an access block instead of a parser error.
- Restore live lookups against HowLongToBeat's renamed `search/site` initialization and search endpoints with a single `x-auth-token` handshake.
- Send a self-identifying non-browser `User-Agent` on those HLTB search requests so the site's bot challenge serves completion-time data instead of an HTML challenge page.
- Keep the Steam-mode live and local-snapshot smoke checks aligned with current snapshot cards: verify categories and the HLTB link instead of removed check dates, and derive change badges from the active snapshot.

## [2.2.8] - 2026-12-01

### Changed

- Refresh the built-in HowLongToBeat database from signed snapshot 2026.11.30.5401. It covers 85,560 games with 60,429 Steam mappings.

### Added

- Allow the updater to recheck games in batches based on the date of their last successful check while preserving scheduled retries.

### Fixed

- Wait for uploaded Pages artifacts before deployment, retry transient deployment failures, and recover unpublished snapshots on the next schedule check.
- Drain eligible overdue records through consecutive bounded jobs, scheduling the next job after successful validation and Pages deployment instead of waiting for the next cron event.
- Persist a checkpoint-linked pending-record count with published data so hourly recovery checks can resume an interrupted continuation chain. Stop accelerated collection when the eligible queue is empty.
- Retry collection eligibility hourly instead of relying on one six-hour cron event. Base the six-hour interval on the last checkpoint-producing collection, so skipped checks never postpone work. Keep explicit manual collection available.

## [2.2.7] - 2026-11-17

### Fixed

- Validate current duration formatting, categories, and game identity in browser smoke tests without pinning estimates that legitimately change during automatic data refreshes. Exact duration regressions remain covered by the retained historical fixture.

## [2.2.6] - 2026-11-17

### Changed

- Consolidate the updater source and data-channel history into this repository, with signed updates served from its own GitHub Pages site.
- Rotate the lost snapshot signing key and use the new `/data/v2/` channel; retain the legacy channel for older extension versions.
- Keep snapshot-reader regression tests tied to a retained historical fixture so legitimate live estimate changes do not block data publication.
- Resume interrupted frontier scans from their saved ID instead of repeating the prefix.
- Update and commit signed and packaged data together every six hours using resumable 90-minute collection chunks, durable SQLite checkpoints, and full validation before publication.
- Remove obsolete updater hosting references from documentation, signing-key guidance, and packaged-snapshot metadata.
- Keep packaged-snapshot origin metadata independent of the updater's hosting provider when importing signed updates.

## [2.2.5] - 2026-10-12

### Changed

- Refresh the packaged fallback from signed snapshot 2026.10.12.1 after restoring the private updater and completing a fresh incremental update cycle: 84,881 useful games and 59,404 Steam mappings, with freshly verified Crimson Desert estimates.

### Fixed

- Reject release packaging when the built-in signed-channel snapshot is older than 72 hours or has no successful game checks on its declared source date. Keep historical CI and reviewer builds reproducible through the separate `zip:build` command.

## [2.2.4] - 2026-10-12

### Changed

- Remove the visible "Checked" date from snapshot and cached game cards while retaining cached-result badges and completion-time change indicators.

### Fixed

- Prefer the newer packaged snapshot when an extension upgrade encounters an older remote snapshot retained in IndexedDB.
- Refresh the open Steam game card after a signed snapshot update is installed, without requiring a page reload.

## [2.2.3] - 2026-09-07

### Changed

- Open HowLongToBeat links in the current window inside the Steam desktop client while keeping normal new-tab behavior in Chrome and Firefox.
- Refresh the packaged fallback database from signed snapshot 2026.09.07.1, covering 84,344 games and 58,927 unambiguous Steam mappings.
- Accept and validate the updater's optional change-summary metadata when installing signed remote snapshots.

## [2.2.2] - 2026-08-26

### Changed

- Refresh the packaged fallback database and keep the concise `HLTB for Steam` product name in every locale.

## [2.2.1] - 2026-08-14

### Changed

- Use the concise `HLTB for Steam` product name consistently in every packaged locale.
- Replace the functional package summaries with user-focused descriptions that emphasize viewing HowLongToBeat times directly in Steam without extra searching or tabs.

## [2.2.0] - 2026-08-14

### Added

- Add independently versioned, ECDSA P-256 signed schema-v7 snapshot updates from a static GitHub Pages data channel.
- Show compact per-category completion-time changes against the previous stable snapshot, including localized `NEW` and `REMOVED` states.
- Show the last successful check date of each individual snapshot record instead of the publication date of the whole archive.
- Add atomic IndexedDB installation with active/previous remote versions and packaged-snapshot fallback.
- Add strict pointer, manifest, pack, bucket, SHA-256, and signature validation with no remote executable logic.
- Add a separate private SQLite updater foundation for incremental ID discovery, adaptive refresh, retained backups, guarded monthly publication, and data-only pack generation.

### Changed

- Steam prefers the newest verified remote snapshot and remains fully functional offline through stored and packaged snapshots.
- Chrome and Firefox retain live HLTB lookup while adding the verified current snapshot before the packaged fallback.
- Snapshot update checks use fixed URLs at most once every 24 hours and never send a Steam App ID or title to the data host.
- Store packaged and remote data in 16 gzip-compressed front-coded binary title buckets and 16 ULEB128 Steam indexes.
- Preserve all 58,820 timed games and 58,288 unambiguous Steam mappings while omitting 88,270 empty unlinked cards, reducing the packaged snapshot payload from 3,265,957 to 1,628,940 bytes.
- Rebuild development IndexedDB data during the schema-v7 migration and reject malformed binary buckets, invalid UTF-8, trailing bytes, and broken cross-references.

## [2.1.4] - 2026-08-02

### Added

- Add the selected 128×128 extension icon and 440×280 Chrome Web Store promotional tile.
- Add complete English and Russian README files with a language switcher.
- Add standard Chrome extension i18n catalogs for localized store listings, manifest metadata, and toolbar titles in 14 languages.
- Add complete widget and settings translations for German, French, Spanish, Brazilian Portuguese, Italian, Polish, Ukrainian, Turkish, Japanese, Korean, Simplified Chinese, and Traditional Chinese.

### Changed

- Replace the extension icons at every packaged size with the selected visual identity.
- Refresh the README widget screenshot and make its capture wait for rendered completion times.

### Fixed

- Rename the packaged snapshot metadata from `manifest.json` to `snapshot.json`, leaving exactly one extension manifest in Chrome Web Store upload archives.
- Reject nested `manifest.json` files during package verification to prevent the upload error from recurring.
- Raise the declared minimum Chrome version to 88, as required for Chrome Web Store Manifest V3 publication.

## [2.1.2] - 2026-08-02

### Added

- Retain all 171,888 valid HLTB cards in snapshot schema v3, including games with no submitted completion times, with 58,288 unambiguous Steam App ID mappings.
- Add tested Steam Client detection for representative Steam, Chrome, Firefox, and Edge user agents.

### Changed

- Make Steam strictly snapshot-only; normal browsers continue to use fresh cache, HLTB network data, and safe stale-cache/snapshot fallback.
- Hide fetch timestamps for live network results, while keeping meaningful snapshot and cache dates.
- Fall back from unavailable vertical Steam artwork to allowlisted horizontal header/OpenGraph artwork without distortion.
- Migrate cached game records to schema v5 with a typed `timed` or `known_without_times` availability state.

### Fixed

- Preserve direct HLTB links and neutral gray time blocks for known games without completion-time submissions, including AV Director Life!.
- Remove the text-only artwork fallback on Steam pages where a safe horizontal image is already available.

## [2.1.1] - 2026-07-28

### Fixed

- Render unknown games and known HLTB games without completion-time submissions in the same horizontal card, using neutral gray `—` values instead of an inaccurate title-match error.
- Render only missing categories in gray when HLTB provides a partial set of completion times.

## [2.1.0] - 2026-07-22

### Added

- Add the schema-v2 autonomous snapshot generated from the completed July 22, 2026 scrape: 58,820 timed HLTB games and 34,245 unambiguous Steam App ID mappings.
- Add a streaming, atomic snapshot importer with source invariants, SHA-256 verification, deterministic gzip buckets, collision reporting outside the extension, and round-trip tests.
- Add direct HLTB game links, exact Steam App ID precedence, and exact unique-title fallback.
- Add Steam artwork extraction without storing or bundling cover images.
- Add clean Mozilla reviewer source packaging, reproducible build instructions, and an archive-content verifier.
- Add separate Chrome Web Store, Firefox AMO, and future store-asset checklists.

### Changed

- Steam now performs snapshot-only lookups and makes no HLTB request; Chrome and Firefox still prefer current network data and fall back safely.
- Store title rows in 64 gzip JSON buckets and App ID locations in 64 gzip binary ULEB128 indexes. The 720.97 MiB source becomes 1,361,020 bytes of snapshot data and a roughly 1.46 MB installed build.
- Use one shared Unicode normalization implementation for import and runtime, preserving Cyrillic and removing only trademark symbols.
- Redesign the result as a compact horizontal card with Steam artwork, a blurred backdrop, a 28 px Steam-style section gap, and only the snapshot update date in metadata.
- Migrate the local cache to schema v4 and use the fresh scrape values as the snapshot source of truth.
- Label Firefox development XPI files explicitly as unsigned and publish the AMO submission ZIP separately.
- Expand the README and privacy policy with exact browser-specific data flow and publication status.

### Fixed

- Reject ambiguous titles and Steam App IDs instead of returning a guessed game.
- Preserve sub-minute non-zero source values as one minute instead of collapsing them to missing data.
- Replace the snapshot only after every generated file and cross-reference passes validation.
- Exclude local Steam diagnostics, smoke screenshots, raw scrape data, credentials, and generated packages from reviewer sources.

### Removed

- Remove schema-v1 JSON buckets, packaged collision reports, and manual time overrides.

## [2.0.5] - 2026-07-18

### Fixed

- Normalize the User-Agent only for HLTB API requests so its anti-bot layer does not reject Steam's embedded Chromium with HTTP 403.
- Keep the same browser identity across HLTB initialization and search requests.
- Restore a Steam-sized gap between the HLTB card and the first purchase section.

### Changed

- Reduce the result card dimensions and typography by roughly 12–15% while retaining the HLTB-inspired layout.
- Add a live smoke-test mode that launches Chromium with a Steam-like User-Agent and fails if a real HLTB result is not rendered.

## [2.0.4] - 2026-07-18

### Fixed

- Bind the native service-worker `fetch` to the browser global so real HLTB requests are actually sent instead of failing locally.
- Match the current HLTB request payload and separate initialization/search header rules.
- Round estimates to the half-hour presentation used by HLTB.

### Added

- Add an opt-in live Chromium smoke test against a real Steam page and HLTB response.
- Show the safe failing HLTB stage and HTTP status when a network request is rejected.
- Add a native Firefox Manifest V3 build and unsigned XPI development artifact.

## [2.0.3] - 2026-07-18

### Fixed

- Restored live lookups with HLTB's current `init → bleed` request flow.
- Fixed asynchronous responses on Chrome versions that do not support Promise-returning message listeners.

### Changed

- Added HLTB cover art and an HLTB-inspired result card with colored time bars and a blurred cover backdrop.
- Bumped the game cache schema so incomplete older records cannot suppress a refreshed lookup.

## [2.0.2] - 2026-07-18

### Fixed

- Validate runtime message responses before reading discriminant fields.
- Treat an undefined settings response as defaults and an undefined lookup response as a controlled service error.
- Prevent uncaught popup message errors when the extension context is unavailable.

## [2.0.1] - 2026-07-18

### Fixed

- Loading now always resolves to a result or an error, even when the extension message channel never settles.
- Restored the legacy Steam placement immediately before the purchase area instead of the top of the right column.
- Repositions an already mounted card when Steam finishes rendering a preferred anchor later.

## [2.0.0] - 2026-07-18

### Added

- Clean WXT and TypeScript Manifest V3 implementation.
- Current HLTB initialization/search adapter with strict title matching.
- Versioned cache, stale-result fallback, and request concurrency control.
- Shadow DOM Steam card and compact settings popup in English and Russian.
- Unit, DOM, contract, package, and real Chromium smoke tests.

### Removed

- Bundled game-time database, fuzzy fallback estimates, HTML scraper, legacy services, and keep-alive alarms.
