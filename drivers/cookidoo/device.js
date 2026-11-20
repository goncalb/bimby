'use strict';

const Homey = require('homey');
const crypto = require('crypto');
const { CookidooClient, CookidooAuthError, isoDay } = require('../../lib/CookidooClient');
const { RemoteMonitoring } = require('../../lib/RemoteMonitoring');

const DAY_MS = 24 * 60 * 60 * 1000;

class CookidooAccountDevice extends Homey.Device {

  async onInit() {
    this.snapshot = null;
    this.monitoring = null;
    this.thermomixDevices = new Set();
    this.lastMealTriggerDay = this.getStoreValue('lastMealTriggerDay') || null;
    this.lastSubscriptionWarnDay = null;

    this.client = this.createClient();

    this.registerCapabilityListener('button.sync', () => this.poll());
    this.registerCapabilityListener('button.clear_list', () => this.clearList());

    // Don't await anything slow in onInit: Homey's "adding devices" screen waits for it.
    this.setSettings({
      status_account: this.getStoreValue('email') || '',
      status_market: this.marketLabel(),
    }).catch(this.error);

    this.homey.app.registerAccount(this);
    this.schedulePolling();
    this.mealTimer = this.homey.setInterval(() => this.checkMealTrigger().catch(this.error), 60 * 1000);
    this.homey.setTimeout(() => this.poll().catch(this.error), 1000);
  }

  createClient() {
    return new CookidooClient({
      email: this.getStoreValue('email'),
      password: this.getStoreValue('password'),
      localization: this.getStoreValue('localization'),
      auth: this.getStoreValue('auth'),
      onAuthChange: (auth) => this.setStoreValue('auth', auth).catch(this.error),
      log: (...args) => this.homey.app.addLog(`[account] ${args.join(' ')}`),
    });
  }

  marketLabel() {
    const loc = this.getStoreValue('localization');
    return loc ? `${loc.country_code.toUpperCase()} · ${loc.language}` : '';
  }

  schedulePolling() {
    if (this.pollTimer) this.homey.clearInterval(this.pollTimer);
    const seconds = Math.max(30, Number(this.getSetting('poll_interval')) || 90);
    this.pollTimer = this.homey.setInterval(() => this.poll().catch(this.error), seconds * 1000);
  }

  async onSettings({ changedKeys }) {
    if (changedKeys.includes('poll_interval')) this.homey.setTimeout(() => this.schedulePolling(), 0);
  }

  // ------------------------------------------------------------- polling

  async poll() {
    if (this.polling) return this.polling;
    this.polling = this.doPoll().finally(() => { this.polling = null; });
    return this.polling;
  }

  async doPoll() {
    try {
      const today = new Date();
      const tomorrow = new Date(today.getTime() + DAY_MS);
      const [shopping, week, subscription] = await Promise.all([
        this.client.getShoppingList(),
        this.client.getWeek(today),
        this.client.getActiveSubscription(),
      ]);
      let days = week;
      if (!days.some((d) => d.day === isoDay(tomorrow))) {
        days = days.concat(await this.client.getWeek(tomorrow).catch(() => []));
      }

      const snapshot = { shopping, week: days, subscription, at: new Date().toISOString() };
      await this.applySnapshot(snapshot);
      await this.unsetWarning().catch(this.error);
      if (this.getCapabilityValue('alarm_cookidoo_auth')) await this.setCapabilityValue('alarm_cookidoo_auth', false);
      this.homey.app.addLog(`sync ok · ${this.countRemaining(shopping)} items left · ${this.mealsThisWeek(week)} meals`);
    } catch (err) {
      this.homey.app.addLog(`sync failed: ${err.message}`);
      if (err instanceof CookidooAuthError) {
        await this.setCapabilityValue('alarm_cookidoo_auth', true).catch(this.error);
        await this.setWarning('Sign-in failed. Use Repair to sign in again.').catch(this.error);
      }
      throw err;
    }
  }

  allItems(shopping) {
    const ingredients = shopping.recipes.flatMap((r) => r.ingredients.map((i) => ({ ...i, kind: 'ingredient', recipe: r.name })));
    const additional = shopping.additional.map((i) => ({ ...i, kind: 'additional', recipe: null }));
    return [...ingredients, ...additional];
  }

  countRemaining(shopping) {
    return this.allItems(shopping).filter((i) => !i.isOwned).length;
  }

  mealsThisWeek(week) {
    return week.reduce((n, d) => n + d.recipes.length, 0);
  }

  mealFor(date) {
    if (!this.snapshot) return null;
    const day = this.snapshot.week.find((d) => d.day === isoDay(date));
    return day && day.recipes.length ? day.recipes[0] : null;
  }

