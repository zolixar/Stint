# Stint

Local-first resume compiler, Git-style bullet differ, ATS verifier, and application tracker — built across FastAPI, Next.js 16, Tauri 2 (Rust), Typst, and native SwiftUI (iOS).

You keep one verified **Master Resume** as structured JSON with stable bullet IDs. Every tailored version is an immutable snapshot compiled to a byte-identical PDF with Typst, then verified by real text extractors (`pypdf`, `pdfplumber`, `pdftotext`). No LLM grades your resume, and no LLM can invent claims your master doesn't contain.

![Proof diff comparing a tailored resume version against the master](docs/screenshots/proof-diff.png)

## Why Stint

- **Resume as source code:** One strict schema-validated master resume (`YYYY-MM` dates, stable bullet IDs). Tailored versions record structured word-level diffs, moves, and cuts against the exact master snapshot they came from.
- **Guardrailed AI tailoring:** Local Ollama (or any OpenAI-compatible model) never writes resume text freely. It returns a structured ID plan; the server rebuilds the document from the master and rejects edits that introduce new numbers, technical terms, buzzwords, or >50% rewrites. Without a model, tailoring falls back to deterministic keyword ranking.
- **Deterministic PDFs & real ATS testing:** Typst compiles inside an isolated `--root` sandbox using embedded fonts and fixed timestamps for byte-identical output. Three open-source PDF extractors verify bullet recovery, reading order, font `ToUnicode` maps, and garbled glyphs.
- **Local-first across desktop and phone:** All data stays on your machine in `~/.stint/`. A Tauri 2 macOS shell supervises the local stack and folder watcher, and an opt-in cert-pinned HTTPS server syncs offline applications and PDFs to a zero-dependency SwiftUI iPhone app.

## Screenshots

### Multi-engine ATS inspector

Compares raw extracted text, bullet recovery, reading order, font `ToUnicode` maps, and job-description keyword coverage side by side across `pypdf`, `pdfplumber`, and `pdftotext`.

![ATS multi-engine inspector](docs/screenshots/ats-inspector.png)

### Application pipeline & ghost-listing alerts

Proportional stage strip, overdue follow-ups, and deterministic ghost-listing flags based on listing age, repost detection, and closed status.

![Application pipeline with stage strip and attention callouts](docs/screenshots/pipeline.png)

### Interview brief & traceable funnel analytics

Every requirement from the saved job description mapped to what appeared on the exact PDF you sent, what was cut from your master, or what is missing — plus honest, event-sourced conversion counts.

<table>
  <tr>
    <td><img src="docs/screenshots/interview-brief.png" alt="Interview brief mapped to verified resume bullets" /></td>
    <td><img src="docs/screenshots/analytics.png" alt="Event-sourced application funnel analytics" /></td>
  </tr>
</table>

<details>
<summary>Master resume proof view</summary>

![Master resume rendered as a page proof with margin IDs](docs/screenshots/master-resume.png)

</details>

## Architecture

```mermaid
flowchart LR
    subgraph Mac["Your Mac (Local-First)"]
        Tauri["Desktop Shell<br/>Tauri 2 / Rust<br/>process lifecycle & PATH"]
        Web["Web UI<br/>Next.js 16 + Tailwind 4<br/>127.0.0.1:3210 / :3000"]
        API["Core Engine<br/>FastAPI + SQLite/Alembic<br/>127.0.0.1:8000"]
        MobileAPI["Opt-in Phone Server<br/>Separate FastAPI + TLS<br/>:8010 (5 endpoints)"]

        subgraph Tools["Local Toolchain & Background Jobs"]
            Typst["Typst Sandbox<br/>deterministic PDF"]
            ATS["ATS Extractors<br/>pypdf · pdfplumber · pdftotext"]
            LLM["Tailoring<br/>Ollama / keyword ranker"]
            Watch["Folder Watcher<br/>watchfiles -> SHA-256 library"]
            Mail["Mail Sync (read-only)<br/>Gmail / Outlook PKCE + Keychain"]
        end

        Disk[("~/.stint/<br/>stint.db · pdfs · snapshots<br/>library · briefs · mobile")]
    end

    subgraph Phone["iPhone (Same Wi-Fi / Offline)"]
        iOS["SwiftUI App (iOS 18+)<br/>Keychain · local PDF cache<br/>offline outbox · reminders"]
    end

    Tauri -.->|"supervises"| Web
    Tauri -.->|"supervises"| API
    Tauri -.->|"starts if installed"| LLM
    Web -->|"OpenAPI typed SSR & Server Actions"| API
    API --> Typst
    API --> ATS
    API --> LLM
    API --> Watch
    API --> Mail
    API --> Disk
    MobileAPI --> Disk
    iOS <-->|"HTTPS + SHA-256 cert pinning<br/>ETag/304 + 409 conflict checks"| MobileAPI
```

