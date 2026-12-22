import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../public/lang/en.json';
import fr from '../../../public/lang/fr.json';
import de from '../../../public/lang/de.json';
import {
  registerDiceSoNice,
  SRA2_NORMAL_COLORSET,
  SRA2_RISK_COLORSET,
} from '../helpers/dice-so-nice.js';

/** Like Foundry, returns the key itself when it is not defined. */
const localizeWith = (lang: object) => (key: string): string => {
  const value = key.split('.').reduce<any>((node, part) => node?.[part], lang);
  return typeof value === 'string' ? value : key;
};

function registeredDescriptions(lang: object): Record<string, string> {
  vi.stubGlobal('game', { i18n: { localize: localizeWith(lang) } });
  const dice3d = { addSystem: vi.fn(), addColorset: vi.fn(), addDicePreset: vi.fn() };
  registerDiceSoNice(dice3d);
  return Object.fromEntries(
    dice3d.addColorset.mock.calls.map(([colorset]) => [colorset.name, colorset.description]),
  );
}

describe('registerDiceSoNice', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', en, 'SRA2 - Normal dice', 'SRA2 - Risk dice'],
    ['fr', fr, 'SRA2 - Dés normaux', 'SRA2 - Dés de risque'],
    ['de', de, 'SRA2 - Normale Würfel', 'SRA2 - Risikowürfel'],
  ])('names the colorsets in the client language (%s)', (_code, lang, normal, risk) => {
    expect(registeredDescriptions(lang)).toEqual({
      [SRA2_NORMAL_COLORSET]: normal,
      [SRA2_RISK_COLORSET]: risk,
    });
  });
});
