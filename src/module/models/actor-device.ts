/**
 * Data model for Device actors: the connected objects of a scene that are
 * neither a vehicle nor a server (camera, maglock, sensor, terminal…).
 *
 * A device has a single rating, its index. It is both its Firewall (what its
 * matrix condition monitor resists with) and the number of successes it
 * opposes to a matrix action against it.
 */
export const DEVICE_TYPES = {
  camera: { label: 'SRA2.DEVICE.TYPES.CAMERA', icon: 'fa-video', img: 'systems/sra2/icons/devices/camera.svg' },
  lock: { label: 'SRA2.DEVICE.TYPES.LOCK', icon: 'fa-lock', img: 'systems/sra2/icons/devices/lock.svg' },
  sensor: { label: 'SRA2.DEVICE.TYPES.SENSOR', icon: 'fa-satellite-dish', img: 'systems/sra2/icons/devices/sensor.svg' },
  terminal: { label: 'SRA2.DEVICE.TYPES.TERMINAL', icon: 'fa-desktop', img: 'systems/sra2/icons/devices/terminal.svg' },
  commlink: { label: 'SRA2.DEVICE.TYPES.COMMLINK', icon: 'fa-mobile-screen', img: 'systems/sra2/icons/devices/commlink.svg' },
  other: { label: 'SRA2.DEVICE.TYPES.OTHER', icon: 'fa-microchip', img: 'systems/sra2/icons/devices/device.svg' },
} as const;

export type DeviceType = keyof typeof DEVICE_TYPES;

export const DEVICE_DEFAULT_TYPE: DeviceType = 'camera';
export const DEVICE_INDEX_MIN = 1;
export const DEVICE_INDEX_MAX = 12;

/** The picture a device of this type gets when none was chosen */
export function getDeviceTypeImg(deviceType: unknown): string {
  return (DEVICE_TYPES[deviceType as DeviceType] ?? DEVICE_TYPES.other).img;
}

/** True for a picture nobody chose: none, Foundry's default, or the picture of a device type */
export function isDefaultDeviceImg(img: unknown): boolean {
  if (!img || img === 'icons/svg/mystery-man.svg') return true;
  return Object.values(DEVICE_TYPES).some(type => type.img === img);
}

/**
 * What changing the type of a device does to its pictures: the portrait and
 * the prototype token each follow the new type as long as nobody chose a
 * picture for them. `formImg` is the portrait as the sheet submits it, which
 * may have been picked a moment ago and not be saved yet.
 */
export function getDeviceTypeChangeImages(
  newType: unknown,
  current: { img?: unknown; tokenImg?: unknown },
  formImg?: unknown
): { img?: string; tokenImg?: string } {
  const typeImg = getDeviceTypeImg(newType);
  const result: { img?: string; tokenImg?: string } = {};
  if (isDefaultDeviceImg(formImg ?? current.img)) result.img = typeImg;
  if (isDefaultDeviceImg(current.tokenImg)) result.tokenImg = typeImg;
  return result;
}

/**
 * Matrix damage thresholds of a device: like a cyberdeck, it resists with its
 * Firewall (light: FW, severe: 2 × FW, incapacitating: 3 × FW).
 */
export function getDeviceDamageThresholds(firewall: number): { light: number; severe: number; incapacitating: number } {
  const fw = Math.max(0, Number(firewall) || 0);
  return { light: fw, severe: fw * 2, incapacitating: fw * 3 };
}

export class DeviceDataModel extends foundry.abstract.TypeDataModel<any, Actor> {
  static override defineSchema(): any {
    const fields = foundry.data.fields;

    const deviceTypeChoices: Record<string, string> = {};
    Object.entries(DEVICE_TYPES).forEach(([key, value]) => {
      deviceTypeChoices[key] = value.label;
    });

    return {
      deviceType: new fields.StringField({
        required: true,
        initial: DEVICE_DEFAULT_TYPE,
        choices: deviceTypeChoices,
        label: "SRA2.DEVICE.DEVICE_TYPE"
      }),
      index: new fields.NumberField({
        required: true,
        // An emptied input goes back to the initial value instead of staying empty
        nullable: false,
        initial: 3,
        min: DEVICE_INDEX_MIN,
        max: DEVICE_INDEX_MAX,
        integer: true,
        label: "SRA2.DEVICE.INDEX"
      }),
      // A device that is switched off or has no wireless link does not show in AR,
      // and is only reached from the Matrix through a direct connection
      connected: new fields.BooleanField({
        required: true,
        initial: true,
        label: "SRA2.DEVICE.CONNECTED"
      }),
      reference: new fields.StringField({
        required: false,
        initial: "",
        label: "SRA2.REFERENCE"
      }),
      description: new fields.StringField({
        required: false,
        initial: "",
        label: "SRA2.DEVICE.DESCRIPTION"
      }),
      gmDescription: new fields.StringField({
        required: false,
        initial: "",
        label: "SRA2.GM_DESCRIPTION"
      }),
      damage: new fields.SchemaField({
        light: new fields.ArrayField(new fields.BooleanField({
          required: true,
          initial: false
        }), {
          required: true,
          initial: [false, false]
        }),
        severe: new fields.ArrayField(new fields.BooleanField({
          required: true,
          initial: false
        }), {
          required: true,
          initial: [false]
        }),
        incapacitating: new fields.BooleanField({
          required: true,
          initial: false
        })
      })
    };
  }

  override prepareDerivedData(): void {
    const index = (this as any).index || DEVICE_INDEX_MIN;

    (this as any).attributes = { firewall: index };
    // Successes opposed to a matrix action against the device
    (this as any).threshold = index;
    (this as any).damageThresholds = getDeviceDamageThresholds(index);
  }
}