## Engineering Decisions

Four deliberate design choices shape the codebase:

1. **Constrained LLM plans instead of free-form rewrites** ([`tailor.py`](backend/app/services/tailor.py), [`tailoring.py`](backend/app/services/tailoring.py))
   The model receives only an ID-tagged outline and returns a structured `TailorPlan` (which bullet IDs to keep, in what order, and optional light edits). The server reconstructs the document from the master by ID and runs every edit through deterministic guardrails: company/title/date facts are immutable; numbers, technical terms, and buzzwords absent from the master bullet are rejected; and at least 50% of the original wording must survive. Failed edits revert automatically and surface with reasons in the UI.
2. **Byte-identical PDFs verified by real extractors** ([`compiler.py`](backend/app/services/compiler.py), [`ats.py`](backend/app/services/ats.py), [`resume.typ`](backend/app/templates/resume.typ))
   Typst runs in a temporary `--root` directory with `--ignore-system-fonts` and a fixed `--creation-timestamp`, interpolating all user fields as literal strings so markup like `#panic()` prints verbatim. Reading order is verified with Longest Increasing Subsequence against source bullet positions, and [`two_column.typ`](backend/tests/fixtures/two_column.typ) serves as an automated regression test proving the detector fails broken multi-column layouts.
3. **Isolated, cert-pinned LAN sync for iOS** ([`mobile_app.py`](backend/app/mobile_app.py), [`mobile.py`](backend/app/services/mobile.py), [`MacClient.swift`](mobile/Stint/Services/MacClient.swift), [`AppModel.swift`](mobile/Stint/Services/AppModel.swift))
   The main API binds only to `127.0.0.1` and has no auth. Rather than exposing it on the LAN, phone sync runs as a separate 5-endpoint FastAPI application on port `8010` (off by default) that never serves the master resume, emails, or settings. It generates an ECDSA P-256 self-signed certificate whose SHA-256 fingerprint is embedded in a one-time 10-minute QR pairing link; the iPhone pins that exact leaf cert, blocks HTTP redirects, stores its bearer token in iOS Keychain (hashed on the Mac), verifies every downloaded PDF against its SHA-256 digest, and replays offline mutations with optimistic `409` conflict detection (Mac wins) and clock-skew clamping.
4. **Event-sourced funnel analytics** ([`analytics.py`](backend/app/services/analytics.py))
   Current application status loses history once a candidate is rejected after an assessment or interview. Every transition is stored in `status_event`, letting the funnel replay the furthest stage each application reached while treating manual backward moves as corrections. Percentages are intentionally withheld below 5 applications, and every aggregate links back to the underlying applications.

## Requirements

| Tool | Needed for | macOS install |
|---|---|---|
| Python 3.12+ | backend | `brew install python@3.12` |
| Node 20+ and pnpm | web app | `brew install node pnpm` |
| Typst | PDF compilation | `brew install typst` |
| poppler (`pdftotext`) | third ATS engine (optional) | `brew install poppler` |
| Ollama | offline LLM tailoring (optional) | `brew install ollama`, then `ollama pull llama3.1:8b` |
| Rust (rustup) | desktop app only | `brew install rustup && rustup default stable` |
| Xcode (iOS 18+ SDK) | iPhone app only | Mac App Store |

