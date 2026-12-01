#!/usr/bin/env bash
set -euo pipefail

host=$1
project=$2
key=$3
build_env=$4
shift 4
services=("$@")
[[ ${#services[@]} -gt 0 && -r "$key" && -r "$build_env" ]] || {
    echo 'Для обновления нужны SSH-ключ, локальный файл переменных сборки и список сервисов.' >&2
    exit 1
}

images=()
for service in "${services[@]}"; do
    case "$service" in
        api|frontend) images+=("drivee-nginx-$service:latest") ;;
        *) printf 'Неизвестный сервис %s\n' "$service" >&2; exit 1 ;;
    esac
done

stack=docker-compose.nginx.yml
ssh_options=(-i "$key" -o ConnectTimeout=8)
docker info --format '{{.ServerVersion}}' >/dev/null
printf -v remote_env '%q' "$project/.env.nginx"
machine=$(ssh "${ssh_options[@]}" "$host" "test -r $remote_env && uname -m") || {
    echo 'Проверьте SSH-доступ и наличие .env.nginx в папке проекта на ВМ.' >&2
    exit 1
}
case "$machine" in
    x86_64) export DOCKER_DEFAULT_PLATFORM=linux/amd64 ;;
    aarch64|arm64) export DOCKER_DEFAULT_PLATFORM=linux/arm64 ;;
    *) printf 'Неизвестная архитектура ВМ %s\n' "$machine" >&2; exit 1 ;;
esac

local_release=$(mktemp -d)
remote_release=
cleanup() {
    rm -f -- "$local_release/images.tar.gz"
    rmdir -- "$local_release"
    if [[ -n "$remote_release" ]]; then
        ssh "${ssh_options[@]}" "$host" \
            "rm -f -- '$remote_release/images.tar.gz' '$remote_release/$stack' && rmdir -- '$remote_release'" \
            >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

# The exported image names are shared by all update targets on this computer.
exec 8>"${TMPDIR:-/tmp}/drivee-image-build-$UID.lock"
flock 8
docker compose --env-file "$build_env" -f "$stack" build "${services[@]}"
docker image save "${images[@]}" | gzip > "$local_release/images.tar.gz"
flock -u 8

staging=$(ssh "${ssh_options[@]}" "$host" 'mktemp -d /tmp/drivee-release.XXXXXXXX')
[[ "$staging" =~ ^/tmp/drivee-release\.[[:alnum:]]{8}$ ]] || {
    echo 'Сервер вернул неожиданный путь для загрузки.' >&2
    exit 1
}
remote_release=$staging
scp "${ssh_options[@]}" "$local_release/images.tar.gz" "$stack" "$host:$remote_release/"

printf -v remote_arguments '%q %q' "$project" "$remote_release"
ssh "${ssh_options[@]}" "$host" "bash -s -- $remote_arguments" <<'REMOTE'
set -euo pipefail
project=$1
staging=$2
cd "$project"
exec 9<.
flock 9

docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then
    docker_cmd=(sudo -n docker)
    "${docker_cmd[@]}" info >/dev/null
fi

stack=docker-compose.nginx.yml
compose=("${docker_cmd[@]}" compose --project-directory "$PWD" --env-file .env.nginx)
"${compose[@]}" -f "$staging/$stack" config --quiet
"${docker_cmd[@]}" image load -i "$staging/images.tar.gz"
"${docker_cmd[@]}" image inspect drivee-nginx-api:latest drivee-nginx-frontend:latest >/dev/null
cp -- "$staging/$stack" "$stack"
"${compose[@]}" -f "$stack" up -d --no-build --pull never --wait
curl -fsS --max-time 20 http://127.0.0.1:15173/api/v1/simulation/experiments/shifts >/dev/null
REMOTE

printf 'Обновление завершено. Каталог смен на %s отвечает по локальному порту 15173.\n' "$host"
