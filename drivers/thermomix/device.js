'use strict';

const Homey = require('homey');

const STATES = {
  RUNNING: 'running', PAUSED: 'paused', DONE: 'done', ACKNOWLEDGED: 'acknowledged', STALE: 'stale',
};

class ThermomixDevice extends Homey.Device {

  async onInit() {
    this.activity = null;
    this.startedAt = null;
    this.almostDoneFired = false;
    this.lastMessage = null;

    if (this.getCapabilityValue('thermomix_state') === null) {
      await this.setCapabilityValue('thermomix_state', 'idle').catch(this.error);
    }
    this.registerCapabilityListener('button.reregister', async () => {
      const account = this.account();
      if (!account) throw new Error('Cookidoo account device not found');
      this.setPushStatus('Reconnecting…');
      await account.startMonitoring({ fresh: true });
    });

    if (this.getStoreValue('model') !== 'TM7') {
      this.setPushStatus('Live status needs a TM7');
      await this.setCapabilityValue('thermomix_online', false).catch(this.error);
      return;
    }

    this.homey.setTimeout(() => this.attach(), 2000); // let the account device init first
  }

  account() {
    return this.homey.drivers.getDriver('cookidoo').getDevices()
      .find((d) => d.getData().id === this.getStoreValue('accountId')) || null;
  }

  attach() {
    const account = this.account();
    if (!account) {
      this.setUnavailable('Cookidoo account device was removed').catch(this.error);
      return;
    }
    this.setPushStatus('Connecting…');
    account.attachThermomix(this);
  }

  setPushStatus(text) {
    this.setSettings({ status_push: text }).catch(this.error);
  }

  /** Accepts pushes for this appliance (learns its RMI device id on first push). */
  onActivity(a) {
    const known = this.getStoreValue('rmiDeviceId');
    if (known && a.deviceId && a.deviceId !== known) return;
    if (!known && a.deviceId) this.setStoreValue('rmiDeviceId', a.deviceId).catch(this.error);
    this.handle(a).catch(this.error);
  }

  async handle(a) {
    const prev = this.activity;
    this.activity = a;
    const state = STATES[a.state] || 'idle';
    const prevState = prev ? STATES[prev.state] || 'idle' : this.getCapabilityValue('thermomix_state');
    const remainingMin = a.remainingSeconds !== null ? Math.ceil(a.remainingSeconds / 60) : null;
    const recipe = a.recipeName || '';

    await Promise.all([
      this.setCapabilityValue('thermomix_state', state),
      this.setCapabilityValue('thermomix_recipe', recipe || '—'),
      this.setCapabilityValue('thermomix_step', a.step || '—'),
      this.setCapabilityValue('thermomix_remaining', remainingMin),
      this.setCapabilityValue('measure_temperature', a.currentTemperature),
      this.setCapabilityValue('thermomix_target_temperature', a.targetTemperature),
      this.setCapabilityValue('thermomix_online', state !== 'stale'),
      this.setCapabilityValue('thermomix_message', a.messageBody || a.messageTitle || '—'),
      this.setCapabilityValue('alarm_thermomix_attention', !!(a.messageBody || a.messageTitle) && state !== 'done'),
    ]).catch(this.error);

    const trig = (id, tokens) => this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens).catch(this.error);

    if (state === 'running' && prevState !== 'running' && prevState !== 'paused') {
      this.startedAt = Date.now();
      this.almostDoneFired = false;
      await this.setCapabilityValue('alarm_thermomix_done', false).catch(this.error);
      await trig('cooking_started', { recipe });
    }
    if (state === 'paused' && prevState === 'running') await trig('cooking_paused', { recipe });
    if (state === 'running' && prevState === 'paused') await trig('cooking_resumed', { recipe });
    if (a.step && (!prev || prev.step !== a.step)) await trig('step_changed', { step: a.step, remaining: remainingMin ?? 0, recipe });

    const threshold = Number(this.getSetting('almost_done_minutes')) || 5;
    if (state === 'running' && remainingMin !== null && remainingMin <= threshold && !this.almostDoneFired) {
      this.almostDoneFired = true;
      await trig('almost_done', { recipe, remaining: remainingMin });
    }

    if (state === 'done' && prevState !== 'done') {
      const duration = this.startedAt ? Math.round((Date.now() - this.startedAt) / 60000) : 0;
      await this.setCapabilityValue('alarm_thermomix_done', true).catch(this.error);
      await trig('cooking_finished', { recipe, duration });
      const minutes = Number(this.getSetting('done_alarm_minutes')) || 10;
      if (this.doneTimer) this.homey.clearTimeout(this.doneTimer);
      this.doneTimer = this.homey.setTimeout(() => this.setCapabilityValue('alarm_thermomix_done', false).catch(this.error), minutes * 60000);
    }
    if (state === 'acknowledged') await this.setCapabilityValue('alarm_thermomix_done', false).catch(this.error);

    const msgKey = `${a.messageTitle}|${a.messageBody}`;
    if ((a.messageTitle || a.messageBody) && msgKey !== this.lastMessage) {
      this.lastMessage = msgKey;
      await trig('message_received', { title: a.messageTitle || '', body: a.messageBody || '', criticality: a.messageCriticality || '' });
    }

    this.homey.api.realtime('thermomix.update', this.homey.app.publicThermomix(this));
  }

  onDeleted() {
    const account = this.account();
    if (account) account.detachThermomix(this);
  }

  onUninit() {
    if (this.doneTimer) this.homey.clearTimeout(this.doneTimer);
  }

}

module.exports = ThermomixDevice;
