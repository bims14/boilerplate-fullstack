#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v go >/dev/null; then
    go_version=$(awk '$1 == "go" { print $2; exit }' backend/go.mod)
    go_bin="$HOME/.local/opt/go$go_version/bin"
    if [[ -x "$go_bin/go" ]]; then
        export PATH="$go_bin:$PATH"
    else
        printf 'Установите Go %s и добавьте go в PATH.\n' "$go_version" >&2
        exit 1
    fi
fi
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
    printf 'Для фронтенда установите Node.js 24.15+ и npm внутри WSL или Linux.\n' >&2
    exit 1
fi

if [[ -n "${SIMULATION_DATA_DIR:-}" && "$SIMULATION_DATA_DIR" != /* ]]; then
    export SIMULATION_DATA_DIR="$PWD/$SIMULATION_DATA_DIR"
fi
export HTTP_ADDR="${HTTP_ADDR:-127.0.0.1:18080}"
export SANDBOX_API_URL="${SANDBOX_API_URL:-http://${HTTP_ADDR/#:/127.0.0.1:}}"
export VITE_API_URL="${VITE_API_URL:-}"

if [[ ! -x frontend/node_modules/.bin/vite || frontend/package-lock.json -nt frontend/node_modules/.package-lock.json ]]; then
    (cd frontend && npm ci)
fi

pids=()
cleanup() {
    for pid in "${pids[@]}"; do
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

setsid bash -c 'cd backend && exec go run ./cmd/sandbox' &
pids+=("$!")
setsid bash -c 'cd frontend && exec npm run dev' &
pids+=("$!")
wait -n "${pids[@]}"
