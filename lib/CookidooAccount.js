'use strict';

const crypto = require('crypto');
const { CookidooClient, CookidooAuthError, isoDay } = require('./CookidooClient');
const { RemoteMonitoring } = require('./RemoteMonitoring');
const localizations = require('./localization.json');

const DAY_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_KEY = 'account'; // { email, password, localization, auth }
const PUSH_KEY = 'push'; // { mobileAppId, credentials, persistentIds }
const PREFS_KEY = 'prefs';

const DEFAULT_PREFS = {
  pollInterval: 300,
  quietNights: true,
  mealTriggerTime: '07:30',
  listSeparator: 'comma',
  listIncludeQty: false,
  subscriptionWarnDays: 14,
};

const TOKENS = {
  items_left: { type: 'number', title: 'Cookidoo · items left' },
  additional_left: { type: 'number', title: 'Cookidoo · additional purchases' },
  meal_today: { type: 'string', title: 'Cookidoo · meal today' },
  meal_tomorrow: { type: 'string', title: 'Cookidoo · meal tomorrow' },
  meals_week: { type: 'number', title: 'Cookidoo · meals this week' },
  subscription: { type: 'string', title: 'Cookidoo · subscription' },
  subscription_days: { type: 'number', title: 'Cookidoo · subscription days left' },
};

/**
 * The single Cookidoo account of this Homey, owned by the app (not a device).
 * Holds sign-in, polling, app-level flow cards, global tokens and the push
 * connection that feeds the Thermomix devices.
 */
class CookidooAccount {

  constructor(app) {
    this.app = app;
    this.homey = app.homey;
    this.client = null;
    this.snapshot = null;
    this.authProblem = null;
    this.monitoring = null;
    this.thermomix = new Set();
    this.tokens = {};
    this.lastMealTriggerDay = null;
    this.lastSubscriptionWarnDay = null;
  }

  async init() {
    for (const [id, def] of Object.entries(TOKENS)) {
      this.tokens[id] = await this.homey.flow.createToken(id, { type: def.type, title: this.homey.__(`tokens.${id}`) || def.title, value: def.type === 'number' ? 0 : '' });
    }
    this.registerFlowCards();
    this.mealTimer = this.homey.setInterval(() => this.checkMealTrigger().catch(this.app.error), 60 * 1000);
    if (this.stored) {
      this.client = this.createClient();
      this.schedulePolling();
      this.homey.setTimeout(() => this.poll().catch(() => null), 1000);
    }
  }

  // ------------------------------------------------------------ state

  get stored() { return this.homey.settings.get(ACCOUNT_KEY); }

  get signedIn() { return !!this.stored; }

  get prefs() { return { ...DEFAULT_PREFS, ...(this.homey.settings.get(PREFS_KEY) || {}) }; }

