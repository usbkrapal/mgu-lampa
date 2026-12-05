# Разработка Lampa (mgu-lampa)

Этот документ — для тех, кто меняет код. Установка на машину описана в `README.md`.

## Что где лежит

| Папка | Что внутри | Где работает |
|---|---|---|
| `apps/lampa/` | `app.json`, иконка, `main.js`, `lampa_frontend.js` (только запуск) | ГУ, Node 8.16.2, приложение OAP |
| `src/frontend/` | весь интерфейс: `lampa_app.js` (режимы, отрисовка, ввод), `lampa_client.js` (связь с сервисом), экраны `shell_*.js`, модели `*_model.js`, `rotary.js`, `axis.js`, `key_queue.js`, `parked.js`, `drive_gate.js`, `lampa_store.js`, `lampa_locale.js` | ГУ, копируется плоско рядом с `app.js` |
| `src/shared/` | `identity.json` (id приложения, пути, UID 3917), `ipc_protocol.js` | и приложение, и сервис |
| `src/backend/` | сервер Chromium (форк mgu-browser) + `lampa_bootstrap.js`, `lampa_bridge.js`, `lampa_inject.js` | ГУ, сервис `mgu-lampa`, UID 3917 |
| `runtime/`, `network/`, `native/`, `units/`, `release/` | сервис, Wi‑Fi‑брокер, нативные запускатели, сборка релиза | ГУ (root / 3917), CI |
| `dev/` | `emu.js` (эмулятор), `fake_backend.js` (поддельный сервис), `linux_backend.js` (настоящий Chromium) | только компьютер разработчика |
| `tools/` | `fetch_kit.py`, `build_store.py`, `preview_shell.js`, проверки vendored‑файлов | компьютер / CI |
| `test/` | тесты (`node test/run.js`) | Node 8.16.2 и современный Node |

`appId` нигде не пишется вручную: всё читает `src/shared/identity.json` (`"appId": "lampa"`).

## Правило Node 8

Всё, что работает на ГУ (`src/**`, `apps/**`, `runtime/**`, `network/**`), должно запускаться на
**Node 8.16.2**: нельзя `?.`, `??`, поля классов, ESM (`import`), object spread `{...x}`,
`Array.prototype.flat`, `fs.rmSync`, `mkdirSync({recursive})`, `catch {}` без параметра,
`Promise.prototype.finally`. Это проверяет `test/syntax_node8.test.js`; CI гоняет все тесты
ещё и на Node 8.16.2.

Модули интерфейса могут подключать только `fs`, `path`, `events`, `net`, `os`, `./kit/*` и
свои соседние модули (`test/static_guard.test.js`).

## Первый запуск

```sh
python3 tools/fetch_kit.py      # скачивает закреплённый app-kit (9b5e9cf…) в .kit/ и проверяет SHA-256
npm test                        # = node test/run.js (около 20 с)
```

Тесты, которым нужен kit (`layout`, `lampa_app`, `build_store`), пропускаются, если `.kit/` нет.
Проверка bootstrap против исходников Lampa (только чтение, GPL, в репозиторий не копируется):
`LAMPA_SRC=/путь/к/lampa_src node test/run.js test/bootstrap.test.js`.

## Эмулятор (без машины)

```sh
node dev/emu.js --fake          # = npm run emu -- --fake
```

Откройте **http://localhost:8077/?panel=bottom** (флаг `--no-open` не открывает браузер сам,
`--port N` меняет порт). Эмулятор слушает только 127.0.0.1.

- `dev/emu.js` собирает рабочую папку `.dev/` (kit + шрифты Ubuntu + заглушка SDK + плоское
  приложение) и каждые 600 мс синхронизирует изменения: после сохранения файла приложение
  перезапускается само.
- `--fake` запускает `dev/fake_backend.js`: он говорит на настоящем протоколе сервиса, рисует
  синтетическую «Lampa» (меню, сетка карточек, карточка фильма, плеер с цветными полосами)
  и изображает Wi‑Fi.

Управление в окне эмулятора:

| Клавиша / мышь | На машине |
|---|---|
| колесо мыши, `[` `]` | поворот контроллера |
| `Enter` | нажатие; удержание ≥ 800 мс — **долгое нажатие** (= «назад») |
| стрелки | наклон контроллера |
| клик / перетаскивание | касание / прокрутка пальцем |
| `Backspace`, `H` | кнопки ГУ «Назад» и «Домой» |

Первое событие контроллера после запуска приложения задаёт начальное положение счётчика
и само по себе не двигает фокус (так же на машине).

Панель справа/снизу: кнопки HMI (Back / Home / Open app — проверка остановки Chromium при уходе
с экрана и восстановления), сигналы автомобиля (**Manual → Speed** — проверка блокировки видео
в движении; в режиме «Demo drive» скорость меняется сама), журнал приложения (LOG).

