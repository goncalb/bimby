'use strict';

module.exports = {
  async get({ homey }) {
    const today = new Date().toISOString().slice(0, 10);
    return homey.app.cookidoo.publicSnapshot().week.filter((d) => d.day >= today).slice(0, 7);
  },
};