  setPrefs(changes) {
    const next = { ...this.prefs };
    for (const key of Object.keys(DEFAULT_PREFS)) {
      if (changes[key] !== undefined) {
        const type = typeof DEFAULT_PREFS[key];
        next[key] = type === 'number' ? Number(changes[key]) : type === 'boolean' ? changes[key] === true || changes[key] === 'true' : changes[key];
      }
    }
    next.pollInterval = Math.min(1800, Math.max(60, next.pollInterval || 300));
    next.quietNights = next.quietNights === true || next.quietNights === 'true';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.mealTriggerTime)) next.mealTriggerTime = DEFAULT_PREFS.mealTriggerTime;
    this.homey.settings.set(PREFS_KEY, next);
    if (this.client) this.schedulePolling();
    return next;
  }

  static localizations() { return localizations; }

  createClient() {
    const acc = this.stored;
    return new CookidooClient({
      email: acc.email,
      password: acc.password,
      localization: acc.localization,
      auth: acc.auth,
      onAuthChange: (auth) => this.homey.settings.set(ACCOUNT_KEY, { ...this.stored, auth }),
      log: (...a) => this.app.addLog(`[api] ${a.join(' ')}`),
    });
  }

  /** Public view of the account (never includes password or tokens). */
  publicAccount() {
    const acc = this.stored;
    if (!acc) return { signedIn: false };
    return {
      signedIn: true,
      email: acc.email,
      country: acc.localization.country_code,
      language: acc.localization.language,
      authProblem: this.authProblem,
      lastSync: this.snapshot ? this.snapshot.at : null,
      subscription: this.snapshot ? this.subscriptionInfo() : null,
      syncEvery: this.currentInterval(),
      machines: this.snapshot ? this.snapshot.machines : [],
    };
  }

  // ------------------------------------------------------- sign in/out

  async login({
    email, password, country_code: countryCode, language,
  }) {
    const localization = localizations.find((l) => l.country_code === countryCode && l.language === language);
    if (!localization) throw new Error('Choose a country and language');
    const probe = new CookidooClient({ email, password, localization, log: (...a) => this.app.addLog(`[login] ${a.join(' ')}`) });
    await probe.login();
    const previous = this.stored;
    this.homey.settings.set(ACCOUNT_KEY, {
      email, password, localization, auth: probe.authData,
    });
    if (previous && previous.email.toLowerCase() !== email.toLowerCase()) {
      // A different account: drop push registration and cached data.
      await this.stopMonitoring({ unregister: false });
      this.homey.settings.unset(PUSH_KEY);
      this.snapshot = null;
    }
    this.client = this.createClient();
    this.slow = {};
    if (this.monitoring) this.monitoring.client = this.client;
    this.authProblem = null;
    this.app.addLog(`signed in as ${email} (${localization.country_code}/${localization.language})`);
    this.schedulePolling();
    await this.poll().catch(() => null);
    this.restartThermomix();
    return this.publicAccount();
  }

  async logout() {
    await this.stopMonitoring({ unregister: true });
    if (this.pollTimer) this.homey.clearInterval(this.pollTimer);
    this.homey.settings.unset(ACCOUNT_KEY);
    this.homey.settings.unset(PUSH_KEY);
    this.client = null;
    this.snapshot = null;
    this.authProblem = null;
    for (const d of this.thermomix) d.setUnavailable('Signed out of Cookidoo. Sign in again from the app settings.').catch(this.app.error);
    this.app.addLog('signed out');
    this.publish();
    return this.publicAccount();
  }

  requireClient() {
    if (!this.client) throw new Error(this.homey.__('errors.notSignedIn'));
    return this.client;
  }

  // ------------------------------------------------------------ polling

  /**
   * Adaptive sync. A 30 s tick decides whether a sync is due:
   * - while the settings page or a widget is being looked at: every 60 s
   * - otherwise: the user's interval (default 5 min)
   * - at night (23:00-06:00, optional): at most every 30 min
   * Changes made from Homey sync straight away regardless.
   */
  schedulePolling() {
    if (this.pollTimer) this.homey.clearInterval(this.pollTimer);
    this.pollTimer = this.homey.setInterval(() => {
      if (Date.now() - (this.lastPollAt || 0) >= this.currentInterval() * 1000) this.poll().catch(() => null);
    }, 30 * 1000);
  }

  currentInterval() {
    if (Date.now() - (this.lastViewAt || 0) < 2 * 60 * 1000) return 60;
    const { pollInterval, quietNights } = this.prefs;
    const h = new Date().getHours();
    if (quietNights && (h >= 23 || h < 6)) return Math.max(pollInterval, 1800);
    return pollInterval;
  }

  /** Called whenever the settings page or a widget asks for data: sync soon if data is older than a minute. */
  markViewed() {
    this.lastViewAt = Date.now();
    if (this.client && Date.now() - (this.lastPollAt || 0) > 60 * 1000) this.poll().catch(() => null);
  }

  async poll() {
    if (!this.client) return null;
    if (this.polling) return this.polling;
    this.polling = this.doPoll().finally(() => { this.polling = null; });
    return this.polling;
  }

  async doPoll() {
    const client = this.requireClient();
    this.lastPollAt = Date.now();
    try {
      const today = new Date();
      const tomorrow = new Date(today.getTime() + DAY_MS);
      const [shopping, week, subscription, machines] = await Promise.all([
        client.getShoppingList(),
        client.getWeek(today),
        this.slowData('subscription', () => client.getActiveSubscription()),
        this.slowData('machines', () => client.getDevices()).catch(() => (this.snapshot ? this.snapshot.machines : [])),
      ]);
      let days = week;
      if (!days.some((d) => d.day === isoDay(tomorrow))) days = days.concat(await client.getWeek(tomorrow).catch(() => []));

      this.fillIngredientIcons(shopping);
      const prev = this.snapshot;
      this.snapshot = {
        shopping, week: days, subscription, machines, at: new Date().toISOString(),
      };
      if (this.authProblem) {
        this.authProblem = null;
        this.restartThermomix();
      }
      await this.updateTokens();
      this.publish();
      if (prev) await this.fireChangeTriggers(prev, this.snapshot).catch(this.app.error);
      await this.checkSubscription().catch(this.app.error);
      this.app.addLog(`sync ok · ${this.remaining().length} items left · ${this.mealsThisWeek()} meals`);
      return this.snapshot;
    } catch (err) {
      this.app.addLog(`sync failed: ${err.message}`);
      if (err instanceof CookidooAuthError && !this.authProblem) {
        this.authProblem = err.message;
        await this.trigger('auth_problem', { error: err.message });
        for (const d of this.thermomix) d.setWarning('Cookidoo sign-in failed. Sign in again from the app settings.').catch(this.app.error);
        this.publish();
      }
      throw err;
    }
  }

  /**
   * Cookidoo only sends an `icon` for some recipes' ingredients; others carry just the
   * ingredient_ref. Remember icons per ingredient_ref (and per name as a fallback) and
   * reuse them. If the icon URL contains the ref, also build URLs for unseen refs.
   */
  fillIngredientIcons(shopping) {
    const nameKey = (name) => `n:${String(name || '').trim().toLowerCase()}`;
    // "com.vorwerk.ingredients.Ingredient-rpf-63" -> "63"; icons live at .../ingredient_icons/63
    const refId = (ref) => { const m = String(ref || '').match(/-(\d+)$/); return m ? m[1] : null; };
    const cache = this.homey.settings.get('ingredientIcons') || {};
    let template = this.homey.settings.get('ingredientIconTemplate')
      || 'https://assets.tmecosys.com/image/upload/t_web_shared_recipe_221x240/icons/ingredient_icons/{ref}';
    let changed = false;
    const all = shopping.recipes.flatMap((r) => r.ingredients);
    for (const i of all) {
      if (!i.image) continue;
      for (const k of [i.ref && `r:${i.ref}`, nameKey(i.name)].filter(Boolean)) {
        if (cache[k] !== i.image) { cache[k] = i.image; changed = true; }
      }
      const id = refId(i.ref);
      if (id && i.image.endsWith(`/${id}`) && template !== `${i.image.slice(0, -id.length)}{ref}`) {
        template = `${i.image.slice(0, -id.length)}{ref}`;
        this.homey.settings.set('ingredientIconTemplate', template);
        this.app.addLog(`ingredient icon template learned: ${template}`);
      }
    }
    let filled = 0;
    for (const i of all) {
      if (i.image) continue;
      i.image = (i.ref && cache[`r:${i.ref}`]) || cache[nameKey(i.name)]
        || (template && refId(i.ref) ? template.split('{ref}').join(refId(i.ref)) : null);
      if (i.image) filled++;
    }
    if (filled && !this.loggedFill) { this.loggedFill = true; this.app.addLog(`ingredient icons filled in: ${filled}`); }
    if (changed) this.homey.settings.set('ingredientIcons', Object.fromEntries(Object.entries(cache).slice(-1500)));
  }

  /** Subscription and machine list rarely change: refresh them every 6 hours only. */
  async slowData(key, fetcher) {
    this.slow = this.slow || {};
    const hit = this.slow[key];
    if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) return hit.value;
    const value = await fetcher();
    this.slow[key] = { value, at: Date.now() };
    return value;
  }

  publish() {
    this.homey.api.realtime('cookidoo.update', this.publicSnapshot());
  }

  // ------------------------------------------------------- derived data

  allItems() {
    if (!this.snapshot) return [];
    const { shopping } = this.snapshot;
    return [
      ...shopping.recipes.flatMap((r) => r.ingredients.map((i) => ({ ...i, kind: 'ingredient', recipe: r.name }))),
      ...shopping.additional.map((i) => ({ ...i, kind: 'additional', recipe: null })),
    ];
  }

  remaining() { return this.allItems().filter((i) => !i.isOwned); }

  mealsThisWeek() {
    if (!this.snapshot) return 0;
    const start = isoDay(new Date());
    return this.snapshot.week.filter((d) => d.day >= start).slice(0, 7).reduce((n, d) => n + d.recipes.length, 0);
  }

  mealFor(date) {
    if (!this.snapshot) return null;
    const day = this.snapshot.week.find((d) => d.day === isoDay(date));
    return day && day.recipes.length ? day.recipes[0] : null;
  }

  subscriptionInfo() {
    const s = this.snapshot && this.snapshot.subscription;
    if (!s) return { type: this.snapshot ? 'free' : null, days: null };
    const days = s.expires ? Math.max(0, Math.ceil((new Date(s.expires).getTime() - Date.now()) / DAY_MS)) : null;
    return { type: ['premium', 'trial', 'free'].includes(s.type) ? s.type : 'unknown', days };
  }

  publicSnapshot() {
    const snap = this.snapshot;
    const today = this.mealFor(new Date());
    const tomorrow = this.mealFor(new Date(Date.now() + DAY_MS));
    const sub = this.subscriptionInfo();
    return {
      account: this.publicAccount(),
      at: snap ? snap.at : null,
      remaining: this.remaining().length,
      additional: snap ? snap.shopping.additional.filter((i) => !i.isOwned).length : 0,
      recipesOnList: snap ? snap.shopping.recipes.length : 0,
      mealToday: today ? today.name : null,
      mealTodayImage: today ? today.image : null,
      mealTomorrow: tomorrow ? tomorrow.name : null,
      mealsWeek: this.mealsThisWeek(),
      subscription: sub.type,
      subscriptionDays: sub.days,
      shopping: snap ? snap.shopping : { recipes: [], additional: [] },
      week: snap ? snap.week.filter((d) => d.day >= isoDay(new Date(Date.now() - 6 * DAY_MS))) : [],
    };
  }

  async updateTokens() {
    const p = this.publicSnapshot();
    const values = {
      items_left: p.remaining,
      additional_left: p.additional,
      meal_today: p.mealToday || '',
      meal_tomorrow: p.mealTomorrow || '',
      meals_week: p.mealsWeek,
      subscription: p.subscription || '',
      subscription_days: p.subscriptionDays ?? 0,
    };
    await Promise.all(Object.entries(values).map(([id, v]) => this.tokens[id].setValue(v).catch(this.app.error)));
  }

  // ----------------------------------------------------------- triggers

  async trigger(id, tokens = {}) {
    return this.homey.flow.getTriggerCard(id).trigger(tokens).catch(this.app.error);
  }

  async fireChangeTriggers(prev, next) {
    const before = new Map();
    const prevItems = [
      ...prev.shopping.recipes.flatMap((r) => r.ingredients.map((i) => ({ ...i, recipe: r.name }))),
      ...prev.shopping.additional,
    ];
    prevItems.forEach((i) => before.set(i.id, i));
    const remaining = this.remaining().length;
    for (const item of this.allItems()) {
      const old = before.get(item.id);
      if (!old) await this.trigger('item_added', { item: item.name, source: item.kind === 'additional' ? 'manual' : item.recipe || 'recipe', count: remaining });
      else if (!old.isOwned && item.isOwned) await this.trigger('item_checked', { item: item.name, remaining });
    }
    if (prevItems.some((i) => !i.isOwned) && remaining === 0) await this.trigger('list_empty');
    const summary = (week) => week.filter((d) => d.recipes.length).map((d) => `${d.day}: ${d.recipes.map((r) => r.name).join(' + ')}`).join(', ');
    if (summary(prev.week) !== summary(next.week)) await this.trigger('meal_plan_changed', { summary: summary(next.week) });
  }

  async checkSubscription() {
    const { type, days } = this.subscriptionInfo();
    const key = isoDay(new Date());
    if (days !== null && days <= this.prefs.subscriptionWarnDays && this.lastSubscriptionWarnDay !== key) {
      this.lastSubscriptionWarnDay = key;
      await this.trigger('subscription_ending', { type, days });
    }
  }

  async checkMealTrigger() {
    if (!this.snapshot) return;
    const [hh, mm] = this.prefs.mealTriggerTime.split(':').map(Number);
    const now = new Date();
    const key = isoDay(now);
    const last = this.lastMealTriggerDay || this.homey.settings.get('lastMealTriggerDay');
    if (last === key) return;
    if (now.getHours() < hh || (now.getHours() === hh && now.getMinutes() < mm)) return;
    this.lastMealTriggerDay = key;
    this.homey.settings.set('lastMealTriggerDay', key);
    const meal = this.mealFor(now);
    if (!meal) return;
    const tomorrow = this.mealFor(new Date(now.getTime() + DAY_MS));
    await this.trigger('meal_today', { recipe: meal.name, url: meal.url, tomorrow: tomorrow ? tomorrow.name : '' });
  }

  // ------------------------------------------------------------- actions

  findItem(query) {
    const q = String(query).toLowerCase();
    const items = this.allItems();
    return items.find((i) => i.id === query) || items.find((i) => i.name.toLowerCase() === q)
      || items.find((i) => i.name.toLowerCase().includes(q)) || null;
  }

  async addItem(name) {
    if (!String(name || '').trim()) throw new Error('Missing item name');
    await this.requireClient().addAdditionalItems([String(name).trim()]);
    return this.poll();
  }

  async setOwned(id, isOwned = true) {
    const item = this.findItem(id);
    if (!item) throw new Error(`Item not found: ${id}`);
    if (item.kind === 'additional') await this.requireClient().setAdditionalItemsOwned([{ id: item.id, isOwned }]);
    else await this.requireClient().setIngredientsOwned([{ id: item.id, isOwned }]);
    return this.poll();
  }

  async removeItem(id) {
    const item = this.findItem(id);
    if (!item || item.kind !== 'additional') throw new Error('Only additional purchases can be removed');
    await this.requireClient().removeAdditionalItems([item.id]);
    return this.poll();
  }

  async removeRecipeFromList(recipeId) {
    await this.requireClient().removeRecipesFromShoppingList([recipeId]);
    return this.poll();
  }

  async clearList() {
    await this.requireClient().clearShoppingList();
    return this.poll();
  }

  listText() {
    const { listIncludeQty, listSeparator } = this.prefs;
    const open = this.remaining();
    const sep = listSeparator === 'newline' ? '\n' : ', ';
    return { text: open.map((i) => (listIncludeQty && i.description ? `${i.description} ${i.name}` : i.name)).join(sep), count: open.length };
  }

  knownRecipes() {
    if (!this.snapshot) return [];
    const map = new Map();
    this.snapshot.week.forEach((d) => d.recipes.forEach((r) => map.set(r.id, { id: r.id, name: r.name, description: `Planned ${d.day}` })));
    this.snapshot.shopping.recipes.forEach((r) => map.set(r.id, { id: r.id, name: r.name, description: 'On the shopping list' }));
    return [...map.values()];
  }

  registerFlowCards() {
    const flow = this.homey.flow;
    const now = () => new Date();
    const tomorrow = () => new Date(Date.now() + DAY_MS);

    flow.getConditionCard('item_on_list').registerRunListener(({ item }) => {
      const found = this.findItem(item);
      return !!found && !found.isOwned;
    });
    flow.getConditionCard('list_more_than').registerRunListener(({ count }) => this.remaining().length > count);
    flow.getConditionCard('meal_planned').registerRunListener(({ when }) => !!this.mealFor(when === 'tomorrow' ? tomorrow() : now()));
    flow.getConditionCard('subscription_is').registerRunListener(({ type }) => this.subscriptionInfo().type === type);
    flow.getConditionCard('signed_in').registerRunListener(() => this.signedIn && !this.authProblem);

    flow.getActionCard('add_item').registerRunListener(async ({ item }) => { await this.addItem(item); });
    flow.getActionCard('check_item').registerRunListener(async ({ item }) => { await this.setOwned(item.id, true); });
    flow.getActionCard('remove_item').registerRunListener(async ({ item }) => { await this.removeItem(item.id); });
    flow.getActionCard('add_recipe_ingredients').registerRunListener(async ({ recipe }) => {
      await this.requireClient().addRecipesToShoppingList([recipe.id]);
      await this.poll();
    });
    flow.getActionCard('remove_recipe_ingredients').registerRunListener(async ({ recipe }) => {
      await this.requireClient().removeRecipesFromShoppingList([recipe.id]);
      await this.poll();
    });
    flow.getActionCard('plan_recipe').registerRunListener(async ({ recipe, day }) => {
      const m = String(day).match(/^(\d{2})-(\d{2})-(\d{4})$/); // Flow dates are dd-mm-yyyy
      await this.requireClient().addRecipesToDay(m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : new Date(day), [recipe.id]);
      await this.poll();
    });
    flow.getActionCard('clear_list').registerRunListener(async () => { await this.clearList(); });
    flow.getActionCard('sync_now').registerRunListener(async () => { await this.poll(); });
    flow.getActionCard('get_list_text').registerRunListener(async () => this.listText());
    flow.getActionCard('get_meal').registerRunListener(async ({ when }) => {
      const meal = this.mealFor(when === 'tomorrow' ? tomorrow() : now());
      return { recipe: meal ? meal.name : '', url: meal ? meal.url : '' };
    });

    const items = (filter) => async (query) => this.allItems()
      .filter(filter)
      .filter((i) => i.name.toLowerCase().includes(String(query).toLowerCase()))
      .map((i) => ({ id: i.id, name: i.name, description: i.recipe || 'Additional purchase' }));
    flow.getActionCard('check_item').registerArgumentAutocompleteListener('item', items((i) => !i.isOwned));
    flow.getActionCard('remove_item').registerArgumentAutocompleteListener('item', items((i) => i.kind === 'additional'));

    const recipes = async (query) => {
      const q = String(query).trim();
      const known = this.knownRecipes().filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
      const idMatch = q.match(/(r\d+)\b/);
      if (idMatch && !known.some((r) => r.id === idMatch[1])) known.unshift({ id: idMatch[1], name: idMatch[1], description: 'Recipe ID' });
      return known;
    };
    flow.getActionCard('add_recipe_ingredients').registerArgumentAutocompleteListener('recipe', recipes);
    flow.getActionCard('plan_recipe').registerArgumentAutocompleteListener('recipe', recipes);
    flow.getActionCard('remove_recipe_ingredients').registerArgumentAutocompleteListener('recipe', async (query) => (this.snapshot ? this.snapshot.shopping.recipes : [])
      .filter((r) => r.name.toLowerCase().includes(String(query).toLowerCase()))
      .map((r) => ({ id: r.id, name: r.name })));
  }

  // ------------------------------------------------- thermomix / push

  /** TM7s on the account, for pairing. Uses remote-monitoring ids when available. */
  async listTM7() {
    const client = this.requireClient();
    const models = await client.getDevices();
    let ids = [];
    try { ids = await client.getMonitoredDeviceIds(); } catch (err) { this.app.addLog(`rmi devices: ${err.message}`); }
    const account = this.stored.email.toLowerCase();
    if (ids.length) {
      return ids.map((id, n) => ({
        name: ids.length > 1 ? `Thermomix TM7 (${n + 1})` : 'Thermomix TM7',
        data: { id },
        store: { account, model: 'TM7' },
      }));
    }
    const tm7 = models.filter((m) => m.toUpperCase() === 'TM7');
    return tm7.map((m, n) => ({ name: tm7.length > 1 ? `Thermomix TM7 (${n + 1})` : 'Thermomix TM7', data: { id: `${account}|TM7|${n}` }, store: { account, model: 'TM7' } }));
  }

  attachThermomix(device) {
    this.thermomix.add(device);
    if (!this.signedIn) {
      device.setUnavailable('Not signed in to Cookidoo. Sign in from the app settings.').catch(this.app.error);
      return;
    }
    device.setAvailable().catch(this.app.error);
    this.startMonitoring().catch((err) => {
      this.app.addLog(`push start failed: ${err.message}`);
      device.setPushStatus(`Failed: ${err.message}`);
    });
  }

  detachThermomix(device) {
    this.thermomix.delete(device);
    if (this.thermomix.size === 0) this.stopMonitoring({ unregister: true }).catch(this.app.error);
  }

  restartThermomix() {
    for (const d of this.thermomix) {
      d.unsetWarning().catch(this.app.error);
      this.attachThermomix(d);
    }
  }

  async startMonitoring({ fresh = false } = {}) {
    if (!this.client) return;
    if (this.monitoring && !fresh) return;
    if (this.monitoring) await this.stopMonitoring({ unregister: true });
    const push = this.homey.settings.get(PUSH_KEY) || {};
    if (!push.mobileAppId) push.mobileAppId = crypto.randomUUID();
    if (fresh) delete push.credentials;
    this.homey.settings.set(PUSH_KEY, push);

    const monitoring = new RemoteMonitoring({
      client: this.client,
      mobileAppId: push.mobileAppId,
      credentials: push.credentials || null,
      persistentIds: push.persistentIds || [],
      log: (...a) => this.app.addLog(`[push] ${a.join(' ')}`),
    });
    const save = (patch) => this.homey.settings.set(PUSH_KEY, { ...(this.homey.settings.get(PUSH_KEY) || {}), ...patch });
    monitoring.on('credentials', (credentials) => save({ credentials }));
    monitoring.on('persistentId', (id) => save({ persistentIds: ((this.homey.settings.get(PUSH_KEY) || {}).persistentIds || []).concat(id).slice(-20) }));
    monitoring.on('activity', (a) => {
      this.app.addLog(`push ${a.state} ${a.recipeName || ''} ${a.remainingSeconds ?? ''}s`);
      for (const d of this.thermomix) d.onActivity(a);
    });
    monitoring.on('connected', () => { for (const d of this.thermomix) d.setPushStatus('Connected'); });
    monitoring.on('error', (err) => this.app.addLog(`push error: ${err.message}`));
    this.monitoring = monitoring;
    await monitoring.start();
  }

  async stopMonitoring({ unregister }) {
    if (!this.monitoring) return;
    const m = this.monitoring;
    this.monitoring = null;
    await m.stop({ unregister });
  }

}

module.exports = { CookidooAccount, DEFAULT_PREFS };
