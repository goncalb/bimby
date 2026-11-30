'use strict';

const { dictionary } = require('../../lib/i18n');

module.exports = {
  async i18n({ homey }) {
    return dictionary(homey);
  },
  async viewing({ homey }) {
    homey.app.cookidoo.markViewed();
    return true;
  },
  async get({ homey }) {
    homey.app.cookidoo.markViewed();
    const today = new Date().toISOString().slice(0, 10);
    return homey.app.cookidoo.publicSnapshot().week.filter((d) => d.day >= today).slice(0, 7);
  },
};
