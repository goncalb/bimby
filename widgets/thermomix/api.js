'use strict';

module.exports = {
  async get({ homey }) {
    const [first] = homey.app.thermomixDevices();
    return first ? homey.app.publicThermomix(first) : null;
  },
};