Without Ollama, tailoring falls back to deterministic keyword ranking and indicates that in the UI. If an external binary is missing, the API returns `424 tool_missing` with the install command instead of crashing (`GET /api/system/tools` reports what is installed).

## Quick Start

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/python -m app.cli seed --demo     # sample master resume, 7 applications, 2 compiled versions
.venv/bin/uvicorn app.main:app --reload     # http://127.0.0.1:8000/docs
```

In a second terminal:

```bash
cd web
pnpm install
pnpm dev                                    # http://localhost:3000
```

Leave out `--demo` to load only the sample master resume, or pass a path to load your own resume JSON.

Data lives in `~/.stint/` (`stint.db`, `pdfs/`, `snapshots/`, `library/`, `briefs/`, `mobile/`, `logs/`). Set `STINT_DATA_DIR` to store it elsewhere (see [`backend/.env.example`](backend/.env.example)). Alembic migrations run automatically on startup.

## Running Checks & Tests

CI runs all four suites automatically on push and pull request (see [`.github/workflows/ci.yml`](.github/workflows/ci.yml)):

```bash
# Backend: 157 tests (including Typst + multi-engine ATS), ruff, mypy --strict
cd backend
.venv/bin/pytest
.venv/bin/ruff check app tests && .venv/bin/mypy app

# Web: typecheck, eslint, 37 unit/component tests, production build
cd ../web
pnpm typecheck && pnpm lint && pnpm test && pnpm build

# Desktop: Tauri 2 / Rust clippy and 3 unit tests
cd ../desktop/src-tauri
cargo clippy --all-targets -- -D warnings && cargo test

# Mobile: 33 Swift Testing unit tests (offline sync, conflicts, cert/hash verification)
cd ../../mobile
xcodebuild -project Stint.xcodeproj -scheme Stint -destination 'platform=iOS Simulator,name=iPhone 17' -parallel-testing-enabled NO test
```

The web app's API types are generated from FastAPI's OpenAPI schema: after changing a backend endpoint, run `pnpm gen:api` in `web/`.

## Desktop App (macOS)

The desktop shell (`desktop/`) displays the same web interface in a native Tauri 2 window and handles what a browser tab can't: starting the backend with the **folder watcher** enabled, launching **Ollama** if installed and not running, discovering Homebrew/nvm binaries from the user's login shell when opened from Finder, and terminating every child process group cleanly on quit, logout, or `SIGTERM`/`SIGINT`/`SIGHUP`. Services already listening on their ports are reused rather than restarted.

```bash
cd web && pnpm build                        # desktop serves this build; without one it falls back to next dev
cd ../desktop && pnpm install
pnpm dev                                    # or: pnpm build -> src-tauri/target/release/bundle/macos/Stint.app
```

Homebrew's `rustup` is keg-only: put `$(brew --prefix rustup)/bin` on your `PATH` before building.

| Port | Service |
|---|---|
| `8000` | backend (`STINT_WATCH_ENABLED=true` unless overridden) |
| `3210` | web interface (`next start`; `STINT_WEB_DEV=1` forces `next dev`) |
| `8010` | iPhone sync server over HTTPS (only while phone access is turned on) |
| `11434` | Ollama (optional) |

The desktop binary runs against this checkout (`STINT_ROOT` overrides the baked-in path) and writes service logs to `~/.stint/logs/`. PDF downloads save directly into `~/Downloads` (with filename deduplication) and open on completion; external links, OAuth sign-in pages, and new-tab targets open in your default browser; the web UI has no access to Tauri's native APIs.

**Watched folders.** Defaults to `~/Resumes` and `~/Job Applications`. Missing folders are flagged on the Files page rather than created silently. Override with `STINT_WATCH_DIRS='["~/Resumes", "~/Job Hunt"]'` in `backend/.env`. App bundles and hidden folders are always skipped.

## iPhone Companion App

A zero-dependency SwiftUI app (iOS 18+) that keeps every application offline on your phone: exact compiled and watched PDFs, job descriptions, status history, and local follow-up reminders.

1. Open `mobile/Stint.xcodeproj`, select your team under *Signing & Capabilities*, adjust the bundle identifier if needed, and run on your iPhone.
2. In Stint on your Mac, open **Phone**, enable phone access, and click **Pair an iPhone**. Allow Python incoming local network connections if macOS prompts.
3. Scan the QR code with the Camera app on the same Wi-Fi network and allow local network access.

- **Offline-first:** Every view reads from the phone's local cache. Status changes and follow-up edits queue in an idempotent outbox with timestamps and sync on launch, edit, or pull-to-refresh. If an application changed on the Mac first, the Mac wins (`409`) and the app notifies you.
- **Local reminders:** Scheduled directly on-device from follow-up dates with no push server required.
- **Privacy & security:** Separate 5-endpoint HTTPS server (`:8010`), leaf-certificate SHA-256 pinning from the QR code, single-use 10-minute pairing codes, per-device tokens stored in iOS Keychain (hashed on the Mac), instant revocation with automatic wipe on next contact, and local PDFs excluded from iCloud backups.

`STINT_MOBILE_PORT` changes the port; `STINT_MOBILE_HOST` restricts the bind address.

## Optional Integrations

All integrations are disabled until configured, and none sends your resume off the machine:

- **GitHub** (`STINT_GITHUB_TOKEN`): Ranks your public non-fork repos against each job description using the GitHub profile URL in your master resume (works unauthenticated; a zero-scope token only raises rate limits). Cached 6 hours in `~/.stint/cache/github/`.
- **Gmail** (`STINT_GMAIL_CLIENT_ID`, `STINT_GMAIL_CLIENT_SECRET`): Read-only OAuth desktop client with `gmail.readonly`.
- **Outlook** (`STINT_OUTLOOK_CLIENT_ID`): Read-only Microsoft Entra mobile/desktop public client (`http://localhost`, `Mail.Read`).

