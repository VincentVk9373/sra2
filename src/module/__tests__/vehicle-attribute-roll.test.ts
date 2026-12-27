import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../item-search.js', () => ({
  normalizeSearchText: (t: string) => (t ?? '').toLowerCase(),
}));

vi.mock('../models/item-feat.js', () => ({
  VEHICLE_TYPES: {},
  WEAPON_TYPES: {},
}));

const { getVehicleAttributeRR, prepareVehicleAttributeRollRequest, VEHICLE_ROLL_ATTRIBUTES } =
  await import('../helpers/combat-helpers.js');

const makeVehicle = (rrList: any[] = [], attributes: any = { autopilot: 6, handling: 4 }) => ({
  id: 'veh1',
  uuid: 'Actor.veh1',
  type: 'vehicle',
  name: 'Roto-drone',
  items: [],
  system: { attributes, rrList },
});

describe('a vehicle rolls its own attributes', () => {
  it('Autopilot and Handling can be rolled', () => {
    expect(Object.keys(VEHICLE_ROLL_ATTRIBUTES)).toEqual(['autopilot', 'handling']);
  });

  it('the attribute is the dice pool', () => {
    const vehicle = makeVehicle();
    expect(prepareVehicleAttributeRollRequest(vehicle, 'autopilot', 'Autopilot')).toEqual({
      itemType: 'attribute',
      itemName: 'Autopilot (Roto-drone)',
      skillName: 'Autopilot',
      skillLevel: 6,
      linkedAttribute: 'autopilot',
      actorId: 'veh1',
      actorUuid: 'Actor.veh1',
      actorName: 'Roto-drone',
      rrList: [],
    });
    const handling = prepareVehicleAttributeRollRequest(vehicle, 'handling', 'Handling');
    expect(handling.skillLevel).toBe(4);
    expect(handling.linkedAttribute).toBe('handling');
    expect(handling.itemName).toBe('Handling (Roto-drone)');
  });

  it('there is no roll without dice', () => {
    expect(prepareVehicleAttributeRollRequest(makeVehicle([], { autopilot: 6, handling: 0 }), 'handling', 'Handling')).toBeNull();
    expect(prepareVehicleAttributeRollRequest(makeVehicle([], {}), 'autopilot', 'Autopilot')).toBeNull();
    expect(prepareVehicleAttributeRollRequest({ name: 'Wreck', system: {} }, 'autopilot', 'Autopilot')).toBeNull();
  });
});

describe('getVehicleAttributeRR', () => {
  const rrList = [
    { rrType: 'attribute', rrTarget: 'autopilot', rrValue: 2 },
    { rrType: 'attribute', rrTarget: 'handling', rrValue: 1, rrLabel: 'Gyro' },
    { rrType: 'attribute', rrTarget: '', rrValue: 1 },
    { rrType: 'skill', rrTarget: 'pilotage', rrValue: 3 },
    { rrType: 'attribute', rrTarget: 'autopilot', rrValue: 0 },
  ];

  it('keeps the entries that target the rolled attribute, and those without a target', () => {
    const vehicle = makeVehicle(rrList);
    expect(getVehicleAttributeRR(vehicle, 'autopilot')).toEqual([
      { featName: 'Roto-drone', rrValue: 2, rrLabel: undefined },
      { featName: 'Roto-drone', rrValue: 1, rrLabel: undefined },
    ]);
    expect(getVehicleAttributeRR(vehicle, 'handling')).toEqual([
      { featName: 'Roto-drone', rrValue: 1, rrLabel: 'Gyro' },
      { featName: 'Roto-drone (2)', rrValue: 1, rrLabel: undefined },
    ]);
  });

  it('entries of the same value get a name of their own: the roll window ticks them one by one', () => {
    const vehicle = makeVehicle([
      { rrType: 'attribute', rrTarget: '', rrValue: 1 },
      { rrType: 'attribute', rrTarget: 'handling', rrValue: 1 },
      { rrType: 'attribute', rrTarget: 'handling', rrValue: 2 },
      { rrType: 'attribute', rrTarget: '', rrValue: 1 },
    ]);
    const sources = getVehicleAttributeRR(vehicle, 'handling');
    expect(sources.map((rr: any) => rr.featName)).toEqual(['Roto-drone', 'Roto-drone (2)', 'Roto-drone', 'Roto-drone (3)']);
    // What the roll window keys its checkboxes on
    const ids = sources.map((rr: any) => `${rr.featName}-${rr.rrValue}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('entries meant for the owner (skills) and empty ones are left out', () => {
    const vehicle = makeVehicle([rrList[3], rrList[4]]);
    expect(getVehicleAttributeRR(vehicle, 'autopilot')).toEqual([]);
    expect(getVehicleAttributeRR({ name: 'Bare', system: {} }, 'autopilot')).toEqual([]);
  });

  it('the roll request carries them', () => {
    const request = prepareVehicleAttributeRollRequest(makeVehicle(rrList), 'handling', 'Handling');
    expect(request.rrList.map((rr: any) => rr.rrValue)).toEqual([1, 1]);
  });
});
