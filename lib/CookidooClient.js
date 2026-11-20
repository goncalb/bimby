'use strict';

/**
 * Unofficial Cookidoo API client for Homey.
 *
 * A JavaScript port of the parts of the Python `cookidoo-api` library
 * (https://github.com/miaucl/cookidoo-api, MIT) that this app needs:
 * OAuth2 login (authorization code + PKCE against Vorwerk's CIAM), token
 * refresh, `.well-known/home` endpoint discovery, the shopping list, the
 * weekly plan, subscription info, paired appliances and the push-token
 * registration used for TM7 remote monitoring.
 *
 * Nothing here is an official Vorwerk API. Paths and payloads can change
 * without notice.
 */

const crypto = require('crypto');

const CIAM_BASE_URL = 'https://ciam.prod.cookidoo.vorwerk-digital.com';
const CIAM_LOGIN_SRV_URL = `${CIAM_BASE_URL}/login-srv/login`;
const OIDC_DISCOVERY_URL = `${CIAM_BASE_URL}/.well-known/openid-configuration`;

// Public identifiers of the Cookidoo Android app (not secrets, see README).
const OAUTH_CLIENT_ID = 'mobile-android';
const OAUTH_REDIRECT_URI = 'com.vorwerk.cookidoo://code-grant';
const OAUTH_SCOPE = 'openid profile email offline offline_access';
const TOKEN_EXPIRY_MARGIN_S = 300;

// The login flow sits behind Cloudflare; a browser-like UA avoids bot flags.
const LOGIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const HAL_ACCEPT = 'application/vnd.vorwerk.tmde2.rhd.mobile.hal+json, application/hal+json';
const RMI_API_VERSION = '2026-06-01';
const PUSH_BUNDLE_ID = 'com.vorwerk.cookidoo';
const PUSH_PLATFORM = 'AN';

/** rel -> [service, default path template] (defaults used if discovery fails). */
const ENDPOINT_RELS = {
  'ownership:subscriptions': ['ownership', 'ownership/subscriptions'],
  'pantry:home': ['shopping', 'shopping/{language}'],
  'pantry:edit-ingredients-ownership': ['shopping', 'shopping/{language}/owned-ingredients/ownership/edit'],
  'pantry:recipe-ingredients': ['shopping', 'shopping/{language}/recipes/add'],
  'pantry:remove-recipe': ['shopping', 'shopping/{language}/recipes/remove'],
  'pantry:add-additional-items-v2': ['shopping', 'shopping/{language}/additional-items/add'],
  'pantry:edit-additional-items-ownership': ['shopping', 'shopping/{language}/additional-items/ownership/edit'],
  'pantry:remove-additional-items': ['shopping', 'shopping/{language}/additional-items/remove'],
  'planning:api-my-week-from-date': ['planning', 'planning/{language}/api/my-week/{day}'],
  'planning:api-my-day': ['planning', 'planning/{language}/api/my-day'],
  'planning:api-my-day-recipes': ['planning', 'planning/{language}/api/my-day/{day}/recipes/{recipe}'],
  'customer-devices:thermomix-versions': ['customer-devices', 'customer-devices/api/my-devices/versions'],
};

const TOKEN_ALIASES = {
  lang: ['language', 'locale'], id: ['id'], dayKey: ['day'], recipeId: ['recipe'],
};

class CookidooError extends Error {}
class CookidooAuthError extends CookidooError {}

/** Minimal per-host cookie jar, enough for the CIAM redirect chain. */
class CookieJar {
  constructor() { this.store = new Map(); }

  setFrom(url, response) {
    const host = new URL(url).host;
    const list = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
    if (!this.store.has(host)) this.store.set(host, new Map());
    for (const raw of list) {
      const [pair] = raw.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) this.store.get(host).set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }

