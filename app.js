'use strict';

const Homey = require('homey');

const LOG_LINES = 100;

class CookidooApp extends Homey.App {

  async onInit() {
    this.accounts = new Set();
    this.logLines = [];
    this.addLog('app started');
  }

  addLog(line) {
    const stamp = new Date().toTimeString().slice(0, 8);
    this.logLines.push(`${stamp} ${line}`);
    if (this.logLines.length > LOG_LINES) this.logLines.shift();
    this.log(line);
  }

  registerAccount(device) { this.accounts.add(device); }

  unregisterAccount(device) { this.accounts.delete(device); }

  /** The first (usually only) Cookidoo account device. */
  account() {
    const [first] = this.accounts;
    if (!first) throw new Error('No Cookidoo account added yet');
    return first;
  }

  thermomixDevices() {
    return this.homey.drivers.getDriver('thermomix').getDevices();
  }

  // ------------------------------------------- data for settings + widgets

  publicSnapshot(device) {
    const snap = device.snapshot;
    return {
      account: device.getStoreValue('email'),
      market: device.marketLabel(),
      at: snap ? snap.at : null,
      authProblem: !!device.getCapabilityValue('alarm_cookidoo_auth'),
      remaining: device.getCapabilityValue('cookidoo_list_remaining'),
      additional: device.getCapabilityValue('cookidoo_additional_count'),
      mealToday: device.getCapabilityValue('cookidoo_meal_today'),
      mealTomorrow: device.getCapabilityValue('cookidoo_meal_tomorrow'),
      mealsWeek: device.getCapabilityValue('cookidoo_meals_week'),
      subscription: device.getCapabilityValue('cookidoo_subscription'),
      subscriptionDays: device.getCapabilityValue('cookidoo_subscription_days'),
      shopping: snap ? snap.shopping : { recipes: [], additional: [] },
      week: snap ? snap.week : [],
    };
  }

  publicThermomix(device) {
    return {
      id: device.getData().id,
      name: device.getName(),
      model: device.getStoreValue('model'),
      state: device.getCapabilityValue('thermomix_state'),
      recipe: device.getCapabilityValue('thermomix_recipe'),
      step: device.getCapabilityValue('thermomix_step'),
      remaining: device.getCapabilityValue('thermomix_remaining'),
      temperature: device.getCapabilityValue('measure_temperature'),
      target: device.getCapabilityValue('thermomix_target_temperature'),
      message: device.getCapabilityValue('thermomix_message'),
      online: device.getCapabilityValue('thermomix_online'),
      push: device.getSetting('status_push'),
    };
  }

}

module.exports = CookidooApp;
