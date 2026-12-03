'use strict';
// Lampa shell strings: Russian primary, English and German picked from the
// head-unit language (DECISIONS #4). Keyboard rows for the on-screen keyboard.
//
//   language(raw)         'de-DE' -> 'de', 'en_GB' -> 'en', anything else -> 'ru'
//   t(key, lang, args)    string for key in lang; falls back en -> ru -> key.
//                         {name} placeholders are filled from args.
//   has(key)              true when any language defines key
//   merge(table)          adds keys: {ru:{k:v},en:{..},de:{..}} or {k:{ru,en,de}}
//   keyboardRows(layout)  letter rows for 'ru' | 'en' | 'de' | 'sym'
//   DIGITS                the digit row shown above every layout
//   LAYOUTS               keyboard layouts known here
//   fromVehicle(app)      language of ctx.app.currentVehicleUnits (or the
//                         MGU_EMULATOR_LOCALE env in the emulator), normalised
//
// Keyboard rows for ru/en/de/symbols are copied from mgu-browser
// src/browser_locale.js keyboard() and drawChrome (MIT, Leon Pllana and
// contributors; see THIRD_PARTY_NOTICES.md).
//
// Keys owned by other modules (status_model.js, wifi_model.js) can be added
// by src/frontend/locale_keys_models.json. Its keys are baked into MODELS at
// the end of this file (the json is not part of the Store package) and, in the
// dev tree, the json itself is merged on top so edits show up at once.

