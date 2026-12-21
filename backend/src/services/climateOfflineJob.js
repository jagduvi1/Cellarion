const ClimateDevice = require('../models/ClimateDevice');
const { createNotification } = require('./notifications');
const { effectiveClimateConfig } = require('./climateAlerts');
const { tFor } = require('../utils/serverI18n');

// Smallest offlineAfterMin any cellar can configure (Cellar schema min). A
// device silent for less than this can't be offline under ANY config, so the
// query can exclude the whole healthy fleet up front instead of loading it and
// filtering in JS.
const MIN_OFFLINE_AFTER_MIN = 15;

// Sensor-offline detection, run from the scheduler every 15 minutes.
//
// A device is "offline" when it has posted before (lastSeenAt set) but has
// been silent longer than its cellar's offlineAfterMin. One notification per
// silence: offlineNotifiedAt marks it, and the ingest route clears the flag
// (with a recovery notification) when the device comes back. Devices that
// have NEVER posted are skipped — a freshly created device that was not set
// up yet is not an outage.
async function runClimateOfflineCheck(now = new Date()) {
  // lastSeenAt: { $lte } both requires a prior post (a null is not <= a date)
  // and bounds the set to devices silent past the smallest possible window,
  // so a fleet of healthy devices posting every few minutes isn't hydrated.
  const silentBefore = new Date(now.getTime() - MIN_OFFLINE_AFTER_MIN * 60 * 1000);
  const devices = await ClimateDevice.find({
    lastSeenAt: { $lte: silentBefore },
    offlineNotifiedAt: null,
  }).populate('cellar', 'name climate deletedAt').populate('user', 'preferences.language');

  let notified = 0;
  for (const device of devices) {
    const cellar = device.cellar && !device.cellar.deletedAt ? device.cellar : null;
    const cfg = effectiveClimateConfig(cellar);
    if (!cfg.alertsEnabled) continue;

    const silentMs = now.getTime() - device.lastSeenAt.getTime();
    if (silentMs < cfg.offlineAfterMin * 60 * 1000) continue;

    device.offlineNotifiedAt = now;
    await device.save();
    // The owner is populated for their language only; the notification takes the id.
    const owner = device.user;
    const t = tFor(owner?.preferences?.language);
    const count = Math.round(silentMs / 60000);
    await createNotification(
      owner?._id ?? owner,
      'climate_offline',
      t('notifications.climate.offline.title', { device: device.name }),
      cellar
        ? t('notifications.climate.offline.messageInCellar', { count, cellar: cellar.name })
        : t('notifications.climate.offline.message', { count }),
      cellar ? `/cellars/${cellar._id}` : '/settings#climate'
    );
    notified++;
  }

  return { checked: devices.length, notified };
}

module.exports = { runClimateOfflineCheck };
