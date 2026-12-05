# Lampa (mgu-lampa)

Приложение **«Lampa»** (`lampa`) показывает [Lampa](http://lampa.mx/) во весь
центральный экран BMW iDrive 7 (1920×720). Управление — контроллером iDrive
(поворот, наклон, нажатие, долгое нажатие = «назад») и касанием. Видео
воспроизводится встроенным плеером Lampa со звуком. Есть простое меню и экран Wi‑Fi.

Состав репозитория:

- приложение `lampa` (плитка «Lampa») — интерфейс на Node 8 и app‑kit;
- служебный инструмент `mgu-lampa` — Chromium‑бэкенд (через общий движок
  `mgu-browser-engine`) и Wi‑Fi‑брокер поверх официального `mgu-uplink`.

> Контент не входит в приложение. Lampa загружается с сайта lampa.mx во время
> работы; никакие плагины, парсеры, источники или торрент‑функции не
> устанавливаются и не настраиваются заранее. В движении видео по умолчанию
> ставится на паузу (настройка «Видео в движении»: пауза / только звук / без
> ограничений; последний вариант — только для пассажиров).

## Установка через MGU Store

1. В MGU Store добавьте источники **`pllanaio/mgu-browser` (Releases)** и
   **`usbkrapal/mgu-lampa` (Releases)**. Официальный источник Store оставьте включённым.
2. Установите **«Lampa»**. Store сам поставит зависимости: движок Chromium,
   `mgu-uplink`, `mgu-render`, `mgu-deploy` и сервис `mgu-lampa`.
3. Согласитесь на перезагрузку головного устройства (нужна один раз после
   первой установки).
4. Откройте «Lampa». Если нет интернета — зайдите в «Wi‑Fi».

Версия 0.1.1 — **экспериментальная**. В машине проверены: подключение к Wi‑Fi и открытие
lampa.mx. Звук через динамики ещё не проверен. Версии и состояние звука видны в
«Настройки → О приложении».

**Что нового в 0.1.1.** Прокрутка пальцем стала плавной: ряды и страницы двигаются за пальцем
1:1 и останавливаются вместе с ним. Раньше свайп превращался в «колесо мыши», а Lampa
обрабатывает колесо не чаще раза в 200 мс одним шагом с анимацией, поэтому всё двигалось
рывками и с задержкой, а вертикальный свайп в правой половине экрана не работал вовсе.
Свайп вправо в начале ряда больше не выводит из Lampa.

## Известные ограничения

Lampa работает в общем движке `mgu-browser-engine` 0.1.0 (Chromium 156 из Debian). Видео и звук
декодируются программно, без аппаратного ускорения. Чего этот движок не умеет, приложение
исправить не может:

| Что | Что видно | Что делать |
|---|---|---|
| Видео **HEVC / H.265** (часто 4K, HDR, часть торрент‑рипов) | звук идёт, а изображения нет; ошибки Lampa не показывает | приложение через несколько секунд показывает подсказку «Видео HEVC не поддерживается»; выберите другой источник или качество (H.264, VP9, AV1) |
| Звук **AC‑3 / E‑AC‑3 (Dolby Digital)**, также DTS | картинка идёт, а звука нет; ошибки нет | приложение показывает «Звук AC‑3/Dolby не поддерживается» (только для фильмов длиннее 5 минут); выберите другую озвучку или источник с AAC/Opus/MP3 |
| **DRM**: Widevine, PlayReady, FairPlay | защищённое видео не запускается | не поддерживается: в движке нет модуля Widevine. Сайт lampa.mx открывается по http, поэтому EME там недоступен совсем |
| **HLS** (`.m3u8`) встроенным плеером Chromium | играет, но остаётся в самом низком качестве | плееры на hls.js/dash.js (их использует Lampa и большинство источников) работают полностью |
| **https://lampa.mx** | ошибка TLS (`ERR_SSL_VERSION_OR_CIPHER_MISMATCH`) — проблема сервера, не машины | по умолчанию используется `http://lampa.mx/`; зеркало `https://yumata.github.io/lampa/` (настройка «Сервер») работает по https |
| Тяжёлое видео (1080p с высоким битрейтом, AV1, например в YouTube) | может подтормаживать | всё декодируется процессором ГУ; выберите качество 720p или ниже |

Поддерживаются: H.264 (до High 10‑bit), VP8, VP9, AV1; AAC, HE‑AAC, MP3, Opus, Vorbis, FLAC;
контейнеры MP4, WebM, MKV, MPEG‑TS (через MSE).

## Разработка (macOS / Linux)

```sh
python3 tools/fetch_kit.py      # скачивает и проверяет закреплённый app-kit в .kit/
npm test                        # node test/run.js — работает на Node 8.16.2 и новее
node dev/emu.js --fake          # эмулятор + поддельный сервис: http://localhost:8077/?panel=bottom
node tools/vendor_check.js      # проверка неизменённых файлов из mgu-browser
```

Подробности (клавиши эмулятора, сценарии `FAKE_*`, настоящий Chromium, сборка пакета,
диагностика) — в [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

Весь код, исполняемый на устройстве, должен работать на **Node 8.16.2**
(без `?.`, `??`, полей классов, ESM, object spread, `Array.prototype.flat`,
`fs.rmSync`, рекурсивного `mkdirSync`). Это проверяет `test/syntax_node8.test.js`.

Обновление файлов из mgu-browser: `node tools/vendor_backend.js <checkout mgu-browser>`.

## Лицензия

MIT (см. `LICENSE`). Сторонние компоненты и их лицензии — в `THIRD_PARTY_NOTICES.md`.

---

## English

**Lampa** (app id `lampa`) shows [Lampa](http://lampa.mx/) full
screen on the BMW iDrive 7 centre display, driven by the iDrive controller
(rotate, tilt, press, long press = back) and touch, with HTML5 video and audio.
It has a minimal native home screen and a Wi‑Fi screen. The runtime tool
`mgu-lampa` runs Chromium (from the shared `mgu-browser-engine`) and a Wi‑Fi
broker on top of the official `mgu-uplink`.

No content is included. Lampa is loaded from lampa.mx at run time; no plugins,
parsers, sources or torrent features are pre-installed or pre-configured.
While driving, video pauses by default (setting "Video while driving":
pause / audio only / allow; allow is meant for passengers only).

### Install (MGU Store)

1. Add the sources **`pllanaio/mgu-browser` (Releases)** and
   **`usbkrapal/mgu-lampa` (Releases)**; keep the official Store source enabled.
2. Install **Lampa**. The Store installs the engine, uplink, render, deploy and
   the `mgu-lampa` tool.
3. Accept the head-unit reboot request (needed once after the first install).
4. Open Lampa → Wi‑Fi if you are offline.

Version 0.1.1 is **experimental**: Wi‑Fi and lampa.mx are verified in a car; speaker audio is
not yet. 0.1.1 makes finger scrolling smooth: drags are sent as touch events, so Lampa moves rows
and pages 1:1 with the finger (before, they were wheel steps, which Lampa throttles to one
animated step per 200 ms), and a right swipe at a row's start no longer leaves Lampa. Settings → About shows versions and audio state.

### Known limitations

The shared engine (`mgu-browser-engine` 0.1.0, Debian Chromium 156) decodes in software and has
**no HEVC/H.265** (sound but no picture), **no AC-3/E-AC-3/DTS** (picture but no sound) and **no
DRM** (no Widevine/PlayReady). Neither fails with an error: the app detects a playing video
without picture or (for films over 5 minutes) without sound and shows a hint to pick another
source or audio track. Native HLS stays at the lowest quality; hls.js/dash.js players work.
`https://lampa.mx` has a broken TLS setup on the server side, so the default is `http://lampa.mx/`
(the mirror `https://yumata.github.io/lampa/` works over https). Details in the Russian section.

### Development

```sh
python3 tools/fetch_kit.py      # download + verify the pinned app kit into .kit/
npm test                        # node test/run.js (Node 8.16.2 and current Node)
node dev/emu.js --fake          # emulator + fake service: http://localhost:8077/?panel=bottom
node tools/vendor_check.js      # verify verbatim mgu-browser files
```

Details (emulator keys, `FAKE_*` scenarios, real Chromium, packaging) are in
`docs/DEVELOPMENT.md` (Russian).

### License

MIT (see `LICENSE`). Third-party code and licenses: `THIRD_PARTY_NOTICES.md`.
