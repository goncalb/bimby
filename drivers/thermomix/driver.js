'use strict';

const Homey = require('homey');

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

  /** Lists appliances paired to every Cookidoo account already added. */
  async onPairListDevices() {
    const accounts = this.homey.drivers.getDriver('cookidoo').getDevices();
    if (accounts.length === 0) throw new Error('Add your Cookidoo account first.');
    const result = [];
    for (const account of accounts) {
      const models = await account.client.getDevices();
      for (const model of models) {
        result.push({
          name: `Thermomix ${model}`,
          data: { id: `${account.getData().id}|${model}` },
          store: { accountId: account.getData().id, model },
          settings: { status_model: model },
        });
      }
    }
    if (result.length === 0) throw new Error('No Thermomix is paired to your Cookidoo account.');
    return result;
  }

}

module.exports = ThermomixDriver;
