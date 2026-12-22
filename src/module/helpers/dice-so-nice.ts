import { SYSTEM } from '../config/system.js';

const SYSTEM_NAME = SYSTEM.id;
const SYSTEM_DESCRIPTION = 'Shadowrun Anarchy 2';

export const DICE_GLITCH  = `${SYSTEM.PATH.STYLE}/danger-point.webp`;
export const DICE_PROWESS = `${SYSTEM.PATH.STYLE}/anarchy-point.webp`;
export const DICE_LABELS  = [DICE_GLITCH, '2', '3', '4', DICE_PROWESS, DICE_PROWESS];

export const SRA2_NORMAL_COLORSET = 'sra2-normal';
export const SRA2_RISK_COLORSET   = 'sra2-risk';

/**
 * Register Dice So Nice custom colorsets and dice presets for SRA2.
 * Called from the diceSoNiceReady hook.
 *
 * The colorset descriptions are shown in Dice So Nice's settings, so they are
 * localized. That hook fires after i18n is ready, so it is safe to do here.
 */
export function registerDiceSoNice(dice3d: any): void {
  dice3d.addSystem({ id: SYSTEM_NAME, name: SYSTEM_DESCRIPTION }, 'preferred');

  // Normal dice: dark purple
  dice3d.addColorset({
    name: SRA2_NORMAL_COLORSET,
    description: game.i18n!.localize('SRA2.DICE_SO_NICE.NORMAL'),
    category: SYSTEM_DESCRIPTION,
    foreground: '#faecd1',
    background: '#2a0a3a',
    outline: 'none',
    edge: '#1a0628',
    texture: 'stars',
    material: 'metal',
  });

  // Risk dice: black/fire
  dice3d.addColorset({
    name: SRA2_RISK_COLORSET,
    description: game.i18n!.localize('SRA2.DICE_SO_NICE.RISK'),
    category: SYSTEM_DESCRIPTION,
    foreground: '#faecd1',
    background: '#040101',
    outline: 'none',
    edge: 'none',
    texture: 'fire',
    material: 'metal',
  });

  // Register d6 preset for the system (applies when SRA2 system is selected in DSN settings)
  dice3d.addDicePreset({
    type: 'd6',
    labels: DICE_LABELS,
    colorset: SRA2_NORMAL_COLORSET,
    system: SYSTEM_NAME,
  });
}

/**
 * Build the appearance object to pass on dice[0].options.appearance.
 * Sets colors and labels directly to bypass DSN settings cache.
 */
export function buildNormalAppearance(): object {
  return {
    foreground: '#faecd1',
    background: '#000000',
    edge: '#000000',
    texture: 'fire',
    material: 'metal',
  };
}

export function buildRiskAppearance(): object {
  return {
    foreground: '#faecd1',
    background: '#9b30c0',
    edge: '#6a1a8a',
    texture: 'stars',
    material: 'metal',
    labels: DICE_LABELS,
  };
}
