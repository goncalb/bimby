# Cookidoo for Homey (`bimby`)

A Homey Pro app (SDK3) that brings **Cookidoo**, the Thermomix recipe platform, into Homey: the shopping list, the weekly meal plan, subscription status and, for the **Thermomix TM7**, live cooking status (state, recipe, step, time left, bowl temperature and appliance messages).

> **Status: early alpha (0.1.0).** The Cookidoo side uses an unofficial, reverse-engineered API. TM7 live status is experimental and not yet verified end to end from a Homey.
> Not affiliated with, endorsed by or supported by Vorwerk. Cookidoo, Thermomix and Bimby are trademarks of Vorwerk.

App id: `com.vorwerk.cookidoo` · Homey compatibility `>=12.3.0` (needed for widgets) · Homey Pro only (`platforms: ["local"]`).

---

## Contents

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Devices and capabilities](#devices-and-capabilities)
- [Flow cards](#flow-cards)
- [Settings](#settings)
- [App settings page](#app-settings-page)
- [Dashboard widgets](#dashboard-widgets)
- [Getting started (development)](#getting-started-development)
- [Project structure](#project-structure)
- [Security and privacy notes](#security-and-privacy-notes)
- [Known limitations and risks](#known-limitations-and-risks)
- [Roadmap](#roadmap)
- [Sources of inspiration and information](#sources-of-inspiration-and-information)
- [Credits and licences](#credits-and-licences)

---

## What it does

| Area | Features |
|---|---|
| Shopping list | Items left and additional purchases as device values. Triggers when items are added or checked off, or when the list becomes empty. Add, check off and remove items, add or remove a recipe's ingredients, clear the list, read the list as text (Advanced Flow). |
| Meal plan | Today's and tomorrow's meal, meals this week. A daily "meal planned for today" trigger at a time you choose, a trigger when the plan changes, and an action to plan a recipe on a day. |
| Subscription | Type (premium / trial / free) and days left, with a warning trigger. |
| Thermomix TM7 | Live status pushed from the machine: cooking started, paused, resumed or finished, step changed, almost done, appliance messages. Each comes with tokens for flows. |
| Homey UI | A tabbed app settings page (overview, shopping list, week, Thermomix, account and diagnostics) and three dashboard widgets. |

Example flows:
- *Thermomix: almost done* → preheat the oven / flash the kitchen lights.
- *Thermomix: appliance message received* → announce `body` on the speakers.
- *Meal planned for today (07:30)* → send a push with `recipe` and `url`.
- *Leaving the supermarket zone* + *shopping list has more than 0 items* → notify with **Get the shopping list as text**.
- Voice or a button: **Add `[item]` to additional purchases**.

## How it works

```
                 ┌───────────── Homey Pro ─────────────────────────────┐
 Cookidoo cloud  │  drivers/cookidoo (account device)                  │
  (REST, OAuth2) │   ├─ CookidooClient ── poll every 90 s ──► values,  │
◄────────────────┼───┤                                         triggers │
                 │   └─ RemoteMonitoring (FCM push receiver)            │
 Firebase (FCM)  │          │ cook-state messages                       │
─────────────────┼──────────┘                                           │
                 │  drivers/thermomix (TM7 device) ◄── activity events  │
                 │  settings/ (tabbed page) · widgets/ · api.js         │
                 └─────────────────────────────────────────────────────┘
```

- **Login:** OAuth2 authorization code with PKCE against Vorwerk's CIAM. The client signs in with your email and password, captures the code from the `com.vorwerk.cookidoo://code-grant` redirect, then exchanges it for tokens. Access tokens last about 12 h and are refreshed automatically. If a refresh fails, the stored password is used to sign in again. The client id and redirect URI are the public identifiers of the Cookidoo Android app, so no client secret is involved.
- **Endpoint discovery:** each Cookidoo service publishes a `.well-known/home` HAL document. The client resolves the live paths from it and falls back to known defaults per relation.
- **Polling:** one `GET shopping/{lang}` call returns recipes, ingredients and additional items. It runs together with the weekly plan and the subscription call, every `poll_interval` seconds (default 90, the same as Home Assistant).
- **Live TM7 status:** Cookidoo has no endpoint for the current cook state. The appliance pushes it to the Cookidoo app as a Firebase Cloud Messaging data message. The app gets its own FCM token for the Cookidoo Firebase project (via `@eneris/push-receiver`) and registers it with the remote-monitoring backend (`rmi:register-token`). It then decodes each incoming message into state, recipe, step, remaining time and temperatures. TM6 and TM5 don't report cook state.

## Devices and capabilities

Homey draws the device pages itself from these capabilities. Every custom capability gets automatic flow cards: `<id>_changed` for number, enum and string, and `<id>_true` / `<id>_false` for booleans.

### Cookidoo account (`drivers/cookidoo`)

| Capability | Type | Notes |
|---|---|---|
| `cookidoo_list_remaining` | number | Unchecked items (ingredients + additional), Insights on |
| `cookidoo_additional_count` | number | Unchecked additional purchases, Insights on |
| `cookidoo_recipes_on_list` | number | Recipes whose ingredients are on the list |
| `cookidoo_meal_today` / `cookidoo_meal_tomorrow` | string | First recipe planned for the day |
| `cookidoo_meals_week` | number | Recipes planned in the current week |
| `cookidoo_subscription` | enum | `premium`, `trial`, `free`, `unknown` |
| `cookidoo_subscription_days` | number | Days until the subscription ends |
| `alarm_cookidoo_auth` | boolean | Sign-in problem. Use **Repair** on the device |
| `button.sync`, `button.clear_list` | button | On the device page |

### Thermomix TM7 (`drivers/thermomix`)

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

## Flow cards

**Cookidoo account**
- **When:** an item was added (tokens `item`, `source`, `count`) · an item was checked off · the list became empty · meal planned for today at the set time (`recipe`, `url`, `tomorrow`) · the meal plan changed (`summary`) · the subscription ends within the warning period (`type`, `days`)
- **And:** `[item]` is on the list · the list has more than `[n]` items · a meal is planned for `[today|tomorrow]` · the subscription is `[type]`
- **Then:**
  - add `[item]` to additional purchases · check off `[item]` · remove `[item]`
  - add or remove the ingredients of `[recipe]` · plan `[recipe]` on `[day]`
  - clear the list · sync now
  - Advanced Flow only: *Get the shopping list as text* (`text`, `count`) · *Get the planned meal* (`recipe`, `url`)

Item and recipe arguments use autocomplete, filled from your current list and meal plan. A raw recipe id (`r12345`) works too.

**Thermomix TM7**
- **When:** cooking started · paused · resumed · step changed (`step`, `remaining`) · almost done (threshold set per device) · cooking finished (`duration`) · appliance message received (`title`, `body`, `criticality`)
- **And:** the Thermomix is cooking · the remaining time is less than `[n]` min

## Settings

Device advanced settings use Homey's own UI (groups of number, text, dropdown, checkbox and label fields):

- **Account device:**
  - poll interval
  - time of the "meal today" trigger
  - list text separator and whether to include quantities
  - how many days before the subscription ends to warn
  - read-only status labels (account, market, last sync)
- **Thermomix device:** "almost done" threshold, when to clear the finished alarm, and read-only status labels (model, push connection).

Country and language are chosen while pairing, from the same 373 country/language pairs that Home Assistant offers.

## App settings page

`settings/index.html` is a custom page with tabs: **Overview · Shopping list · Week · Thermomix · Account**. It talks to `api.js` through `Homey.api()` and updates live through `Homey.on('cookidoo.update' | 'thermomix.update')`. The Account tab includes **Sync now**, **Reconnect live status** and a diagnostics log of the last 100 lines.

## Dashboard widgets

| Widget | Shows |
|---|---|
| `shopping-list` | Open items with tick boxes, plus a field to add one |
| `week-plan` | The seven days with today highlighted |
| `thermomix` | A remaining-time ring with recipe, step and temperatures |

## Getting started (development)

```bash
npm i -g homey          # Homey CLI
npm install
homey app validate --level publish
homey app run           # runs on your Homey Pro, logs in this terminal
npm test                # unit tests for the API and push parsing
```

1. Add the **Cookidoo account** device: choose your country and language, then sign in.
2. If you have a TM7, add a **Thermomix TM7** device. The app lists the appliances paired to your account.
3. Open the app settings for the tabbed overview, and add the widgets to a dashboard.

`app.json` is generated from `.homeycompose/` by the Homey CLI. Edit the compose files, not `app.json`.

## Project structure

```
.homeycompose/        app.json + one JSON file per custom capability
api.js                Web API for the settings page
app.js                Account registry, log buffer, public snapshots
assets/               App icon, capability icons, App Store images
drivers/cookidoo/     Account driver: pairing (locale view + login), repair, flow cards, polling, push hub
drivers/thermomix/    TM7 driver: live status, triggers, maintenance action
lib/CookidooClient.js Port of cookidoo-api: OAuth2/PKCE, discovery, shopping, plan, devices, RMI
lib/RemoteMonitoring.js FCM receiver + cook-state decoding
lib/localization.json Country/language list (from cookidoo-api)
settings/index.html   Tabbed app settings page
widgets/              shopping-list, week-plan, thermomix
test/                 node:test unit tests
third_party/          Licences of ported code
```

## Security and privacy notes

- Email, password, OAuth tokens and FCM credentials are kept in the **device store** of the account device, on your Homey. They're never shown in settings or logs. The password is kept so the app can sign in again when a refresh token expires, the same as Home Assistant.
- Everyone in the household who uses this Homey shares the same Cookidoo account.
- The FCM and OAuth identifiers in `lib/` are the Cookidoo app's public client identifiers, not secrets. See the comments in `cookidoo-api`'s `const.py`.

## Known limitations and risks

- **Unofficial API:** Vorwerk can change or block it at any time. Login goes through Cloudflare and sends a browser-like user agent.
- **TM7 live status is experimental.** The Python reference uses `firebase-messaging`, while this port uses `@eneris/push-receiver`. Message shape and registration still need verifying on a real TM7.
- Only **TM7** reports live cook state. TM6/TM5 can be paired, but will show "Live status needs a TM7".
- Recipe search isn't wired up yet. Plan and add actions take recipes from your plan or list, or a raw id.
- Only one account is used by the settings page and widgets (the first account device).

## Roadmap

- [ ] Verify TM7 push end to end, and log real payloads to confirm field names
- [ ] Driver image for the Cookidoo account driver (the current one is an icon-style placeholder, which App Store review rejects)
- [ ] A real photo for the app image (the current one is AI-generated) and a licence-clean TM7 driver photo
- [ ] Recipe search autocomplete (`search/{locale}`) for the plan and add actions
- [ ] Collections (save a recipe to a collection)
- [ ] Translations: de, fr, it, nl, pt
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
- This repository's own licence: **not chosen yet** (`package.json` says `UNLICENSED`).