### Сценарии поддельного сервиса

Переменные окружения передаются через `dev/emu.js` в `fake_backend.js`:

```sh
FAKE_WIFI=wrong-password node dev/emu.js --fake     # любой пароль неверный
FAKE_WIFI=offline        node dev/emu.js --fake     # нет интернета (плашка и экран «Нет интернета»)
FAKE_WIFI=no-forget      node dev/emu.js --fake     # uplink без «Забыть сеть»
FAKE_WIFI=no-uplink | scan-empty
FAKE_LAMPA=boot-timeout | no-network node dev/emu.js --fake   # «Сервер Lampa не отвечает»
FAKE_SERVICE=waiting_for_app | setup_failed | backend_exited | missing node dev/emu.js --fake
FAKE_SERVICE=starting:6  node dev/emu.js --fake     # 6 с «Сервис запускается…», потом работает
FAKE_SCAN_MS=9000 FAKE_CONNECT_MS=5000              # реальные задержки uplink
MGU_EMULATOR_LOCALE=de-DE | en-GB                   # язык ГУ (по умолчанию ru-RU)
```

В поддельной Lampa пароль `wrongpass` всегда неверный; пункт меню **EXTERNAL** уводит на
чужой сайт (проверка нижней плашки «Вы вне Lampa») и заодно открывает всплывающее окно,
которое приложение должно сразу закрыть; в карточке **WATCH** запускает плеер.

### Настоящий Chromium вместо подделки

`dev/linux_backend.js` запускает настоящий серверный код (`src/backend/server.js`) с Chromium на
Linux (или в Docker) и открывает живой `http://lampa.mx/` с настоящим bootstrap. Wi‑Fi там —
заглушка (`supported:false`).

```sh
# Linux с chromium, node, gcc, libjpeg-dev:
MGU_EMULATOR_MODE=1 node dev/linux_backend.js
# В Docker — слушать TCP, а эмулятор на macOS подключить к нему:
MGU_EMULATOR_MODE=1 MGU_LAMPA_TCP=0.0.0.0:7391 node dev/linux_backend.js     # в контейнере
MGU_LAMPA_TCP=127.0.0.1:7391 node dev/emu.js                                 # на macOS
```

`MGU_LAMPA_TCP` и `MGU_LAMPA_SOCKET` действуют только при `MGU_EMULATOR_MODE=1`; на ГУ клиент
всегда использует сокет из `identity.json`.

Проверено с настоящим `mgu-browser-engine` 0.1.0 (Chromium 156) в Debian 12 amd64:

```sh
# Chromium из движка: MGU_CHROMIUM=<engine>/chromium; chrome-sandbox и fonts.conf рядом
# с ним подхватываются сами (CHROME_DEVEL_SANDBOX / FONTCONFIG_FILE, если не заданы).
docker run --rm -it --shm-size=1g --security-opt seccomp=unconfined -p 127.0.0.1:7391:7391 \
  --user <uid> <образ> sh -c 'MGU_EMULATOR_MODE=1 MGU_LAMPA_TCP=0.0.0.0:7391 \
  MGU_CHROMIUM=/var/opt/mgu-browser-engine/current/engine/chromium node dev/linux_backend.js'
```

- `--security-opt seccomp=unconfined` нужен: профиль seccomp Docker по умолчанию запрещает
  Chromium создавать пространства имён песочницы (zygote падает с «Failed to move to new
  namespace … Operation not permitted»). Песочница Chromium при этом остаётся включённой,
  `--no-sandbox` не используется. Альтернатива — `--cap-add SYS_ADMIN`.
- `--shm-size=1g`: стандартных 64 МБ `/dev/shm` Chromium не хватает.
- Wi‑Fi‑заглушка отвечает `supported:false`; в этом случае приложение считает интернет по
  сетевой проверке (`network`), а не по Wi‑Fi, и не показывает «Нет интернета».

## Экраны без эмулятора

```sh
node tools/preview_shell.js [фильтр]     # PNG всех экранов и оверлеев в .dev/preview/
```

Тот же набор проверяет `test/layout.test.js`: текст не меньше 21 px и внутри своей карточки,
цели касания не меньше 72 px и не перекрываются, фокус стоит на существующей цели.
Снимки работающего приложения из эмулятора лежат в `.dev/screens/`.

Тексты для `status_model.js` и `wifi_model.js` правятся в `src/frontend/locale_keys_models.json`;
после правки — `node tools/bake_locale.js` (копия в `lampa_locale.js` уходит в пакет, JSON — нет;
`test/layout.test.js` проверяет, что они совпадают). Сырые тексты ошибок бэкенда (немецкие/английские)
в интерфейс не попадают: только в журнал и в «О приложении → Диагностика».