  async applySnapshot(next) {
    const prev = this.snapshot;
    this.snapshot = next;

    const items = this.allItems(next.shopping);
    const remaining = items.filter((i) => !i.isOwned).length;
    const today = this.mealFor(new Date());
    const tomorrow = this.mealFor(new Date(Date.now() + DAY_MS));
    const subDays = next.subscription && next.subscription.expires
      ? Math.max(0, Math.ceil((new Date(next.subscription.expires).getTime() - Date.now()) / DAY_MS))
      : null;
    const subType = next.subscription ? (['premium', 'trial', 'free'].includes(next.subscription.type) ? next.subscription.type : 'unknown') : 'free';

    await Promise.all([
      this.setCapabilityValue('cookidoo_list_remaining', remaining),
      this.setCapabilityValue('cookidoo_additional_count', next.shopping.additional.filter((i) => !i.isOwned).length),
      this.setCapabilityValue('cookidoo_recipes_on_list', next.shopping.recipes.length),
      this.setCapabilityValue('cookidoo_meal_today', today ? today.name : '—'),
      this.setCapabilityValue('cookidoo_meal_tomorrow', tomorrow ? tomorrow.name : '—'),
      this.setCapabilityValue('cookidoo_meals_week', this.mealsThisWeek(next.week.slice(0, 7))),
      this.setCapabilityValue('cookidoo_subscription', subType),
      this.setCapabilityValue('cookidoo_subscription_days', subDays),
      this.setSettings({ status_last_sync: new Date().toLocaleString() }),
    ]).catch(this.error);

    this.homey.api.realtime('cookidoo.update', this.homey.app.publicSnapshot(this));

    if (!prev) return; // first sync: no change triggers
    await this.fireChangeTriggers(prev, next, remaining).catch(this.error);
    await this.checkSubscription(subType, subDays).catch(this.error);
  }

  async fireChangeTriggers(prev, next, remaining) {
    const before = new Map(this.allItems(prev.shopping).map((i) => [i.id, i]));
    for (const item of this.allItems(next.shopping)) {
      const old = before.get(item.id);
      if (!old) {
        await this.trigger('item_added', { item: item.name, source: item.kind === 'additional' ? 'manual' : item.recipe || 'recipe', count: remaining });
      } else if (!old.isOwned && item.isOwned) {
        await this.trigger('item_checked', { item: item.name, remaining });
      }
    }
    const prevRemaining = this.allItems(prev.shopping).filter((i) => !i.isOwned).length;
    if (prevRemaining > 0 && remaining === 0) await this.trigger('list_empty', {});

    const summary = (week) => week.filter((d) => d.recipes.length).map((d) => `${d.day}: ${d.recipes.map((r) => r.name).join(' + ')}`).join(', ');
    if (summary(prev.week) !== summary(next.week)) await this.trigger('meal_plan_changed', { summary: summary(next.week) });
  }

  async checkSubscription(type, days) {
    const warn = Number(this.getSetting('subscription_warn_days')) || 14;
    const todayKey = isoDay(new Date());
    if (days !== null && days <= warn && this.lastSubscriptionWarnDay !== todayKey) {
      this.lastSubscriptionWarnDay = todayKey;
      await this.trigger('subscription_ending', { type, days });
    }
  }

  async checkMealTrigger() {
    const [hh, mm] = String(this.getSetting('meal_trigger_time') || '07:30').split(':').map(Number);
    const now = new Date();
    const key = isoDay(now);
    if (this.lastMealTriggerDay === key) return;
    if (now.getHours() < hh || (now.getHours() === hh && now.getMinutes() < mm)) return;
    this.lastMealTriggerDay = key;
    await this.setStoreValue('lastMealTriggerDay', key);
    const meal = this.mealFor(now);
    if (!meal) return;
    const tomorrow = this.mealFor(new Date(now.getTime() + DAY_MS));
    await this.trigger('meal_today', { recipe: meal.name, url: meal.url, tomorrow: tomorrow ? tomorrow.name : '' });
  }

