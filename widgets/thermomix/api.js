'use strict';

module.exports = {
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
