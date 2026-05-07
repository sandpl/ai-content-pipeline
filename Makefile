.PHONY: help install install-backend install-web init-db import-opml fetch-once fetch-transcripts stats serve stop-backend restart-backend run web-dev web-build web-preview lint test check clean

BACKEND_HOST ?= 127.0.0.1
BACKEND_PORT ?= 8000
OPML ?= ./ai-feeds.opml
TRANSCRIPT_LIMIT ?=

help:
	@printf "Available targets:\n"
	@printf "  make install             Install backend and frontend dependencies\n"
	@printf "  make install-backend     Install Python dependencies with uv\n"
	@printf "  make install-web         Install frontend dependencies\n"
	@printf "  make init-db             Initialize SQLite database\n"
	@printf "  make import-opml         Import OPML sources, override with OPML=path\n"
	@printf "  make fetch-once          Fetch active RSS sources once\n"
	@printf "  make fetch-transcripts   Fetch YouTube transcripts, optional TRANSCRIPT_LIMIT=n\n"
	@printf "  make stats               Show collection stats\n"
	@printf "  make serve               Run backend API, override BACKEND_HOST/BACKEND_PORT\n"
	@printf "  make stop-backend        Stop backend API process on BACKEND_PORT\n"
	@printf "  make restart-backend     Stop then restart backend API in foreground\n"
	@printf "  make run                 Run scheduler\n"
	@printf "  make web-dev             Run frontend dev server\n"
	@printf "  make web-build           Build frontend\n"
	@printf "  make lint                Run backend lint\n"
	@printf "  make test                Run pytest when tests exist\n"
	@printf "  make check               Run lint, tests, and frontend build\n"
	@printf "  make clean               Remove local caches and frontend build output\n"

install: install-backend install-web

install-backend:
	uv sync --extra dev

install-web:
	cd web && npm install

init-db:
	uv run rss-pipeline init-db

import-opml:
	uv run rss-pipeline import-opml $(OPML)

fetch-once:
	uv run rss-pipeline fetch-once

fetch-transcripts:
	@if [ -n "$(TRANSCRIPT_LIMIT)" ]; then \
		uv run rss-pipeline fetch-transcripts --limit $(TRANSCRIPT_LIMIT); \
	else \
		uv run rss-pipeline fetch-transcripts; \
	fi

stats:
	uv run rss-pipeline stats

serve:
	uv run rss-pipeline serve --host $(BACKEND_HOST) --port $(BACKEND_PORT)

stop-backend:
	@PIDS="$$(lsof -ti tcp:$(BACKEND_PORT))"; \
	if [ -n "$$PIDS" ]; then \
		echo "Stopping backend on port $(BACKEND_PORT): $$PIDS"; \
		kill $$PIDS; \
	else \
		echo "No backend process found on port $(BACKEND_PORT)."; \
	fi

restart-backend: stop-backend
	uv run rss-pipeline serve --host $(BACKEND_HOST) --port $(BACKEND_PORT)

run:
	uv run rss-pipeline run

web-dev:
	cd web && npm run dev

web-build:
	cd web && npm run build

web-preview:
	cd web && npm run preview

lint:
	uv run ruff check src

test:
	@if find . -path './.venv' -prune -o -path './web/node_modules' -prune -o \( -name 'test_*.py' -o -name '*_test.py' \) -print -quit | grep -q .; then \
		uv run pytest; \
	else \
		echo "No Python tests found; skipping pytest."; \
	fi

check: lint test web-build

clean:
	rm -rf .pytest_cache .ruff_cache web/dist web/tsconfig.tsbuildinfo web/tsconfig.node.tsbuildinfo
