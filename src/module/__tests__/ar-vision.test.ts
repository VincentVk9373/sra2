import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const { isMatrixConnected, hasWirelessGear, seesAR, isConnectedEquipment, isARVisionActive, getFilterTargetAlpha } =
  await import('../canvas/ar-vision.js');

const feat = (featType: string, system: any = {}) => ({ type: 'feat', system: { featType, active: true, ...system } });
const CYBEREYES = feat('cyberware');
const DECK = feat('cyberdeck');

function makeToken(opts: { type?: string; items?: any[]; connectionMode?: string; astralState?: string; connected?: boolean; form?: boolean } = {}) {
  const flags: any = opts.form ? { sra2: { astralForm: { bodyTokenId: 'body' } } } : {};
  const system: any = { astralState: opts.astralState ?? 'physical' };
  if (opts.connectionMode !== undefined) system.connectionMode = opts.connectionMode;
  if (opts.connected !== undefined) system.connected = opts.connected;
  return {
    document: { getFlag: (scope: string, key: string) => flags[scope]?.[key] },
    actor: { type: opts.type ?? 'character', system, items: opts.items ?? [] },
  };
}

let setting: boolean | undefined;

beforeEach(() => {
  setting = undefined;
  (globalThis as any).game = { settings: { get: () => setting } };
});
afterEach(() => {
  delete (globalThis as any).game;
});

describe('who is on the Matrix', () => {
  it('a character in AR or in VR, not one that is offline or disconnected', () => {
    for (const mode of ['ar', 'cold-sim', 'hot-sim']) {
      expect(isMatrixConnected(makeToken({ connectionMode: mode }).actor)).toBe(true);
    }
    for (const mode of ['offline', 'disconnected']) {
      expect(isMatrixConnected(makeToken({ connectionMode: mode }).actor)).toBe(false);
    }
    // AR is the default connection mode
    expect(isMatrixConnected(makeToken().actor)).toBe(true);
  });

  it('vehicles, drones, servers and ICE always are', () => {
    for (const type of ['vehicle', 'ice', 'server']) {
      expect(isMatrixConnected(makeToken({ type }).actor)).toBe(true);
    }
  });

  it('a device is when its wireless link is on', () => {
    expect(isMatrixConnected(makeToken({ type: 'device', connected: true }).actor)).toBe(true);
    expect(isMatrixConnected(makeToken({ type: 'device', connected: false }).actor)).toBe(false);
    expect(isMatrixConnected(makeToken({ type: 'device' }).actor)).toBe(false);
  });

  it('nothing else is', () => {
    expect(isMatrixConnected({ type: 'loot', system: {} })).toBe(false);
    expect(isMatrixConnected(null)).toBe(false);
  });
});

describe('wireless gear', () => {
  it('active cyberware or an active cyberdeck', () => {
    expect(hasWirelessGear({ items: [CYBEREYES] })).toBe(true);
    expect(hasWirelessGear({ items: [DECK] })).toBe(true);
    expect(hasWirelessGear({ items: [feat('cyberware', { active: false })] })).toBe(false);
    expect(hasWirelessGear({ items: [] })).toBe(false);
    expect(hasWirelessGear(null)).toBe(false);
  });

  it('bioware has no wireless link', () => {
    expect(hasWirelessGear({ items: [feat('cyberware', { isBioware: true })] })).toBe(false);
  });

  it('other feats do not count: gear, weapons, magic, the Resonance', () => {
    for (const type of ['equipment', 'weapon', 'armor', 'trait', 'awakened', 'emerged', 'complex-form']) {
      expect(hasWirelessGear({ items: [feat(type)] })).toBe(false);
    }
    expect(hasWirelessGear({ items: [{ type: 'metatype', system: { featType: 'cyberware' } }] })).toBe(false);
  });
});

