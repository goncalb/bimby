'use strict';

module.exports = {
  async get({ homey }) {
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },
  async add({ homey, body }) {
    await homey.app.account().addItem(String(body.name || '').trim());
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },
  async owned({ homey, params, body }) {
    await homey.app.account().setOwned(params.id, !!body.isOwned);
    return homey.app.publicSnapshot(homey.app.account()).shopping;
  },
};
