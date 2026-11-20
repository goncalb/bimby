'use strict';

/**
 * Live Thermomix (TM7) cook state over Firebase Cloud Messaging.
 *
 * Cookidoo has no endpoint that returns the current cook state. The appliance
 * pushes it to the Cookidoo mobile app as an FCM data message. To observe it we
 * obtain our own FCM token for the Cookidoo Firebase project, register it with
 * the Cookidoo remote-monitoring (RMI) backend, then decode incoming messages.
 *
 * Port of `cookidoo_api.remote_monitoring` (MIT). EXPERIMENTAL: the Python
 * library uses `firebase-messaging`; this port uses `@eneris/push-receiver`.
 * Both register a non-Android FCM client against the app's Firebase project.
 * This has not been verified end to end on a TM7 from Homey yet.
 */

const EventEmitter = require('events');

// Public client identifiers of the Cookidoo Android app's Firebase project.
const FIREBASE = {
  apiKey: 'AIzaSyCPyZm8EAdpVhWhNLFv3cOw_Kx4iNxR_E4',
  appId: '1:447648593759:android:ebfbf2b01378844b',
  projectId: 'cookidoo-app',
  messagingSenderId: '447648593759',
};

const NESTED_KEYS = ['cookingActivity', 'remoteMonitoringInfo'];

function pushTimestamp(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return new Date(v > 1e12 ? v : v * 1000);
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return pushTimestamp(Number(s));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function pushNumber(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (!s || /^[-–—]+$/.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isNaN(n) ? null : n;
}

function pushBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return ['true', '1', 'yes'].includes(v.trim().toLowerCase());
  return !!v;
}

/** Pull the cook-state map out of a data message (flat, or nested as object/JSON). */
function cookStatePayload(data) {
  if (!data || typeof data !== 'object') return null;
  if ('deviceId' in data) return data;
  for (const key of NESTED_KEYS) {
    const v = data[key];
    if (v && typeof v === 'object') return v;
    if (typeof v === 'string') {
      try { return JSON.parse(v); } catch (e) { return null; }
    }
  }
  return null;
}

/** Normalise a cook-state payload (port of `cooking_activity_from_push`). */
function cookingActivityFromPush(d) {
  const first = (...keys) => {
    for (const k of keys) if (d[k] !== undefined && d[k] !== null) return d[k];
    return null;
  };
  let remaining = first('remainingDuration');
  remaining = remaining === null ? null : Number.parseInt(remaining, 10);
  if (Number.isNaN(remaining)) remaining = null;
  const completedAt = pushTimestamp(first('completedDate', 'completedTimestamp'));
  const endAt = pushTimestamp(first('endTimestamp'));
  if (remaining === null && (completedAt || endAt)) {
    remaining = Math.max(0, Math.round(((completedAt || endAt).getTime() - Date.now()) / 1000));
  }
  const state = first('state');
  return {
    deviceId: String(first('deviceId') || ''),
    cookingActivityId: first('cookingActivityId'),
    state: state ? String(state).toUpperCase() : null, // RUNNING | PAUSED | DONE | ACKNOWLEDGED | STALE
    recipeId: first('recipeId'),
    recipeName: first('leadingText', 'leadingInfoText', 'infoText'),
    step: first('trailingText', 'trailingInfoText'),
    remainingSeconds: remaining,
    isTimeEstimated: pushBool(d.isTimeEstimated || false),
    currentTemperature: pushNumber(first('primaryInfo')),
    targetTemperature: pushNumber(first('secondaryInfo')),
    messageTitle: first('messageTitle'),
    messageBody: first('messageBody'),
    messageCriticality: first('messageCriticality'),
    completedAt,
    staleAt: pushTimestamp(first('staleDate', 'staleTimestamp')),
  };
}

/** Flatten whatever shape the receiver hands us into a plain data map. */
function messageData(notification) {
  const msg = (notification && (notification.message || notification)) || {};
  if (msg.data && typeof msg.data === 'object') return msg.data;
  if (Array.isArray(msg.appData)) {
    return Object.fromEntries(msg.appData.map(({ key, value }) => [key, value]));
  }
  return msg;
}

class RemoteMonitoring extends EventEmitter {
  /**
   * @param {object} opts
   * @param {import('./CookidooClient').CookidooClient} opts.client
   * @param {string} opts.mobileAppId stable id for this Homey install
   * @param {object|null} opts.credentials saved FCM credentials (or null)
   * @param {string[]} [opts.persistentIds]
   * @param {(...a:any[])=>void} [opts.log]
   *
   * Events: 'activity' (normalised cook state), 'credentials' (save them),
   * 'persistentId' (save the last few to avoid replays), 'connected', 'error'.
   */
  constructor({ client, mobileAppId, credentials, persistentIds, log }) {
    super();
    this.client = client;
    this.mobileAppId = mobileAppId;
    this.credentials = credentials || null;
    this.persistentIds = persistentIds || [];
    this.log = log || (() => {});
    this.receiver = null;
    this.registeredToken = null;
  }

  get token() {
    return this.credentials && this.credentials.fcm ? this.credentials.fcm.token : null;
  }

  async start() {
    const { PushReceiver } = require('@eneris/push-receiver'); // CommonJS build
    this.receiver = new PushReceiver({
      firebase: FIREBASE,
      credentials: this.credentials || undefined,
      persistentIds: this.persistentIds,
      debug: false,
    });

    this.receiver.onCredentialsChanged(({ newCredentials }) => {
      this.credentials = newCredentials;
      this.emit('credentials', newCredentials);
      // Only re-register on a rotation after start(); start() registers the first token itself.
      if (this.started && this.token && this.token !== this.registeredToken) {
        this.register().catch((err) => this.emit('error', err));
      }
    });

    this.receiver.onNotification((notification) => {
      try {
        const payload = cookStatePayload(messageData(notification));
        if (notification.persistentId) this.emit('persistentId', notification.persistentId);
        this.log(`push received: ${JSON.stringify(messageData(notification)).slice(0, 500)}`);
        if (payload) this.emit('activity', cookingActivityFromPush(payload));
        else this.log('Push without cook state', JSON.stringify(notification).slice(0, 300));
      } catch (err) {
        this.emit('error', err);
      }
    });

    await this.receiver.connect();
    if (!this.token && this.receiver.fcmToken) this.credentials = { ...(this.credentials || {}), fcm: { token: this.receiver.fcmToken } };
    await this.register();
    this.started = true;
    this.log('listening for Thermomix push messages');
    this.emit('connected');
  }

  async register() {
    if (!this.token) throw new Error('No FCM token yet');
    await this.client.registerPushToken(this.token, this.mobileAppId);
    this.registeredToken = this.token;
    this.log('Push token registered with Cookidoo remote monitoring');
  }

  async stop({ unregister = false } = {}) {
    if (unregister && this.registeredToken) {
      try { await this.client.unregisterPushToken(this.registeredToken); } catch (err) { this.log('Unregister failed', err.message); }
    }
    if (this.receiver) {
      try { this.receiver.destroy(); } catch (err) { /* ignore */ }
      this.receiver = null;
    }
  }
}

module.exports = { RemoteMonitoring, cookingActivityFromPush, cookStatePayload };
