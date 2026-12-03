import { describe, it, expect } from 'vitest';

// @ts-ignore - untyped .mjs module, same as its imports in sra2-system.ts
const { Migration_14_6_0 } = await import('../migration/migration-14.6.0.mjs');

const m = new Migration_14_6_0();
const metatype = (id: string, name: string, system: any = {}) => ({ id, type: 'metatype', name, system });

describe('Migration 14.6.0 — enhanced vision of existing metatypes', () => {
  it('checks thermographic vision on trolls and dwarves, in any language', () => {
    const updates = m._computeMetatypeUpdates([
      metatype('a', 'Troll'),
      metatype('b', 'Nain'),
      metatype('c', 'naine'),
      metatype('d', 'Dwarf'),
      metatype('e', ' Zwerg '),
      metatype('f', 'Тролль'),
    ]);
    expect(updates).toEqual(['a', 'b', 'c', 'd', 'e', 'f'].map(_id => ({ _id, 'system.thermographicVision': true })));
  });

  it('checks low-light vision on elves and orks, in any language', () => {
    const updates = m._computeMetatypeUpdates([
      metatype('a', 'Elfe'),
      metatype('b', 'Elf'),
      metatype('c', 'Ork'),
      metatype('d', 'orc'),
      metatype('e', 'Орк'),
    ]);
    expect(updates).toEqual(['a', 'b', 'c', 'd', 'e'].map(_id => ({ _id, 'system.lowLightVision': true })));
  });

  it('leaves humans, look-alikes, metatypes with a vision already checked and what is not a metatype', () => {
    expect(m._computeMetatypeUpdates([
      metatype('a', 'Humain'),
      metatype('b', 'Troll', { thermographicVision: true }),
      metatype('c', 'Ork', { lowLightVision: true }),
      metatype('d', 'Elfe', { thermographicVision: true }),
      metatype('e', 'Troll des cavernes'),
      { id: 'f', type: 'feat', name: 'Troll', system: {} },
    ])).toEqual([]);
  });
});
