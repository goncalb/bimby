'use strict';

module.exports = {
  async viewing({ homey }) {
    homey.app.cookidoo.markViewed();
    return true;
  },
  async get({ homey }) {
    homey.app.cookidoo.markViewed();
    return homey.app.cookidoo.publicSnapshot().shopping;
  },
  async add({ homey, body }) {
    await homey.app.cookidoo.addItem(body && body.name);
    return homey.app.cookidoo.publicSnapshot().shopping;
  },
  async owned({ homey, params, body }) {
    await homey.app.cookidoo.setOwned(params.id, !!(body && body.isOwned));
    return homey.app.cookidoo.publicSnapshot().shopping;
  },
};
