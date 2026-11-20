'use strict';

const Homey = require('homey');
const { CookidooAccount } = require('./lib/CookidooAccount');

const LOG_LINES = 100;

class CookidooApp extends Homey.App {

  async onInit() {
    this.logLines = [];
    this.addLog('app started');
    this.cookidoo = new CookidooAccount(this);
    await this.cookidoo.init();
  }

  addLog(line) {
    const stamp = new Date().toTimeString().slice(0, 8);
    this.logLines.push(`${stamp} ${line}`);
    if (this.logLines.length > LOG_LINES) this.logLines.shift();
    this.log(line);
  }

  thermomixDevices() {
    return this.homey.drivers.getDriver('thermomix').getDevices();
  }

  publicThermomix(device) {
    return {
      id: device.getData().id,
      name: device.getName(),
      state: device.getCapabilityValue('thermomix_state'),
      recipe: device.getCapabilityValue('thermomix_recipe'),
      step: device.getCapabilityValue('thermomix_step'),
      remaining: device.getCapabilityValue('thermomix_remaining'),
      remainingSeconds: device.activity ? device.activity.remainingSeconds : null,
      activityAt: device.activityAt || null,
      stepText: device.activity ? device.activity.step : null,
      temperature: device.getCapabilityValue('measure_temperature'),
      target: device.getCapabilityValue('thermomix_target_temperature'),
      message: device.getCapabilityValue('thermomix_message'),
      online: device.getCapabilityValue('thermomix_online'),
      push: device.getSetting('status_push'),
    };
  }

}

module.exports = CookidooApp;
