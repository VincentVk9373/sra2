import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../item-search.js', () => ({
  normalizeSearchText: (text: string) => text?.toLowerCase() ?? '',
}));

const { requestComplicationSuggestions, registerComplicationSuggestionsSocket } =
  await import('../helpers/dice-roller.js');

const SOCKET = 'system.sra2';
const ROLL = { skillSlug: 'stealth', skillName: 'Furtivité', itemName: 'Furtivité' };

const g = globalThis as any;
let created: any[];
let emitted: any[];
let handlers: Array<(data: any) => void>;

/** A client: its user, and whether that user is the active GM */
function connectAs(user: { id: string; isGM: boolean }, { activeGM = false } = {}) {
  const gm = { id: 'gm', isGM: true };
  const assistant = { id: 'assistant', isGM: true };
  const player = { id: 'player', isGM: false };
  const users: any = [gm, assistant, player];
  users.activeGM = activeGM ? { ...user, isSelf: true } : { ...gm, isSelf: false };
  g.game = {
    user,
    users,
    i18n: { lang: 'fr' },
    socket: {
      emit: (name: string, data: any) => emitted.push({ name, data }),
      on: (name: string, handler: (data: any) => void) => { if (name === SOCKET) handlers.push(handler); },
    },
  };
}

// The whisper is created after a dynamic import of the tables: load them
// once here, so that a short wait is enough for it to settle in every test
await import('../config/complication-data.js');
const settled = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  created = [];
  emitted = [];
  handlers = [];
  g.ChatMessage = { create: async (data: any) => { created.push(data); } };
  g.CONST = { CHAT_MESSAGE_STYLES: { OTHER: 0 } };
  g.foundry.utils = { escapeHTML: (text: string) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;') };
});

describe('complication suggestions — for the GM only', () => {
  it('a GM who rolls whispers the suggestions to the GMs', async () => {
    connectAs({ id: 'gm', isGM: true }, { activeGM: true });
    requestComplicationSuggestions(ROLL, 'minor');
    await settled();

    expect(emitted).toEqual([]);
    expect(created).toHaveLength(1);
    expect(created[0].whisper).toEqual(['gm', 'assistant']);
    expect(created[0].content).toContain('Complication Mineure');
  });

  it('a player who rolls creates no message: the request goes to the GM', async () => {
    connectAs({ id: 'player', isGM: false });
    requestComplicationSuggestions({ ...ROLL, dicePool: 8 } as any, 'critical');
    await settled();

    expect(created).toEqual([]);
    expect(emitted).toEqual([{
      name: SOCKET,
      data: {
        type: 'complicationSuggestions',
        rollData: {
          skillSlug: 'stealth', skillName: 'Furtivité', itemName: 'Furtivité',
          linkedAttackSkill: undefined, linkedAttackSpecialization: undefined, specName: undefined,
        },
        complication: 'critical',
      },
    }]);
  });

  it('the active GM answers a request with a whisper to the GMs', async () => {
    connectAs({ id: 'gm', isGM: true }, { activeGM: true });
    registerComplicationSuggestionsSocket();
    handlers[0]!({ type: 'complicationSuggestions', rollData: ROLL, complication: 'disaster' });
    await settled();

    expect(created).toHaveLength(1);
    expect(created[0].whisper).toEqual(['gm', 'assistant']);
    expect(created[0].content).toContain('Désastre');
  });

  it('another GM and the players leave the request to the active GM', async () => {
    for (const user of [{ id: 'assistant', isGM: true }, { id: 'player', isGM: false }]) {
      connectAs(user);
      registerComplicationSuggestionsSocket();
    }
    for (const handler of handlers) {
      handler({ type: 'complicationSuggestions', rollData: ROLL, complication: 'minor' });
    }
    await settled();

    expect(handlers).toHaveLength(2);
    expect(created).toEqual([]);
  });

  it('ignores other socket messages and unknown complication levels', async () => {
    connectAs({ id: 'gm', isGM: true }, { activeGM: true });
    registerComplicationSuggestionsSocket();
    handlers[0]!({ type: 'somethingElse', rollData: ROLL, complication: 'minor' });
    handlers[0]!({ type: 'complicationSuggestions', rollData: ROLL, complication: 'none' });
    handlers[0]!({ type: 'complicationSuggestions', rollData: ROLL, complication: 'constructor' });
    handlers[0]!({ type: 'complicationSuggestions' });
    await settled();

    expect(created).toEqual([]);
  });

  it('shows a name received from a player as text, not as markup', async () => {
    connectAs({ id: 'gm', isGM: true }, { activeGM: true });
    registerComplicationSuggestionsSocket();
    handlers[0]!({
      type: 'complicationSuggestions',
      rollData: { skillSlug: 'stealth', itemName: '<img src=x onerror=alert(1)>' },
      complication: 'minor',
    });
    await settled();

    expect(created).toHaveLength(1);
    expect(created[0].content).not.toContain('<img');
    expect(created[0].content).toContain('&lt;img');
  });
});
