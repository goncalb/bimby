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
    const [first] = homey.app.thermomixDevices();
    return first ? homey.app.publicThermomix(first) : null;
  },
};
