# Stint

[![CI](https://github.com/zolixar/Stint/actions/workflows/ci.yml/badge.svg)](https://github.com/zolixar/Stint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-1d2327.svg)](LICENSE)
[![Product website](https://img.shields.io/badge/Interactive_demo-ameurelheni.com%2FStint-2457c5)](https://www.ameurelheni.com/Stint/)

**Make a resume for each job you apply to.** Keep one full resume on your computer. For each job, Stint moves what fits to the top, marks every change for you to check, and makes a PDF that software can read. When the interview comes around, the version you sent is still there, next to the job description.

[Try the interactive demo](https://www.ameurelheni.com/Stint/#interactive-proof) · [Run locally](#quick-start) · [Data and privacy](#data-and-privacy) · [GitHub](https://github.com/zolixar/Stint)

![Stint comparing the full resume with the version for Quayside Payments, with edits, moves and what was left out marked in the margin](docs/screenshots/proof-diff.png)

## Quick start

The browser app runs with Python 3.12+, Node.js 24 (or 22.13+ on the 22.x line), pnpm 11, and Typst. Install Poppler for the third PDF text program. You don't need an account, an API key, or a language model.

On macOS with Homebrew, `brew install python@3.12 node pnpm typst poppler` installs the tools. The commands below use a macOS or Linux shell. On a Mac, you can also [build the desktop app](#macos).

**1. Start the backend** in a new terminal.

```bash
git clone https://github.com/zolixar/Stint.git
cd Stint/backend
python3.12 -m venv .venv
.venv/bin/python -m pip install -e '.[dev]'
.venv/bin/uvicorn app.main:app --no-access-log
```

**2. Start the web app** in a second terminal from the directory where you ran `git clone`.

```bash
cd Stint/web
pnpm install --frozen-lockfile
pnpm dev
```

**3. Open [Stint](http://127.0.0.1:3000).** The first page walks you through three steps. To look around first, choose **Try sample data**. It adds a fictional resume, seven applications, and two finished versions. You can remove them at any time, and anything you added yourself stays.

![The first page of Stint: add your resume, add a job, check the changes and get your PDF, beside an example of a marked-up resume](docs/screenshots/first-run.png)

Next.js downloads fonts on the first run and during production builds.

## How to use it

1. **Add your full resume.** Drop in the PDF you have, or type it in. Stint reads the PDF on your computer, with rules instead of a model, and opens the result in an editor where you check it. Anything it couldn't place is listed, and missing fields are marked. Include everything you've done, because each version picks from it.
2. **Add a job.** Paste the link to a listing and Stint fills in the company, the role, and the description. It also keeps a copy of the page for when it's taken down. If a site doesn't let Stint in, paste the text.
3. **Tailor your resume to it.** The bullets and skills that match the job move to the top. If you set up a model in **Settings**, it can suggest small wording changes, and you approve each one. Stint blocks suggestions that add a number, a skill, or a claim your resume doesn't have.
4. **Download the PDF and apply.** Saving a version builds the PDF and checks it with up to three text programs. Editing your full resume later never changes the versions you already made.
5. **Follow up.** Mark the job as applied and set a reminder. The list of applications shows the next step for each one.
6. **Prepare for the interview.** The brief lists the terms found in the job description: the lines of your resume that show them, what you left out, and the gaps.

The ATS check shows what general-purpose programs read from your PDF. It isn't a score, and each employer's screening can differ.

<details>
<summary>See the resume editor, ATS check, applications, interview brief, and analytics</summary>

### Resume editor

![Editing the full resume in a form, with the finished page beside it](docs/screenshots/master-resume.png)

### ATS check

![Three programs reading all eight bullets in order, and the job keywords that are missing](docs/screenshots/ats-inspector.png)

### Applications

![Applications by stage with the next step for each, overdue follow-ups, and a warning about a reposted listing](docs/screenshots/pipeline.png)

### Interview brief

![Interview brief with the lines of the resume that show each requirement, what was left out, and the gaps](docs/screenshots/interview-brief.png)

### Analytics

![Reply rates, stages reached, and results by resume](docs/screenshots/analytics.png)

</details>

## Data and privacy

The FastAPI backend stores SQLite data, PDFs, archived listings, interview briefs, and other local files under `~/.stint/` by default. Migrations run at startup. Set `STINT_DATA_DIR` to change the location. You can move the folder: the database refers to its files by their place inside it. An explicit `STINT_DATABASE_URL` takes precedence for the database. For portable archives or integrity checks, run `.venv/bin/python -m app.cli backup <file.tar.gz>`, `restore <file.tar.gz>`, or `gc [--apply]` from `backend/` (backups use SQLite's online backup API and omit private keys and logs).

**Keep the web app and main API on loopback.** They have no sign-in. The web app can read and change your data through the API. Both refuse requests that aren't addressed to `localhost`, `127.0.0.1`, or `[::1]`, so a website can't read your data by pointing its own domain at your computer. They also refuse requests that other websites make through your browser, and can't be shown in another site's frame. Use the separate phone server for iPhone access.

To change backend settings, copy [`backend/.env.example`](backend/.env.example) to `backend/.env` and restart the backend. Keep personal files outside the checkout. Git ignores local configuration, common resume exports, and the `private/` directory, but edits to tracked examples still appear in diffs.

| Feature | What it reads or sends |
| --- | --- |
| Resume import | Reads the PDF on your computer. Nothing is sent, and nothing is saved until you press save. |
| Job links | Opens the page you paste, like a browser would, and saves its HTML and text locally. |
| Wording suggestions | Off until you choose a model in **Settings**, and then only when you ask for them. A model on your computer keeps everything local. OpenAI, or another remote endpoint, receives the job description and a [resume outline](backend/app/services/tailor.py): summary, employers, dates, bullets, projects, and skills, but not your name or contact details. |
| Public projects | With a GitHub profile on your resume, application and brief views can query GitHub for that username’s public repositories. Stint ranks them locally and caches results for six hours. `STINT_GITHUB_TOKEN` is optional. |
| Mail | Connecting Gmail or Outlook grants read access. Stint classifies messages locally and saves recruiting metadata, including senders and subjects. Of other messages it keeps only the ID, so it doesn't download them again. OAuth tokens live in the OS keychain. |
| Phone | Enabling phone access starts a separate HTTPS server on port `8010`. Paired phones keep local copies of applications and linked PDFs for offline use. |

<details>
<summary>Configure a model or connect a mailbox</summary>

- **OpenAI**: open **Settings**, choose OpenAI, and paste your API key. Stint keeps the key in the system keychain and checks it by listing the available models, which is free.
- **Ollama**: install it, run `ollama pull llama3.1:8b`, and choose **A model on this Mac** in **Settings**.
- **Other endpoints and models** are set in `backend/.env`: `STINT_OPENAI_BASE_URL` for any OpenAI-compatible API, `STINT_OPENAI_MODEL`, and `STINT_OLLAMA_MODEL`. `STINT_LLM_PROVIDER` and `STINT_OPENAI_API_KEY` work there too. A choice made in **Settings** wins.
- **Gmail** uses a Google desktop OAuth client with the Gmail API enabled. Set `STINT_GMAIL_CLIENT_ID` and `STINT_GMAIL_CLIENT_SECRET`.
- **Outlook** uses a Microsoft Entra mobile and desktop app with a `http://localhost` redirect and public client flows. Set `STINT_OUTLOOK_CLIENT_ID`. Stint requests `Mail.Read`, `User.Read`, and `offline_access`.

Connect or disconnect accounts under **Email**. Background sync runs every 30 minutes by default and picks up where the last one ended. Set `STINT_EMAIL_SYNC_INTERVAL_MIN=0` for manual sync only. Changing data directories does not disconnect accounts in the OS keychain.

</details>

## Desktop and iPhone

### macOS

The Tauri 2 shell runs the web interface in a native window. It starts the backend on port `8000`, Next.js on `3210` (both configurable via `STINT_API_PORT` / `STINT_WEB_PORT`, with automatic free-port fallback when another local server uses the default), and Ollama if you chose a model on this Mac. It reuses running services, restarts one that crashes, shuts down the ones it started when you quit, and adds native menu shortcuts to open in a browser, reveal logs in Finder, or restart services. Logs are in `~/.stint/logs/`.

The desktop build needs Xcode Command Line Tools, a stable Rust toolchain, and the backend and web dependencies from the quick start. Run these commands from the repository root.

```bash
(cd web && pnpm build)
cd desktop
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm build` in `desktop/` to create `src-tauri/target/release/bundle/macos/Stint.app`. The app still needs this checkout and its dependencies. Set `STINT_ROOT` if you move the checkout.

When the desktop app starts the backend, it watches `~/Resumes` and `~/Job Applications` for PDFs. **Files** keeps a copy of each distinct revision. Links to files elsewhere are ignored. Set `STINT_WATCH_DIRS` in `backend/.env` to a JSON list of folders, or `STINT_WATCH_ENABLED=false` there to disable watching.

### iPhone

1. Open [`mobile/Stint.xcodeproj`](mobile/Stint.xcodeproj) in Xcode. Select your signing team, adjust the bundle identifier if needed, and run the app on an iPhone with iOS 18 or later.
2. On your Mac, open **Phone**, turn on phone access, and choose **Pair an iPhone**.
3. On the same Wi-Fi network, open Stint on the iPhone and tap **Scan the code**. The Camera app works too. Allow local network access when prompted. The code works once and expires after ten minutes.

For an application at the interview stage, the iPhone also keeps the interview brief (with multiple matching resume lines per requirement). Offline search checks company, role, saved job descriptions, and brief keywords. On home Wi-Fi, `_stint._tcp` Bonjour discovery finds your Mac automatically if its LAN IP changes (while keeping exact certificate pinning), and iOS background refresh keeps copies and reminders up to date. Status changes and follow-ups queue offline. If the Mac already changed a status, the phone keeps the Mac’s value and reports the conflict. Revoking a phone blocks future sync. The phone clears its cached data when it next contacts the server.

## How it works

```mermaid
flowchart LR
    Desktop["Tauri 2 on macOS"] -. starts .-> Web["Next.js 16"]
    Desktop -. starts .-> API["FastAPI"]
    Web -->|Local HTTP| API
    API --> Store[("SQLite and files")]
    API --> PDF["Typst"] --> Checks["PDF extractors"]
    API --> Tailor["Keyword ranking, optional model"]
    Phone["SwiftUI on iPhone"] <-->|Pinned HTTPS| Sync["Optional phone API"]
    Sync --> Store
```

- [Resume import](backend/app/services/resume_import.py) rebuilds sections, dates, wrapped bullets, and columns from the position and style of the text. Its [tests](backend/tests/test_resume_import.py) lay out one resume in several ways and expect the same resume back.
- [Tailoring](backend/app/services/tailor.py) turns a proposal into a selection of existing IDs and optional text edits. [Validation](backend/app/services/tailoring.py) checks fixed facts, quantities, known technical terms, and word similarity. Stint shows why a proposed edit was rejected. Review the meaning of each change before sending it.
- [PDF compilation](backend/app/services/compiler.py) runs Typst in a temporary directory with embedded fonts and a fixed creation time for each version. The [extractor checks](backend/app/services/ats.py) compare `pypdf`, `pdfplumber`, and optionally `pdftotext`. "Postgres" and "PostgreSQL" count as one keyword, as do [other spellings](backend/app/services/lexicon.py) of the same thing. A [two-column fixture](backend/tests/fixtures/two_column.typ) tests whether the inspector catches text read out of order.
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

To load the sample data from a terminal, run `.venv/bin/python -m app.cli seed --demo` in `backend/`.

For bug reports and pull requests, reproduce the issue with the sample data. Check screenshots, diffs, and logs for contact details, emails, private job listings, tokens, and pairing codes before sharing.

## License

[MIT](LICENSE) © [Ameur El Heni](https://www.ameurelheni.com)
