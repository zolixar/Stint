# Stint web

The Next.js app displays the application pipeline, resume editor, version diffs, and PDF extraction reports. Follow the [quick start](../README.md#quick-start) to install the backend and load the demo.

From `web/`, use Node.js 24 (or 22.13+ on the 22.x line) and pnpm 11.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Open [the web app](http://127.0.0.1:3000). It expects FastAPI at `http://127.0.0.1:8000`. If you change the backend port, set `STINT_API_URL` in `web/.env.local` before starting or building Next.js. Keep API keys in `backend/.env`.

## Development

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

After changing the backend schema, run `pnpm gen:api`. It uses `../backend/.venv/bin/python` to regenerate [openapi.json](openapi.json) and [the TypeScript definitions](src/lib/api/schema.d.ts). The API server can be stopped during generation.
