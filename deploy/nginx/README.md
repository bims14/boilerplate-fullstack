# Как разместить Drivee Lab на bbims.pro

Инструкция рассчитана на чистую Ubuntu 24.04, адрес ВМ `195.208.93.38` и доступ по SSH с правом `sudo`. В командах SSH используется пользователь `ubuntu`. Если при создании ВМ указали другой логин, замените его в командах.

Получится такая схема:

```text
Браузер → https://bbims.pro → Nginx на ВМ (HTTPS и пароль)
          → фронтенд на 127.0.0.1:15173 → Go API внутри Docker
```

Эта конфигурация запускает все экраны Drivee Lab: эксперимент, песочницу и голосовое демо. Она использует самостоятельный API песочницы, которому не нужны Postgres или Redis. Если нужен API шаблона с регистрацией, базой и очередями, у него отдельная конфигурация `docker-compose.prod.yml`. В этой инструкции запускается только `docker-compose.nginx.yml`, поскольку порты 80 и 443 занимает Nginx на ВМ.

## 1. Настройте домен и порты

В DNS-зоне домена создайте запись.

| Тип | Имя | Значение |
|---|---|---|
| A | `@` | `195.208.93.38` |

Если у ВМ нет настроенного IPv6, для `bbims.pro` не должно быть старой записи AAAA, ведущей на другой сервер. Если DNS обслуживает Cloudflare, на время первичной настройки выставьте для записи «Только DNS». Проверить результат можно с компьютера, где установлен `dig`.

```bash
dig +short bbims.pro A
dig +short bbims.pro AAAA
```

