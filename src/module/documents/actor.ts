import { DEVICE_DEFAULT_TYPE, getDeviceTypeImg } from '../models/actor-device.js';

/**
 * Custom Actor document for SRA2
 */
export class SRA2Actor<SubType extends Actor.SubType = Actor.SubType> extends Actor<SubType> {
  /**
   * The artwork of an actor nobody chose a picture for. A device gets the
   * picture of its type (camera, lock…), on its sheet and on its token.
   * Foundry relies on it to give a new actor its picture, and to hand a
   * portrait chosen later to a token that still shows the default one.
   */
  static override getDefaultArtwork(actorData: any): any {
    if (actorData?.type === 'device') {
      const img = getDeviceTypeImg(actorData.system?.deviceType ?? DEVICE_DEFAULT_TYPE);
      return { img, texture: { src: img } };
    }
    return super.getDefaultArtwork(actorData);
  }

  /**
   * Migrate legacy embedded item types before validation.
   * Runs before the document schema is validated, so invalid types can be fixed.
   */
  static override migrateData(source: any): any {
    if (source.items?.length) {
      for (const item of source.items) {
        // Legacy "race" type → "metatype"
        if (item.type === 'race') {
          item.type = 'metatype';
        }
      }
    }
    return super.migrateData(source);
  }

  get feats(): Item[] {
    return this.items.filter((item: Item) => item.type === 'feat');
  }
}