'use strict';

/**
 * Web API for the app settings page (/settings/index.html).
 * Routes are declared under "api" in .homeycompose/app.json.
 */

const { CookidooAccount } = require('./lib/CookidooAccount');
const { dictionary } = require('./lib/i18n');

const c = (homey) => homey.app.cookidoo;

module.exports = {
  async getStatus({ homey }) {
    c(homey).markViewed();
    return { ...c(homey).publicSnapshot(), prefs: c(homey).prefs, thermomix: homey.app.thermomixDevices().map((d) => homey.app.publicThermomix(d)) };
  },

  async i18n({ homey }) {
    return dictionary(homey);
  },

  async viewing({ homey }) {
    c(homey).markViewed();
    return true;
  },

  async getLocalizations() {
    return CookidooAccount.localizations();
  },

  async login({ homey, body }) {
    return c(homey).login(body || {});
  },

  async logout({ homey }) {
    return c(homey).logout();
  },

  async setPrefs({ homey, body }) {
    return c(homey).setPrefs(body || {});
  },

  async getShopping({ homey }) {
    return c(homey).publicSnapshot().shopping;
  },

  async addItem({ homey, body }) {
    await c(homey).addItem(body && body.name);
    return c(homey).publicSnapshot().shopping;
  },

  async setOwned({ homey, params, body }) {
    await c(homey).setOwned(params.id, !!(body && body.isOwned));
    return c(homey).publicSnapshot().shopping;
  },

  async removeRecipe({ homey, params }) {
    await c(homey).removeRecipeFromList(params.id);
    return c(homey).publicSnapshot().shopping;
  },

  async removeItem({ homey, params }) {
    await c(homey).removeItem(params.id);
    return c(homey).publicSnapshot().shopping;
  },

  async clearShopping({ homey }) {
    await c(homey).clearList();
    return true;
  },

  async getWeek({ homey }) {
    return c(homey).publicSnapshot().week;
  },

  async getThermomix({ homey }) {
    return homey.app.thermomixDevices().map((d) => homey.app.publicThermomix(d));
  },

  async getLog({ homey }) {
    return homey.app.logLines.slice().reverse();
  },

  async syncNow({ homey }) {
    await c(homey).poll();
    return c(homey).publicSnapshot();
  },

  async reregisterPush({ homey }) {
    await c(homey).startMonitoring({ fresh: true });
    return true;
  },
};
