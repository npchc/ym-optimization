# Changelog

Все заметные изменения в **YM Optimization** документируются в этом файле.

## [1.1.0] - 2026-11-28

### Добавлено
- **Уровень 1 (RAM & GPU v1.1):**
  - Нативное управление разрешением WebGL-канваса «Моей Волны» (`1400px` -> `360px` / `256px` / `512px`) и `useDynamicEnergy` / `enableYaspChunkTap` через `pulsesyncApi.setModSetting`.
  - Умный даунскейлер обложек `avatars.yandex.net` в списках треков и карточек (`100x100`/`200x200` без ухудшения полноэкранного плеера).
  - Мягкий фоновый троттлинг `setInterval` (>= 250 мс -> 3000 мс при неактивном окне).
  - Опциональный агрессивный режим ОЗУ: удаление скрытого `0x0` `iframe` Паспорта (`yandex.ru/user-id`) после авторизации.
  - Переключатели отключения телеметрии мода (`sendModAnonymizedMetrics`) и неиспользуемых сервисов (`Discord RPC`, `Яндекс Станция`, `Ynison`) с полным откатом при выключении.
- **Уровень 2 (Companion Launcher):**
  - Единая секция настроек флагов Electron/Chromium прямо в UI PulseSync (`launcherProfile`, `launcherV8HeapMB`, `launcherCacheMB`, `launcherDisableSiteIsolation`).
  - Скрипты `launcher/ym-turbo-launcher.ps1`, `launcher/install-shortcut.ps1`, `launcher/restore-shortcut.ps1` и тихий запуск через `launch-silent.vbs`.
- **Публикация и упаковка:**
  - Сборка `.pext`-пакета (`npm run pack:pext`), PNG-ассеты карточки PulseSync Store (`logo.png`, `banner.png`) и GitHub Actions release workflow.

## [1.0.0] - 2026-11-28

### Добавлено
- Первый релиз аддона оптимизации для PulseSync: отключение 34 `backdrop-filter: blur`, нативное управление `disableRendering` / `maxFPS` WebGL-воркера, фоновый троттлинг `requestAnimationFrame`, блокировка трекеров (`gtag`, `fbq`, `mc.yandex.ru/metrika`) и перетаскиваемый Performance HUD.