const ru = {
    'app.title': 'Lampa',
    'common.back': 'Назад',
    'common.cancel': 'Отмена',
    'common.ok': 'OK',
    'common.close': 'Закрыть',
    'common.retry': 'Повторить',
    'common.unknown': '—',

    'home.watch': 'Смотреть',
    'home.resume': 'Продолжить',
    'home.wifi': 'Wi-Fi',
    'home.wifi.off': 'Не подключено',
    'home.wifi.joining': 'Подключение…',
    'home.wifi.unsupported': 'Недоступно',
    'home.wifi.noInternet': '{ssid} · нет интернета',
    'home.settings': 'Настройки',
    'home.settings.sub': 'Управление и сервер',
    'home.hint': 'Поворот — выбор · Нажатие — открыть · Долгое нажатие — назад',
    'home.close': 'Закрыть',

    'wifi.title': 'Wi-Fi',
    'wifi.scan': 'Обновить',
    'wifi.scanning': 'Поиск…',
    'wifi.prev': 'Назад',
    'wifi.next': 'Ещё',
    'wifi.page': '{n} из {total}',
    'wifi.state.online': 'В сети',
    'wifi.state.connected': 'Подключено',
    'wifi.state.joining': 'Подключение…',
    'wifi.state.off': 'Не подключено',
    'wifi.state.error': 'Ошибка подключения',
    'wifi.state.unsupported': 'Wi-Fi недоступен',
    'wifi.noNetwork': 'Сеть не выбрана',
    'wifi.signal': 'Сигнал {dbm} dBm',
    'wifi.ip': 'IP-адрес {ip}',
    'wifi.internet.ok': 'Интернет доступен',
    'wifi.internet.no': 'Нет доступа в интернет',
    'wifi.internet.checking': 'Проверка интернета…',
    'wifi.check': 'Проверить интернет',
    'wifi.reconnect': 'Подключить сохранённую',
    'wifi.forget': 'Забыть сеть',
    'wifi.secure': 'Защищена',
    'wifi.open': 'Открытая',
    'wifi.saved': 'Сохранена',
    'wifi.current': 'Подключено',
    'wifi.list.scanning': 'Поиск сетей…',
    'wifi.list.scanning.sub': 'Обычно около 10 секунд',
    'wifi.list.empty': 'Сети не найдены',
    'wifi.list.empty.sub': 'Включите точку доступа на телефоне и нажмите «Обновить»',
    'wifi.unsupported.sub': 'Нужен сервис mgu-uplink из MGU Store',
    'wifi.openNote': 'Открытые сети могут требовать MGU Store',

    'password.title': 'Пароль Wi-Fi',
    'password.network': 'Сеть',
    'password.placeholder': 'Введите пароль',
    'password.show': 'Показать',
    'password.hide': 'Скрыть',
    'password.connect': 'Подключить',
    'password.connecting': 'Подключение…',
    'password.count': '{n} симв. · нужно 8–63',
    'password.countOk': '{n} симв.',
    'password.ascii': 'Только латиница, цифры и символы',

    'kb.space': 'Пробел',
    'kb.layout.ru': 'АБВ',
    'kb.layout.en': 'ABC',
    'kb.layout.de': 'ÄBC',
    'kb.layout.sym': '#+=',

    'settings.title': 'Настройки',
    'settings.start': 'При запуске',
    'settings.start.menu': 'Меню',
    'settings.start.lampa': 'Сразу Lampa',
    'settings.server': 'Сервер',
    'settings.server.main': 'lampa.mx',
    'settings.server.mirror': 'Зеркало GitHub',
    'settings.zoom': 'Масштаб',
    'settings.axis': 'Поворот контроллера',
    'settings.axis.auto': 'Авто',
    'settings.axis.vertical': 'Вертикально',
    'settings.axis.horizontal': 'Горизонтально',
    'settings.drive': 'Видео в движении',
    'settings.drive.pause': 'Пауза',
    'settings.drive.audio': 'Только звук',
    'settings.drive.allow': 'Без ограничений',
    'settings.drive.pause.desc': 'Видео ставится на паузу с 3 км/ч. Каталог доступен всегда.',
    'settings.drive.audio.desc': 'С 3 км/ч изображение скрыто, звук продолжается.',
    'settings.drive.allow.desc': 'Видео не ограничивается. Только для пассажиров.',
    'settings.reset': 'Сбросить данные Lampa',
    'settings.reset.sub': 'Настройки, закладки, история',
    'settings.about': 'О приложении',
    'settings.about.sub': 'Версии, звук, диагностика',
    'settings.saveFailed': 'Не удалось сохранить настройки',

    'dialog.allow.title': 'Видео без ограничений?',
    'dialog.allow.body': 'Видео будет показываться и во время движения. Водителю нельзя смотреть видео за рулём — включайте только для пассажиров.',
    'dialog.allow.confirm': 'Включить',
    'dialog.reset1.title': 'Сбросить данные Lampa?',
    'dialog.reset1.body': 'Будут удалены настройки Lampa, закладки, история просмотра и добавленные плагины.',
    'dialog.reset1.confirm': 'Продолжить',
    'dialog.reset2.title': 'Точно сбросить?',
    'dialog.reset2.body': 'Это действие нельзя отменить.',
    'dialog.reset2.confirm': 'Сбросить',
    'dialog.reset.busy': 'Сброс…',
    'dialog.reset.done': 'Данные Lampa сброшены',
    'dialog.reset.failed': 'Не удалось сбросить данные',
    'dialog.reset.failedBody': 'Попробуйте ещё раз. Подробности — в «О приложении».',

    'about.title': 'О приложении',
    'about.versions': 'Версии',
    'about.app': 'Приложение Lampa',
    'about.runtime': 'Сервис mgu-lampa',
    'about.engine': 'Движок браузера',
    'about.chromium': 'Chromium',
    'about.kit': 'Kit',
    'about.experimental': 'экспериментальная',
    'about.status': 'Состояние',
    'about.audio': 'Звук',
    'about.uplink': 'Интернет (uplink)',
    'about.service': 'Сервис',
    'about.lampa': 'Lampa',
    'about.diag': 'Диагностика',
    'about.audioTest': 'Проверить звук',
    'about.audioTesting': 'Звук…',
    'diag.generation': 'Сессия браузера',
    'diag.lastError': 'Последняя ошибка',
    'diag.log': 'Журнал',
    'diag.uptime': 'Время работы',
    'diag.none': 'нет',

    'overlay.loading': 'Загрузка Lampa…',
    'overlay.starting': 'Сервис запускается…',
    'overlay.starting.sub': 'Обычно несколько секунд',
    'overlay.drive.pause.title': 'Видео на паузе',
    'overlay.drive.pause.body': 'Видео доступно только на стоянке. Каталог можно листать.',
    'overlay.drive.audio.title': 'Изображение скрыто',
    'overlay.drive.audio.body': 'Во время движения звук продолжается.',
    'overlay.drive.speed': '{speed} км/ч',
    'overlay.drive.unknown': 'Скорость неизвестна',
    'overlay.drive.back': 'К каталогу',
    'overlay.offsite': 'Вы вне Lampa',
    'overlay.offline.body': 'Подключитесь к Wi-Fi, например к точке доступа телефона.',

    'action.home': 'Меню',
    'action.back': 'К каталогу',
    'action.pause': 'Пауза'
};

