# Stint web

The capture and review surface: pipeline, master resume viewer, proofreading diff of each
tailored version, and the ATS raw-text inspector. See the repository README for setup.

```bash
pnpm dev          # http://localhost:3000, expects the backend on 127.0.0.1:8000 (STINT_API_URL)
pnpm gen:api      # regenerate src/lib/api/schema.d.ts from the backend's OpenAPI schema
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```