  async trigger(id, tokens) {
    return this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens).catch(this.error);
  }

  // --------------------------------------------------------- actions

  findItem(query) {
    if (!this.snapshot) return null;
    const q = String(query).toLowerCase();
    const items = this.allItems(this.snapshot.shopping);
    return items.find((i) => i.id === query) || items.find((i) => i.name.toLowerCase() === q)
      || items.find((i) => i.name.toLowerCase().includes(q)) || null;
  }

  async addItem(name) {
    await this.client.addAdditionalItems([name]);
    await this.poll();
  }

  async setOwned(id, isOwned = true) {
    const item = this.findItem(id);
    if (!item) throw new Error(`Item not found: ${id}`);
    if (item.kind === 'additional') await this.client.setAdditionalItemsOwned([{ id: item.id, isOwned }]);
    else await this.client.setIngredientsOwned([{ id: item.id, isOwned }]);
    await this.poll();
  }

  async removeItem(id) {
    const item = this.findItem(id);
    if (!item || item.kind !== 'additional') throw new Error('Only additional purchases can be removed');
    await this.client.removeAdditionalItems([item.id]);
    await this.poll();
  }

  async clearList() {
    await this.client.clearShoppingList();
    await this.poll();
  }

  async addRecipeIngredients(recipeId) {
    await this.client.addRecipesToShoppingList([recipeId]);
    await this.poll();
  }

  async removeRecipeIngredients(recipeId) {
    await this.client.removeRecipesFromShoppingList([recipeId]);
    await this.poll();
  }

  async planRecipe(recipeId, date) {
    await this.client.addRecipesToDay(date, [recipeId]);
    await this.poll();
  }

  listText() {
    if (!this.snapshot) return { text: '', count: 0 };
    const withQty = this.getSetting('list_include_qty');
    const sep = this.getSetting('list_separator') === 'newline' ? '\n' : ', ';
    const open = this.allItems(this.snapshot.shopping).filter((i) => !i.isOwned);
    return { text: open.map((i) => (withQty && i.description ? `${i.description} ${i.name}` : i.name)).join(sep), count: open.length };
  }

  /** Recipes known from the plan and the list, for autocomplete. */
  knownRecipes() {
    if (!this.snapshot) return [];
    const map = new Map();
    this.snapshot.week.forEach((d) => d.recipes.forEach((r) => map.set(r.id, { id: r.id, name: r.name, description: `Planned ${d.day}` })));
    this.snapshot.shopping.recipes.forEach((r) => map.set(r.id, { id: r.id, name: r.name, description: 'On the shopping list' }));
    return [...map.values()];
  }

  // ------------------------------------------------- remote monitoring

  attachThermomix(device) {
    this.thermomixDevices.add(device);
    this.startMonitoring().catch((err) => {
      this.homey.app.addLog(`push start failed: ${err.message}`);
      device.setPushStatus(`Failed: ${err.message}`);
    });
  }

  detachThermomix(device) {
    this.thermomixDevices.delete(device);
    if (this.thermomixDevices.size === 0 && this.monitoring) {
      this.monitoring.stop({ unregister: true }).catch(this.error);
      this.monitoring = null;
    }
  }

  async startMonitoring({ fresh = false } = {}) {
    if (this.monitoring && !fresh) return;
    if (this.monitoring) await this.monitoring.stop({ unregister: true });
    let mobileAppId = this.getStoreValue('mobileAppId');
    if (!mobileAppId) {
      mobileAppId = crypto.randomUUID();
      await this.setStoreValue('mobileAppId', mobileAppId);
    }
    const monitoring = new RemoteMonitoring({
      client: this.client,
      mobileAppId,
      credentials: fresh ? null : this.getStoreValue('fcmCredentials'),
      persistentIds: this.getStoreValue('fcmPersistentIds') || [],
      log: (...a) => this.homey.app.addLog(`[push] ${a.join(' ')}`),
    });
    monitoring.on('credentials', (c) => this.setStoreValue('fcmCredentials', c).catch(this.error));
    monitoring.on('persistentId', (id) => {
      const ids = (this.getStoreValue('fcmPersistentIds') || []).concat(id).slice(-20);
      this.setStoreValue('fcmPersistentIds', ids).catch(this.error);
    });
    monitoring.on('activity', (a) => {
      this.homey.app.addLog(`push ${a.state} ${a.recipeName || ''} ${a.remainingSeconds ?? ''}s`);
      for (const d of this.thermomixDevices) d.onActivity(a);
    });
    monitoring.on('connected', () => { for (const d of this.thermomixDevices) d.setPushStatus('Connected'); });
    monitoring.on('error', (err) => this.homey.app.addLog(`push error: ${err.message}`));
    this.monitoring = monitoring;
    await monitoring.start();
  }

  // ------------------------------------------------------ lifecycle

  async onRepairCredentials({ email, password }) {
    const probe = new CookidooClient({ email, password, localization: this.getStoreValue('localization') });
    await probe.login();
    await this.setStoreValue('email', email);
    await this.setStoreValue('password', password);
    await this.setStoreValue('auth', probe.authData);
    this.client = this.createClient();
    if (this.monitoring) this.monitoring.client = this.client;
    await this.poll();
  }

  async onDeleted() {
    this.onUninit();
    if (this.monitoring) await this.monitoring.stop({ unregister: true }).catch(this.error);
  }

  onUninit() {
    if (this.pollTimer) this.homey.clearInterval(this.pollTimer);
    if (this.mealTimer) this.homey.clearInterval(this.mealTimer);
    this.homey.app.unregisterAccount(this);
  }

}

module.exports = CookidooAccountDevice;
