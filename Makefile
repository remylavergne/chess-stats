# chess-stats — local chess coach. `make` shows targets.
PY  := .venv/bin/python
DB  ?= var/chessstats.db
PORT ?= 8000
CHESS_USER ?= remylavergne

.DEFAULT_GOAL := help
.PHONY: help setup dev api web test test-web coverage check test-web-cov refresh habits report clean docker docker-up

help: ## show targets
	@grep -E '^[a-z-]+:.*## ' Makefile | sed 's/:\([^ ]*\)\?## /\t/'

setup: ## create venv, install python + web deps
	uv venv .venv
	uv pip install --python .venv -e ".[api,dev]"
	cd web && npm install

dev: ## run api (:$(PORT)) + vite (:5173) together; Ctrl-C stops both
	@$(MAKE) -j2 api web

api: ## serve API on :$(PORT)
	PYTHONPATH=src $(PY) -m chessstats.api --db $(DB) --port $(PORT)

web: ## serve frontend dev server on :5173
	cd web && npm run dev

test: ## run the pytest suite
	PYTHONPATH=src CHESSSTATS_EMBED_URL="" $(PY) -m pytest tests/ -q

test-web: ## run the frontend vitest suite
	cd web && npm test

coverage: ## backend suite with branch coverage gate (pyproject fail_under)
	PYTHONPATH=src CHESSSTATS_EMBED_URL="" $(PY) -m coverage run -m pytest tests/ -q
	$(PY) -m coverage report

test-web-cov: ## frontend suite with v8 coverage thresholds
	cd web && npm run test:coverage

check: ## full local gate: backend coverage + frontend coverage + build/size budget
	$(MAKE) coverage
	cd web && npm run test:coverage && npm run build && npm run check:size

refresh: ## fetch new chess.com games + analyze (needs api running)
	curl -s -X POST localhost:$(PORT)/refresh \
	  -H 'content-type: application/json' \
	  -d '{"username":"$(CHESS_USER)","analyze":true}'

habits: ## refit embedding clusters (needs ollama serving the embed model)
	PYTHONPATH=src $(PY) scripts/fit_habits.py --db $(DB) --account $(CHESS_USER)

report: ## generate coach report from latest stats (needs LLM endpoint up)
	curl -s -X POST localhost:$(PORT)/report \
	  -H 'content-type: application/json' \
	  -d '{"account":"$(CHESS_USER)","days":30}' | jq -r .report_md

clean: ## remove build artifacts (never the database)
	rm -rf web/dist **/__pycache__ .pytest_cache .coverage

docker: ## build the docker image
	docker compose build

docker-up: ## run the app (SPA+API) on :8000 with ./var mounted
	docker compose up