const en = {
    'app.title': 'Lampa',
    'common.back': 'Back',
    'common.cancel': 'Cancel',
    'common.ok': 'OK',
    'common.close': 'Close',
    'common.retry': 'Retry',
    'common.unknown': '—',

    'home.watch': 'Watch',
    'home.resume': 'Resume',
    'home.wifi': 'Wi-Fi',
    'home.wifi.off': 'Not connected',
    'home.wifi.joining': 'Connecting…',
    'home.wifi.unsupported': 'Unavailable',
    'home.wifi.noInternet': '{ssid} · no internet',
    'home.settings': 'Settings',
    'home.settings.sub': 'Controls and server',
    'home.hint': 'Turn to select · Press to open · Long press to go back',
    'home.close': 'Close',

    'wifi.title': 'Wi-Fi',
    'wifi.scan': 'Refresh',
    'wifi.scanning': 'Scanning…',
    'wifi.prev': 'Back',
    'wifi.next': 'More',
    'wifi.page': '{n} of {total}',
    'wifi.state.online': 'Online',
    'wifi.state.connected': 'Connected',
    'wifi.state.joining': 'Connecting…',
    'wifi.state.off': 'Not connected',
    'wifi.state.error': 'Connection failed',
    'wifi.state.unsupported': 'Wi-Fi unavailable',
    'wifi.noNetwork': 'No network selected',
    'wifi.signal': 'Signal {dbm} dBm',
    'wifi.ip': 'IP address {ip}',
    'wifi.internet.ok': 'Internet available',
    'wifi.internet.no': 'No internet access',
    'wifi.internet.checking': 'Checking internet…',
    'wifi.check': 'Check internet',
    'wifi.reconnect': 'Connect saved network',
    'wifi.forget': 'Forget network',
    'wifi.secure': 'Secured',
    'wifi.open': 'Open',
    'wifi.saved': 'Saved',
    'wifi.current': 'Connected',
    'wifi.list.scanning': 'Looking for networks…',
    'wifi.list.scanning.sub': 'Usually about 10 seconds',
    'wifi.list.empty': 'No networks found',
    'wifi.list.empty.sub': 'Turn on your phone hotspot and select Refresh',
    'wifi.unsupported.sub': 'Needs the mgu-uplink service from MGU Store',
    'wifi.openNote': 'Open networks may need MGU Store',

    'password.title': 'Wi-Fi password',
    'password.network': 'Network',
    'password.placeholder': 'Enter password',
    'password.show': 'Show',
    'password.hide': 'Hide',
    'password.connect': 'Connect',
    'password.connecting': 'Connecting…',
    'password.count': '{n} chars · 8–63 needed',
    'password.countOk': '{n} chars',
    'password.ascii': 'Latin letters, digits and symbols only',

    'kb.space': 'Space',
    'kb.layout.ru': 'АБВ',
    'kb.layout.en': 'ABC',
    'kb.layout.de': 'ÄBC',
    'kb.layout.sym': '#+=',

    'settings.title': 'Settings',
    'settings.start': 'On start',
    'settings.start.menu': 'Menu',
    'settings.start.lampa': 'Open Lampa',
    'settings.server': 'Server',
    'settings.server.main': 'lampa.mx',
    'settings.server.mirror': 'GitHub mirror',
    'settings.zoom': 'Zoom',
    'settings.axis': 'Controller rotation',
    'settings.axis.auto': 'Auto',
    'settings.axis.vertical': 'Vertical',
    'settings.axis.horizontal': 'Horizontal',
    'settings.drive': 'Video while driving',
    'settings.drive.pause': 'Pause',
    'settings.drive.audio': 'Audio only',
    'settings.drive.allow': 'Unrestricted',
    'settings.drive.pause.desc': 'Video pauses from 3 km/h. Browsing always works.',
    'settings.drive.audio.desc': 'From 3 km/h the picture is hidden, audio continues.',
    'settings.drive.allow.desc': 'Video is not restricted. For passengers only.',
    'settings.reset': 'Reset Lampa data',
    'settings.reset.sub': 'Settings, bookmarks, history',
    'settings.about': 'About',
    'settings.about.sub': 'Versions, audio, diagnostics',
    'settings.saveFailed': 'Settings could not be saved',

    'dialog.allow.title': 'Allow video while driving?',
    'dialog.allow.body': 'Video will also play while the car is moving. The driver must never watch video while driving — turn this on for passengers only.',
    'dialog.allow.confirm': 'Turn on',
    'dialog.reset1.title': 'Reset Lampa data?',
    'dialog.reset1.body': 'Lampa settings, bookmarks, watch history and added plugins will be deleted.',
    'dialog.reset1.confirm': 'Continue',
    'dialog.reset2.title': 'Really reset?',
    'dialog.reset2.body': 'This cannot be undone.',
    'dialog.reset2.confirm': 'Reset',
    'dialog.reset.busy': 'Resetting…',
    'dialog.reset.done': 'Lampa data was reset',
    'dialog.reset.failed': 'Reset failed',
    'dialog.reset.failedBody': 'Try again. Details in About.',

    'about.title': 'About',
    'about.versions': 'Versions',
    'about.app': 'Lampa app',
    'about.runtime': 'mgu-lampa service',
    'about.engine': 'Browser engine',
    'about.chromium': 'Chromium',
    'about.kit': 'Kit',
    'about.experimental': 'experimental',
    'about.status': 'Status',
    'about.audio': 'Audio',
    'about.uplink': 'Internet (uplink)',
    'about.service': 'Service',
    'about.lampa': 'Lampa',
    'about.diag': 'Diagnostics',
    'about.audioTest': 'Test audio',
    'about.audioTesting': 'Playing…',
    'diag.generation': 'Browser session',
    'diag.lastError': 'Last error',
    'diag.log': 'Log',
    'diag.uptime': 'Uptime',
    'diag.none': 'none',

    'overlay.loading': 'Loading Lampa…',
    'overlay.starting': 'Service starting…',
    'overlay.starting.sub': 'Usually a few seconds',
    'overlay.drive.pause.title': 'Video paused',
    'overlay.drive.pause.body': 'Video is available only when parked. You can still browse.',
    'overlay.drive.audio.title': 'Picture hidden',
    'overlay.drive.audio.body': 'Audio continues while driving.',
    'overlay.drive.speed': '{speed} km/h',
    'overlay.drive.unknown': 'Speed unknown',
    'overlay.drive.back': 'Back to catalogue',
    'overlay.offsite': 'You left Lampa',
    'overlay.offline.body': 'Connect to Wi-Fi, for example your phone hotspot.',

    'action.home': 'Menu',
    'action.back': 'Back to catalogue',
    'action.pause': 'Pause'
};

