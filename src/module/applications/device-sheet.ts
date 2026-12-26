import * as SheetHelpers from '../helpers/sheet-helpers.js';
import { DEVICE_TYPES, DEVICE_INDEX_MIN, DEVICE_INDEX_MAX, getDeviceTypeImg, isDefaultDeviceImg } from '../models/actor-device.js';

/**
 * Device Sheet Application: camera, maglock, sensor, terminal…
 */
export class DeviceSheet extends ActorSheet {
  static override get defaultOptions(): DocumentSheet.Options<Actor> {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['sra2', 'sheet', 'actor', 'device'],
      template: 'systems/sra2/templates/actor-device-sheet.hbs',
      width: 600,
      height: 620,
      tabs: [],
      dragDrop: [],
      submitOnChange: false,
    });
  }

  /**
   * Handle form submission to update actor data. A device that still has the
   * picture of its type follows the type when it changes.
   */
  protected override async _updateObject(_event: Event, formData: any): Promise<any> {
    const expandedData = SheetHelpers.handleSheetUpdate(this.actor, formData);

    const newType = expandedData.system?.deviceType;
    if (newType && newType !== (this.actor.system as any).deviceType && isDefaultDeviceImg(this.actor.img)) {
      const img = getDeviceTypeImg(newType);
      expandedData.img = img;
      // The prototype token follows, unless it was given a picture of its own
      const tokenImg = (this.actor as any).prototypeToken?.texture?.src;
      if (isDefaultDeviceImg(tokenImg)) expandedData['prototypeToken.texture.src'] = img;
    }

    return this.actor.update(expandedData);
  }

  override getData(): any {
    const context = super.getData() as any;
    const system = this.actor.system as any;

    context.system = system;
    context.deviceTypes = DEVICE_TYPES;
    context.deviceTypeIcon = (DEVICE_TYPES as any)[system.deviceType]?.icon ?? DEVICE_TYPES.other.icon;
    context.indexMin = DEVICE_INDEX_MIN;
    context.indexMax = DEVICE_INDEX_MAX;
    context.isGM = (game as any).user?.isGM ?? false;
    context.isOutOfOrder = system.damage?.incapacitating === true;

    return context;
  }

  override activateListeners(html: JQuery): void {
    super.activateListeners(html);
    const el = html[0] as HTMLElement;

    // Everything that changes what the sheet shows is saved at once
    el.querySelectorAll<HTMLElement>(
      '.damage-track input[type="checkbox"], select[name="system.deviceType"], input[name="system.index"], input[name="system.connected"]'
    ).forEach(elem => elem.addEventListener('change', () => this.submit()));
  }
}
