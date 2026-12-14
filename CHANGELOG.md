# Changelog

All notable changes to **Cookidoo for Homey** (`com.gb.bimby`). Newest first.
The App Store shows the short version of each entry from `.homeychangelog.json`, in every app language.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow [Semantic Versioning](https://semver.org/).

## [0.2.2] – 2026-12-14

Fixes from the first App Store certification review.

### Changed
- App Store text (`README*.txt`) shortened to two plain paragraphs in every language, without setup steps or technical detail.
- App description (`app.json`) is now a one-line tagline: “Bring your Thermomix kitchen into your smart home.”
- App image: removed the black bar along the bottom edge so it fills the full frame.

## [0.2.1] – 2026-11-30

### Changed
- Thermomix TM7 live status is no longer marked experimental. It's confirmed working on real machines.
- Quieter diagnostics log: removed the temporary lines added while verifying pushes and ingredient icons (raw push payloads, per-recipe icon counts, data-shape samples).

### Documentation
- README: install straight from the Homey App Store test link; developer setup folded into a collapsible section.

## [0.2.0] – 2026-11-30

### Added
- **Translations:** 🇩🇪 German, 🇫🇷 French, 🇮🇹 Italian (says “Bimby”), 🇳🇱 Dutch and 🇪🇸 Spanish, alongside 🇬🇧 English. Covers flow cards, capabilities, device settings, pairing, error messages, global flow tokens, the app settings page, all three widgets and the App Store text. The app follows the Homey language and falls back to English for anything missing.
- `GET /i18n` API route (app and widgets) serving the settings-page and widget dictionaries from `locales/ui/<lang>.json`.
- App Store description per language (`README.<lang>.txt`).
- Homey Community topic linked from the App Store page ([162496](https://community.homey.app/t/162496)).

### Documentation
- README: banner, badges, available-language flags and a Translations section. Removed the roadmap line about replacing the app photos.

## [0.1.0] – 2026-11-20

First test release on the Homey App Store.

### Added
- **Cookidoo account at app level:** sign in once from the app settings, or on the way while adding a Thermomix. Sign in again or log out from the Account tab. Country and language picked at sign-in, so any Cookidoo country works.
- **Shopping list:** flow triggers when an item is added or ticked and when the list is empty; conditions for an item being on the list and the item count; actions to add, tick and remove items, add or remove a recipe's ingredients, clear the list and read the list as text (Advanced Flow).
- **Meal plan:** today's and tomorrow's meal, meals this week, a daily “meal planned for today” trigger at a time you choose, a trigger when the plan changes and an action to plan a recipe on a day.
- **Subscription:** type (premium, trial or free) and days left, with a reminder trigger before it ends.
- **Global flow tokens** for items left, additional purchases, today's and tomorrow's meal, meals this week and subscription.
- **Thermomix TM7 device** with live status pushed from the machine: state, recipe, step, time left, bowl temperature and appliance messages; triggers for cooking started, paused, resumed, step changed, almost done, finished and message received; “Reconnect live status” maintenance action.
- **App settings page** with Today, List, Week, TM7 and Account tabs in its own design language (Leaf green, Ember orange): recipe photos and ingredient icons, recipes folded by default (tap the photo, name or arrow to open), confirmation before deleting, undo after ticking, live in-place updates and a live cooking countdown.
- **Three dashboard widgets:** shopping list, meal plan and Thermomix timer, with dark mode and mini mock-up previews in the widget picker.
- **Adaptive sync:** checks Cookidoo every 5 minutes by default (1–30 min selectable), every minute while the settings page or a widget is open, less often at night (every 30 min, 23:00–06:00), and subscription and machines every 6 hours. Changes made from Homey apply straight away.
- MIT licence, App Store description (`README.txt`) and changelog.

### Development history (before 0.1.0)
- **2026-11-19:** initial SDK3 scaffold, ported from the Python [`cookidoo-api`](https://github.com/miaucl/cookidoo-api) (MIT) behind Home Assistant's Cookidoo integration; app id renamed to `com.gb.bimby`.
- **2026-11-20:** recropped app image; non-blocking account start-up so pairing finishes; account moved from a device into the app with one-step TM7 pairing (only TM7s listed); fixed subscription mapping (`REGULAR` = premium); full 7-day week view; settings page styles made robust against Homey's own CSS; ingredient icons built from the `ingredient_ref` number so every recipe (including your own) shows them; push registration done once.

[0.2.2]: https://github.com/goncalb/bimby/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/goncalb/bimby/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/goncalb/bimby/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/goncalb/bimby/releases/tag/v0.1.0