const de = {
    'app.title': 'Lampa',
    'common.back': 'Zurück',
    'common.cancel': 'Abbrechen',
    'common.ok': 'OK',
    'common.close': 'Schließen',
    'common.retry': 'Wiederholen',
    'common.unknown': '—',

    'home.watch': 'Ansehen',
    'home.resume': 'Fortsetzen',
    'home.wifi': 'WLAN',
    'home.wifi.off': 'Nicht verbunden',
    'home.wifi.joining': 'Verbindet…',
    'home.wifi.unsupported': 'Nicht verfügbar',
    'home.wifi.noInternet': '{ssid} · kein Internet',
    'home.settings': 'Einstellungen',
    'home.settings.sub': 'Bedienung und Server',
    'home.hint': 'Drehen: wählen · Drücken: öffnen · Lang drücken: zurück',
    'home.close': 'Schließen',

    'wifi.title': 'WLAN',
    'wifi.scan': 'Aktualisieren',
    'wifi.scanning': 'Sucht…',
    'wifi.prev': 'Zurück',
    'wifi.next': 'Weitere',
    'wifi.page': '{n} von {total}',
    'wifi.state.online': 'Online',
    'wifi.state.connected': 'Verbunden',
    'wifi.state.joining': 'Verbindet…',
    'wifi.state.off': 'Nicht verbunden',
    'wifi.state.error': 'Verbindung fehlgeschlagen',
    'wifi.state.unsupported': 'WLAN nicht verfügbar',
    'wifi.noNetwork': 'Kein Netz gewählt',
    'wifi.signal': 'Signal {dbm} dBm',
    'wifi.ip': 'IP-Adresse {ip}',
    'wifi.internet.ok': 'Internet erreichbar',
    'wifi.internet.no': 'Kein Internetzugang',
    'wifi.internet.checking': 'Internet wird geprüft…',
    'wifi.check': 'Internet prüfen',
    'wifi.reconnect': 'Gespeichertes Netz',
    'wifi.forget': 'Netz entfernen',
    'wifi.secure': 'Gesichert',
    'wifi.open': 'Offen',
    'wifi.saved': 'Gespeichert',
    'wifi.current': 'Verbunden',
    'wifi.list.scanning': 'Netze werden gesucht…',
    'wifi.list.scanning.sub': 'Dauert meist etwa 10 Sekunden',
    'wifi.list.empty': 'Keine Netze gefunden',
    'wifi.list.empty.sub': 'Handy-Hotspot einschalten und "Aktualisieren" wählen',
    'wifi.unsupported.sub': 'Benötigt den Dienst mgu-uplink aus dem MGU Store',
    'wifi.openNote': 'Offene Netze brauchen evtl. den MGU Store',

    'password.title': 'WLAN-Passwort',
    'password.network': 'Netz',
    'password.placeholder': 'Passwort eingeben',
    'password.show': 'Anzeigen',
    'password.hide': 'Verbergen',
    'password.connect': 'Verbinden',
    'password.connecting': 'Verbindet…',
    'password.count': '{n} Zeichen · 8–63 nötig',
    'password.countOk': '{n} Zeichen',
    'password.ascii': 'Nur lateinische Buchstaben, Ziffern, Zeichen',

    'kb.space': 'Leerzeichen',
    'kb.layout.ru': 'АБВ',
    'kb.layout.en': 'ABC',
    'kb.layout.de': 'ÄBC',
    'kb.layout.sym': '#+=',

    'settings.title': 'Einstellungen',
    'settings.start': 'Beim Start',
    'settings.start.menu': 'Menü',
    'settings.start.lampa': 'Lampa öffnen',
    'settings.server': 'Server',
    'settings.server.main': 'lampa.mx',
    'settings.server.mirror': 'GitHub-Spiegel',
    'settings.zoom': 'Zoom',
    'settings.axis': 'Controller drehen',
    'settings.axis.auto': 'Auto',
    'settings.axis.vertical': 'Vertikal',
    'settings.axis.horizontal': 'Horizontal',
    'settings.drive': 'Video während der Fahrt',
    'settings.drive.pause': 'Pause',
    'settings.drive.audio': 'Nur Ton',
    'settings.drive.allow': 'Ohne Sperre',
    'settings.drive.pause.desc': 'Ab 3 km/h wird Video pausiert. Stöbern geht immer.',
    'settings.drive.audio.desc': 'Ab 3 km/h ist das Bild verdeckt, der Ton läuft weiter.',
    'settings.drive.allow.desc': 'Video wird nicht gesperrt. Nur für Mitfahrende.',
    'settings.reset': 'Lampa-Daten löschen',
    'settings.reset.sub': 'Einstellungen, Lesezeichen, Verlauf',
    'settings.about': 'Info',
    'settings.about.sub': 'Versionen, Ton, Diagnose',
    'settings.saveFailed': 'Einstellungen konnten nicht gespeichert werden',

    'dialog.allow.title': 'Video während der Fahrt?',
    'dialog.allow.body': 'Video läuft dann auch während der Fahrt. Wer fährt, darf kein Video ansehen — nur für Mitfahrende einschalten.',
    'dialog.allow.confirm': 'Einschalten',
    'dialog.reset1.title': 'Lampa-Daten löschen?',
    'dialog.reset1.body': 'Lampa-Einstellungen, Lesezeichen, Verlauf und hinzugefügte Plugins werden gelöscht.',
    'dialog.reset1.confirm': 'Weiter',
    'dialog.reset2.title': 'Wirklich löschen?',
    'dialog.reset2.body': 'Das lässt sich nicht rückgängig machen.',
    'dialog.reset2.confirm': 'Löschen',
    'dialog.reset.busy': 'Wird gelöscht…',
    'dialog.reset.done': 'Lampa-Daten gelöscht',
    'dialog.reset.failed': 'Löschen fehlgeschlagen',
    'dialog.reset.failedBody': 'Bitte erneut versuchen. Details unter Info.',

    'about.title': 'Info',
    'about.versions': 'Versionen',
    'about.app': 'Lampa-App',
    'about.runtime': 'Dienst mgu-lampa',
    'about.engine': 'Browser-Engine',
    'about.chromium': 'Chromium',
    'about.kit': 'Kit',
    'about.experimental': 'experimentell',
    'about.status': 'Status',
    'about.audio': 'Ton',
    'about.uplink': 'Internet (Uplink)',
    'about.service': 'Dienst',
    'about.lampa': 'Lampa',
    'about.diag': 'Diagnose',
    'about.audioTest': 'Ton testen',
    'about.audioTesting': 'Spielt…',
    'diag.generation': 'Browser-Sitzung',
    'diag.lastError': 'Letzter Fehler',
    'diag.log': 'Protokoll',
    'diag.uptime': 'Laufzeit',
    'diag.none': 'keiner',

    'overlay.loading': 'Lampa wird geladen…',
    'overlay.starting': 'Dienst startet…',
    'overlay.starting.sub': 'Dauert meist nur Sekunden',
    'overlay.drive.pause.title': 'Video pausiert',
    'overlay.drive.pause.body': 'Video nur im Stand. Stöbern geht weiterhin.',
    'overlay.drive.audio.title': 'Bild verdeckt',
    'overlay.drive.audio.body': 'Während der Fahrt läuft nur der Ton.',
    'overlay.drive.speed': '{speed} km/h',
    'overlay.drive.unknown': 'Geschwindigkeit unbekannt',
    'overlay.drive.back': 'Zum Katalog',
    'overlay.offsite': 'Außerhalb von Lampa',
    'overlay.offline.body': 'Mit einem WLAN verbinden, z. B. dem Handy-Hotspot.',

    'action.home': 'Menü',
    'action.back': 'Zum Katalog',
    'action.pause': 'Pause'
};

