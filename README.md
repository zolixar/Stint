# Stint

[![CI](https://github.com/zolixar/Stint/actions/workflows/ci.yml/badge.svg)](https://github.com/zolixar/Stint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-1d2327.svg)](LICENSE)
[![Product website](https://img.shields.io/badge/Interactive_demo-ameurelheni.com%2FStint-2457c5)](https://www.ameurelheni.com/Stint/)

**Track which resume you sent to each job.** Stint keeps one master resume on your computer. For each application, you can review the changes line by line, compile a PDF, and check what a text parser can read from it. When an interview comes around, reopen the version you sent alongside the job description.

[Try the interactive demo](https://www.ameurelheni.com/Stint/#interactive-proof) · [Run locally](#quick-start) · [Data and privacy](#data-and-privacy) · [GitHub](https://github.com/zolixar/Stint)

![Stint comparing the master resume with the Quayside Payments version, with edits, moves and cuts marked in the margin](docs/screenshots/proof-diff.png)

## Quick start

The browser app runs with Python 3.12+, Node.js 24 (or 22.13+ on the 22.x line), pnpm 11, and Typst. Install Poppler for the third PDF extractor. The demo works without an account, API key, or language model.

On macOS with Homebrew, `brew install python@3.12 node pnpm typst poppler` installs the tools. The commands below use a macOS or Linux shell.

**1. Start the backend** in a new terminal. The demo uses a separate data directory so you can switch to your own resume later.

```bash
git clone https://github.com/zolixar/Stint.git
cd Stint/backend
python3.12 -m venv .venv
.venv/bin/python -m pip install -e '.[dev]'
export STINT_DATA_DIR="$HOME/.stint-demo"
export STINT_DATABASE_URL="sqlite:///$STINT_DATA_DIR/stint.db"
export STINT_EMAIL_SYNC_INTERVAL_MIN=0
.venv/bin/python -m app.cli seed --demo
.venv/bin/uvicorn app.main:app --reload --no-access-log
```

**2. Start the web app** in a second terminal from the directory where you ran `git clone`.

```bash
cd Stint/web
pnpm install --frozen-lockfile
pnpm dev
```

**3. Open [Stint](http://127.0.0.1:3000).** The demo includes a fictional resume, seven applications, and two compiled versions. Open **Quayside Payments → Version 1**. In **Changes**, see how the Kafka bullet moved up and the mentoring bullet was cut. Switch to **PDF** and **ATS test** to compare the page with the extracted text.

If a PDF is missing, check [installed tools](http://127.0.0.1:8000/api/system/tools), install Typst, and compile the version again. Next.js downloads fonts on the first run and during production builds.

## Use your own resume

Stop the demo backend with Ctrl+C. In a fresh terminal, run the following from the repository root to use the default data directory, `~/.stint/`. You can leave the web app running.

```bash
cd backend
.venv/bin/uvicorn app.main:app --reload --no-access-log
```

Open **Resumes → Add a master resume** and paste or import JSON. Start from a copy of the [sample resume](backend/seed/seed_resume.json) outside the checkout. It can hold experience, projects, education, volunteering, and skills. Give each entry and bullet a unique, stable `id` so Stint can follow it across edits. Dates accept `YYYY` or `YYYY-MM`. See the [resume schema](backend/app/schemas/resume.py) for all fields.

1. **Save a job.** Add the company, role, and job description in **Pipeline**. You can also save a snapshot of the listing and set a follow-up date.
2. **Tailor a version.** Rank bullets by keyword or ask a model to suggest changes. Review the diff, accept or reject edits, then save a version. Saving also builds the PDF and checks it. Editing the master later leaves saved versions intact.
3. **Read the check.** Stint compares bullet text, reading order, contact details, and job keywords across PDF extractors. These checks measure readability. Each employer’s screening process can differ.
4. **Prepare for the interview.** The brief compares the job requirements with your latest compiled version for that application. It separates evidence on the PDF, material you cut, and gaps in the master.

<details>
<summary>See the master resume, PDF checks, pipeline, interview brief, and analytics</summary>

### Master resume

![Master resume with stable bullet IDs in the margin](docs/screenshots/master-resume.png)

### PDF extraction

![Three PDF extractors recovering all eight bullets in order and identifying missing job keywords](docs/screenshots/ats-inspector.png)

### Pipeline

![Application stages, overdue follow-ups, and a warning about a reposted listing](docs/screenshots/pipeline.png)

### Interview brief

![Interview brief with gaps and evidence from the compiled resume](docs/screenshots/interview-brief.png)

### Analytics

![Reply rates, stages reached, and outcomes by resume version](docs/screenshots/analytics.png)

</details>

## Data and privacy

The FastAPI backend stores SQLite data, PDFs, archived listings, interview briefs, and other local files under `~/.stint/` by default. Migrations run at startup. Set `STINT_DATA_DIR` to change the location. An explicit `STINT_DATABASE_URL` takes precedence for the database, including when you seed a demo.

**Keep the web app and main API on loopback.** They have no sign-in. The web app can read and change your data through the API. Use the separate phone server for iPhone access.

To change backend settings, copy [`backend/.env.example`](backend/.env.example) to `backend/.env` and restart the backend. Keep personal files outside the checkout. Git ignores local configuration, common resume exports, and the `private/` directory, but edits to tracked examples still appear in diffs.

| Feature | What it reads or sends |
| --- | --- |
| Tailoring | Auto mode tries Ollama on `127.0.0.1:11434` and falls back to keyword ranking when unavailable. Set `STINT_LLM_PROVIDER=keywords` to skip model calls. A remote model endpoint receives the job description and a [resume outline](backend/app/services/tailor.py) that includes employers, dates, and bullet text. |
| Public projects | With a GitHub profile on the master, application and brief views can query GitHub for that username’s public repositories. Stint ranks them locally and caches results for six hours. `STINT_GITHUB_TOKEN` is optional. |
| Listing snapshots | Requesting a snapshot contacts the listing URL and saves the returned HTML and extracted text locally. |
| Mail | Connecting Gmail or Outlook grants read access. Stint classifies messages locally and saves recruiting metadata, including senders and subjects. OAuth tokens live in the OS keychain. |
| Phone | Enabling phone access starts a separate HTTPS server on port `8010`. Paired phones keep local copies of applications and linked PDFs for offline use. |

<details>
<summary>Configure a model or connect a mailbox</summary>

- **Ollama** runs locally by default. Start `ollama serve`, then run `ollama pull llama3.1:8b` in another terminal. Override the model with `STINT_OLLAMA_MODEL`.
- **OpenAI-compatible providers** use `STINT_LLM_PROVIDER=openai`, `STINT_OPENAI_BASE_URL`, `STINT_OPENAI_MODEL`, and `STINT_OPENAI_API_KEY`. Review the endpoint before using a personal resume.
- **Gmail** uses a Google desktop OAuth client with the Gmail API enabled. Set `STINT_GMAIL_CLIENT_ID` and `STINT_GMAIL_CLIENT_SECRET`.
- **Outlook** uses a Microsoft Entra mobile and desktop app with a `http://localhost` redirect and public client flows. Set `STINT_OUTLOOK_CLIENT_ID`. Stint requests `Mail.Read`, `User.Read`, and `offline_access`.

Connect or disconnect accounts in **Inbox**. Background sync runs every 30 minutes by default. Set `STINT_EMAIL_SYNC_INTERVAL_MIN=0` for manual sync only. Changing data directories does not disconnect accounts in the OS keychain.

</details>

## Desktop and iPhone

### macOS

The Tauri 2 shell runs the web interface in a native window. It starts the backend on port `8000`, Next.js on `3210`, and Ollama if installed. It reuses running services and shuts down the ones it started when you quit. Stop the demo backend first if you want the desktop app to use your personal data directory.

The desktop build needs Xcode Command Line Tools, a stable Rust toolchain, and the backend and web dependencies from the quick start. Run these commands from the repository root.

```bash
(cd web && pnpm build)
cd desktop
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm build` in `desktop/` to create `src-tauri/target/release/bundle/macos/Stint.app`. The app still needs this checkout and its dependencies. Set `STINT_ROOT` if you move the checkout.

When the desktop app starts the backend, it watches `~/Resumes` and `~/Job Applications` for PDFs. **Files** keeps a copy of each distinct revision. Set `STINT_WATCH_DIRS` in `backend/.env` to a JSON list of folders, or launch with `STINT_WATCH_ENABLED=false pnpm dev` to disable watching.

### iPhone

1. Open [`mobile/Stint.xcodeproj`](mobile/Stint.xcodeproj) in Xcode. Select your signing team, adjust the bundle identifier if needed, and run the app on an iPhone with iOS 18 or later.
2. On your Mac, open **Phone**, turn on phone access, and choose **Pair an iPhone**.
3. On the same Wi-Fi network, scan the QR code with the iPhone camera. Allow local network access when prompted. The code works once and expires after ten minutes.

Status changes and follow-ups queue offline. If the Mac already changed a status, the phone keeps the Mac’s value and reports the conflict. Revoking a phone blocks future sync. The phone clears its cached data when it next contacts the server.

## How it works

```mermaid
flowchart LR
    Desktop["Tauri 2 on macOS"] -. starts .-> Web["Next.js 16"]
    Desktop -. starts .-> API["FastAPI"]
    Web -->|Local HTTP| API
    API --> Store[("SQLite and files")]
    API --> PDF["Typst"] --> Checks["PDF extractors"]
    API --> Tailor["Keyword ranking or model"]
    Phone["SwiftUI on iPhone"] <-->|Pinned HTTPS| Sync["Optional phone API"]
    Sync --> Store
```

- [Tailoring](backend/app/services/tailor.py) turns a proposal into a selection of existing IDs and optional text edits. [Validation](backend/app/services/tailoring.py) checks fixed facts, quantities, known technical terms, and word similarity. Stint shows why a proposed edit was rejected. Review the meaning of each change before sending it.
- [PDF compilation](backend/app/services/compiler.py) runs Typst in a temporary directory with embedded fonts and a fixed creation time for each version. The [extractor checks](backend/app/services/ats.py) compare `pypdf`, `pdfplumber`, and optionally `pdftotext`. A [two-column fixture](backend/tests/fixtures/two_column.typ) tests whether the inspector catches text read out of order.
- [Analytics](backend/app/services/analytics.py) replays status changes. An application rejected after an interview still counts toward the interview total. Each result links back to the applications behind it.
- [Phone sync](backend/app/mobile_app.py) exposes five routes for pairing, application data, linked PDFs, updates, and unpairing. The [iPhone client](mobile/Stint/Services/MacClient.swift) pins the certificate from the QR code and verifies PDF hashes. The phone stores its token in Keychain. The Mac stores a hash of that token.

## Development

The [CI workflow](.github/workflows/ci.yml) checks the backend, web app, desktop shell, and iPhone app. Run the relevant commands from the repository root. For iOS, substitute an installed simulator name if needed.

```bash
# Backend
(cd backend && .venv/bin/ruff check app tests && .venv/bin/mypy app && .venv/bin/pytest)

# Web
(cd web && pnpm typecheck && pnpm lint && pnpm test && pnpm build)

# macOS
(cd desktop/src-tauri && cargo clippy --all-targets -- -D warnings && cargo test)

# iOS
xcodebuild -project mobile/Stint.xcodeproj -scheme Stint \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -parallel-testing-enabled NO test
```

See the [API reference](docs/api.md) or open the [interactive API docs](http://127.0.0.1:8000/docs) with the backend running. After a schema change, run `pnpm gen:api` in `web/` and include both generated files in the change.

For bug reports and pull requests, reproduce the issue with the fictional demo. Check screenshots, diffs, and logs for contact details, emails, private job listings, tokens, and pairing codes before sharing.

## License

[MIT](LICENSE) © [Ameur El Heni](https://www.ameurelheni.com)
