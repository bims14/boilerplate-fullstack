.DEFAULT_GOAL := help
COMPOSE := docker compose
ALL := --profile backend --profile frontend
API_URL ?= http://localhost:8080

.PHONY: help dev up down infra backend worker frontend test test-integration lint fmt migrate seed seed-corpus gen smoke load logs clean

help: ## Show targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

.env:
	cp .env.example .env

dev: .env ## Start everything in Docker (frontend :5173, API :8080)
	$(COMPOSE) $(ALL) up --build

up: .env ## Same as dev, detached
	$(COMPOSE) $(ALL) up --build -d --wait

down: ## Stop everything
	$(COMPOSE) $(ALL) --profile infra down

infra: .env ## Start only Postgres and Redis
	$(COMPOSE) --profile infra up -d --wait

backend: ## Run the API on the host with hot reload (needs `make infra`)
	$(MAKE) -C backend dev

worker: ## Run the queue worker on the host
	$(MAKE) -C backend worker

frontend: ## Run the Vite dev server (API address from VITE_API_URL)
	cd frontend && npm ci && npm run dev

test: ## Backend unit tests + frontend tests
	$(MAKE) -C backend test
	cd frontend && npm test

test-integration: ## Backend integration tests (needs Docker)
	$(MAKE) -C backend test-integration

lint: ## Lint backend and frontend
	$(MAKE) -C backend fmt-check lint
	cd frontend && npm run lint && npm run typecheck

fmt: ## Format backend and frontend
	$(MAKE) -C backend fmt
	cd frontend && npm run format

migrate: ## Apply migrations (host; needs `make infra`)
	$(MAKE) -C backend migrate

seed: ## Apply migrations and create dev users
	$(MAKE) -C backend seed

seed-corpus: ## Seed the shared MFC RAG corpus into a running stack
	API_URL=$(API_URL) ./scripts/seed-corpus.sh

gen: ## Regenerate sqlc backend code
	$(MAKE) -C backend gen

smoke: ## End-to-end smoke test against a running stack
	API_URL=$(API_URL) ./scripts/smoke.sh

load: ## k6 load scenarios against a running stack (see deploy/k6/RESULTS.md)
	API_URL=$(API_URL) SCENARIOS="$(SCENARIOS)" ./deploy/k6/run.sh

logs: ## Tail logs
	$(COMPOSE) $(ALL) logs -f --tail=100

clean: ## Stop everything and delete volumes
	$(COMPOSE) $(ALL) --profile infra down -v

.PHONY: sandbox lab
sandbox: ## Run the CSV sandbox API without Postgres or Redis (frontend: npm run dev)
	cd backend && HTTP_ADDR="$${HTTP_ADDR:-127.0.0.1:18080}" go run ./cmd/sandbox

lab: ## Run Drivee Lab locally (Vite :5173, CSV API :18080)
	bash scripts/run-lab.sh

DEPLOY_HOST ?= ubuntuuser@195.208.93.38
DEPLOY_PATH ?= /home/ubuntuuser/boilerplate-fullstack
DEPLOY_KEY ?= $(HOME)/.ssh/hsvds
DEPLOY_BUILD_ENV ?= .env.nginx.example
DEPLOY = bash deploy/nginx/update.sh "$(DEPLOY_HOST)" "$(DEPLOY_PATH)" "$(DEPLOY_KEY)" "$(DEPLOY_BUILD_ENV)"

.PHONY: deploy deploy-api deploy-frontend

deploy: ## Build Drivee Lab locally and update the VM
	$(DEPLOY) api frontend

deploy-api: ## Rebuild and publish only the sandbox API image
	$(DEPLOY) api

deploy-frontend: ## Rebuild and publish only the frontend image
	$(DEPLOY) frontend