const TABLES = { ru: ru, en: en, de: de };
const LANGS = ['ru', 'en', 'de'];

// Keyboard rows (mgu-browser browser_locale.js keyboard(), symbols from
// chromium_frontend.js drawKeyboard()).
const ROWS = {
    ru: ['йцукенгшщз', 'фывапролдж', 'ячсмитьбю', 'ёхъэ.-/:'],
    en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '.-/:@_?!'],
    de: ['qwertzuiop', 'asdfghjkl', 'yxcvbnm', 'äöüß.-/:'],
    sym: ['.,:;!?@#', '%&=+_-~$', '/\\|()[]{}', '<>*\'"^']
};
const DIGITS = '1234567890';
const LAYOUTS = ['ru', 'en', 'de', 'sym'];

function language(raw) {
    const s = String(raw == null ? '' : raw).toLowerCase().replace(/_/g, '-');
    if (/^de(-|$)/.test(s)) return 'de';
    if (/^en(-|$)/.test(s)) return 'en';
    return 'ru';
}

function fromVehicle(app) {
    let value;
    try { value = app && app.currentVehicleUnits && app.currentVehicleUnits.getLanguage(); } catch (e) { value = null; }
    return language(value || process.env.MGU_EMULATOR_LOCALE || 'ru');
}

