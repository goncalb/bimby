'use strict';

/**
 * Web API used by the app settings page (/settings/index.html).
 * Routes are declared under "api" in .homeycompose/app.json.
 */

module.exports = {
  async getStatus({ homey }) {
    const app = homey.app;
    let account = null;
    try { account = app.publicSnapshot(app.account()); } catch (e) { /* none yet */ }
    return { account, thermomix: app.thermomixDevices().map((d) => app.publicThermomix(d)) };
  },

  async getShopping({ homey }) {
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },

  async addItem({ homey, body }) {
    const name = String((body && body.name) || '').trim();
    if (!name) throw new Error('Missing item name');
    await homey.app.account().addItem(name);
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },

  async setOwned({ homey, params, body }) {
    await homey.app.account().setOwned(params.id, !!(body && body.isOwned));
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },

  async clearShopping({ homey }) {
    await homey.app.account().clearList();
    return true;
  },

  async getWeek({ homey }) {
    return homey.app.publicSnapshot(homey.app.account()).week;
  },

  async getThermomix({ homey }) {
    return homey.app.thermomixDevices().map((d) => homey.app.publicThermomix(d));
  },

  async getLog({ homey }) {
    return homey.app.logLines.slice().reverse();
  },

  async syncNow({ homey }) {
    await homey.app.account().poll();
    return homey.app.publicSnapshot(homey.app.account());
  },

  async reregisterPush({ homey }) {
    await homey.app.account().startMonitoring({ fresh: true });
    return true;
  },
};
