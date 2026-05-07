# AGENTS.md

## Project

AI Content Pipeline is a local RSS and article processing app.

- Backend: Python, Click CLI, FastAPI, SQLAlchemy, SQLite, APScheduler.
- Frontend: React, TypeScript, Vite, Tailwind.
- Runtime data: `data/`.
- Main config: `config.yaml` plus `.env`.

## Common Commands

Install backend dependencies:

```bash
uv sync --extra dev
```

Install frontend dependencies:

```bash
cd web && npm install
```

Initialize the database:

```bash
uv run rss-pipeline init-db
```

Import OPML sources:

```bash
uv run rss-pipeline import-opml ./ai-feeds.opml
```

Fetch RSS once:

```bash
uv run rss-pipeline fetch-once
```

Run the scheduler:

```bash
uv run rss-pipeline run
```

Run the backend API:

```bash
uv run rss-pipeline serve --host 127.0.0.1 --port 8000
```

Run the frontend dev server:

```bash
cd web && npm run dev
```

Backend lint:

```bash
uv run ruff check src
```

Frontend build:

```bash
cd web && npm run build
```

## Development Notes

- Prefer `uv run ...` for Python commands so tools come from the project environment.
- Do not edit files under `data/` unless the task explicitly needs runtime data changes.
- Do not commit `.env`, SQLite files, logs, build artifacts, or generated caches.
- Keep changes scoped to the requested behavior; avoid broad refactors during feature or bug-fix work.
- When changing API responses, update `src/api/schemas.py` and the matching frontend call sites together.
- When changing persisted fields, review `src/storage/models.py`, DAO code, API schemas, and frontend display paths.
- The frontend dev server proxies `/api` to the backend at `127.0.0.1:8000`.

## Verification

Use the smallest meaningful checks for the change:

- Python-only changes: `uv run ruff check src` and targeted tests when present.
- Frontend changes: `cd web && npm run build`.
- API/frontend integration changes: run backend and frontend, then verify the affected page or endpoint.