function fill(s, args) {
    if (!args) return s;
    return s.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) => (Object.prototype.hasOwnProperty.call(args, name) && args[name] != null ? String(args[name]) : m));
}

function lookup(key, lang) {
    const own = TABLES[lang];
    if (own && Object.prototype.hasOwnProperty.call(own, key)) return own[key];
    if (Object.prototype.hasOwnProperty.call(en, key)) return en[key];
    if (Object.prototype.hasOwnProperty.call(ru, key)) return ru[key];
    return null;
}

function t(key, lang, args) {
    const k = String(key == null ? '' : key);
    const s = lookup(k, TABLES[lang] ? lang : language(lang));
    return fill(s == null ? k : s, args);
}

function has(key) { return LANGS.some((l) => Object.prototype.hasOwnProperty.call(TABLES[l], key)); }

function merge(table) {
    if (!table || typeof table !== 'object') return 0;
    let n = 0;
    const put = (lang, key, value) => {
        if (!TABLES[lang] || typeof value !== 'string') return;
        TABLES[lang][key] = value; n++;
    };
    const keys = Object.keys(table);
    const byLang = keys.length && keys.every((k) => LANGS.indexOf(k) >= 0);
    if (byLang) keys.forEach((lang) => Object.keys(table[lang] || {}).forEach((key) => put(lang, key, table[lang][key])));
    else keys.forEach((key) => { const v = table[key]; if (v && typeof v === 'object') LANGS.forEach((lang) => put(lang, key, v[lang])); });
    return n;
}

function keyboardRows(layout) { return (ROWS[layout] || ROWS.en).slice(); }

