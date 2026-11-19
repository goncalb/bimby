'use strict';

module.exports = {
  async get({ homey }) {
    return homey.app.publicSnapshot(homey.app.account()).week.slice(0, 7);
  },
};