describe('who sees in AR', () => {
  it('a token that is on the Matrix', () => {
    expect(seesAR(makeToken())).toBe(true);
    expect(seesAR(makeToken({ connectionMode: 'hot-sim' }))).toBe(true);
    expect(seesAR(makeToken({ type: 'vehicle' }))).toBe(true);
    expect(seesAR(makeToken({ connectionMode: 'offline' }))).toBe(false);
    expect(seesAR(makeToken({ type: 'device', connected: false }))).toBe(false);
  });

  it('an astral form is not on the Matrix', () => {
    expect(seesAR(makeToken({ form: true }))).toBe(false);
    expect(seesAR(makeToken({ astralState: 'astral' }))).toBe(false);
  });
});

describe('what shows as connected equipment', () => {
  it('vehicles, drones, servers, ICE and connected devices', () => {
    for (const type of ['vehicle', 'ice', 'server']) {
      expect(isConnectedEquipment(makeToken({ type }))).toBe(true);
    }
    expect(isConnectedEquipment(makeToken({ type: 'device', connected: true }))).toBe(true);
    expect(isConnectedEquipment(makeToken({ type: 'device', connected: false }))).toBe(false);
  });

  it('a connected character that carries wireless gear', () => {
    expect(isConnectedEquipment(makeToken({ items: [CYBEREYES] }))).toBe(true);
    expect(isConnectedEquipment(makeToken({ items: [DECK], connectionMode: 'cold-sim' }))).toBe(true);
  });

  it('not a character without such gear, even connected', () => {
    expect(isConnectedEquipment(makeToken())).toBe(false);
    expect(isConnectedEquipment(makeToken({ items: [feat('emerged')] }))).toBe(false);
    expect(isConnectedEquipment(makeToken({ items: [feat('cyberware', { isBioware: true })] }))).toBe(false);
  });

  it('gear that is offline does not show', () => {
    expect(isConnectedEquipment(makeToken({ items: [CYBEREYES], connectionMode: 'offline' }))).toBe(false);
    expect(isConnectedEquipment(makeToken({ items: [CYBEREYES], connectionMode: 'disconnected' }))).toBe(false);
  });

  it('nor does an astral form, whatever its body carries', () => {
    expect(isConnectedEquipment(makeToken({ items: [CYBEREYES], form: true }))).toBe(false);
    expect(isConnectedEquipment({ actor: null })).toBe(false);
  });
});

describe('isARVisionActive', () => {
  const online = makeToken();
  const offline = makeToken({ connectionMode: 'offline' });
  const perceiving = makeToken({ connectionMode: 'disconnected', astralState: 'perception' });

  it('the user looks through at least one connected token', () => {
    expect(isARVisionActive([online])).toBe(true);
    expect(isARVisionActive([offline, online])).toBe(true);
    expect(isARVisionActive([offline])).toBe(false);
    expect(isARVisionActive([])).toBe(false);
  });

  it('looking at the astral plane comes first', () => {
    expect(isARVisionActive([online, perceiving])).toBe(false);
  });

  it('the world setting turns it off', () => {
    setting = false;
    expect(isARVisionActive([online])).toBe(false);
    setting = true;
    expect(isARVisionActive([online])).toBe(true);
  });

  it('it is on when the setting cannot be read', () => {
    (globalThis as any).game = { settings: { get: () => { throw new Error('not registered'); } } };
    expect(isARVisionActive([online])).toBe(true);
  });
});

describe('getFilterTargetAlpha', () => {
  it('the opacity of the token the look is drawn on', () => {
    expect(getFilterTargetAlpha({ worldAlpha: 1 })).toBe(1);
    // A hidden token, as the GM sees it
    expect(getFilterTargetAlpha({ worldAlpha: 0.5 })).toBe(0.5);
  });

  it('stays usable as a divisor, and within range', () => {
    expect(getFilterTargetAlpha({ worldAlpha: 0 })).toBe(0.05);
    expect(getFilterTargetAlpha({ worldAlpha: 3 })).toBe(1);
    expect(getFilterTargetAlpha({ worldAlpha: NaN })).toBe(1);
    expect(getFilterTargetAlpha({})).toBe(1);
    expect(getFilterTargetAlpha(undefined)).toBe(1);
    expect(getFilterTargetAlpha(null)).toBe(1);
  });
});
