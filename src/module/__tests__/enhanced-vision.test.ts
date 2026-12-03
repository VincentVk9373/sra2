import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const { hasThermographicVision, hasLowLightVision, hasHeatSignature, seesHeat, seesInLowLight, hasAmbientLight, getInnateSight, seesSceneryInTheDark } =
  await import('../canvas/enhanced-vision.js');

const TROLL = { type: 'metatype', system: { thermographicVision: true } };
const ELF = { type: 'metatype', system: { lowLightVision: true } };
const HUMAN = { type: 'metatype', system: { thermographicVision: false, lowLightVision: false } };
const feat = (featType: string, system: any = {}) => ({ type: 'feat', system: { featType, active: true, ...system } });

function makeToken(opts: { type?: string; items?: any[]; astralState?: string; form?: boolean; visionMode?: string } = {}) {
  const flags: any = opts.form ? { sra2: { astralForm: { bodyTokenId: 'body' } } } : {};
  return {
    document: { sight: { visionMode: opts.visionMode ?? 'basic' }, getFlag: (scope: string, key: string) => flags[scope]?.[key] },
    actor: { type: opts.type ?? 'character', system: { astralState: opts.astralState ?? 'physical' }, items: opts.items ?? [] },
  };
}

let scenery: boolean | undefined;
let darkness: number;

beforeEach(() => {
  scenery = undefined;
  darkness = 0.7;
  (globalThis as any).game = { settings: { get: () => scenery } };
  (globalThis as any).canvas = { environment: { get darknessLevel() { return darkness; } } };
});
afterEach(() => {
  delete (globalThis as any).game;
  delete (globalThis as any).canvas;
});

describe('who has an enhanced vision', () => {
  it('comes from the metatype', () => {
    expect(hasThermographicVision({ items: [TROLL] })).toBe(true);
    expect(hasLowLightVision({ items: [TROLL] })).toBe(false);
    expect(hasLowLightVision({ items: [ELF] })).toBe(true);
    expect(hasThermographicVision({ items: [ELF] })).toBe(false);
    expect(hasThermographicVision({ items: [HUMAN] })).toBe(false);
    expect(hasLowLightVision({ items: [] })).toBe(false);
    expect(hasThermographicVision(null)).toBe(false);
  });

  it('or from an active feat that can grant it: implant, gear, trait, power', () => {
    for (const type of ['cyberware', 'equipment', 'trait', 'power', 'adept-power']) {
      expect(hasThermographicVision({ items: [HUMAN, feat(type, { thermographicVision: true })] })).toBe(true);
      expect(hasLowLightVision({ items: [HUMAN, feat(type, { lowLightVision: true })] })).toBe(true);
    }
    expect(hasThermographicVision({ items: [feat('cyberware', { thermographicVision: true, active: false })] })).toBe(false);
    expect(hasThermographicVision({ items: [feat('weapon', { thermographicVision: true })] })).toBe(false);
    expect(hasLowLightVision({ items: [feat('contact', { lowLightVision: true })] })).toBe(false);
  });

  it('an astral form has no eyes, whatever its character sees', () => {
    expect(seesHeat(makeToken({ items: [TROLL] }))).toBe(true);
    expect(seesHeat(makeToken({ items: [TROLL], form: true }))).toBe(false);
    expect(seesInLowLight(makeToken({ items: [ELF] }))).toBe(true);
    expect(seesInLowLight(makeToken({ items: [ELF], form: true }))).toBe(false);
  });
});

describe('heat signatures', () => {
  it('living beings and vehicles give off heat, ICE and astral forms do not', () => {
    expect(hasHeatSignature(makeToken())).toBe(true);
    expect(hasHeatSignature(makeToken({ type: 'vehicle' }))).toBe(true);
    expect(hasHeatSignature(makeToken({ type: 'ice' }))).toBe(false);
    expect(hasHeatSignature(makeToken({ form: true }))).toBe(false);
    expect(hasHeatSignature(makeToken({ astralState: 'astral' }))).toBe(false);
    expect(hasHeatSignature({ document: { getFlag: () => undefined } })).toBe(false);
  });

  it('the body left behind by a projection is still warm', () => {
    expect(hasHeatSignature(makeToken({ astralState: 'projection' }))).toBe(true);
  });
});

describe('looking at the scenery in the dark', () => {
  it('there is light to amplify unless the scene is in total darkness', () => {
    darkness = 0;
    expect(hasAmbientLight()).toBe(true);
    darkness = 0.99;
    expect(hasAmbientLight()).toBe(true);
    darkness = 1;
    expect(hasAmbientLight()).toBe(false);
  });

  it('thermographic vision shows the scenery whatever the darkness, unless the setting is off', () => {
    const troll = makeToken({ items: [TROLL] });
    darkness = 1;
    expect(getInnateSight(troll)).toBe('thermographic');
    expect(seesSceneryInTheDark(troll)).toBe(true);
    scenery = false;
    expect(getInnateSight(troll)).toBe(null);
    expect(seesSceneryInTheDark(troll)).toBe(false);
  });

  it('low-light vision shows the scenery in dim light, not in total darkness', () => {
    const elf = makeToken({ items: [ELF] });
    expect(getInnateSight(elf)).toBe('lowLight');
    expect(seesSceneryInTheDark(elf)).toBe(true);
    darkness = 1;
    expect(getInnateSight(elf)).toBe('lowLight'); // still brightens dim light
    expect(seesSceneryInTheDark(elf)).toBe(false);
  });

  it('with both, low-light comes first where it works and heat takes over in total darkness', () => {
    const both = makeToken({ items: [ELF, feat('cyberware', { thermographicVision: true })] });
    expect(getInnateSight(both)).toBe('lowLight');
    darkness = 1;
    expect(getInnateSight(both)).toBe('thermographic');
    expect(seesSceneryInTheDark(both)).toBe(true);
  });

  it('a vision mode chosen by hand on the token is kept', () => {
    expect(getInnateSight(makeToken({ items: [TROLL], visionMode: 'darkvision' }))).toBe(null);
    expect(getInnateSight(makeToken({ items: [ELF], visionMode: 'darkvision' }))).toBe(null);
    expect(getInnateSight(makeToken({ items: [HUMAN] }))).toBe(null);
  });
});