// BEGIN locale_keys_models (baked from src/frontend/locale_keys_models.json; the json is not
// shipped to the car, so the keys live here too. Regenerate: node tools/bake_locale.js)
const MODELS = {
    "action.check": {"ru":"Проверить","en":"Check","de":"Prüfen"},
    "action.close": {"ru":"Закрыть","en":"Close","de":"Schließen"},
    "action.mainServer": {"ru":"lampa.mx","en":"lampa.mx","de":"lampa.mx"},
    "action.mirror": {"ru":"Зеркало","en":"Mirror","de":"Spiegel"},
    "action.ok": {"ru":"OK","en":"OK","de":"OK"},
    "action.reload": {"ru":"Повторить","en":"Reload","de":"Neu laden"},
    "action.restart": {"ru":"Перезапустить","en":"Restart","de":"Neu starten"},
    "action.retry": {"ru":"Повторить","en":"Retry","de":"Wiederholen"},
    "action.return": {"ru":"Вернуться в Lampa","en":"Back to Lampa","de":"Zurück zu Lampa"},
    "action.wifi": {"ru":"Wi-Fi","en":"Wi-Fi","de":"WLAN"},
    "chip.checking": {"ru":"Проверка сети…","en":"Checking network…","de":"Netz wird geprüft…"},
    "chip.noHttps": {"ru":"Интернет недоступен","en":"Internet unreachable","de":"Internet nicht erreichbar"},
    "chip.offline": {"ru":"Нет интернета","en":"No Internet","de":"Kein Internet"},
    "chip.online": {"ru":"В сети","en":"Online","de":"Online"},
    "chip.serviceFailed": {"ru":"Сервис не запустился","en":"Service failed","de":"Dienst gestört"},
    "chip.serviceMissing": {"ru":"Сервис не установлен","en":"Service not installed","de":"Dienst nicht installiert"},
    "chip.starting": {"ru":"Сервис запускается…","en":"Service starting…","de":"Dienst startet…"},
    "chip.wifi": {"ru":"Wi-Fi: {ssid}","en":"Wi-Fi: {ssid}","de":"WLAN: {ssid}"},
    "drive.detailAudio": {"ru":"Изображение скрыто, звук продолжается.","en":"The picture is hidden, the sound continues.","de":"Das Bild ist ausgeblendet, der Ton läuft weiter."},
    "drive.detailPause": {"ru":"Воспроизведение приостановлено. Каталог можно листать.","en":"Playback is paused. You can still browse the catalogue.","de":"Wiedergabe angehalten. Der Katalog bleibt verfügbar."},
    "drive.title": {"ru":"Видео доступно только на стоянке","en":"Video is available only when parked","de":"Video nur im Stand verfügbar"},
    "status.bootTimeout": {"ru":"Сервер Lampa не отвечает","en":"The Lampa server does not answer","de":"Der Lampa-Server antwortet nicht"},
    "status.bootTimeoutDetail": {"ru":"Повторите или откройте зеркало","en":"Try again or open the mirror","de":"Erneut versuchen oder den Spiegel öffnen"},
    "status.bootTimeoutNoNetwork": {"ru":"Lampa не видит сеть","en":"Lampa reports no network","de":"Lampa meldet kein Netz"},
    "status.engineMissing": {"ru":"Установите «Browser Chromium engine» из источника pllanaio/mgu-browser","en":"Install “Browser Chromium engine” from the pllanaio/mgu-browser source","de":"„Browser Chromium engine“ aus der Quelle pllanaio/mgu-browser installieren"},
    "status.failedDetail": {"ru":"Подробности — в настройках, раздел «О приложении».","en":"Details in Settings, section About.","de":"Details in den Einstellungen, Bereich Info."},
    "status.fault": {"ru":"Ошибка браузера","en":"Browser error","de":"Browserfehler"},
    "status.faultDetail": {"ru":"Браузер Lampa аварийно завершился. Перезапустите его.","en":"The Lampa browser crashed. Restart it.","de":"Der Lampa-Browser ist abgestürzt. Neu starten."},
    "status.loading": {"ru":"Загрузка Lampa…","en":"Loading Lampa…","de":"Lampa wird geladen…"},
    "status.noHttps": {"ru":"Сайты не открываются","en":"Websites do not open","de":"Websites laden nicht"},
    "status.offline": {"ru":"Нет интернета","en":"No Internet","de":"Kein Internet"},
    "status.offlineDetail": {"ru":"Подключитесь к Wi-Fi, чтобы смотреть Lampa","en":"Connect to Wi-Fi to use Lampa","de":"Mit einem WLAN verbinden, um Lampa zu nutzen"},
    "status.offsite": {"ru":"Вы вне Lampa","en":"You left Lampa","de":"Sie haben Lampa verlassen"},
    "status.probeDetail": {"ru":"Wi-Fi подключён, но интернета нет. Проверьте мобильные данные на телефоне.","en":"Wi-Fi is connected but there is no Internet. Check the phone's mobile data.","de":"WLAN verbunden, aber kein Internet. Mobile Daten am Telefon prüfen."},
    "status.serviceFailed": {"ru":"Сервис не запустился","en":"The service did not start","de":"Der Dienst ist nicht gestartet"},
    "status.serviceMissing": {"ru":"Сервис Lampa не найден","en":"Lampa service not found","de":"Lampa-Dienst nicht gefunden"},
    "status.serviceMissingDetail": {"ru":"Установите Lampa из MGU Store и перезагрузите ГУ","en":"Install Lampa from MGU Store and restart the head unit","de":"Lampa aus dem MGU Store installieren und die Head Unit neu starten"},
    "status.starting": {"ru":"Сервис запускается…","en":"Starting the service…","de":"Dienst wird gestartet…"},
    "status.waitingApp": {"ru":"Нужна перезагрузка ГУ","en":"Restart the head unit","de":"Head Unit neu starten"},
    "status.waitingAppDetail": {"ru":"Перезапустите головное устройство (ГУ), затем откройте Lampa снова","en":"Restart the head unit, then open Lampa again","de":"Head Unit neu starten und Lampa erneut öffnen"},
    "wifi.err.generic": {"ru":"Не удалось подключиться","en":"Could not connect","de":"Verbindung fehlgeschlagen"},
    "wifi.err.notFound": {"ru":"Сеть не найдена","en":"Network not found","de":"Netz nicht gefunden"},
    "wifi.err.openNeedsStore": {"ru":"Открытые сети подключайте через MGU Store","en":"Connect open networks in MGU Store","de":"Offene Netze bitte im MGU Store verbinden"},
    "wifi.err.password": {"ru":"Неверный пароль","en":"Wrong password","de":"Falsches Passwort"},
    "wifi.err.pskFormat": {"ru":"Пароль: 8–63 латинских символа","en":"Password: 8–63 Latin characters","de":"Passwort: 8–63 lateinische Zeichen"},
    "wifi.err.timeout": {"ru":"Не удалось подключиться за 40 с","en":"Could not connect within 40 s","de":"Keine Verbindung innerhalb von 40 s"},
    "wifi.err.uplink": {"ru":"Служба Wi-Fi (mgu-uplink) недоступна","en":"The Wi-Fi service (mgu-uplink) is not available","de":"Der WLAN-Dienst (mgu-uplink) ist nicht verfügbar"},
    "wifi.open": {"ru":"Открытая","en":"Open","de":"Offen"},
    "wifi.secure": {"ru":"Защищена","en":"Secured","de":"Gesichert"},
    "wifi.state.connected": {"ru":"Подключено","en":"Connected","de":"Verbunden"},
    "wifi.state.connecting": {"ru":"Подключение…","en":"Connecting…","de":"Verbinde…"},
    "wifi.state.failed": {"ru":"Не удалось подключиться","en":"Could not connect","de":"Verbindung fehlgeschlagen"},
    "wifi.state.idle": {"ru":"Wi-Fi","en":"Wi-Fi","de":"WLAN"},
    "wifi.state.list": {"ru":"Выберите сеть","en":"Choose a network","de":"Netz auswählen"},
    "wifi.state.password": {"ru":"Введите пароль","en":"Enter the password","de":"Passwort eingeben"},
    "wifi.state.scanning": {"ru":"Поиск сетей… (~9 с)","en":"Searching for networks… (~9 s)","de":"Suche nach Netzen… (~9 s)"}
};
// END locale_keys_models
merge(MODELS);
// In the dev tree the json may be newer than the baked copy; it wins when present.
try { merge(require("./locale_keys_models.json")); } catch (e) { /* not shipped */ }

module.exports = { t, has, merge, language, fromVehicle, keyboardRows, DIGITS, LAYOUTS, LANGS, TABLES };
