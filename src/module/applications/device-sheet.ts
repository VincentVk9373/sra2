import * as SheetHelpers from '../helpers/sheet-helpers.js';
import {
  DEVICE_TYPES, DEVICE_INDEX_MIN, DEVICE_INDEX_MAX,
  getDeviceTypeImg, getDeviceTypeChangeImages, isDefaultDeviceImg
} from '../models/actor-device.js';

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
      // Every field is saved as soon as it changes: the sheet shows values
      // derived from them (Firewall, thresholds, out of order)
      submitOnChange: true,
    });
  }

  /**
   * Handle form submission to update actor data. The pictures of a device
   * that were not chosen by anybody follow its type when it changes.
   */
  protected override async _updateObject(_event: Event, formData: any): Promise<any> {
    const expandedData = SheetHelpers.handleSheetUpdate(this.actor, formData);

    const newType = expandedData.system?.deviceType;
    const typeChanged = !!newType && newType !== (this.actor.system as any).deviceType;
    if (typeChanged) {
      const images = getDeviceTypeChangeImages(
        newType,
        { img: this.actor.img, tokenImg: (this.actor as any).prototypeToken?.texture?.src },
        expandedData.img
      );
      if (images.img) expandedData.img = images.img;
      if (images.tokenImg) expandedData['prototypeToken.texture.src'] = images.tokenImg;
    }

    const result = await this.actor.update(expandedData);
    if (typeChanged) await this._updatePlacedTokenImages(newType);
    // Nothing to save (an index brought back within range to what it already
    // was…): the update did not render, so show the data in place of what was typed
    if (!result) this.render(false);
    return result;
  }

  /**
   * The tokens already on a map keep a picture of their own: those that
   * still show the picture of a device type follow the new type too.
   */
  private async _updatePlacedTokenImages(newType: string): Promise<void> {
    const actor = this.actor as any;
    const img = getDeviceTypeImg(newType);
    // Its own token for the actor of an unlinked token, else every token of the actor
    const tokenDocuments: any[] = actor.getDependentTokens?.() ?? [];
    for (const tokenDocument of tokenDocuments) {
      // Only the tokens that are on a scene: the list also holds the temporary
      // ones Foundry builds while a token is being dropped
      if (!tokenDocument?.id || tokenDocument.parent?.tokens?.get(tokenDocument.id) !== tokenDocument) continue;
      // The saved picture: the one the token shows lags behind while it animates
      const src = tokenDocument._source?.texture?.src ?? tokenDocument.texture?.src;
      if (src === img || !isDefaultDeviceImg(src)) continue;
      // A token whose own data set another type is left alone
      if (tokenDocument.actor?.system?.deviceType !== newType) continue;
      if (!tokenDocument.canUserModify?.(game.user, 'update')) continue;
      await tokenDocument.update({ 'texture.src': img })
        .catch((err: any) => console.error('SRA2 | Could not update the picture of a device token', err));
    }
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
}
