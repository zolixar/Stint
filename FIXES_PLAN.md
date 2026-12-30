# Stint — Project Review, Verification Status & Fixes Plan

> **Status:** All remaining items from Parts 1–2 and actionable improvements from Part 3 are implemented and verified across all 5 stacks (Backend, Web, Desktop, iOS, and Portfolio product page).
> **Base audited commits:** `9bb6d55` (Backend), `73b1ce8` (Web), `708ede3` (Desktop), `2ef6f78` (Mobile), `2d3160f` (CI/Scripts/Docs), and Portfolio `ce6b946` (`../Portfolio Website/public/Stint/`).

## Live Verification Snapshot

| Stack | Command | Status |
|---|---|---|
| **Backend** | `ruff check app tests`, `mypy app`, `pytest`, OpenAPI diff | **Pass** — **347/347** tests, 0 lint errors, 0 strict mypy issues (70 files), 0 OpenAPI diff |
| **Web** | `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `schema.d.ts` diff | **Pass** — **97/97** tests (14 files), 0 TS/ESLint errors or warnings, clean 19-route build, 0 schema diff |
| **Desktop** | `cargo clippy --all-targets -- -D warnings`, `cargo test` | **Pass** — **15/15** Rust unit tests, 0 clippy warnings |
| **Mobile (iOS)** | `xcodebuild ... -parallel-testing-enabled NO test` | **Pass** — **54/54** Swift Testing tests (8 suites, 0 Swift compiler warnings, `** TEST SUCCEEDED **`) |
| **Portfolio Page** | `pnpm lint`, `pnpm test`, `pnpm build` (`../Portfolio Website`) | **Pass** — **40/40** tests, 0 lint warnings, verified `out/Stint/` export with synced 513-test breakdown |

**Progress summary:** **79 / 79** original plan items complete (with intentional inline-viewer CSP trade-off documented on `3.6`), **17 / 17** follow-up bugs/regressions (`N1–N17`) fixed with regression tests, and **9 / 11** roadmap improvements shipped (only optional standalone `WidgetKit` Xcode target and Playwright browser harness remain deferred).

---

## Part 1 — Remaining & Partial Items from the Original Plan

### Backend
- [x] **1.1 `_QUANTITY` unit bypass on double spaces or spaced `×` (`backend/app/services/tailoring.py`):**
  - `_quantities()` now scans `normalize(text)` and `_QUANTITY` allows `\s?` before `×`, blocking `"300 × faster"`, `"300  %"`, and `"5  TB"` bypasses.
- [x] **1.2 `_pdfs()` symlink filter & symlinked-root path bug (`backend/app/services/watcher.py`):**
  - Walks `resolved_root.walk()` and filters `not (root / f).is_symlink()` upfront.
- [x] **3.6 (Documented trade-off) `library.py:file_pdf` headers (`backend/app/api/library.py`):**
  - Keeps `PDF_HEADERS` (`frame-ancestors 'self' ...` + `X-Content-Type-Options: nosniff`) intentionally so inline Chromium/Safari PDF previews from `/files` continue working rather than failing under `CSP: sandbox`.
- [x] **4.3 (Backend) Removed unused `httpx2>=2.18` (`backend/pyproject.toml`):**
  - Deleted unused dev dependency.
- [x] **4.10 Added mobile `StaleDataError` regression tests (`backend/tests/test_followup_fixes.py`):**
  - Covers `StaleDataError` on `/mobile/v1/sync` (`401`), `/mobile/v1/applications/{id}` (`404`), and `/mobile/v1/device` (`204`).

### Web
- [x] **4.3 (Web) Removed 6 unused exported types:**
  - Deleted unused `Master` (`web/src/lib/api/types.ts`) and unexported internal-only `Step` (`next-step.ts`) and `DraftProject`, `DraftSchool`, `DraftSkills`, `DraftLink` (`resume-draft.ts`).

### Desktop (`desktop/`)
- [x] **2.17 Fixed detached reader thread leak in `shell_prints_path` (`desktop/src-tauri/src/lib.rs`):**
  - Added `break;` immediately after `found.send(path)` and ordered `-lc` before `-ilc` in `login_shell_path()`.
- [x] **5.6a Splash `"Try again"` resets error state back to `"working"` (`desktop/src-tauri/src/lib.rs`):**
  - `launch()` immediately calls `show_status(app, window, "working", "Starting", "")`.
- [x] **5.6c Eliminated duplicate `ollama serve` spawn on cold boot & redundant HTTP probe (`desktop/src-tauri/src/lib.rs`):**
  - Added `has_running_child(children, "ollama")`, checked `find_in_path("ollama", path)` before HTTP probing, started `supervise` at `tick = 1` with `offered_ollama = booted.ollama_started`, and called `spawn_ollama()` directly without a duplicate `needs_ollama()` probe.

### Mobile (`mobile/`)
- [x] **4.12 Added `CertificatePin` unit tests (`mobile/Stint/Services/MacClient.swift`, `mobile/StintTests/ModelTests.swift`):**
  - Exposed `CertificatePin` internally (`@testable import Stint`) with `CertificatePinTests` covering matching fingerprint acceptance, mismatch rejection (`didReject == true`), and HTTP redirect refusal (`nil`).
- [x] **5.5a Excluded sample applications from `"Follow up"` and notification prompts (`mobile/Stint/Views/ApplicationsView.swift`, `ApplicationView.swift`, `AppModel.swift`):**
  - Filtered `!app.isSample` in `due`, gated notification permission prompts on `!application.isSample` in `ApplicationView` and `AppModel.setFollowUp()`, and added defensive `"Sample"` label on `FollowUpRow`.

---

## Part 2 — New Bugs, Races & Regressions Fixed (`N1–N17`)

### Backend
- [x] **N1. [High] Cross-process data-loss race & fd leak in `watcher.ingest()` (`backend/app/services/watcher.py`):**
  - Closes `fd` on `os.fstat` `OSError`; only unlinks `store` when no committed `LibraryFile` row references `sha`; retries unlinked (`job_application_id = None`) if a concurrently deleted `JobApplication` triggers a foreign-key `IntegrityError`.
- [x] **N2. [High] `PhoneOnly._knows()` bracket-host bypass & inconsistent 413 body (`backend/app/mobile_app.py`):**
  - Validates bracketed IPv6 hosts strictly with `_BRACKET_HOST`, rejects bare `.local`, and returns uniform `ErrorBody` `413` via `_BodyTooLarge(HTTPException)` + exception handler for both `Content-Length` and chunked uploads.
- [x] **N3. [Medium] Concurrent `brief.pdf` cache eviction race & wasted compile on `304` (`backend/app/api/brief.py`):**
  - Checks `etag_matches(if_none_match, ...)` against `_cache_key(data)` *before* compiling or reading from disk; reads newly compiled bytes before pruning peers (excluding `out`) with a single retry on concurrent prune.
- [x] **N4. [Medium] GitHub `PLpgSQL` language-matching regression (`backend/app/services/github.py`):**
  - Added `"postgresql": "plpgsql"` and unified GitHub repo/language matching with `lexicon.spellings()` and `ats.mentions()`.
- [x] **N5. [Low] Minor backend edge cases:**
  - `providers.py`: wrapped Outlook `data.get("value")` validation inside `with self._expecting(...)`.
  - `sync.py`: included `ASSESSMENT_DOMAINS` in `OtherMail._rules` hash.
  - `api/email.py`: moved `OtherMail(...).forget()` inside `_PROVIDER_LOCKS[attempt.provider]`.
  - `api/analytics.py`: pushed `.where(col(...).in_(ids))` filters into SQL for `StatusEvent` and `ResumeVersion`.
  - `mobile_sync.py`: kept `MobileBrief` whenever `points or brief.notes` is non-empty.
  - `threads.py`: retrieves `job.exception()` on completed tasks during shutdown drain.

### Web
- [x] **N6. [High] `toResume()` emitted invalid `end_date: "-"` on optional-date rows (`web/src/lib/resume-draft.ts`):**
  - Added `endOrNull` mapping `ENDED` → `null` across roles, projects, and schools (covered by `resume-draft.test.ts`).
- [x] **N7. [Medium] Removed `flex-row-reverse` WCAG 2.4.3 tab-order violation in `TailorDesk` (`web/src/components/tailor-desk.tsx`):**
  - Aligned visual order with DOM order (`Save this version`, then `Save my resume unchanged`).
- [x] **N8. [Medium] Fixed analytics weekly chart `-mt-14` legend overlap (`web/src/app/analytics/page.tsx`):**
  - Replaced `-mt-14` overlap with clean `mt-3 ... pt-16` spacing below the legend.
- [x] **N9. [Medium] Preserved `"Key removed."` notice after key deletion (`web/src/components/tailoring-settings.tsx`):**
  - Lifted `removedNotice` state above `{status.openai_key === "app"}` so the status stays visible and screen-reader announced after refresh.
- [x] **N10. [Medium] Eliminated duplicate build-problem alert & 4 KB cookie overflow (`web/src/app/actions.ts`):**
  - `compileVersion` deletes `stint-build-problem` cookie on retry; `createVersion` clamps encoded cookie value via `clampCookie()` to ≤ 1,000 bytes (covered by `actions.test.ts`).
- [x] **N11. [Low] Minor web UI/a11y/spec polish:**
  - `proof-diff.tsx`: hides empty sticky bar on `< md` (`hidden md:grid`) when `!(anyChange && anySame)` (tested in `components.test.ts`).
  - `versions/[id]/page.tsx`: wrapped `<Applied>` in `role="status" aria-live="polite"`.
  - `notices.tsx`: moved `mb-8` onto outer container so `<FormStatus />` stays grouped with `SampleBanner`.
  - `new-resume.tsx`: resets `leaving = false` on edit (`onEdit`).
  - `resume-editor.tsx`: sets `e.returnValue = ""` alongside `e.preventDefault()` on `beforeunload`.
  - `proxy.ts`: sends `Allow: GET, HEAD` header on `405` responses (tested in `proxy.test.ts`).
  - `github-matches.tsx`: renders `<span>` instead of unclickable `<a>` when `safeHttpUrl(m.url)` is null.
  - `.github/workflows/ci.yml`: added `set -o pipefail` before `openapi-typescript | diff`.

### Desktop
- [x] **N12. [High] Serialized concurrent `stop_children(&app, false)` vs `RunEvent::Exit` shutdown (`desktop/src-tauri/src/lib.rs`):**
  - Added managed `ReapLock(Mutex<()>)` so quitting sets `stopping = true` immediately and blocks until any in-flight `reap()` finishes before exiting.
- [x] **N13. [Low] Fixed leading whitespace before dot in `unique_download_path` (`desktop/src-tauri/src/lib.rs`):**
  - Strips leading `.` and whitespace together (`trim_start_matches(|c: char| c == '.' || c.is_whitespace()).trim_end()`), tested with `" .hidden.pdf"`.

### Mobile
- [x] **N14. [High] Guarded `RootView` `.alert` against modal sheet wedge (`mobile/Stint/StintApp.swift`, `AppModel.swift`, `ApplicationsView.swift`):**
  - Tracked `isShowingSettings` on `AppModel`, deferred `showNext()` whenever `pairingRequest != nil || isShowingSettings`, and waited for sheet dismissal transition before presenting queued alerts.
- [x] **N15. [Medium] Eliminated 8s stale-host stall & `.wrongComputer` masking (`mobile/Stint/Services/MacClient.swift`):**
  - Races `preference.ordered(endpoints)` directly through `HostRace` (300 ms head start for last-working endpoint) and propagates `.wrongComputer` from `send(to:)`.
- [x] **N16. [Medium] Added VisionKit `didUpdate` barcode handling & cleared `scanned` state (`mobile/Stint/Views/CodeScanner.swift`, `SettingsView.swift`):**
  - Implemented `dataScanner(_:didUpdate:allItems:)` in `Coordinator` and reset `scanned = nil` on sheet dismiss in `SettingsView`.
- [x] **N17. [Medium] Immediate corrupt PDF disk cleanup & scoped IPv6 rejection (`mobile/Stint/Views/DocumentViews.swift`, `AppModel.swift`, `Pairing.swift`):**
  - Deletes corrupt cached PDFs immediately when `PDFDocument(url:)` fails (`discardPDF(document, notify: false)`) while deferring `pdfRevision` bump until `.onDisappear` so the error message remains visible; guards `guard pdf == nil, !isBroken`; rejects scoped IPv6 `%` zone IDs in `PairingLink`.

---

## Part 3 — Improvements Roadmap (Completed & Optional Future Work)

### Backend & Core Engine
- [x] **1. Lossless incremental email sync past `MAX_MESSAGES = 200` (`backend/app/services/email/providers.py`, `api/email.py`):**
  - Tracks `Mailbox.truncated` when Gmail/Outlook hits `MAX_MESSAGES` and avoids advancing `last_sync_at` on truncated batches so older recruiting mail is never skipped.
- [x] **2. Online SQLite + artifact `backup` / `restore` CLI (`backend/app/services/maintenance.py`, `backend/app/cli.py`):**
  - Uses `sqlite3.Connection.backup()` + validated `.tar.gz` archiving of `stint.db`, `pdfs/`, `library/`, `snapshots/`, and `tailoring.json` (excluding `mobile/key.pem`, logs, and caches).
- [x] **3. Artifact integrity check & orphan garbage collector (`backend/app/services/maintenance.py`, `backend/app/cli.py`):**
  - `python -m app.cli gc [--apply]` verifies SHA-256 digests of all DB-referenced artifacts and reports/prunes unreferenced files in `pdfs/`, `library/`, `snapshots/`, and `briefs/`.
- [x] **4. Unified `github.py` matching with `lexicon.spellings()` & `ats.mentions()` (`backend/app/services/github.py`):**
  - Shares canonical alias spellings across GitHub language and repository matching.

### Web (`web/`)
- [x] **5. In-app navigation guard + `sessionStorage` draft recovery in `ResumeEditor` (`web/src/components/resume-editor.tsx`):**
  - Auto-saves unsaved drafts in `sessionStorage` keyed by `stint-draft:${masterId ?? "new"}`, restores on reload with a quiet discard option, and intercepts in-app `<Link>` clicks with an inline `"Leave without saving?"` confirmation inside `SaveBar`.
- [x] **6. Synchronized proof review & live keyword-drop callout in `TailorDesk` (`web/src/components/tailor-desk.tsx`, `proof-diff.tsx`):**
  - Added `"See in proof ↓"` jump anchors per suggestion, `Prev change / Next change` buttons above `ProofDiff`, and a live `"Left out of this version: ..."` callout whenever tailoring drops a JD keyword present in the master resume.
- [ ] **7. (Optional Future) Playwright browser interaction & accessibility smoke suite:**
  - Optional future addition to complement the 97 Vitest SSR/unit tests with full browser keyboard-navigation and `axe-core` checks.

### macOS Desktop (`desktop/`)
- [x] **8. Configurable / auto-fallback loopback ports (`desktop/src-tauri/src/lib.rs`):**
  - Supports `STINT_API_PORT` / `STINT_WEB_PORT` overrides and automatic ephemeral loopback port fallback (`TcpListener::bind("127.0.0.1:0")`) when default ports are occupied by foreign services.
- [x] **9. Native macOS App Menu & Splash `"Open log"` button (`desktop/src-tauri/src/lib.rs`, `desktop/src/index.html`, `splash.css`):**
  - Added native macOS menus (*Open in Browser*, *Reveal Logs in Finder*, *Restart Services* plus standard Edit/Window menus) and a clickable `"Open log"` action on splash errors.

### iOS Companion (`mobile/`)
- [x] **10. Bonjour (`_stint._tcp` / `NWBrowser`) IP rediscovery + `BGAppRefreshTask` sync (`backend/app/services/mobile.py`, `mobile/Stint/Services/MacClient.swift`, `StintApp.swift`, `Config/Info.plist`):**
  - Mac advertises `_stint._tcp` with `fp=<fingerprint[:16]>` via `dns-sd` when bound to LAN; iOS resolves changed DHCP IPs via `NWBrowser` while still enforcing exact 64-hex SHA-256 TLS leaf-certificate pinning, and schedules periodic `BGAppRefreshTask` refreshes (`local.stint.mobile.refresh`).
- [x] **11. (Partial — Core Done, Optional Widget Deferred) Offline JD/Brief search + multi-bullet `MobileBrief` (`backend/app/schemas/mobile.py`, `mobile_sync.py`, `mobile/Stint/Model/Application.swift`, `ApplicationsView.swift`, `DocumentViews.swift`):**
  - Syncs up to 3 evidence lines (`evidences`) per interview brief point and searches company, role, archived descriptions, and brief points/notes offline.
  - *Deferred optional:* Separate `WidgetKit` extension target in `Stint.xcodeproj` (kept single-target so single-team personal Xcode signing stays one click).

---

## Part 4 — Original Plan Checklist (Final Status)

### Phase 1 (P0): Security, Sandboxing & Guardrail Integrity
- [x] **1.1** Tailoring `_QUANTITY` regex for `%`, `×`, whitespace normalization, and space-separated units
- [x] **1.2** Folder watcher symlink escape, `O_NOFOLLOW` TOCTOU, resolved-root walk, & cross-process unlink safety (`N1`)
- [x] **1.3** Snapshot SSRF IP pinning (`_PublicOnly`/`_PublicTransport`), `trust_env=False`, multicast/NAT64 block, 30s deadline & `LookupError`
- [x] **1.4** Streaming byte cap on `POST /api/master-resumes/import`
- [x] **1.5** Narrow Next.js `/backend/` proxy to 5 explicit read-only routes, `405` + `Allow: GET, HEAD`, local `Origin` check, & anti-clickjacking headers
- [x] **1.6** FastAPI `_local_only` malformed `Origin`, strict `tauri://localhost`, `Sec-Fetch-Site: cross-site`, & PDF `frame-ancestors`
- [x] **1.7** Mobile LAN server `PhoneOnly` (`Origin`/strict `Host`/uniform `413` 64 KB cap), pairing 5-strike lockout, & `/mobile/v1/pair` rate limit
- [x] **1.8** Desktop `start_web` `dev-guard.mjs` preload & `is_local()` dynamic-port check removing `http://tauri.localhost`

### Phase 2 (P1): High-Severity Functional, Crash & Data-Loss Bugs
- [x] **2.1–2.23** All 23 high-severity bugs across Backend, Web, Desktop, and Mobile fixed and regression-tested (including `2.17` reader-thread `break;`)

### Phase 3 (P2): Medium Reliability, Concurrency, Performance & Consistency
- [x] **3.1–3.26** All 26 medium-severity fixes completed and verified (with inline PDF viewer CSP note on `3.6`)

### Phase 4 (P3): Polish, Accessibility, CI Hygiene & Tests
- [x] **4.1–4.12** All 12 polish, a11y, CI, dependency/export cleanup, and regression test suites completed (including `httpx2` removal, unused Web types cleanup, mobile `StaleDataError` tests, and `CertificatePinTests`)

### Phase 5: Strategic Product & Engineering Improvements
- [x] **5.1–5.7** All 7 strategic improvements completed end-to-end across Backend, Web, Desktop, and Mobile

### Phase 6: Product Website (`../Portfolio Website/public/Stint/`) & Docs Sync
- [x] **6.1–6.3** Portfolio product page, `README.md`, and `docs/api.md` updated and verified against `out/Stint/` (513 total Stint automated tests)
