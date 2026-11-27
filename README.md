# YM Optimization

<p align="center">
  <img src="./addon/Assets/banner.png" alt="YM Optimization Banner" width="760" />
</p>

Аддон оптимизации **GPU, CPU и RAM** для десктопного клиента **Яндекс Музыки** (работает поверх **PulseSync**), дополненный опциональным **Level 2 Companion Launcher** для флагов Chromium/V8 с единым управлением из интерфейса PulseSync.

---

## Зачем это нужно

Профайлинг официального Electron-клиента Яндекс Музыки (`v5.129.0`, Electron 38 / Chromium 140) на теме `Default` показал:
- `1400×1400 @ 60 FPS` WebGL-фон «Моей Волны» + **34 элемента с `backdrop-filter: saturate(1.8) blur(15px)`** и **45 CSS-анимаций** сжигают **32–68% 3D-движка GPU** и **83–142% одного ядра CPU** (даже без тяжёлых тем).
- Кросс-доменные трекинговые `iframe` (`gtag-1`, `fbq-1`, `mc.yandex.ru/metrika`) и скрытый `0×0` `iframe` Паспорта порождают отдельные `renderer`-процессы и съедают лишние **130–250 МБ ОЗУ**.

## Реальные замеры (Яндекс Музыка `5.129.0`, Electron 38, тема `Default`)

| Конфигурация | Working Set RAM | Private RAM | Процессы | GPU 3D | CPU (1 ядро, стац.) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Базовая (без аддона)** | 1274–1470 МБ | 791–1160 МБ | 7 (3 renderer) | **32–68%** | **84–142%** |
| **Уровень 1 (*Balanced*, `360px 15fps`) + Уровень 2 (`low_ram`)** | **1042 МБ** | **699 МБ** | **5 (1 renderer)** | **8.3%** | ~22% |
| **Уровень 1 (*Ultra*, `0% WebGL`) + Уровень 2 (`low_ram`)** | **985 МБ** | **671 МБ** | **5 (1 renderer)** | **0.1%** | **~12.5%** |
| **Уровень 1 (*Ultra*) + Уровень 2 (`no_gpu`)** | **822 МБ (-44%)** | **515 МБ (-50%)** | **5 (1 renderer)** | **0.1–0.9%** | ~12–20% |

## Что оптимизирует YM Optimization

### Уровень 1 — Аддон PulseSync (`.pext`, работает из коробки)
- **Нативный контроль WebGL-воркера «Моей Волны»:** уменьшение разрешения (`1400px` -> `360px` / `256px`), лимит FPS в активном окне (`15 FPS`) и полное выключение рендера (`0% GPU`) в фоне или в пресете *Ультра*.
- **GPU & Compositor Diet:** удаление 30+ `backdrop-filter: blur` слоёв поверх WebGL, упрощение фильтров и `content-visibility: auto` для списков треков.
- **Фоновый режим (Gaming Mode):** при сворачивании или потере фокуса заморозка CSS-анимаций, пауза/троттлинг `requestAnimationFrame` (`0–2 FPS`) и замедление фоновых `setInterval`. На воспроизведение звука (`AudioService`) не влияет.
- **Оптимизация ОЗУ:** блокировка трекинговых `iframe`/скриптов (`gtag`, `fbq`, `mc.yandex.ru/metrika`), даунскейл мелких обложек в списках (`100x100`/`200x200` без ухудшения полноэкранного плеера), опциональное удаление скрытого `0×0` `iframe` Паспорта и отключение неиспользуемых сервисов мода.
- **Чистый откат:** при выключении аддона или закрытии приложения все изменённые настройки мода возвращаются к исходным значениям.
- **Performance HUD:** компактная перетаскиваемая капсула с метриками (`Vibe WebGL`, `rAF`, `JS Heap`, `DOM`, `Trackers`, `Covers`).

### Уровень 2 — Companion Launcher (флаги Electron/V8, опционально)
Так как аддон внутри песочницы Chromium не может сам менять параметры запуска `.exe`, флаги Уровня 2 вынесены в открытый скрипт [`launcher/ym-turbo-launcher.ps1`](./launcher/ym-turbo-launcher.ps1), который **автоматически читает настройки из UI PulseSync** (`%APPDATA%\PulseSync\addons\ym-optimization\pulsesync.settings.json`):
- `--js-flags="--max-old-space-size=256 --optimize-for-size"`
- `--disk-cache-size` и `--media-cache-size`
- `--disable-site-isolation-trials --process-per-site`
- Профили: `balanced`, `low_ram`, `no_gpu` (`--disable-gpu`) и `off`.

---

## Установка

### 1. Установка аддона (Уровень 1)
1. Скачайте последний `ym-optimization-v*.pext` со страницы **[Releases](https://github.com/npchc/ym-optimization/releases)**.
2. Откройте **PulseSync Client** и просто **перетащите `.pext` файл в окно приложения** (или найдите **YM Optimization** в каталоге аддонов).
3. Включите аддон во вкладке **Аддоны** и выберите нужный профиль (*Сбалансированный*, *Ультра*, *Только в фоне* или *Ручной*).

### 2. Опционально: активация Уровня 2 (флаги Electron)
1. Скачайте папку `launcher/` из репозитория или `ym-optimization-launcher.zip` из релиза.
2. Запустите создание ярлыка на Рабочем столе (оригинальный ярлык не изменяется):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\launcher\install-shortcut.ps1
   ```
3. Запускайте Яндекс Музыку через созданный ярлык **«Яндекс Музыка (Optimized)»**. Профиль флагов и лимиты памяти меняются прямо в настройках **YM Optimization** внутри PulseSync (вступают в силу после перезапуска ЯМ).
4. Для удаления ярлыка:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\launcher\restore-shortcut.ps1
   ```

---

## Разработка и сборка

Требуется Node.js `>= 20`. Внешних npm-зависимостей нет.

```powershell
# Проверка синтаксиса
npm run check

# Сборка и установка в локальный PulseSync (%APPDATA%\PulseSync\addons\ym-optimization)
npm run install:addon

# Сборка релизного пакета dist/ym-optimization-v*.pext
npm run pack:pext
```

## Лицензия

Распространяется под лицензией **GNU GPL v3.0 or later** — см. [LICENSE](./LICENSE).
