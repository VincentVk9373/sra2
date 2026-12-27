import { describe, it, expect } from 'vitest';

const MYSTERY_MAN = 'icons/svg/mystery-man.svg';

/** Stands in for Foundry's Actor document: the class SRA2Actor extends */
class ActorStub {
  static getDefaultArtwork(_actorData: unknown): { img: string; texture: { src: string } } {
    return { img: MYSTERY_MAN, texture: { src: MYSTERY_MAN } };
  }

  static migrateData(source: unknown): unknown {
    return source;
  }
}
(globalThis as any).Actor = ActorStub;

const { SRA2Actor } = await import('../documents/actor.js');
const { DEVICE_TYPES } = await import('../models/actor-device.js');

describe('default artwork of an actor', () => {
  it('a device gets the picture of its type, on its sheet and on its token', () => {
    const lock = (SRA2Actor as any).getDefaultArtwork({ type: 'device', system: { deviceType: 'lock' } });
    expect(lock).toEqual({ img: DEVICE_TYPES.lock.img, texture: { src: DEVICE_TYPES.lock.img } });
  });

  it('a device whose type is not set yet is a camera, like the data model', () => {
    const camera = { img: DEVICE_TYPES.camera.img, texture: { src: DEVICE_TYPES.camera.img } };
    expect((SRA2Actor as any).getDefaultArtwork({ type: 'device' })).toEqual(camera);
    expect((SRA2Actor as any).getDefaultArtwork({ type: 'device', system: {} })).toEqual(camera);
  });

  it('an unknown device type falls back to the generic picture', () => {
    const other = (SRA2Actor as any).getDefaultArtwork({ type: 'device', system: { deviceType: 'toaster' } });
    expect(other.img).toBe(DEVICE_TYPES.other.img);
  });

  it('the other actors keep the artwork of Foundry', () => {
    for (const type of ['character', 'vehicle', 'ice', 'server']) {
      expect((SRA2Actor as any).getDefaultArtwork({ type })).toEqual({ img: MYSTERY_MAN, texture: { src: MYSTERY_MAN } });
    }
    expect((SRA2Actor as any).getDefaultArtwork(undefined)).toEqual({ img: MYSTERY_MAN, texture: { src: MYSTERY_MAN } });
  });
});
