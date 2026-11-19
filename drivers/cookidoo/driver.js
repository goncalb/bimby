'use strict';

const Homey = require('homey');
const { CookidooClient } = require('../../lib/CookidooClient');
const localizations = require('../../lib/localization.json');

const DAY_MS = 24 * 60 * 60 * 1000;

class CookidooAccountDriver extends Homey.Driver {

  async onInit() {
    const cond = (id, fn) => this.homey.flow.getConditionCard(id).registerRunListener(fn);
    const act = (id, fn) => this.homey.flow.getActionCard(id).registerRunListener(fn);

    cond('item_on_list', ({ device, item }) => {
      const found = device.findItem(item);
      return !!found && !found.isOwned;
    });
    cond('list_more_than', ({ device, count }) => device.getCapabilityValue('cookidoo_list_remaining') > count);
    cond('meal_planned', ({ device, when }) => !!device.mealFor(when === 'tomorrow' ? new Date(Date.now() + DAY_MS) : new Date()));
    cond('subscription_is', ({ device, type }) => device.getCapabilityValue('cookidoo_subscription') === type);

    act('add_item', ({ device, item }) => device.addItem(item));
    act('check_item', ({ device, item }) => device.setOwned(item.id, true));
    act('remove_item', ({ device, item }) => device.removeItem(item.id));
    act('add_recipe_ingredients', ({ device, recipe }) => device.addRecipeIngredients(recipe.id));
    act('remove_recipe_ingredients', ({ device, recipe }) => device.removeRecipeIngredients(recipe.id));
    act('plan_recipe', ({ device, recipe, day }) => device.planRecipe(recipe.id, CookidooAccountDriver.parseFlowDate(day)));
    act('clear_list', ({ device }) => device.clearList());
    act('sync_now', ({ device }) => device.poll());
    act('get_list_text', ({ device }) => device.listText());
    act('get_meal', ({ device, when }) => {
      const meal = device.mealFor(when === 'tomorrow' ? new Date(Date.now() + DAY_MS) : new Date());
      return { recipe: meal ? meal.name : '', url: meal ? meal.url : '' };
    });

    // Autocomplete: items on the list, additional items, and known recipes.
    const items = (filter) => async (query, { device }) => {
      if (!device.snapshot) await device.poll().catch(() => null);
      if (!device.snapshot) return [];
      return device.allItems(device.snapshot.shopping)
        .filter(filter)
        .filter((i) => i.name.toLowerCase().includes(String(query).toLowerCase()))
        .map((i) => ({ id: i.id, name: i.name, description: i.recipe || 'Additional purchase' }));
    };
    this.homey.flow.getActionCard('check_item').registerArgumentAutocompleteListener('item', items((i) => !i.isOwned));
    this.homey.flow.getActionCard('remove_item').registerArgumentAutocompleteListener('item', items((i) => i.kind === 'additional'));

    const recipes = async (query, { device }) => {
      const q = String(query).trim();
      const known = device.knownRecipes().filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
      // Allow a raw recipe id (e.g. r59322) or a Cookidoo recipe URL.
      const idMatch = q.match(/(r\d+)\b/);
      if (idMatch && !known.some((r) => r.id === idMatch[1])) known.unshift({ id: idMatch[1], name: idMatch[1], description: 'Recipe ID' });
      return known;
    };
    ['add_recipe_ingredients', 'plan_recipe'].forEach((id) => this.homey.flow.getActionCard(id).registerArgumentAutocompleteListener('recipe', recipes));
    this.homey.flow.getActionCard('remove_recipe_ingredients').registerArgumentAutocompleteListener('recipe', async (query, { device }) => {
      if (!device.snapshot) return [];
      return device.snapshot.shopping.recipes
        .filter((r) => r.name.toLowerCase().includes(String(query).toLowerCase()))
        .map((r) => ({ id: r.id, name: r.name }));
    });
  }

  /** Flow date args arrive as dd-mm-yyyy. */
  static parseFlowDate(value) {
    const m = String(value).match(/^(\d{2})-(\d{2})-(\d{4})$/);
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : new Date(value);
  }

  async onPair(session) {
    let localization = null;
    let client = null;
    let email = null;
    let password = null;

    session.setHandler('get_localizations', async () => localizations);
    session.setHandler('set_localization', async (loc) => {
      localization = localizations.find((l) => l.country_code === loc.country_code && l.language === loc.language);
      if (!localization) throw new Error('Unknown country/language');
      return true;
    });

    session.setHandler('login', async ({ username, password: pw }) => {
      if (!localization) throw new Error('Choose a country and language first');
      client = new CookidooClient({
        email: username, password: pw, localization, log: (...a) => this.homey.app.addLog(`[pair] ${a.join(' ')}`),
      });
      await client.login();
      email = username;
      password = pw;
      return true;
    });

    session.setHandler('list_devices', async () => {
      return [{
        name: 'Cookidoo',
        data: { id: `${email.toLowerCase()}|${localization.country_code}` },
        store: {
          email, password, localization, auth: client.authData,
        },
        settings: { status_account: email },
      }];
    });
  }

  async onRepair(session, device) {
    session.setHandler('login', async ({ username, password }) => {
      await device.onRepairCredentials({ email: username, password });
      return true;
    });
  }

}

module.exports = CookidooAccountDriver;
