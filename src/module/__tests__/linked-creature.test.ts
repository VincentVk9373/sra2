import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../item-search.js', () => ({
  normalizeSearchText: (t: string) => (t ?? '').toLowerCase(),
}));

const { buildLinkedCreatureData } = await import('../helpers/sheet-helpers.js');

const SPIRIT = {
  _id: 'spirit0000000001',
  name: 'Fire spirit',
  type: 'character',
  img: 'spirit_fire.webp',
  folder: 'bestiary',
  ownership: { default: 0, gm: 3 },
  system: { astralState: 'astral' },
  items: [{ name: 'Astral being', type: 'feat' }],
  prototypeToken: { name: 'Fire spirit', actorLink: false, texture: { src: 'spirit_fire.webp' } },
};
const OWNER = { name: 'Raven', ownership: { default: 0, gm: 3, player1: 3 }, folderId: 'runners' };

describe('buildLinkedCreatureData', () => {
  it('copies the creature for its owner: a new actor, named after the owner', () => {
    const data = buildLinkedCreatureData(SPIRIT, OWNER);
    expect(data._id).toBeUndefined();
    expect(data.name).toBe('Fire spirit (Raven)');
    expect(data.type).toBe('character');
    expect(data.system).toEqual(SPIRIT.system);
    expect(data.items).toEqual(SPIRIT.items);
  });

  it('the players who own the character can play the creature', () => {
    const data = buildLinkedCreatureData(SPIRIT, OWNER);
    expect(data.ownership).toEqual({ default: 0, gm: 3, player1: 3 });
    // A copy: changing it later does not touch the character
    expect(data.ownership).not.toBe(OWNER.ownership);
  });

  it('it is filed next to the character and its tokens are linked to it', () => {
    const data = buildLinkedCreatureData(SPIRIT, OWNER);
    expect(data.folder).toBe('runners');
    expect(data.prototypeToken).toEqual({ name: 'Fire spirit', actorLink: true, texture: { src: 'spirit_fire.webp' } });
    expect(buildLinkedCreatureData(SPIRIT, { name: 'Raven' }).folder).toBeNull();
  });

  it('a second creature of the same kind gets a number', () => {
    const taken = new Set(['Fire spirit (Raven)', 'Fire spirit (Raven) 2']);
    const data = buildLinkedCreatureData(SPIRIT, OWNER, name => taken.has(name));
    expect(data.name).toBe('Fire spirit (Raven) 3');
  });

  it('the dropped actor is left untouched', () => {
    const before = JSON.stringify(SPIRIT);
    buildLinkedCreatureData(SPIRIT, OWNER);
    expect(JSON.stringify(SPIRIT)).toBe(before);
  });

  it('works without ownership or prototype token', () => {
    const data = buildLinkedCreatureData({ name: 'Sprite', type: 'character' }, { name: 'Glitch' });
    expect(data.name).toBe('Sprite (Glitch)');
    expect(data.ownership).toBeUndefined();
    expect(data.prototypeToken).toEqual({ actorLink: true });
  });
});
