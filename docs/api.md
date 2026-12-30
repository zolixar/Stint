# Stint API reference

[Start Stint locally](../README.md#quick-start) to explore the [interactive docs](http://127.0.0.1:8000/docs). The [OpenAPI schema](../web/openapi.json) defines the main API request and response bodies.

## Main API

The main API listens on `http://127.0.0.1:8000` in the documented setup. It has no authentication. Keep it on loopback. A `Host` other than `localhost`, `127.0.0.1`, or `[::1]` gets a `403`, and so does a request another website makes through your browser. The web app passes on only its health check, the PDFs, and the saved listing text under `/backend`.

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/system/health` | Liveness check |
| `GET` | `/api/system/workspace` | How many resumes, applications, and versions there are, and whether the sample data is loaded |
| `POST/DELETE` | `/api/system/sample` | Load the sample data into an empty Stint (`409` otherwise) / remove it without touching anything you added |
| `GET` | `/api/system/tailoring` | How bullets get tailored, whether that works right now, and where the API key comes from. Never the key itself |
| `PUT` | `/api/system/tailoring` | Choose `keywords`, `openai`, or `ollama`. A new `api_key` is checked, then saved in the system keychain |
| `DELETE` | `/api/system/tailoring/key` | Forget the API key saved in the app |
| `GET` | `/api/system/tools` | Local binaries for the selected configuration with install hints |
| `GET/POST` | `/api/master-resumes` | List / create (validated against resume schema) |
| `POST` | `/api/master-resumes/import` | Read a resume PDF (raw `application/pdf` body) into a draft to check. Saves nothing |
| `GET/PUT/DELETE` | `/api/master-resumes/{id}` | Read / edit / delete (`409` if versions exist) |
| `GET/POST` | `/api/applications` | List by status (`?status=`) or create |
| `POST` | `/api/applications/read-listing` | Read company, role, and description from a job page. Saves nothing |
| `GET/PATCH/DELETE` | `/api/applications/{id}` | Read / update (moving past Saved stamps `applied_at`) / delete (`409` if a version is linked) |
| `POST` | `/api/resumes/versions` | Snapshot a master, optionally with tailored content (checked by guardrails) |
| `POST` | `/api/resumes/preview-tailoring` | Preview guardrail violations and the diff without saving |
| `GET` | `/api/resumes/versions` | List versions, optionally filtered by master or application |
| `GET` | `/api/resumes/versions/{id}` | Read a saved version |
| `GET` | `/api/resumes/versions/{id}/diff` | Structured diff against the master snapshot |
| `POST` | `/api/resumes/{id}/compile` | Compile a PDF with Typst and return the SHA-256 hash and page count |
| `GET` | `/api/resumes/{id}/pdf` | Compiled PDF, named after you and the company |
| `POST` | `/api/resumes/{id}/ats-test` | Run all extractors, store and return report |
| `GET` | `/api/resumes/{id}/ats-report` | Last stored ATS report |
| `POST` | `/api/resumes/tailor` | Propose a tailored version (LLM or keyword ranking) without saving |
| `POST` | `/api/applications/{id}/snapshot` | Archive listing HTML + Markdown and refresh open/closed state |
| `GET` | `/api/applications/{id}/snapshots` | List saved snapshots |
| `GET` | `/api/applications/{id}/snapshots/{sid}/text` | Read the extracted listing text |
| `GET` | `/api/applications/{id}/snapshots/{sid}/html` | Download the archived HTML |
| `GET` | `/api/applications/{id}/github-matches` | Public repos ranked against the job description. Falls back to an older answer when GitHub can't be reached, unless `?refresh=true` |
| `GET` | `/api/applications/{id}/brief` | Interview brief data. `?master_id=` compares with that resume instead of the version made for the job |
| `GET` | `/api/applications/{id}/brief.pdf` | One-page interview brief PDF. Built once and kept until its content changes (`ETag`) |
| `GET` | `/api/applications/{id}/emails` | Recruiting emails matched to the application |
| `GET` | `/api/analytics` | Response rates, nested funnel, results by resume and by week (`?days=`) |
| `GET` | `/api/email/accounts` | Connected mail accounts, or why the keychain couldn't be read |
| `POST` | `/api/email/{provider}/connect` | Start read-only PKCE sign-in. Returns the authorization URL |
| `POST` | `/api/email/{provider}/disconnect` | Forget account and remove keychain tokens (`503` if the keychain refuses) |
| `POST` | `/api/email/sync` | Fetch, classify, and match new recruiting mail |
| `GET` | `/api/email/events` | List classified emails, optionally filtered by `?unmatched=true` |
| `PATCH` | `/api/email/events/{id}` | Assign an email to an application. What it did to another one is taken back |
| `GET` | `/api/library/status` | Watcher state and watched folders |
| `GET` | `/api/library/files` | Deduplicated PDF revisions seen in watched folders |
| `POST` | `/api/library/scan` | Trigger folder scan now |
| `PATCH` | `/api/library/files/{id}` | Link a library PDF to an application |
| `GET` | `/api/library/files/{id}/pdf` | Stored PDF copy (`409` if it was changed on disk) |
| `GET/PUT` | `/api/mobile` | Phone server status and paired devices / toggle on or off |
| `POST` | `/api/mobile/pairing` | Issue one-time pairing link and QR code |
| `DELETE` | `/api/mobile/devices/{id}` | Revoke a paired phone |

## Phone API

Turn on phone access to start the separate HTTPS server on port `8010` (advertising `_stint._tcp` via Bonjour on macOS so paired phones survive DHCP IP changes while still pinning the exact leaf certificate). Every route except pairing requires a device bearer token. The server turns away requests with an `Origin`, which browsers send and the app doesn't, names other than its own addresses, and bodies over 64 KB (returning a uniform `413` error body). Five wrong codes end a pairing code. See the [phone API implementation](../backend/app/mobile_app.py) and [sync models](../backend/app/schemas/mobile.py).

| Method | Path | What it does |
|---|---|---|
| `POST` | `/mobile/v1/pair` | Exchange one-time code for a per-device bearer token |
| `GET` | `/mobile/v1/sync` | Applications, documents, history, and the brief (with up to 3 evidence lines per keyword) of each one at the interview stage. Returns `304` if unchanged (`If-None-Match`) |
| `GET` | `/mobile/v1/pdfs/{sha256}` | Fetch a linked PDF by content hash, or `404` if bytes changed/removed |
| `PATCH` | `/mobile/v1/applications/{id}` | Update status or follow-up date. Returns `409` on status conflict |
| `DELETE` | `/mobile/v1/device` | Unpair this phone |

## Maintenance CLI

Run from `backend/` with `.venv/bin/python -m app.cli`:

| Command | What it does |
|---|---|
| `seed [path] [--name ...] [--demo]` | Load a resume JSON file as a master resume (optionally with demo applications) |
| `openapi` | Print the main API OpenAPI JSON schema (used by `web/pnpm gen:api`) |
| `backup <archive.tar.gz>` | Save an online SQLite snapshot plus `pdfs/`, `library/`, `snapshots/`, and `tailoring.json` (excludes private keys and logs) |
| `restore <archive.tar.gz> [--force]` | Safely validate and restore a backup archive into `STINT_DATA_DIR` |
| `gc [--apply]` | Verify SHA-256 hashes of referenced artifacts and report (or with `--apply`, prune) unreferenced files |