Mail sign-in uses PKCE with a loopback redirect and stores tokens in the OS keychain (`stint-mail`), never in SQLite. Only recruiting emails are persisted (sender, subject, timestamp, classification, and matched reason). Background sync runs every `STINT_EMAIL_SYNC_INTERVAL_MIN` minutes (default `30`, `0` disables).

**LLM provider** (`STINT_LLM_PROVIDER`): `ollama` (default, local), `keywords` (no model), or `openai` for any OpenAI-compatible endpoint (`STINT_OPENAI_BASE_URL`, `STINT_OPENAI_MODEL`, `STINT_OPENAI_API_KEY`). Only `openai` with a remote URL sends resume text off your machine.

## How the Pieces Work

- **Resume schema** (`backend/app/schemas/resume.py`): Strict Pydantic schema rejecting unknown fields, enforcing `YYYY-MM` dates, and assigning stable bullet IDs.
- **Tailoring guardrails & diff** (`backend/app/services/tailoring.py`): Enforces master-fact immutability and minimal-edit constraints on every version; computes unchanged, edited, moved, and removed diffs.
- **Compiler** (`backend/app/services/compiler.py`, `backend/app/templates/resume.typ`): Single-column ATS-safe Typst template with ligatures and hyphenation disabled and unbroken contact fields.
- **ATS stress-test** (`backend/app/services/ats.py`, `backend/app/services/lexicon.py`): Runs `pypdf`, `pdfplumber`, and `pdftotext`, checking bullet recovery (`exact`, `spacing_only`, `missing`), reading order, garbled glyphs, font `ToUnicode` maps, cross-engine disagreement, and job keyword coverage.
- **Listing snapshots & ghost-job flags** (`backend/app/services/snapshot.py`): Archives raw HTML and extracted Markdown plus schema.org `JobPosting` dates; detects closed postings (404/410, closing phrases, expired `validThrough`) and flags stale or reposted listings via 5-word shingle Jaccard similarity.
- **Mail classification** (`backend/app/services/email/`): Ordered deterministic phrase rules (`offer`, `rejection`, `interview`, `assessment`, `confirmation`) matched by sender domain (with ATS-domain company fallback) and role.
- **Interview brief** (`backend/app/services/brief.py`, `backend/app/templates/brief.typ`): Maps job requirements into *shown on sent resume*, *cut from sent resume but backed by master*, and *missing*, exportable as a one-page Typst PDF.
- **Folder watcher** (`backend/app/services/watcher.py`): Stores every distinct PDF revision in `~/.stint/library/` by SHA-256 and auto-links files matching compiled versions or company folder names.

