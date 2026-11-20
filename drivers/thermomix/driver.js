'use strict';

const Homey = require('homey');
const { CookidooAccount } = require('../../lib/CookidooAccount');

class ThermomixDriver extends Homey.Driver {

  async onInit() {
    this.homey.flow.getConditionCard('is_cooking')
      .registerRunListener(({ device }) => device.getCapabilityValue('thermomix_state') === 'running');
    this.homey.flow.getConditionCard('remaining_less_than')
      .registerRunListener(({ device, minutes }) => {
        const remaining = device.getCapabilityValue('thermomix_remaining');
        return remaining !== null && remaining < minutes;
      });
  }

  /**
   * One pairing session does everything: if the app is already signed in to
   * Cookidoo it jumps straight to the machine list, otherwise it asks for
   * country/language and credentials first, then lists the TM7s.
   */
  async onPair(session) {
    const cookidoo = this.homey.app.cookidoo;
    let localization = null;

    session.setHandler('status', async () => ({ signedIn: cookidoo.signedIn && !cookidoo.authProblem }));
    session.setHandler('get_localizations', async () => CookidooAccount.localizations());
    session.setHandler('set_localization', async (loc) => {
      localization = loc;
      return true;
    });
    session.setHandler('login', async ({ username, password }) => {
      if (!localization) throw new Error('Choose a country and language first');
      await cookidoo.login({ email: username, password, ...localization });
      return true;
    });
    session.setHandler('list_devices', async () => {
      const devices = await cookidoo.listTM7();
      if (devices.length === 0) {
        throw new Error('No Thermomix TM7 found on this Cookidoo account. Live status only works with a TM7.');
      }
      return devices;
    });
  }

}

module.exports = ThermomixDriver;