В правилах сети облака откройте входящие TCP 80 и 443. Для SSH оставьте TCP 22, по возможности только со своего IP. Порты 15173, 8080 и 18080 публично открывать не требуется. Порт 80 используется для проверки сертификата и перенаправления на HTTPS. [Как Let's Encrypt проверяет домен](https://letsencrypt.org/docs/challenge-types/#http-01-challenge)

## 2. Установите программы на ВМ

С локального компьютера подключитесь по SSH.

```bash
ssh ubuntu@195.208.93.38
```

Следующие команды выполняются на ВМ. Они устанавливают Nginx, Certbot, утилиту для паролей, rsync и Docker из официального репозитория.

```bash
sudo apt update
sudo apt install -y nginx certbot apache2-utils rsync ufw ca-certificates curl

sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

. /etc/os-release
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<DOCKER_APT
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
DOCKER_APT

sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker nginx
sudo docker compose version
```

Go и Node.js отдельно ставить на ВМ не требуется. Их устанавливают образы сборки проекта. [Установка Docker на Ubuntu](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository)

Если включаете UFW, разрешите SSH до его включения. Команда `allow OpenSSH` рассчитана на стандартный порт 22.

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw --force enable
sudo ufw status
```

Подготовьте папки для проекта и CSV.

```bash
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" /srv/drivee /srv/drivee/app /srv/drivee/data
df -h /srv
```

Оригинальные CSV занимают около 3,4 ГиБ. Проверьте свободное место с запасом на образы и кеш сборки.

## 3. Скопируйте проект и семь исходных CSV

Эти команды выполняются **на локальном компьютере**, из папки, в которой рядом лежат `boilerplate-fullstack/` и `drivee_case_data/`. Команды копируют текущие локальные файлы проекта, поэтому включат изменения в рабочей папке даже до коммита. Локальные `.env`, ключи и лишние копии CSV исключены.

```bash
DRIVEE_SSH=ubuntu@195.208.93.38

rsync -az --partial --info=progress2 \
  --exclude='.git/' --exclude='node_modules/' --exclude='dist/' \
  --include='.env.nginx.example' --exclude='.env' --exclude='.env.*' --exclude='*.local' \
  --exclude='*.pem' --exclude='*.key' --exclude='/backend/data/' \
  boilerplate-fullstack/ "$DRIVEE_SSH:/srv/drivee/app/"

rsync -az --partial --info=progress2 --chmod=F644 \
  drivee_case_data/data/{bids,feed_snapshots,orders,shifts,smart_notifications,zone_demand,zone_distances}.csv \
  "$DRIVEE_SSH:/srv/drivee/data/"
```

Если соединение прервётся во время копирования больших CSV, повторите ту же команду. Файлы рассматриваются как серверные данные и читаются Go API с диска.

## 4. Соберите и запустите контейнеры

Снова выполняйте команды **на ВМ**.

```bash
cd /srv/drivee/app
test -f docker-compose.nginx.yml
test -f .env.nginx || install -m 0600 .env.nginx.example .env.nginx

for name in bids feed_snapshots orders shifts smart_notifications zone_demand zone_distances; do
  test -s "/srv/drivee/data/$name.csv" || echo "Нет файла или он пуст: $name.csv"
done
```

Если проверка напечатала название отсутствующего файла, сначала докопируйте его. Для основного демо `.env.nginx` уже готов. В нём задан `SIMULATION_DATA_HOST_DIR=/srv/drivee/data`. Ключи карты и серверной озвучки опциональны и задаются в этом файле на ВМ. Сторонняя озвучка требует настроенного провайдера.

```bash
sudo docker compose --env-file .env.nginx -f docker-compose.nginx.yml up -d --build --wait
sudo docker compose --env-file .env.nginx -f docker-compose.nginx.yml ps
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:15173/
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:15173/api/v1/simulation/experiments/shifts
```

Оба запроса должны вернуть `200`. Первый проверяет интерфейс, второй проверяет проксирование запроса к Go API и доступ к каталогу смен. Фронтенд слушает только `127.0.0.1` на ВМ, API доступен внутри сети Docker. [Как Docker публикует порты](https://docs.docker.com/engine/network/port-publishing/)

### Если ВМ долго собирает образы

Соберите образы на компьютере с рабочим Docker, а на ВМ загрузите готовый архив. Сравните результат `uname -m` на обеих машинах. Приведённые команды собирают образ для архитектуры локального Docker. Например, одинаковое значение `x86_64` означает, что можно использовать обычную сборку Linux amd64.

На **локальном компьютере в WSL** откройте корень `boilerplate-fullstack`. Для сборки фронтенда с картой задайте публичный `VITE_2GIS_API_KEY` в локальном окружении. Настройки серверной озвучки будут взяты с ВМ при запуске.

```bash
docker info --format '{{.ServerVersion}}'
docker compose --env-file .env.nginx.example -f docker-compose.nginx.yml build

set -o pipefail
docker image save drivee-nginx-api:latest drivee-nginx-frontend:latest | gzip > "$HOME/drivee-images.tar.gz"
gzip -t "$HOME/drivee-images.tar.gz"
ls -lh "$HOME/drivee-images.tar.gz"
```

Архив содержит готовые образы, без исходных CSV и файлов окружения. Сборка API для запуска через Nginx компилирует только `cmd/sandbox`. [Отдельные стадии Dockerfile](https://docs.docker.com/build/building/multi-stage/) · [Экспорт образов](https://docs.docker.com/reference/cli/docker/image/save/)

Отправьте архив и обновлённый Compose-файл. Здесь путь и логин соответствуют ВМ `ubuntuuser@195.208.93.38`.

```bash
scp -i ~/.ssh/hsvds "$HOME/drivee-images.tar.gz" ubuntuuser@195.208.93.38:/home/ubuntuuser/
scp -i ~/.ssh/hsvds docker-compose.nginx.yml ubuntuuser@195.208.93.38:/home/ubuntuuser/boilerplate-fullstack/
```

На **ВМ** дождитесь окончания предыдущей сборки или прервите её через `Ctrl+C`, если она ещё запущена в терминале. Затем загрузите архив и запустите контейнеры.

```bash
cd /home/ubuntuuser/boilerplate-fullstack
sudo docker image load -i /home/ubuntuuser/drivee-images.tar.gz
sudo docker compose --env-file .env.nginx -f docker-compose.nginx.yml up -d --no-build --pull never --wait
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:15173/api/v1/simulation/experiments/shifts
```

Команда запуска использует образы, загруженные из архива. Далее можно продолжить с сертификата и настройки Nginx. [Импорт образов](https://docs.docker.com/reference/cli/docker/image/load/) · [Запуск Compose](https://docs.docker.com/reference/cli/docker/compose/up/)

Если фронтенд уже собран на ВМ и соответствует текущему коду, достаточно собрать и передать API. В команде сборки добавьте `build api`, а в `docker image save` оставьте только `drivee-nginx-api:latest`. Проверка наличия готового фронтенда на ВМ выглядит так.

```bash
sudo docker image inspect drivee-nginx-frontend:latest --format '{{.Id}}'
```

## 5. Выпустите HTTPS-сертификат

Сначала включите отдельный временный сайт HTTP. Он открывает только путь, по которому Let's Encrypt проверяет домен.

```bash
cd /srv/drivee/app
sudo install -d -m 0755 /var/www/letsencrypt/.well-known/acme-challenge
sudo install -m 0644 deploy/nginx/drivee-http.conf /etc/nginx/sites-available/drivee
sudo ln -sfn /etc/nginx/sites-available/drivee /etc/nginx/sites-enabled/drivee
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

Проверьте прохождение HTTP-запроса до нужной ВМ. Команду `curl` можно также выполнить с локального компьютера.

```bash
printf 'drivee-ok\n' | sudo tee /var/www/letsencrypt/.well-known/acme-challenge/drivee-check >/dev/null
curl -fsS http://bbims.pro/.well-known/acme-challenge/drivee-check
sudo rm -f /var/www/letsencrypt/.well-known/acme-challenge/drivee-check
```

Должно появиться `drivee-ok`. Если проверка не проходит, сначала проверьте DNS и TCP 80. Когда проверка прошла, запросите сертификат. Certbot попросит email и подтверждение условий.

```bash
sudo certbot certonly --webroot -w /var/www/letsencrypt --cert-name bbims.pro -d bbims.pro
```

Сертификат и ключ окажутся в `/etc/letsencrypt/live/bbims.pro/`. [Режим webroot в Certbot](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot)

## 6. Включите логин и пароль в Nginx

Задайте пароль для пользователя `drivee`. Пароль вводится интерактивно.

```bash
cd /srv/drivee/app
if sudo test -f /etc/nginx/drivee.htpasswd; then
  sudo htpasswd -B -C 10 /etc/nginx/drivee.htpasswd drivee
else
  sudo htpasswd -cB -C 10 /etc/nginx/drivee.htpasswd drivee
fi
sudo chown root:www-data /etc/nginx/drivee.htpasswd
sudo chmod 0640 /etc/nginx/drivee.htpasswd

sudo install -m 0644 deploy/nginx/drivee.conf /etc/nginx/sites-available/drivee
sudo nginx -t
sudo systemctl reload nginx
```

Откройте **https://bbims.pro**. Браузер сам покажет окно входа. Логин — `drivee`, пароль — тот, который вы ввели. Пароль защищает страницы, статические файлы и запросы API. Сайт на HTTP перенаправляет на HTTPS. [Basic Auth в Nginx](https://nginx.org/en/docs/http/ngx_http_auth_basic_module.html) · [Утилита htpasswd](https://httpd.apache.org/docs/current/programs/htpasswd.html)

Чтобы добавить ещё пользователя, выполните `sudo htpasswd -B -C 10 /etc/nginx/drivee.htpasswd ИМЯ`. Используйте `-c` только для создания нового файла.

## 7. Проверьте сайт и продление сертификата

Команды ниже можно выполнить с локального компьютера. Запрос с `--user drivee` спросит пароль интерактивно.

```bash
curl -sS -o /dev/null -w '%{http_code}\n' http://bbims.pro/
curl -sS -o /dev/null -w '%{http_code}\n' https://bbims.pro/
curl -sS -o /dev/null -w '%{http_code}\n' https://bbims.pro/api/v1/simulation/experiments/shifts
curl -fsS --user drivee -o /dev/null -w '%{http_code}\n' https://bbims.pro/api/v1/simulation/experiments/shifts
```

Ожидаемые коды по порядку — **308**, **401**, **401** и **200**. После входа проверьте `/#experiment` и `/#sandbox`.

На ВМ добавьте обновление Nginx после получения нового сертификата.

```bash
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
sudo tee /etc/letsencrypt/renewal-hooks/deploy/50-reload-drivee-nginx >/dev/null <<'RENEW'
#!/bin/sh
/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
RENEW
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/50-reload-drivee-nginx
sudo systemctl enable --now certbot.timer
sudo certbot renew --dry-run
```

[Продление сертификатов и deploy hooks](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates)

## Обновление одной командой

После первого запуска сайта выполняйте команды **на локальном компьютере** из корня проекта.

```bash
make deploy
make deploy-api
make deploy-frontend
```

`make deploy` обновляет оба образа. Остальные команды обновляют только указанный сервис и используют уже загруженный образ второго сервиса. Во всех случаях команда собирает образы локально, передаёт архив и Compose-файл по SSH, запускает контейнеры без сборки и проверяет каталог смен. На ВМ используются текущие `.env.nginx` и CSV. Установленные конфиги Nginx и пароль остаются на месте.

По умолчанию команда подключается к `ubuntuuser@195.208.93.38` ключом `~/.ssh/hsvds`, а проект находится в `/home/ubuntuuser/boilerplate-fullstack`. Эти параметры можно переопределить через `DEPLOY_HOST`, `DEPLOY_KEY` и `DEPLOY_PATH`. Для локальной сборки доступен `DEPLOY_BUILD_ENV`. Укажите его, если нужно передать публичный ключ карты 2ГИС при сборке фронтенда.

```bash
make deploy-frontend DEPLOY_BUILD_ENV=.env.nginx.local
```

Локальному компьютеру нужны Bash, Docker, Compose, SSH, SCP, gzip и flock. На ВМ нужен доступ к Docker от пользователя SSH или через `sudo -n`.

## Обновление и ошибки

Для обновления повторите выбранный способ публикации. При локальной сборке пересоберите нужный образ, перенесите архив и выполните `up -d --no-build --pull never --wait`. При сборке на ВМ обновите код и выполните `up -d --build --wait`. Оба способа используют уже размещённые CSV и действующий сертификат.

- **502 или 504** — проверьте контейнеры командой `sudo docker compose --env-file .env.nginx -f docker-compose.nginx.yml logs --tail=100 api frontend` из `/srv/drivee/app`. Если первая загрузка поздней смены утыкается в таймаут, проверьте, как работает начальная смена каталога, и посмотрите время ответа Go API.
- **Страница открылась, но каталог смен недоступен** — сверьте `SIMULATION_DATA_HOST_DIR` и наличие семи читаемых CSV. Повторите локальный запрос из шага 4.
- **Certbot не проходит проверку** — убедитесь, что запись A указывает на `195.208.93.38`, порту 80 разрешён входящий трафик и тестовый файл доступен снаружи.
- **После ввода пароля всё ещё 401** — проверьте логин `drivee` и повторно задайте пароль через `htpasswd`. Не используйте пароль SSH для сайта.
