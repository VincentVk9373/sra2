import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHETYPES } from '../config/npc-generator-data.js';
import { parseDamageValue } from '../helpers/sheet-helpers.js';
import { generateNPCs } from '../helpers/npc-generator.js';
import { FeatDataModel, normalizeDamageValue } from '../models/item-feat.js';

/** What the damage parsers understand: a number, FOR(+X), or attribute+X */
const READABLE = /^(\d+|FOR(\+\d+)?|(agility|willpower|logic|charisma)\+\d+|toxin)$/;

async function generatedDamageValues(lang: string): Promise<string[]> {
  const items: any[] = [];
  vi.stubGlobal('game', {
    i18n: { lang, localize: (key: string) => key, format: (key: string) => key },
    packs: [],
    folders: [],
    user: { id: 'test-user' },
  });
  vi.stubGlobal('Actor', {
    create: vi.fn(async (data: any) => ({
      ...data, id: 'a', uuid: 'Actor.a', items: [],
      createEmbeddedDocuments: async (_type: string, created: any[]) => { items.push(...created); },
      update: async () => {},
    })),
  });
  for (const archetype of Object.keys(ARCHETYPES)) {
    for (const random of [0, 0.3, 0.6, 0.9]) {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      await generateNPCs({ archetype, powerLevel: 'runner', metatype: 'human', gender: 'male', count: 1 });
    }
  }
  return items.filter(i => i.system?.featType === 'weapon').map(i => i.system.damageValue);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('ui', { notifications: { error: vi.fn() } });
  let nextId = 0;
  vi.stubGlobal('foundry', { ...(globalThis as any).foundry, utils: { randomID: () => `id${nextId++}` } });
  vi.stubGlobal('Folder', { create: async () => ({ id: 'folder' }) });
  vi.stubGlobal('ChatMessage', { create: vi.fn().mockResolvedValue({}) });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('damage value of generated weapons', () => {
  it.each(['en', 'fr', 'de'])('can be read by the damage parsers (%s)', async (lang) => {
    const values = await generatedDamageValues(lang);
    expect(values.some(v => v.startsWith('FOR'))).toBe(true);
    expect(values.filter(v => !READABLE.test(v))).toEqual([]);
  });
});

describe('damage values stored by earlier versions', () => {
  it('are rewritten to the codes the parsers know', () => {
    expect(normalizeDamageValue('STR')).toBe('FOR');
    expect(normalizeDamageValue('STR+2')).toBe('FOR+2');
    expect(normalizeDamageValue('AGILITY')).toBe('agility+0');
    expect(normalizeDamageValue('LOGIC+1')).toBe('logic+1');
  });

  it('and left alone otherwise', () => {
    for (const value of ['0', '7', 'FOR', 'FOR+1', 'agility+2', 'toxin', '', 'STR+x']) {
      expect(normalizeDamageValue(value)).toBe(value);
    }
  });

  it('are repaired when the item is loaded, and count the strength again', () => {
    // Foundry's base migrateData returns the source; the stub has none
    const Base = Object.getPrototypeOf(FeatDataModel);
    Base.migrateData = (source: any) => source;
    try {
      const source = FeatDataModel.migrateData({ featType: 'weapon', damageValue: 'STR+1' });
      expect(source.damageValue).toBe('FOR+1');
      expect(parseDamageValue(source.damageValue, { strength: 2 }).numericValue).toBe(3);
      // Partial sources must not gain a damage value
      expect(FeatDataModel.migrateData({ featType: 'weapon' })).toEqual({ featType: 'weapon' });
    } finally {
      delete Base.migrateData;
    }
  });
});
