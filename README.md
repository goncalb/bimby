<p align="center">
  <img src="assets/images/xlarge.jpg" alt="Cookidoo for Homey" width="100%">
</p>

<h1 align="center">Cookidoo for Homey</h1>

<p align="center">
  <a href="https://homey.app/en-ch/app/com.gb.bimby/test/"><img src="https://img.shields.io/badge/Homey-Test%20release-2E9E6A?logo=homey&logoColor=white" alt="Homey App Store (test)"></a>
  <a href="https://community.homey.app/t/162496"><img src="https://img.shields.io/badge/Community-topic-E8743B" alt="Homey Community topic"></a>
  <img src="https://img.shields.io/badge/version-0.2.1-blue" alt="Version 0.2.1">
  <img src="https://img.shields.io/badge/SDK-3-555" alt="Homey SDK3">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/changelog-0.2.1-lightgrey" alt="Changelog"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-green" alt="MIT licence"></a>
</p>

<p align="center">
  <b>Available in</b><br>
  🇬🇧 English · 🇩🇪 Deutsch · 🇫🇷 Français · 🇮🇹 Italiano · 🇳🇱 Nederlands · 🇪🇸 Español
</p>

<p align="center">
  <a href="https://homey.app/en-ch/app/com.gb.bimby/test/"><b>Install on Homey Pro (test version) →</b></a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><b>What's new (changelog)</b></a>
</p>

<p align="center">
  <sub>The app follows your Homey language. Your Cookidoo country and recipe language are chosen separately when you sign in, so any Cookidoo country works.</sub>
</p>

---

## About (`bimby`)

A Homey Pro app (SDK3) that brings **Cookidoo**, the Thermomix recipe platform, into Homey: the shopping list, the weekly meal plan, subscription status and, for the **Thermomix TM7**, live cooking status (state, recipe, step, time left, bowl temperature and appliance messages).

> **Status: test release (0.2.1).** The Cookidoo side uses an unofficial, reverse-engineered API. TM7 live status is confirmed working on real machines.
> Not affiliated with, endorsed by or supported by Vorwerk. Cookidoo, Thermomix and Bimby are trademarks of Vorwerk.

App id: `com.gb.bimby` · Homey compatibility `>=12.3.0` (needed for widgets) · Homey Pro only (`platforms: ["local"]`).

---

