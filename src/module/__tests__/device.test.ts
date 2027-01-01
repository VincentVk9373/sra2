import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../item-search.js', () => ({
  normalizeSearchText: (t: string) => (t ?? '').toLowerCase(),
}));

vi.mock('../models/item-feat.js', () => ({
  VEHICLE_TYPES: {},
  WEAPON_TYPES: {},
}));

const { DeviceDataModel, DEVICE_TYPES, getDeviceDamageThresholds, getDeviceTypeImg, isDefaultDeviceImg, getDeviceTypeChangeImages } =
  await import('../models/actor-device.js');
const { getDamageThresholds, hasOwnMatrixMonitor } = await import('../helpers/combat-helpers.js');

const makeDevice = (index: number) => {
  const device: any = new (DeviceDataModel as any)({ index, deviceType: 'camera', connected: true });
  device.prepareDerivedData();
  return device;
};

describe('device data model', () => {
  it('its index is its Firewall and the successes it opposes to a matrix action', () => {
    const device = makeDevice(4);
    expect(device.attributes).toEqual({ firewall: 4 });
    expect(device.threshold).toBe(4);
  });

  it('it resists matrix damage with its Firewall, like a cyberdeck', () => {
    expect(makeDevice(4).damageThresholds).toEqual({ light: 4, severe: 8, incapacitating: 12 });
    expect(getDeviceDamageThresholds(1)).toEqual({ light: 1, severe: 2, incapacitating: 3 });
    expect(getDeviceDamageThresholds(0)).toEqual({ light: 0, severe: 0, incapacitating: 0 });
    expect(getDeviceDamageThresholds(-3)).toEqual({ light: 0, severe: 0, incapacitating: 0 });
  });

  it('its index cannot be left empty: an emptied input goes back to the initial value', () => {
    const index = (DeviceDataModel as any).defineSchema().index.options;
    expect(index.nullable).toBe(false);
    expect(index.initial).toBe(3);
    expect([index.min, index.max, index.integer]).toEqual([1, 12, true]);
  });

  it('a device without an index counts as index 1', () => {
    const device: any = new (DeviceDataModel as any)({});
    device.prepareDerivedData();
    expect(device.threshold).toBe(1);
    expect(device.damageThresholds).toEqual({ light: 1, severe: 2, incapacitating: 3 });
  });
});

describe('device pictures', () => {
  it('each type has a label, an icon and a picture of its own', () => {
    const types = Object.values(DEVICE_TYPES) as any[];
    expect(types.length).toBeGreaterThan(0);
    for (const type of types) {
      expect(type.label).toMatch(/^SRA2\.DEVICE\.TYPES\.[A-Z_]+$/);
      expect(type.icon).toMatch(/^fa-/);
      expect(type.img).toMatch(/^systems\/sra2\/icons\/devices\/[a-z]+\.svg$/);
    }
    expect(new Set(types.map(type => type.img)).size).toBe(types.length);
  });

  it('getDeviceTypeImg: the picture of the type, or the generic one', () => {
    expect(getDeviceTypeImg('lock')).toBe(DEVICE_TYPES.lock.img);
    expect(getDeviceTypeImg('toaster')).toBe(DEVICE_TYPES.other.img);
    expect(getDeviceTypeImg(undefined)).toBe(DEVICE_TYPES.other.img);
  });

  it('isDefaultDeviceImg: a picture nobody chose', () => {
    expect(isDefaultDeviceImg(undefined)).toBe(true);
    expect(isDefaultDeviceImg('')).toBe(true);
    expect(isDefaultDeviceImg('icons/svg/mystery-man.svg')).toBe(true);
    expect(isDefaultDeviceImg(DEVICE_TYPES.camera.img)).toBe(true);
    expect(isDefaultDeviceImg('worlds/my-world/door-lock.webp')).toBe(false);
  });
});

describe('the pictures of a device follow its type', () => {
  const CAMERA = DEVICE_TYPES.camera.img;
  const LOCK = DEVICE_TYPES.lock.img;
  const CUSTOM = 'worlds/my-world/door-lock.webp';

  it('portrait and token follow as long as nobody chose a picture', () => {
    expect(getDeviceTypeChangeImages('lock', { img: CAMERA, tokenImg: CAMERA })).toEqual({ img: LOCK, tokenImg: LOCK });
    expect(getDeviceTypeChangeImages('lock', { img: undefined, tokenImg: 'icons/svg/mystery-man.svg' })).toEqual({ img: LOCK, tokenImg: LOCK });
  });

  it('a chosen picture is kept, each on its own', () => {
    expect(getDeviceTypeChangeImages('lock', { img: CUSTOM, tokenImg: CUSTOM })).toEqual({});
    expect(getDeviceTypeChangeImages('lock', { img: CUSTOM, tokenImg: CAMERA })).toEqual({ tokenImg: LOCK });
    expect(getDeviceTypeChangeImages('lock', { img: CAMERA, tokenImg: CUSTOM })).toEqual({ img: LOCK });
  });

  it('a portrait picked in the sheet and not saved yet is not thrown away', () => {
    expect(getDeviceTypeChangeImages('lock', { img: CAMERA, tokenImg: CAMERA }, CUSTOM)).toEqual({ tokenImg: LOCK });
    // The sheet submits the picture it shows: the saved one, when nothing was picked
    expect(getDeviceTypeChangeImages('lock', { img: CAMERA, tokenImg: CAMERA }, CAMERA)).toEqual({ img: LOCK, tokenImg: LOCK });
  });
});

describe('a device in matrix combat', () => {
  it('ICE and devices have a matrix monitor of their own', () => {
    expect(hasOwnMatrixMonitor({ type: 'ice' })).toBe(true);
    expect(hasOwnMatrixMonitor({ type: 'device' })).toBe(true);
    expect(hasOwnMatrixMonitor({ type: 'character' })).toBe(false);
    expect(hasOwnMatrixMonitor({ type: 'vehicle' })).toBe(false);
    expect(hasOwnMatrixMonitor(null)).toBe(false);
  });

  it('damage dealt to a device is measured against its own thresholds, whatever its type', () => {
    const device = { type: 'device', system: makeDevice(3) };
    for (const damageType of ['matrix', 'physical', 'biofeedback'] as const) {
      expect(getDamageThresholds(device, damageType)).toEqual({ light: 3, severe: 6, incapacitating: 9 });
    }
  });
});