## Web Pages

- **Pipeline** (`/`): Stage strip, overdue follow-ups and ghost-listing callouts, company/role filter with *Hide closed* toggle, and applications grouped by stage.
- **Application** (`/applications/{id}`): Editable details, archived job description, quick follow-up presets (`+3d`, `+1w`), linked resume versions, listing snapshots, matched emails, and ranked GitHub repos.
- **Master resume** (`/resumes/{id}`): Page proof with stable bullet IDs in the margin, in-app validated JSON editor (live syntax check, format, `.json` import/export), and version list.
- **Tailor** (`/applications/{id}/tailor`): Interactive proof desk with master selector, live-updating diff preview as you toggle proposed edits, rejected edits with guardrail reasons, and save-as-version action.
- **Version** (`/versions/{id}`): *Changes* (proofreader diff), *PDF* (compiled document), and *ATS test* (multi-engine matrix, keyword coverage, raw extracted text, and font table).
- **Brief** (`/applications/{id}/brief`): Requirement-by-requirement interview brief with one-page PDF export.
- **Analytics** (`/analytics`): Reply rate, nested conversion funnel, breakdown by resume kind, weekly activity, and underlying application rows.
- **Inbox** (`/inbox`): Connect Gmail or Outlook, trigger sync, and assign unmatched recruiting emails.
- **Files** (`/files`): Watched folder status and deduplicated PDF revision history.
- **Phone** (`/phone`): Toggle LAN phone server, generate one-time QR pairing codes, and revoke paired devices.

<details>
<summary>API Reference (Main API & Phone API)</summary>

### Main API (`http://127.0.0.1:8000`)

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/system/health` | Liveness check |
| `GET` | `/api/system/tools` | Installed binaries with install hints |
| `GET/POST` | `/api/master-resumes` | List / create (validated against resume schema) |
| `GET/PUT/DELETE` | `/api/master-resumes/{id}` | Read / edit / delete (`409` if versions exist) |
| `GET/POST` | `/api/applications` | List (filter `?status=`) / create |
| `GET/PATCH/DELETE` | `/api/applications/{id}` | Read / update (moving past Saved stamps `applied_at`) / delete (`409` if a version is linked) |
| `POST` | `/api/resumes/versions` | Snapshot a master, optionally with tailored content (checked by guardrails) |
| `POST` | `/api/resumes/preview-tailoring` | Dry run: guardrail violations and diff, nothing stored |
| `GET` | `/api/resumes/versions[/{id}]` | List (filter by master or application) / read versions |
| `GET` | `/api/resumes/versions/{id}/diff` | Structured diff against the master snapshot |
| `POST` | `/api/resumes/{id}/compile` | Typst -> PDF, returns SHA-256 and page count |
| `GET` | `/api/resumes/{id}/pdf` | Compiled PDF |
| `POST` | `/api/resumes/{id}/ats-test` | Run all extractors, store and return report |
| `GET` | `/api/resumes/{id}/ats-report` | Last stored ATS report |
| `POST` | `/api/resumes/tailor` | Propose a tailored version (LLM or keyword ranking); stores nothing |
| `POST` | `/api/applications/{id}/snapshot` | Archive listing HTML + Markdown and refresh open/closed state |
| `GET` | `/api/applications/{id}/snapshots` | Saved snapshots (`.../{sid}/text` and `.../{sid}/html`) |
| `GET` | `/api/applications/{id}/github-matches` | Public repos ranked against the job description |
| `GET` | `/api/applications/{id}/brief` | Interview brief data |
| `GET` | `/api/applications/{id}/brief.pdf` | One-page interview brief PDF |
| `GET` | `/api/applications/{id}/emails` | Recruiting emails matched to the application |
| `GET` | `/api/analytics` | Response rates, nested funnel, results by resume and by week (`?days=`) |
| `GET` | `/api/email/accounts` | Connected mail accounts |
| `POST` | `/api/email/{provider}/connect` | Start read-only PKCE sign-in; returns authorize URL |
| `POST` | `/api/email/{provider}/disconnect` | Forget account and remove keychain tokens |
| `POST` | `/api/email/sync` | Fetch, classify, and match new recruiting mail |
| `GET/PATCH` | `/api/email/events[/{id}]` | Classified emails (`?unmatched=true`); assign to an application |
| `GET` | `/api/library/status` | Watcher state and watched folders |
| `GET` | `/api/library/files` | Deduplicated PDF revisions seen in watched folders |
| `POST` | `/api/library/scan` | Trigger folder scan now |
| `PATCH` | `/api/library/files/{id}` | Link a library PDF to an application |
| `GET` | `/api/library/files/{id}/pdf` | Stored PDF copy |
| `GET/PUT` | `/api/mobile` | Phone server status and paired devices / toggle on or off |
| `POST` | `/api/mobile/pairing` | Issue one-time pairing link and QR code |
| `DELETE` | `/api/mobile/devices/{id}` | Revoke a paired phone |

### Phone API (`https://<mac>:8010`, bearer token on all routes except pairing)