  header(url) {
    const jar = this.store.get(new URL(url).host);
    if (!jar || jar.size === 0) return undefined;
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function quantityText(q) {
  if (!q) return '';
  if (q.value) return String(q.value);
  if (q.from && q.to) return `${q.from} - ${q.to}`;
  return '';
}

/** Recipe image from `descriptiveAssets` (shopping) or `assets.images` (planning). */
function recipeImage(rec, transformation = 't_web_shared_recipe_221x240') {
  const sets = [];
  if (Array.isArray(rec.descriptiveAssets)) sets.push(...rec.descriptiveAssets);
  if (rec.assets && rec.assets.images) sets.push(rec.assets.images);
  for (const set of sets) {
    for (const variant of ['square', 'landscape', 'portrait']) {
      if (set && typeof set[variant] === 'string') return set[variant].replace('{transformation}', transformation);
    }
  }
  return null;
}

/**
 * Ingredient icon. Not documented by cookidoo-api; look for the first image-like
 * URL anywhere in the ingredient object so we pick it up if the API has one.
 */
function ingredientImage(it, depth = 0) {
  if (!it || typeof it !== 'object' || depth > 3) return null;
  for (const v of Object.values(it)) {
    if (typeof v === 'string' && /^https?:\/\//.test(v) && /(\.(png|jpe?g|webp|svg)(\?|$))|tmecosys|\{transformation\}/i.test(v)) {
      return v.replace('{transformation}', 't_web_shared_recipe_221x240');
    }
    if (v && typeof v === 'object') {
      const found = ingredientImage(v, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function isoDay(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

class CookidooClient {
  /**
   * @param {object} opts
   * @param {string} opts.email
   * @param {string} opts.password
   * @param {{country_code:string, language:string, url:string}} opts.localization
   * @param {{access_token:string, refresh_token:string, expires_at:number}} [opts.auth]
   * @param {(auth:object)=>void} [opts.onAuthChange] persist tokens when they change
   * @param {(...args:any[])=>void} [opts.log]
   */
  constructor({ email, password, localization, auth, onAuthChange, log }) {
    this.email = email;
    this.password = password;
    this.localization = localization;
    this.onAuthChange = onAuthChange;
    this.log = log || (() => {});
    this.accessToken = auth ? auth.access_token : null;
    this.refreshToken = auth ? auth.refresh_token : null;
    this.expiresAt = auth ? auth.expires_at : 0;
    this.oidc = null;
    this.paths = null;
    this.rmiLinks = null;
    this.refreshing = null;
  }

  get apiBase() {
    const u = new URL(this.localization.url);
    return `${u.protocol}//${u.host}`;
  }

  get authData() {
    if (!this.accessToken) return null;
    return { access_token: this.accessToken, refresh_token: this.refreshToken, expires_at: this.expiresAt };
  }

  // ---------------------------------------------------------------- auth

  async discovery() {
    if (!this.oidc) {
      const res = await fetch(OIDC_DISCOVERY_URL, { headers: { 'User-Agent': LOGIN_UA, Accept: 'application/json' } });
      if (!res.ok) throw new CookidooError(`OIDC discovery failed (${res.status})`);
      this.oidc = await res.json();
    }
    return this.oidc;
  }

  /** Full OAuth2 authorization-code + PKCE login with email/password. */
  async login() {
    const oidc = await this.discovery();
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(12));
    const jar = new CookieJar();

    const authUrl = new URL(oidc.authorization_endpoint);
    Object.entries({
      response_type: 'code',
      client_id: OAUTH_CLIENT_ID,
      redirect_uri: OAUTH_REDIRECT_URI,
      market: this.localization.country_code,
      scope: OAUTH_SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ui_locales: this.localization.language,
    }).forEach(([k, v]) => authUrl.searchParams.set(k, v));

    // Step 2: follow redirects (keeping cookies) to the CIAM login form.
    let url = authUrl.toString();
    let html = null;
    for (let i = 0; i < 10; i++) {
      const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': LOGIN_UA, Cookie: jar.header(url) || '' } });
      jar.setFrom(url, res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) { url = new URL(loc, url).toString(); continue; }
      if (res.status !== 200) throw new CookidooAuthError(`Could not reach the login page (${res.status})`);
      html = await res.text();
      break;
    }
    if (!html) throw new CookidooAuthError('Login page redirect loop');

    const m = html.match(/<input[^>]*name=["']requestId["'][^>]*value=["']([^"']+)["']/)
      || html.match(/<input[^>]*value=["']([0-9a-f-]{36})["'][^>]*name=["']requestId["']/);
    if (!m) throw new CookidooError('Could not find requestId on the login page');

    // Step 3+4: post credentials and follow the chain until the app redirect.
    url = CIAM_LOGIN_SRV_URL;
    let method = 'POST';
    let body = new URLSearchParams({ requestId: m[1], username: this.email, password: this.password });
    let code = null;
    for (let i = 0; i < 10; i++) {
      const headers = { 'User-Agent': LOGIN_UA, Cookie: jar.header(url) || '' };
      if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const res = await fetch(url, { method, body, headers, redirect: 'manual' });
      jar.setFrom(url, res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        if (loc.startsWith(OAUTH_REDIRECT_URI)) {
          const q = new URL(loc.replace(OAUTH_REDIRECT_URI, 'https://callback.invalid/')).searchParams;
          if (q.get('state') !== state) throw new CookidooAuthError('OAuth state mismatch');
          code = q.get('code');
          break;
        }
        const next = new URL(loc, url);
        if (next.origin !== new URL(CIAM_BASE_URL).origin) throw new CookidooAuthError(`Login redirected off CIAM: ${next}`);
        url = next.toString();
        method = 'GET';
        body = undefined;
        continue;
      }
      break;
    }
    if (!code) throw new CookidooAuthError('Login failed: check email and password');

    // Step 5: exchange code for tokens.
    await this.tokenRequest({
      grant_type: 'authorization_code', code, redirect_uri: OAUTH_REDIRECT_URI, code_verifier: verifier, client_id: OAUTH_CLIENT_ID,
    });
  }

  async refresh() {
    if (!this.refreshToken) throw new CookidooAuthError('No refresh token');
    await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.refreshToken, client_id: OAUTH_CLIENT_ID });
  }

  async tokenRequest(params) {
    const oidc = await this.discovery();
    const res = await fetch(oidc.token_endpoint, {
      method: 'POST',
      headers: { 'User-Agent': LOGIN_UA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(params),
    });
    if (!res.ok) throw new CookidooAuthError(`Token request failed (${res.status})`);
    const json = await res.json();
    if (!json.access_token) throw new CookidooAuthError('Unexpected token response');
    this.accessToken = json.access_token;
    this.refreshToken = json.refresh_token || this.refreshToken;
    this.expiresAt = Date.now() / 1000 + Number(json.expires_in || 43200);
    if (this.onAuthChange) {
      try { this.onAuthChange(this.authData); } catch (e) { this.log('onAuthChange failed', e); }
    }
  }

  /** Make sure there is a valid access token: refresh, else full login. */
  async ensureToken() {
    if (this.accessToken && Date.now() / 1000 < this.expiresAt - TOKEN_EXPIRY_MARGIN_S) return;
    if (!this.refreshing) {
      this.refreshing = (async () => {
        try {
          if (this.refreshToken) await this.refresh();
          else await this.login();
        } catch (err) {
          if (!(err instanceof CookidooAuthError) || !this.password) throw err;
          this.log('Refresh failed, logging in again');
          await this.login();
        }
      })().finally(() => { this.refreshing = null; });
    }
    await this.refreshing;
  }

  // ------------------------------------------------------------ requests

  async request(method, url, { json, headers, retry = true } = {}) {
    await this.ensureToken();
    const res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.accessToken}`,
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(headers || {}),
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    if (res.status === 401 && retry) {
      this.expiresAt = 0;
      return this.request(method, url, { json, headers, retry: false });
    }
    if (res.status === 401) throw new CookidooAuthError('Unauthorized');
    if (!res.ok) throw new CookidooError(`${method} ${url} failed (${res.status})`);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /** Resolve live endpoint paths; fall back to the known defaults per rel. */
  async ensurePaths() {
    if (this.paths) return;
    const services = [...new Set(Object.values(ENDPOINT_RELS).map(([s]) => s))];
    const links = {};
    await Promise.all(services.map(async (service) => {
      try {
        const res = await fetch(`${this.apiBase}/${service}/.well-known/home`, { headers: { Accept: 'application/json', 'User-Agent': LOGIN_UA } });
        if (!res.ok) return;
        const doc = await res.json();
        for (const [rel, v] of Object.entries(doc._links || {})) {
          const href = Array.isArray(v) ? v[0] && v[0].href : v && v.href;
          if (typeof href === 'string') links[rel] = href;
        }
      } catch (err) {
        this.log(`Discovery for ${service} failed: ${err.message}`);
      }
    }));
    this.paths = {};
    for (const [rel, [, shape]] of Object.entries(ENDPOINT_RELS)) {
      const normalized = links[rel] ? CookidooClient.normalizeHref(links[rel], shape) : null;
      if (!normalized) this.log(`Using default path for ${rel}`);
      this.paths[rel] = normalized || shape;
    }
  }

  static normalizeHref(href, shape) {
    const tokenRe = /(\{\/?)([A-Za-z0-9_]+)(\})/g;
    const path = href.replace(/^https?:\/\/[^/]+/, '').replace(/\{[?&].*$/, '');
    const ours = [...shape.matchAll(tokenRe)].map((x) => x[2]);
    const theirs = [...path.matchAll(tokenRe)].map((x) => x[2]);
    if (ours.length !== theirs.length) return null;
    for (let i = 0; i < ours.length; i++) {
      const expected = TOKEN_ALIASES[theirs[i]];
      if (expected && !expected.includes(ours[i])) return null;
    }
    let i = 0;
    return path.replace(tokenRe, (_, open) => `${open === '{/' ? '/' : ''}{${ours[i++]}}`).replace(/^\//, '');
  }

  async url(rel, vars = {}) {
    await this.ensurePaths();
    const all = { language: this.localization.language, locale: this.localization.language, ...vars };
    return `${this.apiBase}/${this.paths[rel].replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(all[k] ?? ''))}`;
  }

  // ------------------------------------------------------- shopping list

  /** One call returns recipes, their ingredients and additional items. */
  async getShoppingList() {
    const r = await this.request('GET', await this.url('pantry:home'));
    if (!this.loggedShape) {
      // One diagnostics line with the field names, to help map new data (e.g. ingredient icons).
      this.loggedShape = true;
      const rec = (r.recipes || [])[0];
      const ing = rec && (rec.recipeIngredientGroups || [])[0];
      this.log(`shopping shape: recipe keys [${rec ? Object.keys(rec).join(',') : ''}] ingredient keys [${ing ? Object.keys(ing).join(',') : ''}]`);
      const withIcon = (r.recipes || []).flatMap((x) => x.recipeIngredientGroups || []).find((it) => it.icon);
      if (withIcon) this.log(`icon sample: ref ${withIcon.ingredient_ref} → ${JSON.stringify(withIcon.icon).slice(0, 300)}`);
      // Per recipe: how many ingredients carry an icon, and one raw ingredient without one.
      for (const [kind, list] of [['recipe', r.recipes || []], ['own', r.customerRecipes || []]]) {
        for (const rc of list) {
          const items = rc.recipeIngredientGroups || [];
          const missing = items.find((it) => !ingredientImage(it));
          this.log(`icons ${kind} "${rc.title}": ${items.length - items.filter((it) => !ingredientImage(it)).length}/${items.length}`
            + (missing ? ` · no icon e.g. ${JSON.stringify(missing).slice(0, 400)}` : ''));
        }
      }
    }
    const recipes = [
      ...(r.recipes || []).map((rec) => ({ ...rec, custom: false })),
      ...(r.customerRecipes || []).map((rec) => ({ ...rec, custom: true })),
    ];
    return {
      recipes: recipes.map((rec) => ({
        id: rec.id,
        name: rec.title,
        image: recipeImage(rec),
        custom: rec.custom,
        ingredients: (rec.recipeIngredientGroups || []).map((it) => CookidooClient.ingredient(it)),
      })),
      additional: (r.additionalItems || []).map((it) => ({ id: it.id, name: it.name, isOwned: !!it.isOwned })),
    };
  }

  static ingredient(it) {
    const qty = quantityText(it.quantity);
    return {
      id: it.id,
      name: it.ingredientNotation,
      isOwned: !!it.isOwned,
      description: [qty, it.unitNotation].filter(Boolean).join(' '),
      image: ingredientImage(it),
      ref: it.ingredient_ref || it.localId || null,
    };
  }

  async setIngredientsOwned(items) {
    const now = Math.floor(Date.now() / 1000);
    return this.request('POST', await this.url('pantry:edit-ingredients-ownership'), {
      json: { ingredients: items.map((i) => ({ id: i.id, isOwned: i.isOwned, ownedTimestamp: now })) },
    });
  }

  async addAdditionalItems(names) {
    const r = await this.request('POST', await this.url('pantry:add-additional-items-v2'), { json: { itemsValue: names } });
    return ((r && r.data) || []).map((it) => ({ id: it.id, name: it.name, isOwned: !!it.isOwned }));
  }

  async setAdditionalItemsOwned(items) {
    const now = Math.floor(Date.now() / 1000);
    return this.request('POST', await this.url('pantry:edit-additional-items-ownership'), {
      json: { additionalItems: items.map((i) => ({ id: i.id, isOwned: i.isOwned, ownedTimestamp: now })) },
    });
  }

  async removeAdditionalItems(ids) {
    return this.request('POST', await this.url('pantry:remove-additional-items'), { json: { additionalItemIDs: ids } });
  }

  async addRecipesToShoppingList(recipeIds) {
    return this.request('POST', await this.url('pantry:recipe-ingredients'), { json: { recipeIDs: recipeIds } });
  }

  async removeRecipesFromShoppingList(recipeIds) {
    return this.request('POST', await this.url('pantry:remove-recipe'), { json: { recipeIDs: recipeIds } });
  }

  async clearShoppingList() {
    return this.request('DELETE', await this.url('pantry:home'));
  }

  // ---------------------------------------------------------- week plan

  /** Days of the plan week containing `date`, as [{day, recipes:[{id,name,totalTime,url}]}]. */
  async getWeek(date = new Date()) {
    const r = await this.request('GET', await this.url('planning:api-my-week-from-date', { day: isoDay(date) }));
    return ((r && r.myDays) || []).map((d) => ({
      day: d.dayKey || d.id,
      title: d.title,
      recipes: [...(d.recipes || []), ...(d.customerRecipes || [])].map((rec) => ({
        id: rec.id,
        name: rec.title,
        totalTime: rec.totalTime,
        image: recipeImage(rec),
        url: `${this.localization.url.replace(/\/foundation\/.*$/, '')}/recipes/recipe/${this.localization.language}/${rec.id}`,
      })),
    }));
  }

  async addRecipesToDay(date, recipeIds) {
    return this.request('PUT', await this.url('planning:api-my-day'), { json: { recipeIds, dayKey: isoDay(date) } });
  }

  async removeRecipeFromDay(date, recipeId) {
    return this.request('DELETE', await this.url('planning:api-my-day-recipes', { day: isoDay(date), recipe: recipeId }));
  }

  // ------------------------------------------------------ account / devices

  async getActiveSubscription() {
    const list = await this.request('GET', await this.url('ownership:subscriptions'));
    const s = (list || []).find((x) => x && x.active);
    if (!s) return null;
    // Same mapping as Home Assistant: REGULAR = premium, TRIAL = trial, NONE = free.
    const TYPES = { REGULAR: 'premium', TRIAL: 'trial', NONE: 'free' };
    return {
      type: TYPES[String(s.type || '').toUpperCase()] || 'unknown',
      rawType: s.type,
      level: s.subscriptionLevel,
      expires: s.expires,
      status: s.status,
    };
  }

  /** Paired appliance models, e.g. ['TM7']. 204 => []. */
  async getDevices() {
    const r = await this.request('GET', await this.url('customer-devices:thermomix-versions'));
    return Array.isArray(r) ? r.map(String) : [];
  }

  // ------------------------------------------------- remote monitoring

  async rmi() {
    if (this.rmiLinks) return this.rmiLinks;
    const home = await this.request('GET', `${this.apiBase}/.well-known/mobile-home`, { headers: { Accept: HAL_ACCEPT } });
    const cfgLink = home && home._links && home._links['tmde2:rmi-config'];
    const cfgUrl = cfgLink && (cfgLink.href || cfgLink);
    if (!cfgUrl) throw new CookidooError('rmi-config link missing');
    const cfg = await this.request('GET', cfgUrl, { headers: { Accept: HAL_ACCEPT } });
    this.rmiLinks = {};
    for (const [rel, v] of Object.entries((cfg && cfg._links) || {})) {
      const href = typeof v === 'string' ? v : v && v.href;
      if (href) this.rmiLinks[rel] = href;
    }
    return this.rmiLinks;
  }

  /** Remote-monitoring device ids currently reachable (TM7 online). */
  async getMonitoredDeviceIds() {
    const links = await this.rmi();
    if (!links['rmi:devices']) throw new CookidooError('rmi:devices link missing');
    const list = await this.request('GET', links['rmi:devices'].split('{')[0]);
    return (list || []).map((d) => d.deviceId);
  }

  async registerPushToken(token, mobileAppId) {
    const links = await this.rmi();
    if (!links['rmi:register-token']) throw new CookidooError('rmi:register-token link missing');
    return this.request('POST', links['rmi:register-token'], {
      json: { token, bundleId: PUSH_BUNDLE_ID, platform: PUSH_PLATFORM, mobileAppId },
      headers: { 'rmi-api-version': RMI_API_VERSION },
    });
  }

  async unregisterPushToken(token) {
    const links = await this.rmi();
    if (!links['rmi:unregister']) return null;
    return this.request('DELETE', links['rmi:unregister'], {
      json: { tokens: [token] },
      headers: { 'rmi-api-version': RMI_API_VERSION },
    });
  }
}

module.exports = {
  CookidooClient, CookidooError, CookidooAuthError, isoDay, recipeImage, ingredientImage,
};