## Как устроено приложение

- `lampa_frontend.js` ставит мост картинок (`native_image_bridge`) **до** загрузки kit, включает
  полноэкранную раскладку 1600×600 и вызывает `lampa_app.start(ctx)`.
- Режимы: `boot` → `home` (или сразу `lampa`, если «При запуске: Lampa» и есть интернет);
  `wifi`, `password`, `settings` — экраны оболочки (контроллер двигает рамку фокуса);
  `lampa` — картинка страницы (изображение 700) + оверлей состояния из `status_model.js`.
- В `lampa` контроллер превращается в настоящие клавиши Chromium через `key_queue.js`:
  поворот — стрелки по оси активного контроллера Lampa (`axis.js`, настройка «Поворот
  контроллера»), наклон — стрелки, нажатие — `Enter`, долгое нажатие — `Escape`. В корне
  Lampa bootstrap перехватывает «назад» и присылает `root-back` → меню приложения.
- Chromium работает, только пока экран `MAIN` виден и в фокусе (пульс `state` каждые 300 мс);
  при возвращении — `start(server, {restore:true})`.
- Касание (`touch_bridge.js`): короткое касание — клик мышью в точке отпускания. Сдвиг больше
  12 px — свайп: он уходит в Chromium настоящими touch‑событиями (`client.touch` → операция
  бэкенда `touch` → `Input.dispatchTouchEvent`), с фиксацией оси по первому движению. В
  ТВ‑раскладке Lampa сама двигает ряды по `touchmove` (lampa-source `interaction/scroll.js`).
  Колесо мыши для этого не годится: Lampa делает не больше одного шага 150 px за 200 мс, с
  анимацией. Очередь в клиенте держит порядок start → move → end, в полёте одно событие,
  промежуточные движения сливаются в последнюю позицию. Бутстрап отменяет нативную прокрутку
  Chromium (`touchmove` → `preventDefault`, `overscroll-behavior/touch-action: none`), иначе
  свайп вправо в начале ряда становился жестом «назад» и уводил на `about:blank`. Старый
  бэкенд без операции `touch` получает свайпы колесом, как раньше (`caps.ops`).
- Всплывающие окна закрываются сразу; уход на чужой сайт показывает плашку «Вернуться в Lampa».
- Видео в движении (`parked.js` + `drive_gate.js`, порог 3 км/ч, неизвестная скорость > 5 с =
  движение): «Пауза» — пауза и закрытая картинка; «Только звук» — картинка закрыта, звук идёт;
  «Без ограничений» — только после предупреждения (флаг `allowWarned`). Каталог всегда доступен.
- Звук: при воспроизведении — CarLifeMedia (GENIVI 287→1024) и `audioRoute` сервиса, как в
  Browser; при паузе, уходе с экрана, закрытии — освобождается.
- Настройки — `<dataDir>/lampa-state.json` (`lampa_store.js`, атомарная запись, 0600).

## Сборка пакета для Store

```sh
mkdir -p /tmp/out && MGU_OUT=/tmp/out python3 tools/build_store.py \
    --app lampa --version 0.1.1 --source apps/lampa --release-package
```

Результат `lampa@0.1.1.tgz` детерминирован (две сборки дают одинаковый SHA-256). Без сети
можно указать `MGU_KIT_ARCHIVE=<архив kit>` или (только для разработки) `--kit-dir .kit`.
Инструмент `mgu-lampa` собирается `release/build.py` на Debian 12 (см. `release/README.md`);
публикация — только через `.github/workflows/release.yml` после тега `v*`.

## Диагностика на машине

- «Настройки → О приложении»: версии, состояние звука, uplink, сервиса и Lampa, номер сессии
  браузера, последняя ошибка, время работы, кнопка «Проверить звук» (тестовый сигнал).
- Журнал приложения — журнал OAP (loggingId `OALM`): смены режимов, события Lampa, ошибки
  Wi‑Fi и звука (пароли не пишутся никогда).
- Сервис: `journalctl -u mgu-lampa-backend -u mgu-lampa-wifi`, состояние
  `/run/mgu-lampa/status.json`, файлы `/var/opt/mgu-lampa/data/*.json|log`.

## Что проверено только на компьютере

Всё в эмуляторе и тестах работает с поддельным сервисом. На машине ещё не проверены: реальный
Chromium на ГУ, звук через динамики (CarLifeMedia), сигнал скорости `Vehicle2.statusCarSpeed2`,
кодировка долгого нажатия контроллера, Wi‑Fi через `mgu-uplink`, первая установка с перезагрузкой.