| Method | Path | What it does |
|---|---|---|
| `POST` | `/mobile/v1/pair` | Exchange one-time code for a per-device bearer token |
| `GET` | `/mobile/v1/sync` | Applications, documents, and history; `304` if unchanged (`If-None-Match`) |
| `GET` | `/mobile/v1/pdfs/{sha256}` | Fetch a linked PDF by content hash, or `404` if bytes changed/removed |
| `PATCH` | `/mobile/v1/applications/{id}` | Update status or follow-up date; `409` on status conflict |
| `DELETE` | `/mobile/v1/device` | Unpair this phone |

</details>

## Repository Layout

```text
.github/workflows/  CI for backend, web, desktop, and iOS
docs/screenshots/   Live demo screenshots rendered from seeded data
backend/
  app/
    api/            FastAPI routers
    models/         SQLModel tables (MasterResume, ResumeVersion, JobApplication,
                    EmailEvent, JobSnapshot, LibraryFile, StatusEvent, MobileDevice)
    schemas/        Resume schema, ATS report, diff, tailoring plan, API DTOs
    services/       Toolchain, Typst compiler, ATS stress-test, guardrails + diff, lexicon,
                    LLM providers, tailoring, snapshots + ghost flags, GitHub, email/,
                    brief, watcher, analytics, phone server + sync
    templates/      resume.typ, brief.typ
    migrations/     Alembic migrations (SQLite batch mode)
    mobile_app.py   Isolated HTTPS API for paired iPhones
    cli.py          python -m app.cli seed [--demo] | openapi
    demo.py         Demo dataset built through the tailoring guardrails
  prompts/          Tailoring system and user prompts
  seed/             seed_resume.json
  tests/            157 pytest tests + two-column ATS regression fixture
web/src/
  app/              Next.js 16 App Router pages, Server Actions, error boundaries
  components/       Proof diff, ATS inspector, resume sheet, forms, navigation rail
  lib/              OpenAPI-generated typed client, word diff, analytics, QR, formatting
desktop/
  src/              Startup splash UI
  src-tauri/        Tauri 2 shell (src/lib.rs): supervises services and isolates external links
mobile/
  Stint/            SwiftUI iOS 18+ app: Model/, Services/ (API, Keychain, offline store, sync, reminders), Views/
  StintTests/       Swift Testing suite (33 tests)
```

## License

[MIT](LICENSE)