## Contents

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Devices and capabilities](#devices-and-capabilities)
- [Flow cards](#flow-cards)
- [Settings](#settings)
- [App settings page](#app-settings-page)
- [Dashboard widgets](#dashboard-widgets)
- [Install](#install)
- [Project structure](#project-structure)
- [Security and privacy notes](#security-and-privacy-notes)
- [Known limitations and risks](#known-limitations-and-risks)
- [Translations](#translations)
- [Changelog](#changelog)
- [Roadmap](#roadmap)
- [Sources of inspiration and information](#sources-of-inspiration-and-information)
- [Credits and licences](#credits-and-licences)

---

## What it does

| Area | Features |
|---|---|
| Account | One Cookidoo sign-in per Homey, owned by the app (not a device). Sign in while adding a Thermomix or from the app settings page; sign in again or log out there. |
| Shopping list | App-level flow cards and global tokens. Triggers when items are added or checked off, or when the list becomes empty. Add, check off and remove items, add or remove a recipe's ingredients, clear the list, read the list as text (Advanced Flow). |
| Meal plan | Today's and tomorrow's meal, meals in the next 7 days. A daily "meal planned for today" trigger at a time you choose, a trigger when the plan changes, and an action to plan a recipe on a day. |
| Subscription | Type (premium / trial / free) and days left, with a warning trigger. |
| Thermomix TM7 | One device per TM7. Live status pushed from the machine: cooking started, paused, resumed or finished, step changed, almost done, appliance messages. Each comes with tokens for flows. |
| Homey UI | A tabbed app settings page (overview, shopping list, week, Thermomix, account) and three dashboard widgets. |

Example flows:
- *Thermomix: almost done* → preheat the oven / flash the kitchen lights.
- *Thermomix: appliance message received* → announce `body` on the speakers.
- *Meal planned for today (07:30)* → send a push with `recipe` and `url`.
- *Leaving the supermarket zone* + *shopping list has more than 0 items* → notify with **Get the shopping list as text**.
- Voice or a button: **Add `[item]` to additional purchases**.

## How it works

```
                 ┌───────────── Homey Pro ──────────────────────────────┐
 Cookidoo cloud  │  app.js → lib/CookidooAccount (one account per Homey) │
  (REST, OAuth2) │   ├─ CookidooClient ── poll every 90 s ──► app flow   │
◄────────────────┼───┤                         cards + global tokens     │
                 │   └─ RemoteMonitoring (FCM push receiver)             │
 Firebase (FCM)  │          │ cook-state messages                        │
─────────────────┼──────────┘                                            │
                 │  drivers/thermomix (one device per TM7) ◄── activity  │
                 │  settings/ (tabbed page) · widgets/ · api.js          │
                 └──────────────────────────────────────────────────────┘
```

- **Login:** OAuth2 authorization code with PKCE against Vorwerk's CIAM. The client signs in with your email and password, captures the code from the `com.vorwerk.cookidoo://code-grant` redirect, then exchanges it for tokens. Access tokens last about 12 h and are refreshed automatically. If a refresh fails, the stored password is used to sign in again. The client id and redirect URI are the public identifiers of the Cookidoo Android app, so no client secret is involved.
- **Endpoint discovery:** each Cookidoo service publishes a `.well-known/home` HAL document. The client resolves the live paths from it and falls back to known defaults per relation.
- **Sync (adaptive):** one `GET shopping/{lang}` call returns recipes, ingredients and additional items; it runs together with the weekly plan call.
  - Default every **5 minutes** (choose 1–30 min in the app settings); **every minute** while the settings page or a widget is open; at most **every 30 minutes** at night (23:00–06:00, optional).
  - Subscription and the machine list only every **6 hours**.
  - Anything changed from Homey syncs immediately, and the "Synced" chip on the settings page syncs on tap.
  - About 25–30 calls an hour instead of ~180 with Home Assistant's fixed 90 s.
- **Live TM7 status:** Cookidoo has no endpoint for the current cook state. The appliance pushes it to the Cookidoo app as a Firebase Cloud Messaging data message. The app gets its own FCM token for the Cookidoo Firebase project (via `@eneris/push-receiver`) and registers it with the remote-monitoring backend (`rmi:register-token`). It then decodes each incoming message into state, recipe, step, remaining time and temperatures. TM6 and TM5 don't report cook state.

## Devices and capabilities

There is **one device type: Thermomix TM7**. The Cookidoo account isn't a device; it belongs to the app.

**Adding a Thermomix** is one flow: *Add device › Cookidoo › Thermomix TM7*.
- Not signed in yet → choose country and language, sign in, then pick your TM7.
- Already signed in (a second machine, or you signed in from the app settings) → it skips straight to the list of machines.
- Only TM7s are listed, because only the TM7 sends live status. TM5/TM6 on the account are shown, labelled "No live status", in the app settings page.

Homey draws the device page from these capabilities. Every custom capability gets automatic flow cards: `<id>_changed` for number, enum and string, and `<id>_true` / `<id>_false` for booleans.

| Capability | Type | Notes |
|---|---|---|
| `thermomix_state` | enum | `idle`, `running`, `paused`, `done`, `acknowledged`, `stale` |
| `thermomix_recipe`, `thermomix_step` | string | From the push payload |
| `thermomix_remaining` | number (min) | Insights on |
| `measure_temperature` | number (°C) | Bowl temperature. A system capability, so it comes with its own cards |
| `thermomix_target_temperature` | number (°C) | Read-only on purpose. `target_temperature` would draw a control Homey can't act on |
| `thermomix_message` | string | Latest appliance message |
| `alarm_thermomix_attention` / `alarm_thermomix_done` | boolean | The "done" alarm clears itself after a configurable time |
| `thermomix_online` | boolean | `false` when the state goes stale |
| `button.reregister` | button | Maintenance action: reconnect live status |

There is no `onoff` and no remote control, because Cookidoo doesn't expose any.

**Global tokens** (usable in any flow): *Cookidoo · items left*, *additional purchases*, *meal today*, *meal tomorrow*, *meals this week*, *subscription*, *subscription days left*.

## Flow cards

**App cards (Cookidoo)**
- **When:** an item was added (tokens `item`, `source`, `count`) · an item was checked off · the list became empty · meal planned for today at the set time (`recipe`, `url`, `tomorrow`) · the meal plan changed (`summary`) · the subscription ends soon (`type`, `days`) · sign-in failed (`error`)
- **And:** `[item]` is on the list · the list has more than `[n]` items · a meal is planned for `[today|tomorrow]` · the subscription is `[type]` · Cookidoo is signed in
- **Then:**
  - add `[item]` to additional purchases · check off `[item]` · remove `[item]`
  - add or remove the ingredients of `[recipe]` · plan `[recipe]` on `[day]`
  - clear the list · sync now
  - Advanced Flow only: *Get the shopping list as text* (`text`, `count`) · *Get the planned meal* (`recipe`, `url`)

Item and recipe arguments use autocomplete, filled from your current list and meal plan. A raw recipe id (`r12345`) works too.

**Thermomix TM7 device cards**
- **When:** cooking started · paused · resumed · step changed (`step`, `remaining`) · almost done (threshold set per device) · cooking finished (`duration`) · appliance message received (`title`, `body`, `criticality`)
- **And:** the Thermomix is cooking · the remaining time is less than `[n]` min

## Settings

- **App settings page › Account › Preferences:** how often to check Cookidoo (1/2/5/15/30 min), whether to check less at night, time of the "meal today" trigger, list text separator, whether to include quantities, and how many days before the subscription ends to warn.
- **Thermomix device › Advanced settings** (Homey's own UI): "almost done" threshold, when to clear the finished alarm, and a read-only push connection status.

Country and language come from the same 373 country/language pairs that Home Assistant offers.

## App settings page

`settings/index.html` is a custom page with tabs: **Overview · Shopping list · Week · Thermomix · Account**.

- **Account** shows the signed-in email, country and language, last sync and every machine on the account (TM7 = live status, others = no live status). It has **Sign in again** and **Log out**, the preferences, **Sync now**, **Reconnect live status** and a diagnostics log of the last 100 lines.
- When signed out, the page opens on the Account tab with the sign-in form.
- It talks to `api.js` through `Homey.api()` and updates live through `Homey.on('cookidoo.update' | 'thermomix.update')`.

## Dashboard widgets

| Widget | Shows |
|---|---|
| `shopping-list` | Open items with tick boxes, plus a field to add one |
| `week-plan` | The seven days with today highlighted |
| `thermomix` | A remaining-time ring with recipe, step and temperatures |

## Install

**👉 [Install the test version from the Homey App Store](https://homey.app/en-ch/app/com.gb.bimby/test/)**. No npm or command line needed. Open the link, sign in with your Homey account and press **Install**.

1. Open the app settings and sign in on the **Account** tab, or go straight to *Add device › Cookidoo › Thermomix TM7*, which signs you in on the way.
2. Pick your TM7 from the list (only needed for live cooking status).
3. Add the widgets to a dashboard and build flows with the Cookidoo cards.

Questions and feedback: [Homey Community topic](https://community.homey.app/t/162496) · bugs: [GitHub issues](https://github.com/goncalb/bimby/issues).

<details>
<summary>For developers: run from source</summary>

```bash
npm i -g homey          # Homey CLI
npm install
homey app validate --level publish
homey app run           # runs on your Homey Pro, logs in this terminal
npm test                # unit tests for the API and push parsing
```

`app.json` is generated from `.homeycompose/` by the Homey CLI. Edit the compose files, not `app.json`.

</details>

## Project structure

```
.homeycompose/        app.json + one JSON file per custom capability
.homeycompose/flow/   App-level flow cards (shopping list, meal plan, account)
api.js                Web API for the settings page
app.js                Creates the account manager, log buffer
assets/               App icon, capability icons, App Store images
drivers/thermomix/    TM7 driver: one-step pairing (sign-in if needed), live status, triggers
lib/CookidooAccount.js App-level account: sign in/out, polling, tokens, app flow cards, push hub
lib/CookidooClient.js Port of cookidoo-api: OAuth2/PKCE, discovery, shopping, plan, devices, RMI
lib/RemoteMonitoring.js FCM receiver + cook-state decoding
lib/localization.json Country/language list (from cookidoo-api)
settings/index.html   Tabbed app settings page
widgets/              shopping-list, week-plan, thermomix
test/                 node:test unit tests
third_party/          Licences of ported code
```

## Security and privacy notes

- Email, password, OAuth tokens and FCM credentials are kept in the **app's settings store** on your Homey. The settings page and logs never show the password or tokens, and **Log out** deletes all of them. The password is kept so the app can sign in again when a refresh token expires, the same as Home Assistant.
- Everyone in the household who uses this Homey shares the same Cookidoo account.
- The FCM and OAuth identifiers in `lib/` are the Cookidoo app's public client identifiers, not secrets. See the comments in `cookidoo-api`'s `const.py`.

## Known limitations and risks

- **Unofficial API:** Vorwerk can change or block it at any time. Login goes through Cloudflare and sends a browser-like user agent.
- **TM7 live status** comes from the same push channel as the Cookidoo app (ported from `firebase-messaging` to `@eneris/push-receiver`); if Vorwerk changes it, live status stops while the rest keeps working.
- Only **TM7** reports live cook state, so only TM7s can be added. TM6/TM5 appear in the app settings page as "No live status".
- Recipe search isn't wired up yet. Plan and add actions take recipes from your plan or list, or a raw id.
- One Cookidoo account per Homey.

## Translations

| Language | Flow cards & device | Settings page & widgets | App Store text |
|---|---|---|---|
| 🇬🇧 English | ✅ | ✅ | `README.txt` |
| 🇩🇪 Deutsch | ✅ | ✅ | `README.de.txt` |
| 🇫🇷 Français | ✅ | ✅ | `README.fr.txt` |
| 🇮🇹 Italiano (Bimby) | ✅ | ✅ | `README.it.txt` |
| 🇳🇱 Nederlands | ✅ | ✅ | `README.nl.txt` |
| 🇪🇸 Español | ✅ | ✅ | `README.es.txt` |

Where the strings live: flow cards, capabilities and settings in `.homeycompose/` and `drivers/*/` (translation objects); pairing, error messages and global tokens in `locales/<lang>.json`; the settings page and widgets in `locales/ui/<lang>.json` (English text is the key, served by the `GET /i18n` API route). A missing string falls back to English. Corrections from native speakers are welcome as issues or pull requests.

## Changelog

See **[CHANGELOG.md](CHANGELOG.md)** for every version, from the first scaffold to the latest release.

## Roadmap

- [x] Verify TM7 push end to end
- [ ] Recipe search autocomplete (`search/{locale}`) for the plan and add actions
- [ ] Collections (save a recipe to a collection)
- [x] Translations: de, fr, it, nl, es
- [ ] Portuguese, once Homey supports it as an app language
- [ ] More unit tests with recorded API responses

## Sources of inspiration and information

**Reference implementation**
- Home Assistant Cookidoo integration: source at [home-assistant/core › components/cookidoo](https://github.com/home-assistant/core/tree/dev/homeassistant/components/cookidoo), docs at [home-assistant.io/integrations/cookidoo](https://www.home-assistant.io/integrations/cookidoo/). It's the basis for the feature set: to-do lists, clear button, meal-plan calendar, subscription sensors and the 90 s polling.
- [`cookidoo-api`](https://github.com/miaucl/cookidoo-api) by Cyrill Raccaud (MIT), the Python library behind the HA integration ([PyPI](https://pypi.org/project/cookidoo-api/)). `lib/CookidooClient.js` and `lib/RemoteMonitoring.js` are ports of its v0.19.0: login flow, endpoint discovery, shopping and planning endpoints, remote monitoring and push decoding. `lib/localization.json` is copied from it.

**Homey SDK**
- [Homey Apps SDK documentation](https://apps.developer.homey.app/), covering [devices](https://apps.developer.homey.app/the-basics/devices), [capabilities](https://apps.developer.homey.app/the-basics/devices/capabilities), [device settings](https://apps.developer.homey.app/the-basics/devices/settings), [Flow](https://apps.developer.homey.app/the-basics/flow), [widgets](https://apps.developer.homey.app/the-basics/widgets) and the [app settings page](https://apps.developer.homey.app/advanced/custom-views/app-settings)
- [App Store guidelines](https://apps.developer.homey.app/app-store/guidelines) (icons, images, brand colour, widget previews) and [publishing](https://apps.developer.homey.app/app-store/publishing)

**Push / FCM**
- [`@eneris/push-receiver`](https://github.com/eneris/push-receiver) (MIT): receives FCM in Node
- [`firebase-messaging`](https://pypi.org/project/firebase-messaging/), used by `cookidoo-api` for the same job in Python

**Product background**
- Thermomix support: [checking TM7 cooking status remotely](https://supportcentral.thermomix.com.au/?p=3568) in the Cookidoo app
- Home Assistant community: [Thermomix TM6 possible support?](https://community.home-assistant.io/t/thermomix-tm6-possible-support/375539), the long-standing wishlist (countdown, oven pre-heat, shopping list sync)

## Credits and licences

- Ported code from `cookidoo-api` © 2024 Cyrill Raccaud, MIT. See `third_party/cookidoo-api.LICENSE`.
- `@eneris/push-receiver` © Eneris & MatthieuLemoine, MIT (npm dependency).
- Icons are original line drawings made for this app. They are not Vorwerk's marks.
- This app: **MIT**, see [`LICENSE`](LICENSE). Cookidoo, Thermomix and Bimby are trademarks of Vorwerk; the licence covers this code only, not their names or marks.
