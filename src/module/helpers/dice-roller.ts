/**
 * Shared Dice Rolling Utilities for SRA2
 * This module contains common dice rolling functions used across character sheets, NPC sheets, and item sheets.
 */

// Roll is available globally in FoundryVTT
declare const Roll: any;
declare const renderTemplate: any;
declare const ChatMessage: any;

// Import ItemSearch for text normalization
import * as ItemSearch from '../../../item-search.js';
import * as SheetHelpers from './sheet-helpers.js';
import { RR_MAX, SUCCESS_THRESHOLDS, RISK_DICE_SUCCESS_MULTIPLIER, SKILL_SLUGS } from '../config/constants.js';
import { resolveTokenUuid, resolveActorUuid, loadCombatantFromFlags } from './actor-uuid-resolver.js';
import { RollDialog } from '../applications/roll-dialog.js';
import { buildNormalAppearance, buildRiskAppearance } from './dice-so-nice.js';
import { SYSTEM } from '../config/system.js';

/**
 * Parse a damage value string to a safe numeric value.
 * Tries direct parseInt first; falls back to SheetHelpers.parseDamageValue for
 * legacy attribute-expression strings (e.g. "strength+2").
 * Always returns a finite number (0 on failure).
 */
function parseDamageValueSafe(
  valueStr: string,
  attributes: Record<string, number>,
  context: string
): number {
  let value = parseInt(valueStr, 10);
  if (isNaN(value)) {
    try {
      // Late import to avoid circular dependency — SheetHelpers is already imported later
      const parsed = SheetHelpers.parseDamageValue(valueStr, attributes, 0);
      value = parsed.numericValue;
    } catch (error) {
      console.error(`SRA2 | Error parsing ${context} damage value:`, valueStr, error);
      return 0;
    }
  }
  if (isNaN(value) || value == null) {
    console.error(`SRA2 | Invalid ${context} damage value:`, valueStr);
    return 0;
  }
  return value;
}

/**
 * RR source information
 */
export interface RRSource {
  featName: string;
  rrValue: number;
  rrLabel?: string;
}

/**
 * Risk reduction constants
 */
export const RISK_DICE_BY_RR = [2, 5, 8, 12];

export const RISK_THRESHOLDS = {
  0: { normal: 2, fort: 4, extreme: 6 },
  1: { normal: 5, fort: 7, extreme: 9 },
  2: { normal: 8, fort: 11, extreme: 13 },
  3: { normal: 12, fort: 15, extreme: 999 }
};

/**
 * Get risk dice count based on RR level
 */
export function getRiskDiceByRR(rr: number): number {
  return RISK_DICE_BY_RR[Math.min(RR_MAX, Math.max(0, rr))] || 2;
}

/**
 * Get RR sources from an actor for a specific item type and name
 * This is the main function used by most sheets for their own actor
 */
export function getRRSources(
  actor: any,
  itemType: 'skill' | 'specialization' | 'attribute',
  itemName: string
): RRSource[] {
  const sources: RRSource[] = [];
  
  // Get all active feats from the actor
  const feats = actor.items.filter((item: any) => 
    item.type === 'feat' && 
    item.system.active === true
  );
  
  // Calculate RR from feats that target this item
  for (const feat of feats) {
    const featSystem = feat.system as any;
    const rrList = featSystem.rrList || [];
    
    // Loop through all RR entries in this feat
    for (const rrEntry of rrList) {
      const rrType = rrEntry.rrType;
      const rrValue = rrEntry.rrValue || 0;
      const rrTarget = rrEntry.rrTarget || '';
      
      // Check if this RR entry provides RR for the given item
      if (rrType === itemType && rrTarget === itemName && rrValue > 0) {
        sources.push({
          featName: feat.name,
          rrValue: rrValue,
          rrLabel: rrEntry.rrLabel || undefined
        });
      }
    }
  }
  
  return sources;
}

/**
 * Get RR sources from any actor for a specific item type and name
 * This is useful for defense rolls where we need to check another actor's RR
 * (identical to getRRSources but kept separate for clarity in combat scenarios)
 */
export function getRRSourcesForActor(
  actor: any,
  itemType: 'skill' | 'specialization' | 'attribute',
  itemName: string
): RRSource[] {
  return getRRSources(actor, itemType, itemName);
}

/**
 * Get success threshold based on roll mode
 */
export function getSuccessThreshold(mode: string): number {
  return SUCCESS_THRESHOLDS[mode as keyof typeof SUCCESS_THRESHOLDS] ?? SUCCESS_THRESHOLDS.normal;
}

/**
 * Build RR sources HTML for dialog
 */
export function buildRRSourcesHtml(rrSources: RRSource[]): string {
  if (rrSources.length === 0) return '';
  
  let html = '<div class="rr-sources"><strong>Sources RR:</strong>';
  rrSources.forEach((source) => {
    html += `
      <label class="rr-source-item">
        <input type="checkbox" class="rr-source-checkbox" data-rr-value="${source.rrValue}" checked />
        <span>${source.featName} (+${source.rrValue})</span>
      </label>`;
  });
  html += '</div>';
  
  return html;
}

/**
 * Roll Request Data Interface
 * Contains all information needed for a roll request
 */
export interface RollRequestData {
  // Item information
  itemType?: string;
  weaponType?: string;
  itemName?: string;
  itemId?: string;
  itemRating?: number;
  itemActive?: boolean;
  
  // Linked skills (merged from weapon types and custom fields)
  linkedAttackSkill?: string;
  linkedAttackSpecialization?: string;
  linkedDefenseSkill?: string;
  linkedDefenseSpecialization?: string;
  linkedAttribute?: string;
  
  // Weapon properties
  isWeaponFocus?: boolean;
  damageValue?: string;  // FINAL damage value (base + bonus)
  damageValueBonus?: number;  // Bonus from feat
  damageType?: 'physical' | 'mental' | 'matrix';  // Type of damage: physical, mental (magic), or matrix
  meleeRange?: string;  // "none" | "ok" | "disadvantage"
  shortRange?: string;  // "none" | "ok" | "disadvantage"
  mediumRange?: string; // "none" | "ok" | "disadvantage"
  longRange?: string;   // "none" | "ok" | "disadvantage"
  
  // Skill/Spec information (undefined if not found)
  skillName?: string;
  skillSlug?: string;
  specName?: string;
  specSlug?: string;
  skillLevel?: number;
  specLevel?: number;
  
  // Defense Skill/Spec information (for defense rolls)
  defenseSkillName?: string;
  defenseSpecName?: string;
  defenseSkillLevel?: number;
  defenseSpecLevel?: number;
  defenseLinkedAttribute?: string;
  
  // NPC threshold (when not rolling dice)
  threshold?: number;
  
  // Actor information
  actorId?: string;
  actorUuid?: string;
  actorName?: string;
  
  // Token information
  attackerTokenUuid?: string;
  defenderTokenUuid?: string;
  
  // RR List
  rrList?: any[];
  
  // Risk dice count (number of risk dice selected)
  riskDiceCount?: number;
  
  // Final calculated values
  finalRR?: number;
  dicePool?: number;
  
  // Roll mode
  rollMode?: 'normal' | 'disadvantage' | 'advantage';
  
  // Defense/Counter-attack flags
  isDefend?: boolean;
  isCounterAttack?: boolean;
  
  // Spell-specific properties
  spellType?: 'direct' | 'indirect';  // For spells: 'direct' or 'indirect'
  isSpellDirect?: boolean;  // Flag for direct spells (no defense allowed)
  isMagicRoll?: boolean;  // True if this roll counts as a magic test (spell or isMagic weapon)
  isHealingRoll?: boolean;  // True if this roll is a healing spell (spellSpecializationType === 'health')
  isTechnomancerRoll?: boolean;  // True if this roll counts as a technomancer test (complex form)
  
  // ICE-specific properties
  iceType?: string;  // Type of ICE (blaster, black, killer, etc.)
  iceDamageValue?: number;  // ICE damage value (stored separately for defense calculation)
  
  // Cover bonus (defense rolls only): added to defense successes when calculating damage
  coverBonus?: number;

  // Attack roll data (for defense/counter-attack rolls)
  attackRollResult?: RollResult;
  attackRollData?: RollRequestData;
  availableWeapons?: Array<{
    id: string;
    name: string;
    linkedAttackSkill: string;
    damageValue: string;
    damageValueBonus: number;
    weaponType?: string;
    meleeRange?: string;
  }>;
  selectedWeaponId?: string; // ID of selected weapon for counter-attack

  // Vehicle weapon properties
  isVehicleWeapon?: boolean;
  vehicleUuid?: string; // UUID of the vehicle owning this weapon
  vehicleName?: string; // Name of the vehicle for display

  // Power/adept properties
  isPower?: boolean;

  // Area of Effect: number of zones (each zone = 3m diameter), adds to each target's defense threshold
  aoeZone?: number;
}

/**
 * Handle roll request - central function for all roll clicks
 * Displays a roll dialog with roll information
 */
export function handleRollRequest(data: RollRequestData): void {
  console.log('=== ROLL REQUEST ===', {
    itemType: data.itemType,
    weaponType: data.weaponType,
    linkedAttackSkill: data.linkedAttackSkill,
    linkedAttackSpecialization: data.linkedAttackSpecialization,
    linkedDefenseSkill: data.linkedDefenseSkill,
    linkedDefenseSpecialization: data.linkedDefenseSpecialization,
    linkedAttribute: data.linkedAttribute,
    isWeaponFocus: data.isWeaponFocus,
    damageValue: data.damageValue,
    damageValueBonus: data.damageValueBonus,
    meleeRange: data.meleeRange,
    shortRange: data.shortRange,
    mediumRange: data.mediumRange,
    longRange: data.longRange,
    skillName: data.skillName,
    specName: data.specName,
    itemName: data.itemName,
    itemId: data.itemId,
    threshold: data.threshold,
    actorId: data.actorId,
    actorUuid: data.actorUuid,
    actorName: data.actorName,
    specLevel: data.specLevel,
    skillLevel: data.skillLevel,
    itemRating: data.itemRating,
    itemActive: data.itemActive,
    rrList: data.rrList
  });

  // NPC mode: if the actor making the roll has NPC mode enabled and the
  // dice pool is already known at this point, skip the dice roll entirely
  // and use the fixed NPC success threshold instead.
  applyNpcThresholdIfActive(data);

  const dialog = new RollDialog(data);
  dialog.render(true);
}

/**
 * Compute the Shadowrun Anarchy 2 "NPC success threshold" for a given dice
 * pool and list of RR entries: Math.round(dicePool / 3) + totalRR + 1.
 * totalRR is capped at RR_MAX, matching updateRRForSkill/Spec in roll-dialog.ts
 * and calculateNPCThreshold() in combat-helpers.ts.
 */
export function computeNpcThreshold(dicePool: number, rrList: any[] | undefined): number {
  const totalRR = Math.min(
    RR_MAX,
    (rrList || []).reduce((sum: number, r: any) => sum + (r?.rrValue || 0), 0)
  );
  return Math.round(dicePool / 3) + totalRR + 1;
}

/**
 * If the actor rolling (resolved from the given actor, or from data.actorId)
 * has NPC mode enabled (toggle on the character sheet) and the dice pool is
 * already known, set data.threshold so the dialog/executeRoll skip the dice
 * roll and use this fixed number of successes instead. No-op otherwise.
 *
 * Call this anywhere a RollRequestData's dicePool (skillLevel/specLevel) or
 * rrList changes: initial roll request, weapon selection, attribute change...
 */
export function applyNpcThresholdIfActive(data: RollRequestData, actor?: any): void {
  // Prefer the UUID: for an unlinked token the NPC flag lives on the token's
  // synthetic actor, which game.actors.get(actorId) (the base actor) misses.
  const resolvedActor = actor
    ?? (data.actorUuid ? (fromUuidSync as any)(data.actorUuid) : undefined)
    ?? (data.actorId ? (game.actors as any)?.get(data.actorId) : undefined);
  const npcMode = resolvedActor?.getFlag?.('sra2', 'npcMode') ?? false;
  if (!npcMode) return;

  // Same dice pool resolution as RollDialog.getData(): spec, then skill,
  // then the bare attribute for pure attribute rolls.
  const dicePool = data.specLevel ?? data.skillLevel ??
    (data.linkedAttribute ? resolvedActor?.system?.attributes?.[data.linkedAttribute] : undefined);
  if (typeof dicePool !== 'number') return;

  data.threshold = computeNpcThreshold(dicePool, data.rrList);
}

/**
 * Roll result interface
 */
export interface RollResult {
  normalDice: number[];
  riskDice: number[];
  normalSuccesses: number;
  riskSuccesses: number;
  totalSuccesses: number;
  criticalFailures: number;
  finalRR: number;
  remainingFailures: number;
  complication: 'none' | 'minor' | 'critical' | 'disaster';
  /** True when this result comes from executeReroll() — a reroll of a reroll is not allowed (règle p.77). */
  isReroll?: boolean;
}

/**
 * Execute a dice roll with DiceSoNice support
 * Steps 2-5: Roll dice, calculate results, complications, and create chat message
 */
export interface DefenderEntry { actor: any; token: any; }

export async function executeRoll(
  attacker: any,
  defenders: DefenderEntry[],
  attackerToken: any,
  rollData: RollRequestData,
  forcedComplication?: RollResult['complication']
): Promise<void> {
  if (!attacker) {
    console.error('No attacker provided for roll');
    return;
  }

  const dicePool = rollData.dicePool || 0;
  const riskDiceCount = rollData.riskDiceCount || 0;
  const normalDiceCount = Math.max(0, dicePool - riskDiceCount);
  const rollMode = rollData.rollMode || 'normal';
  const finalRR = Math.min(RR_MAX, rollData.finalRR || 0);
  const threshold = rollData.threshold;

  // If threshold is defined, use it instead of rolling dice
  let rollResult: RollResult;
  if (threshold !== undefined) {
    // Apply threshold: number of successes equals threshold
    rollResult = {
      normalDice: [],
      riskDice: [],
      normalSuccesses: threshold,
      riskSuccesses: 0,
      totalSuccesses: threshold,
      criticalFailures: 0,
      finalRR: finalRR,
      remainingFailures: 0,
      complication: 'none'
    };
  } else {
  // Step 2: Create and roll dice
  let normalRoll: any = null;
  let riskRoll: any = null;

  // Compute DSN whisper/blind params from Foundry roll mode
  const foundryRollMode2 = (game.settings?.get('core', 'rollMode') ?? 'publicroll') as string;
  const dsnBlind  = foundryRollMode2 === 'blindroll';
  const dsnWhisper: string[] | null =
    foundryRollMode2 === 'selfroll' ? [game.user!.id] :
    foundryRollMode2 === 'gmroll'   ? (game.users as any)?.filter((u: any) => u.isGM).map((u: any) => u.id) :
    null;

  // Roll normal dice
  if (normalDiceCount > 0) {
    normalRoll = new Roll(`${normalDiceCount}d6`);
    await normalRoll.evaluate();

    if ((game as any).dice3d && normalRoll) {
      normalRoll.dice[0].options.appearance = buildNormalAppearance();
      (game as any).dice3d.showForRoll(normalRoll, game.user, true, dsnWhisper, dsnBlind);
    }
  }

  // Roll risk dice
  if (riskDiceCount > 0) {
    riskRoll = new Roll(`${riskDiceCount}d6`);
    await riskRoll.evaluate();

    if ((game as any).dice3d && riskRoll) {
      riskRoll.dice[0].options.appearance = buildRiskAppearance();
      (game as any).dice3d.showForRoll(riskRoll, game.user, true, dsnWhisper, dsnBlind);
    }
  }

  // Step 3: Calculate results
  const normalResults: number[] = normalRoll ? (normalRoll.dice[0]?.results?.map((r: any) => r.result) || []) : [];
  const riskResults: number[] = riskRoll ? (riskRoll.dice[0]?.results?.map((r: any) => r.result) || []) : [];
  
  // Calculate successes for normal dice
  const successThreshold = getSuccessThreshold(rollMode);
  let normalSuccesses = 0;
  for (const result of normalResults) {
    if (result >= successThreshold) normalSuccesses++;
  }

  // Calculate successes and critical failures for risk dice
  let riskSuccesses = 0;
  let criticalFailures = 0;
  for (const result of riskResults) {
    if (result === 1) {
      criticalFailures++;
    } else if (result >= successThreshold) {
      riskSuccesses++;
    }
  }

  // Risk dice successes count as RISK_DICE_SUCCESS_MULTIPLIER normal successes each
  const totalRiskSuccesses = riskSuccesses * RISK_DICE_SUCCESS_MULTIPLIER;
  let totalSuccesses = normalSuccesses + totalRiskSuccesses;

  // Step 3b: Apply essence penalty on magic/healing rolls
  if (rollData.isMagicRoll || rollData.isHealingRoll || rollData.isTechnomancerRoll) {
    const actor = rollData.actorUuid ? await fromUuid(rollData.actorUuid as any) as any : null;
    const essence = actor?.system?.currentEssence ?? 6;
    let essencePenalty = 0;
    if (rollData.isMagicRoll || rollData.isTechnomancerRoll) {
      if (essence <= 5) essencePenalty += 1;
      if (essence <= 3) essencePenalty += 1;
    }
    if (rollData.isHealingRoll) {
      if (essence <= 4) essencePenalty += 1;
      if (essence <= 2) essencePenalty += 1;
    }
    if (essencePenalty > 0) {
      console.log(`SRA2 | Essence penalty: -${essencePenalty} successes (essence=${essence})`);
      totalSuccesses = Math.max(0, totalSuccesses - essencePenalty);
    }
  }

  // Step 4: Calculate complications
  const remainingFailures = Math.max(0, criticalFailures - finalRR);
  
  let complication: 'none' | 'minor' | 'critical' | 'disaster' = 'none';
  if (remainingFailures === 1) {
    complication = 'minor';
  } else if (remainingFailures === 2) {
    complication = 'critical';
  } else if (remainingFailures >= 3) {
    complication = 'disaster';
  }

  // On a reroll (règle p.77), only the FIRST roll's complication counts:
  // a complication produced by the reroll's own dice is ignored entirely,
  // even when the original roll had none. forcedComplication is only ever
  // passed (always defined, possibly 'none') by executeReroll(); a normal
  // roll leaves it undefined and this has no effect.
  if (forcedComplication !== undefined) {
    complication = forcedComplication;
  }

    rollResult = {
    normalDice: normalResults,
    riskDice: riskResults,
    normalSuccesses: normalSuccesses,
    riskSuccesses: riskSuccesses,
    totalSuccesses: totalSuccesses,
    criticalFailures: criticalFailures,
    finalRR: finalRR,
    remainingFailures: remainingFailures,
    complication: complication,
    // A reroll can only be done once (règle p.77): mark this result as
    // itself a reroll so the chat card doesn't offer to reroll it again.
    isReroll: forcedComplication !== undefined
  };
  }

  // Step 5: Create chat message(s) — one per defender (or one with no target for skill rolls)
  await createRollChatMessage(attacker, defenders, attackerToken, rollData, rollResult);
}

/**
 * Replay a past roll exactly as it was configured — same dice pool, risk
 * dice count, and advantage/disadvantage mode — and create a new chat
 * message with the new dice results. Per the reroll rule (p.77), only the
 * ORIGINAL roll's complication counts: it carries over unchanged, and any
 * complication the reroll's own dice would trigger is ignored entirely —
 * even when the original roll had none. Not available for NPC-mode rolls
 * (fixed threshold, no dice were ever rolled).
 *
 * @param messageId    ID of the chat message holding the original roll (flags.sra2.rollData/rollResult)
 * @param defendersRefs Optional list of {uuid, tokenUuid} for every original target
 *                      (multi-target attacks); falls back to the single defender
 *                      kept on the message flags when omitted (defense/counter-attack/skill rolls)
 */
export async function executeReroll(
  messageId: string,
  defendersRefs?: Array<{ uuid?: string; tokenUuid?: string }>
): Promise<boolean> {
  // Guard against double clicks: the "rerolled" flag is only set once the new
  // roll exists, so a second click before that would otherwise reroll twice.
  if (rerollsInFlight.has(messageId)) return false;
  rerollsInFlight.add(messageId);
  try {
    return await doReroll(messageId, defendersRefs);
  } finally {
    rerollsInFlight.delete(messageId);
  }
}

/** Message IDs whose reroll is currently being resolved (see executeReroll). */
const rerollsInFlight = new Set<string>();

/**
 * Whether the current user may reroll this chat message: only its author or
 * a GM. This matches who can update the message, which is required to set
 * the "rerolled" flag that locks the original roll.
 */
export function canReroll(message: any): boolean {
  return !!message?.canUserModify?.(game.user, 'update');
}

async function doReroll(
  messageId: string,
  defendersRefs?: Array<{ uuid?: string; tokenUuid?: string }>
): Promise<boolean> {
  const message = (game as any).messages?.get(messageId);
  if (!message) {
    console.error('SRA2 | Reroll: chat message not found', messageId);
    return false;
  }

  if (!canReroll(message)) {
    ui.notifications?.warn(game.i18n!.localize('SRA2.ROLL_DIALOG.REROLL_NOT_ALLOWED'));
    return false;
  }

  const flags = (message.flags as any)?.sra2;
  const rollData: RollRequestData | undefined = flags?.rollData;
  const previousResult: RollResult | undefined = flags?.rollResult;

  if (!rollData || !previousResult) {
    console.error('SRA2 | Reroll: missing roll data on message', messageId);
    return false;
  }

  // A reroll can only be done once (règle p.77): refuse to reroll a result
  // that is itself already the product of a reroll...
  if (previousResult.isReroll) {
    ui.notifications?.warn(game.i18n!.localize('SRA2.ROLL_DIALOG.CANNOT_REROLL_TWICE'));
    return false;
  }

  // ...and also refuse to reroll the same original a second time (its
  // "rerolled" flag was set the first time this ran, see below).
  if (flags.rerolled) {
    ui.notifications?.warn(game.i18n!.localize('SRA2.ROLL_DIALOG.CANNOT_REROLL_TWICE'));
    return false;
  }

  if ((previousResult.normalDice?.length ?? 0) === 0 && (previousResult.riskDice?.length ?? 0) === 0) {
    ui.notifications?.warn(game.i18n!.localize('SRA2.ROLL_DIALOG.CANNOT_REROLL'));
    return false;
  }

  const { actor: attacker, token: attackerToken } = loadCombatantFromFlags(
    { actorUuid: flags.attackerUuid, tokenUuid: flags.attackerTokenUuid, actorId: flags.attackerId },
    'Reroll Attacker'
  );

  if (!attacker) {
    ui.notifications?.error(game.i18n!.localize('SRA2.ROLL_DIALOG.REROLL_NO_ACTOR'));
    return false;
  }

  // Rebuild the full defenders list from the refs captured on the original
  // chat card (multi-target attacks); fall back to the single defender kept
  // on the message flags otherwise (defense/counter-attack/skill rolls).
  let defenders: DefenderEntry[] = [];
  if (defendersRefs && defendersRefs.length > 0) {
    defenders = defendersRefs
      .map(ref => loadCombatantFromFlags({ actorUuid: ref.uuid, tokenUuid: ref.tokenUuid }, 'Reroll Defender'))
      .filter(d => d.actor || d.token);
  } else if (flags.defenderUuid || flags.defenderTokenUuid || flags.defenderId) {
    const defender = loadCombatantFromFlags(
      { actorUuid: flags.defenderUuid, tokenUuid: flags.defenderTokenUuid, actorId: flags.defenderId },
      'Reroll Defender'
    );
    if (defender.actor || defender.token) defenders = [defender];
  }

  await executeRoll(attacker, defenders, attackerToken, rollData, previousResult.complication);

  // Mark the ORIGINAL message as superseded now that the reroll succeeded:
  // this both prevents rerolling the same original a second time (a reroll
  // can only be used once per roll, règle p.77) and stops "Apply Damage"
  // being clicked on the stale result after a fresher one exists. Applied
  // last, after executeRoll(), so a failed reroll doesn't lock the original.
  await message.setFlag('sra2', 'rerolled', true);
  return true;
}

/**
 * Build defender data object with correct token image.
 */
function buildDefenderData(defender: any, defenderToken: any): any {
  if (!defender) return null;
  let tokenImg = defender.img;
  if (defenderToken) {
    tokenImg = (defenderToken as any).document?.texture?.src ||
               (defenderToken as any).document?.img ||
               (defenderToken as any).data?.img ||
               (defenderToken as any).texture?.src ||
               defender.img;
  }
  return { ...defender, img: tokenImg };
}

/**
 * Build the defenseResult object for a defense roll.
 * For defense: attacker param = the one defending, defender param = the original attacker.
 */
function buildDefenseResult(
  rollData: RollRequestData,
  rollResult: RollResult,
  finalAttackerUuid: string | undefined,
  finalDefenderUuid: string | undefined,
  attacker: any,
  defender: any,
  attackerToken: any,
  defenderToken: any
): any {
  const attackSuccesses = rollData.attackRollResult!.totalSuccesses;
  const defenseSuccesses = rollResult.totalSuccesses;
  const isIceAttack = rollData.attackRollData!.itemType === 'ice-attack' || rollData.attackRollData!.iceType;
  const iceType = rollData.attackRollData!.iceType;
  const originalAttackerName = defenderToken?.name || defender?.name || 'Inconnu';
  const defenderName = attackerToken?.name || attacker?.name || 'Inconnu';

  let calculatedDamage = 0;
  let attackFailed = false;

  const effectiveAttackSuccesses = attackSuccesses;

  // AoE zone bonus from the original attack adds to effective defense
  const aoeBonus = rollData.attackRollData!.aoeZone || 0;
  console.log('=== DEFENSE AoE ===', { aoeBonus, attackRollDataAoeZone: rollData.attackRollData!.aoeZone, coverBonus: rollData.coverBonus });
  const effectiveDefenseSuccesses = defenseSuccesses + (rollData.coverBonus || 0) + aoeBonus;

  if (effectiveAttackSuccesses >= effectiveDefenseSuccesses) {
    if (isIceAttack) {
      const iceDamageValue = rollData.attackRollData!.iceDamageValue || 0;
      if (iceType === 'blaster' || iceType === 'black' || iceType === 'killer') {
        calculatedDamage = iceDamageValue + effectiveAttackSuccesses - effectiveDefenseSuccesses;
      }
    } else {
      const damageValueStr = rollData.attackRollData!.damageValue || '0';
      const attackerAttributes = (defender?.system as any)?.attributes || {};
      const damageValue = parseDamageValueSafe(damageValueStr, attackerAttributes, 'defense');
      calculatedDamage = damageValue + effectiveAttackSuccesses - effectiveDefenseSuccesses;
    }
  } else {
    attackFailed = true;
    calculatedDamage = 0;
  }

  const originalAttackerUuid = finalDefenderUuid;
  const defenderUuid = finalAttackerUuid;

  if (!attackFailed) {
    console.log('Defense: Attack succeeds - original attacker inflicts damage to defender');
    console.log('  Original attacker (inflicter):', originalAttackerName, '(', originalAttackerUuid, ')');
    console.log('  Defender (receiver):', defenderName, '(', defenderUuid, ')');
  }

  const attackDamageType = (rollData.attackRollData!.damageType || 'physical') as 'physical' | 'mental' | 'matrix';

  return {
    attackSuccesses: effectiveAttackSuccesses,
    defenseSuccesses: effectiveDefenseSuccesses,
    calculatedDamage,
    attackFailed,
    aoeBonus,
    originalAttackerName,
    defenderName,
    originalAttackerUuid,
    defenderUuid,
    isIceAttack,
    iceType,
    damageType: attackDamageType
  };
}

/**
 * Build the defenseResult object for a counter-attack roll.
 * For counter-attack: attacker param = original defender (counter-attacker), defender param = original attacker.
 */
function buildCounterAttackResult(
  rollData: RollRequestData,
  rollResult: RollResult,
  finalAttackerUuid: string | undefined,
  finalDefenderUuid: string | undefined,
  attacker: any,
  defender: any,
  attackerToken: any,
  defenderToken: any
): any {
  const originalAttackerName = defenderToken?.document?.name ||
                               (defenderToken as any)?.name ||
                               defenderToken?.actor?.name ||
                               defender?.name ||
                               'Inconnu';
  const originalDefenderName = attackerToken?.document?.name ||
                                (attackerToken as any)?.name ||
                                attackerToken?.actor?.name ||
                                attacker?.name ||
                                'Inconnu';

  const attackSuccesses = rollData.attackRollResult!.totalSuccesses;
  const counterAttackSuccesses = rollResult.totalSuccesses;

  const attackDamageValueStr = rollData.attackRollData!.damageValue || '0';
  const originalAttackerAttributes = (defender?.system as any)?.attributes || {};
  const attackDamageValue = parseDamageValueSafe(attackDamageValueStr, originalAttackerAttributes, 'counter-attack original');

  let counterAttackDamageValue = parseDamageValueSafe(rollData.damageValue || '0', (attacker?.system as any)?.attributes || {}, 'counter-attack');

  if (!counterAttackDamageValue && attacker) {
    const selectedWeaponId = (rollData as any).selectedWeaponId;
    if (selectedWeaponId) {
      const weapon = attacker.items.find((item: any) => item.id === selectedWeaponId);
      if (weapon) {
        const weaponSystem = weapon.system as any;
        try {
          counterAttackDamageValue = SheetHelpers.calculateFinalNumericDamageValue(
            weaponSystem.damageValue || '0',
            (attacker?.system as any)?.attributes || {},
            weaponSystem.damageValueBonus || 0
          );
        } catch (error) {
          console.error('SRA2 | Error calculating weapon damage value:', weaponSystem.damageValue, error);
        }
      }
    }
  }

  let attackerDamage = 0;
  let defenderDamage = 0;
  let isTie = false;
  let winner: 'attacker' | 'defender' | 'tie' = 'tie';

  if (attackSuccesses > counterAttackSuccesses) {
    winner = 'attacker';
    attackerDamage = attackDamageValue + attackSuccesses - counterAttackSuccesses;
  } else if (counterAttackSuccesses > attackSuccesses) {
    winner = 'defender';
    defenderDamage = counterAttackDamageValue + counterAttackSuccesses - attackSuccesses;
  } else {
    isTie = true;
  }

  console.log('=== COUNTER-ATTACK RESULTS ===');
  console.log('Attack Successes:', attackSuccesses, '| Counter-Attack Successes:', counterAttackSuccesses);
  console.log('Attack Damage Value:', attackDamageValue, '| Counter-Attack Damage Value:', counterAttackDamageValue);
  console.log('Winner:', winner, '| Attacker Damage:', attackerDamage, '| Defender Damage:', defenderDamage);
  console.log('==============================');

  const originalAttackerUuid = finalDefenderUuid;
  const originalDefenderUuid = finalAttackerUuid;

  let damageInflicterUuid: string | undefined;
  let damageReceiverUuid: string | undefined;
  let damageInflicterName = '';
  let damageReceiverName = '';

  if (winner === 'attacker') {
    damageInflicterUuid = originalAttackerUuid;
    damageReceiverUuid = originalDefenderUuid;
    damageInflicterName = originalAttackerName;
    damageReceiverName = originalDefenderName;
  } else if (winner === 'defender') {
    damageInflicterUuid = originalDefenderUuid;
    damageReceiverUuid = originalAttackerUuid;
    damageInflicterName = originalDefenderName;
    damageReceiverName = originalAttackerName;
  }

  const attackerDamageType = (rollData.attackRollData!.damageType || 'physical') as 'physical' | 'mental' | 'matrix';
  const defenderDamageType = (rollData.damageType || 'physical') as 'physical' | 'mental' | 'matrix';

  return {
    attackSuccesses,
    counterAttackSuccesses,
    winner,
    attackerDamage,
    defenderDamage,
    isTie,
    originalAttackerName,
    originalDefenderName,
    originalAttackerUuid,
    originalDefenderUuid,
    damageInflicterUuid,
    damageReceiverUuid,
    damageInflicterName,
    damageReceiverName,
    attackerDamageType,
    defenderDamageType
  };
}

/**
 * Create chat message for roll result
 * Step 5: Display roll results in chat
 */
async function createRollChatMessage(
  attacker: any,
  defenders: DefenderEntry[],
  attackerToken: any,
  rollData: RollRequestData,
  rollResult: RollResult
): Promise<void> {
  const isAttack = rollData.itemType === 'weapon' ||
                   rollData.itemType === 'spell' ||
                   rollData.itemType === 'complex-form' ||
                   rollData.itemType === 'cyberdeck-attack' ||
                   rollData.weaponType !== undefined ||
                   (rollData.meleeRange || rollData.shortRange || rollData.mediumRange || rollData.longRange);

  const attackerTokenUuid = resolveTokenUuid(attackerToken, rollData.attackerTokenUuid);
  const finalAttackerUuid = resolveActorUuid(attackerToken, attacker);

  // For defense/counter-attack there is exactly one defender
  const firstEntry   = defenders[0] ?? { actor: null, token: null };
  const defender     = firstEntry.actor;
  const defenderToken = firstEntry.token;
  const defenderTokenUuid = resolveTokenUuid(defenderToken, rollData.defenderTokenUuid);
  const finalDefenderUuid = resolveActorUuid(defenderToken, defender);

  // Defense / counter-attack result (single-defender flows)
  let defenseResult: any = null;
  if (rollData.isDefend && rollData.attackRollResult && rollData.attackRollData) {
    defenseResult = buildDefenseResult(rollData, rollResult, finalAttackerUuid, finalDefenderUuid, attacker, defender, attackerToken, defenderToken);
  } else if (rollData.isCounterAttack && rollData.attackRollResult && rollData.attackRollData) {
    defenseResult = buildCounterAttackResult(rollData, rollResult, finalAttackerUuid, finalDefenderUuid, attacker, defender, attackerToken, defenderToken);
  }

  // Auto-resolve cyberdeck-attack vs ICE: ICE uses server index as fixed defense successes
  let isCyberdeckVsIce = false;
  const isCyberAttackType = rollData.itemType === 'cyberdeck-attack' || rollData.itemType === 'complex-form';
  if (isCyberAttackType && !rollData.isDefend && !rollData.isCounterAttack) {
    const defenderActor = defender?.actor || defender;
    // A device (camera, lock…) is resolved the same way: it opposes a fixed
    // number of successes, and never strikes back
    const isDevice = defenderActor?.type === 'device';
    if (defenderActor?.type === 'ice' || isDevice) {
      isCyberdeckVsIce = true;
      const iceSystem = defenderActor.system as any;
      const iceThreshold = iceSystem.threshold || iceSystem.serverIndex || 1;
      const attackSuccesses = rollResult.totalSuccesses;
      const damageValueStr = rollData.damageValue || '0';
      const damageValue = parseInt(damageValueStr) || 0;

      const attackerName = attackerToken?.name || attacker?.name || 'Decker';
      const iceName = defenderToken?.name || defenderToken?.document?.name || defender?.name || 'ICE';
      const iceType = iceSystem.iceType || '';
      const iceDamageValue = iceSystem.damageValue || 0;
      // Black ICE deals biofeedback, others deal matrix damage
      const iceDamageType = iceType === 'black' ? 'biofeedback' : 'matrix';

      if (attackSuccesses > iceThreshold) {
        // Decker wins: inflict damage to ICE
        const netSuccesses = attackSuccesses - iceThreshold;
        defenseResult = {
          attackSuccesses,
          defenseSuccesses: iceThreshold,
          calculatedDamage: damageValue + netSuccesses,
          attackFailed: false,
          isDraw: false,
          originalAttackerName: attackerName,
          defenderName: iceName,
          originalAttackerUuid: finalAttackerUuid,
          defenderUuid: finalDefenderUuid,
          isIceAttack: false,
          isDevice,
          damageType: 'matrix',
          iceWins: false,
          iceDamageValue: 0,
          iceDamageType: iceDamageType
        };
      } else if (attackSuccesses === iceThreshold) {
        // Draw: no damage either way
        defenseResult = {
          attackSuccesses,
          defenseSuccesses: iceThreshold,
          calculatedDamage: 0,
          attackFailed: false,
          isDraw: true,
          originalAttackerName: attackerName,
          defenderName: iceName,
          originalAttackerUuid: finalAttackerUuid,
          defenderUuid: finalDefenderUuid,
          isIceAttack: false,
          isDevice,
          damageType: 'matrix',
          iceWins: false,
          iceDamageValue: 0,
          iceDamageType: iceDamageType
        };
      } else {
        // ICE wins: calculate net successes and effects based on ICE type
        const iceNetSuccesses = iceThreshold - attackSuccesses;
        const iceCounterDamage = iceDamageValue > 0 ? iceDamageValue + iceNetSuccesses : 0;
        // Blocker: reduces attack by 1 per net success
        const blockerAttackReduction = iceType === 'blocker' ? iceNetSuccesses : 0;
        // Acid: reduces firewall by 1 per net success
        const acidFirewallReduction = iceType === 'acid' ? iceNetSuccesses : 0;
        defenseResult = {
          attackSuccesses,
          defenseSuccesses: iceThreshold,
          calculatedDamage: 0,
          attackFailed: true,
          isDraw: false,
          originalAttackerName: attackerName,
          defenderName: iceName,
          originalAttackerUuid: finalAttackerUuid,
          defenderUuid: finalDefenderUuid,
          isIceAttack: false,
          isDevice,
          damageType: 'matrix',
          // ICE counter-damage: ICE inflicts damage to decker
          iceWins: true,
          iceCounterDamage: iceCounterDamage,
          iceDamageType: iceDamageType,
          iceType: iceType,
          // Blocker/Acid effects
          blockerAttackReduction: blockerAttackReduction,
          acidFirewallReduction: acidFirewallReduction,
          // Blaster/Glue: connection lock
          connectionLock: iceType === 'blaster' || iceType === 'glue',
          // Store cyberdeck item ID for applying malus/lock
          cyberdeckItemId: rollData.itemId
        };
      }
      // A disconnected device is only reached through a direct connection:
      // the card says so, and leaves it to the table
      if (isDevice && iceSystem.connected === false) defenseResult.deviceDisconnected = true;
    }
  }

  // Build per-defender data for the template (one entry per canvas target)
  const defendersData = defenders.map(({ actor: a, token: t }) => {
    const tokenUuid  = resolveTokenUuid(t, undefined);
    const actorUuid  = resolveActorUuid(t, a);
    const defData    = buildDefenderData(a, t);
    return defData ? {
      ...defData,
      uuid:      actorUuid ?? defData.uuid,
      tokenUuid: tokenUuid,
    } : null;
  }).filter(Boolean);

  const attackerWithUuid = attacker ? {
    ...attacker,
    uuid: finalAttackerUuid ?? attacker.uuid
  } : null;

  // Keep a single `defender` in template data for defense/counter-attack result sections
  const defenderWithUuid = buildDefenderData(defender, defenderToken) ? {
    ...buildDefenderData(defender, defenderToken),
    uuid: finalDefenderUuid ?? defender?.uuid
  } : null;

  const templateData: any = {
    attacker:        attackerWithUuid,
    defender:        defenderWithUuid,   // used only for defense/counter-attack result sections
    defenders:       defendersData,      // used for multi-target attack-actions section
    rollData:        rollData,
    rollResult:      rollResult,
    isAttack:        isAttack,
    isDefend:        rollData.isDefend        || false,
    isCounterAttack: rollData.isCounterAttack || false,
    skillName:       rollData.specName || rollData.skillName || rollData.linkedAttackSkill || 'Unknown',
    itemName:        rollData.itemName,
    damageValue:     rollData.damageValue,
    defenseResult:   defenseResult,
    attackerUuid:    finalAttackerUuid,
    defenderUuid:    finalDefenderUuid,
    attackerTokenUuid,
    defenderTokenUuid,
    isSpellDirect:   (rollData.isSpellDirect || false) && rollData.itemType !== 'complex-form',
    isSpellIndirect: isAttack && rollData.spellType === 'indirect' && !rollData.isSpellDirect && rollData.itemType !== 'complex-form',
    isCyberdeckVsIce: isCyberdeckVsIce,
    aoeZone:         rollData.aoeZone || 0,
  };

  const html = await renderTemplate('systems/sra2/templates/roll-result.hbs', templateData);

  const messageData: any = {
    user:    game.user?.id,
    speaker: { actor: attacker?.id, alias: attacker?.name },
    content: html,
    style:   CONST.CHAT_MESSAGE_STYLES.OTHER,
    flags: {
      sra2: {
        rollType:          isAttack ? 'attack' : 'skill',
        attackerId:        attacker?.id,
        attackerUuid:      finalAttackerUuid,
        attackerTokenUuid: attackerTokenUuid,
        // First defender kept for backward-compat with defend/counter-attack handlers
        defenderId:        defender?.id,
        defenderUuid:      finalDefenderUuid,
        defenderTokenUuid: defenderTokenUuid,
        rollResult:        rollResult,
        rollData:          rollData,
      }
    }
  };

  const foundryRollMode = (game.settings?.get('core', 'rollMode') ?? 'publicroll') as string;
  ChatMessage.applyRollMode(messageData, foundryRollMode);
  delete messageData.type; // V14: applyRollMode injects legacy `type` field, remove it
  await ChatMessage.create(messageData);

  // A reroll carries over the ORIGINAL roll's complication (règle p.77): its
  // side effects (GM suggestions whisper, drain wounds) were already applied
  // when the original roll was resolved, so they must not be applied again.
  if (rollResult.isReroll) return;

  // Complication suggestions for the GM, if applicable
  if (rollResult.complication !== 'none') {
    requestComplicationSuggestions(rollData, rollResult.complication);
  }

  // Handle drain for Sorcery and Conjuration tests
  await handleDrain(attacker, rollData, rollResult);
}

/**
 * Handle drain effects for Sorcery and Conjuration tests
 * Applies drain effects based on complications
 */
async function handleDrain(
  actor: any,
  rollData: RollRequestData,
  rollResult: RollResult
): Promise<void> {
  if (!actor || !rollData || !rollResult) {
    return;
  }

  // Check if this is a spell (spells always use Sorcery, even with specializations like "Spé: Sorts de combat")
  const isSpell = rollData.itemType === 'spell';
  
  // Check if this is a Sorcery or Conjuration test using slugs
  // Priority: skillSlug (if set) > linkedAttackSkill > specialization's linkedSkill
  let skillSlug = rollData.skillSlug || '';

  // If slug not set, try to resolve from linkedAttackSkill or skill name
  if (!skillSlug) {
    const attackSkill = rollData.linkedAttackSkill || rollData.skillName || '';
    const MAGIC_SLUGS = [SKILL_SLUGS.SORCERY, SKILL_SLUGS.CONJURATION, SKILL_SLUGS.TECHNOMANCER] as string[];
    // linkedAttackSkill may already be a slug or a localized name
    if (MAGIC_SLUGS.includes(attackSkill)) {
      skillSlug = attackSkill;
    } else {
      const normalized = ItemSearch.normalizeSearchText(attackSkill);
      const SLUG_MAP: Record<string, string> = {
        'sorcellerie': SKILL_SLUGS.SORCERY, 'sorcery': SKILL_SLUGS.SORCERY,
        'conjuration': SKILL_SLUGS.CONJURATION,
        'technomancie': SKILL_SLUGS.TECHNOMANCER, 'technomancer': SKILL_SLUGS.TECHNOMANCER,
      };
      skillSlug = SLUG_MAP[normalized] || '';
    }
  }

  // If it's a spell, it's always Sorcery
  if (isSpell && !skillSlug) {
    skillSlug = SKILL_SLUGS.SORCERY;
  } else if (!skillSlug && rollData.itemType === 'specialization') {
    // For specialization rolls, check the linkedSkill (now a slug)
    const MAGIC_SLUGS = [SKILL_SLUGS.SORCERY, SKILL_SLUGS.CONJURATION, SKILL_SLUGS.TECHNOMANCER] as string[];
    if (rollData.itemId && actor) {
      const specItem = actor.items.find((item: any) => item.id === rollData.itemId);
      if (specItem && specItem.type === 'specialization') {
        const linkedSkill = (specItem.system as any).linkedSkill || '';
        if (MAGIC_SLUGS.includes(linkedSkill)) {
          skillSlug = linkedSkill;
        }
      }
    }
  }

  const isSorcery = skillSlug === SKILL_SLUGS.SORCERY;
  const isConjuration = skillSlug === SKILL_SLUGS.CONJURATION;
  const isTechnomancie = skillSlug === SKILL_SLUGS.TECHNOMANCER;

  if (!isSorcery && !isConjuration && !isTechnomancie) {
    return; // Not a magic/resonance test, no drain
  }

  const drainLabel = isTechnomancie ? 'Technodrain' : 'Drain';

  // Only apply drain if there's a complication
  if (rollResult.complication === 'none') {
    return;
  }

  const actorSystem = actor.system as any;
  if (!actorSystem || actor.type !== 'character') {
    return; // Only apply to character actors
  }

  const drainRollMode = (game.settings?.get('core', 'rollMode') ?? 'publicroll') as string;
  const createDrainMessage = async (content: string) => {
    const data: any = {
      user: game.user?.id,
      speaker: { actor: actor.id, alias: actor.name },
      content,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER,
    };
    ChatMessage.applyRollMode(data, drainRollMode);
    delete data.type; // V14: applyRollMode injects legacy `type` field, remove it
    await ChatMessage.create(data);
  };

  // Handle different complication levels
  if (rollResult.complication === 'minor') {
    // Minor complication: display message in chat about disadvantage until next narration
    const message = game.i18n!.localize('SRA2.SKILLS.DRAIN_MINOR_COMPLICATION');
    await createDrainMessage(`<div class="drain-message minor-complication" style="padding: 8px; margin: 4px 0; background-color: rgba(255, 193, 7, 0.1); border-left: 3px solid #ffc107; border-radius: 4px;">
        <i class="fas fa-exclamation-triangle" style="color: #ffc107;"></i>
        <strong style="color: #ffc107;">${drainLabel} - ${game.i18n!.localize('SRA2.SKILLS.MINOR_COMPLICATION')}</strong>
        <br/>
        <span style="margin-left: 20px; display: block; margin-top: 4px;">${message}</span>
      </div>`);
  } else if (rollResult.complication === 'critical') {
    // Critical complication: apply light wound
    const damage = actorSystem.damage || {};
    const lightWounds = Array.isArray(damage.light) ? damage.light : [false, false];
    
    // Find first available light wound slot
    let woundApplied = false;
    for (let i = 0; i < lightWounds.length; i++) {
      if (!lightWounds[i]) {
        lightWounds[i] = true;
        woundApplied = true;
        break;
      }
    }
    
    if (woundApplied) {
      await actor.update({
        'system.damage.light': lightWounds
      });
      
      const message = game.i18n!.localize('SRA2.SKILLS.DRAIN_CRITICAL_COMPLICATION');
      await createDrainMessage(`<div class="drain-message critical-complication" style="padding: 8px; margin: 4px 0; background-color: rgba(220, 53, 69, 0.1); border-left: 3px solid #dc3545; border-radius: 4px;">
          <i class="fas fa-exclamation-circle" style="color: #dc3545;"></i>
          <strong style="color: #dc3545;">${drainLabel} - ${game.i18n!.localize('SRA2.SKILLS.CRITICAL_COMPLICATION')}</strong>
          <br/>
          <span style="margin-left: 20px; display: block; margin-top: 4px;">${message}</span>
        </div>`);
    } else {
      // All light wound slots are full, upgrade to severe or incapacitating
      const severeWounds = Array.isArray(damage.severe) ? damage.severe : [false];
      let severeApplied = false;
      
      for (let i = 0; i < severeWounds.length; i++) {
        if (!severeWounds[i]) {
          severeWounds[i] = true;
          severeApplied = true;
          break;
        }
      }
      
      if (severeApplied) {
        await actor.update({
          'system.damage.severe': severeWounds
        });
      } else {
        // All severe slots full, apply incapacitating
        await actor.update({
          'system.damage.incapacitating': true
        });
      }
      
      const message = game.i18n!.localize('SRA2.SKILLS.DRAIN_CRITICAL_COMPLICATION');
      await createDrainMessage(`<div class="drain-message critical-complication" style="padding: 8px; margin: 4px 0; background-color: rgba(220, 53, 69, 0.1); border-left: 3px solid #dc3545; border-radius: 4px;">
          <i class="fas fa-exclamation-circle" style="color: #dc3545;"></i>
          <strong style="color: #dc3545;">${drainLabel} - ${game.i18n!.localize('SRA2.SKILLS.CRITICAL_COMPLICATION')}</strong>
          <br/>
          <span style="margin-left: 20px; display: block; margin-top: 4px;">${message}</span>
        </div>`);
    }
  } else if (rollResult.complication === 'disaster') {
    // Disaster: apply incapacitating wound
    await actor.update({
      'system.damage.incapacitating': true
    });
    
    const message = game.i18n!.localize('SRA2.SKILLS.DRAIN_DISASTER');
    await createDrainMessage(`<div class="drain-message disaster" style="padding: 8px; margin: 4px 0; background-color: rgba(220, 53, 69, 0.1); border-left: 3px solid #dc3545; border-radius: 4px;">
        <i class="fas fa-skull" style="color: #dc3545;"></i>
        <strong style="color: #dc3545;">${drainLabel} - ${game.i18n!.localize('SRA2.SKILLS.DISASTER')}</strong>
        <br/>
        <span style="margin-left: 20px; display: block; margin-top: 4px;">${message}</span>
      </div>`);
  }
}

/** What the complication suggestions read from a roll */
type ComplicationSuggestionsRoll = Pick<RollRequestData,
  'skillSlug' | 'skillName' | 'linkedAttackSkill' | 'linkedAttackSpecialization' | 'specName' | 'itemName'>;

const COMPLICATION_SUGGESTIONS_REQUEST = 'complicationSuggestions';
const COMPLICATION_LEVELS = ['minor', 'critical', 'disaster'];

/**
 * Complication suggestions are for the GM only. Foundry always shows a
 * whisper to its author, so a player's client never creates that message: it
 * asks the active GM's client to do it. Without a GM online, nothing is posted.
 */
export function requestComplicationSuggestions(
  rollData: ComplicationSuggestionsRoll,
  complication: RollResult['complication']
): void {
  if (game.user?.isGM) {
    whisperComplicationSuggestions(rollData, complication);
    return;
  }
  (game.socket as any)?.emit(SYSTEM.SOCKET, {
    type: COMPLICATION_SUGGESTIONS_REQUEST,
    rollData: {
      skillSlug: rollData.skillSlug,
      skillName: rollData.skillName,
      linkedAttackSkill: rollData.linkedAttackSkill,
      linkedAttackSpecialization: rollData.linkedAttackSpecialization,
      specName: rollData.specName,
      itemName: rollData.itemName,
    },
    complication,
  });
}

/** The active GM's client answers the players' requests for complication suggestions */
export function registerComplicationSuggestionsSocket(): void {
  (game.socket as any)?.on(SYSTEM.SOCKET, (data: any) => {
    if (data?.type !== COMPLICATION_SUGGESTIONS_REQUEST) return;
    if (!(game.users as any)?.activeGM?.isSelf) return;
    whisperComplicationSuggestions(data.rollData ?? {}, data.complication);
  });
}

/**
 * Whisper complication suggestions to the GM based on the skill used and complication level.
 * Runs on a GM's client only: see requestComplicationSuggestions.
 */
async function whisperComplicationSuggestions(
  rollData: ComplicationSuggestionsRoll,
  level: RollResult['complication']
): Promise<void> {
  if (!game.user?.isGM || !COMPLICATION_LEVELS.includes(level)) return;

  // Only whisper to GM
  const gmUsers = (game.users as any)?.filter((u: any) => u.isGM)?.map((u: any) => u.id) || [];
  if (gmUsers.length === 0) return;

  try {
    const { COMPLICATIONS, BY_THE_BOOK } = await import('../config/complication-data.js');

    // Find the skill slug used for this roll
    // Priority: skillSlug (explicitly set) > resolve from skillName > linkedAttackSkill (weapon default)
    // skillName may be a localized name, so we normalize it to a slug for lookup
    const SLUG_FROM_NAME: Record<string, string> = {
      'combat rapproché': 'close-combat', 'close combat': 'close-combat',
      'armes à distance': 'ranged-weapons', 'ranged weapons': 'ranged-weapons',
      'athlétisme': 'athletics', 'athletics': 'athletics',
      'furtivité': 'stealth', 'stealth': 'stealth',
      'piratage': 'cracking', 'cracking': 'cracking',
      'ingénierie': 'engineering', 'engineering': 'engineering',
      'électronique': 'electronics', 'electronics': 'electronics',
      'pilotage': 'piloting', 'piloting': 'piloting',
      'sorcellerie': 'sorcery', 'sorcery': 'sorcery',
      'conjuration': 'conjuration',
      'technomancie': 'technomancer', 'technomancer': 'technomancer',
      'influence': 'influence',
      'perception': 'perception',
      'survie': 'survival', 'survival': 'survival',
      'réseau': 'networking', 'networking': 'networking',
      'combat astral': 'astral-combat', 'astral combat': 'astral-combat',
    };

    const resolveSlug = (name: string): string => {
      if (!name) return '';
      const lower = name.toLowerCase().trim();
      // Already a valid slug (contains only lowercase, digits, hyphens)
      if (SLUG_FROM_NAME[lower]) return SLUG_FROM_NAME[lower];
      // Might already be a slug key in the COMPLICATIONS table
      return lower;
    };

    const skillSlug = rollData.skillSlug
      || resolveSlug(rollData.skillName || '')
      || resolveSlug(rollData.linkedAttackSkill || '')
      || '';

    // Also check for influence sub-types based on specialization
    // spec can be a localized name ("Spé : Bluff", "Intimidation") or a slug ("spec_bluff", "spec_intimidation")
    let lookupKey = skillSlug;
    if (skillSlug === 'influence') {
      const spec = (rollData.linkedAttackSpecialization || rollData.specName || rollData.itemName || '').toLowerCase();
      if (spec.includes('bluff') || spec.includes('imposture') || spec.includes('spec_bluff')) lookupKey = 'influence_bluff';
      else if (spec.includes('negotiation') || spec.includes('négociation') || spec.includes('negociation') || spec.includes('spec_negotiation')) lookupKey = 'influence_negotiation';
      else if (spec.includes('intimidation') || spec.includes('spec_intimidation')) lookupKey = 'influence_intimidation';
      else if (spec.includes('etiquette') || spec.includes('étiquette') || spec.includes('spec_etiquette')) lookupKey = 'influence_etiquette';
      else lookupKey = 'influence_social';
    }

    // Get complication table for this skill
    const table = COMPLICATIONS[lookupKey] || COMPLICATIONS[skillSlug] || COMPLICATIONS['default'];
    if (!table) return;

    const entries = table[level as keyof typeof table];
    if (!entries) return;

    const isEn = game.i18n?.lang !== 'fr';
    const suggestions = isEn ? entries.en : entries.fr;
    if (!suggestions || suggestions.length === 0) return;

    // Pick 3 random suggestions
    const count = Math.min(3, suggestions.length);
    const shuffled = [...suggestions].sort(() => Math.random() - 0.5);
    const picked = shuffled.slice(0, count);

    // Get by-the-book rule for this tier
    const byTheBookEntry = BY_THE_BOOK[level];
    const byTheBookText = byTheBookEntry ? (isEn ? byTheBookEntry.en : byTheBookEntry.fr) : '';

    // Style based on complication level
    const colors: Record<string, string> = {
      minor: '#ffc107',    // Yellow
      critical: '#fd7e14',  // Orange
      disaster: '#dc3545',  // Red
    };
    const labels: Record<string, Record<string, string>> = {
      minor: { fr: 'Complication Mineure', en: 'Minor Complication' },
      critical: { fr: 'Complication Critique', en: 'Critical Complication' },
      disaster: { fr: 'Désastre', en: 'Disaster' },
    };

    const color = colors[level] || '#ffc107';
    const label = isEn ? labels[level]?.en : labels[level]?.fr;
    // These names may come from another client: no markup in the GM's chat
    const skillName = foundry.utils.escapeHTML(String(rollData.itemName || rollData.skillName || lookupKey));

    const content = `
<div style="border-left:3px solid ${color};padding:6px 10px;background:rgba(0,0,0,0.3);border-radius:4px;font-size:0.9em;">
  <div style="color:${color};font-weight:bold;margin-bottom:4px;">
    <i class="fas fa-exclamation-triangle"></i> ${label} — ${skillName}
  </div>
  ${byTheBookText ? `<div style="opacity:0.9;margin-bottom:6px;padding:4px 8px;background:rgba(255,255,255,0.05);border-radius:3px;font-size:0.9em;">
    <i class="fas fa-book"></i> ${byTheBookText}
  </div>` : ''}
  <div style="font-style:italic;opacity:0.8;margin-bottom:6px;">
    ${isEn ? 'Suggestions:' : 'Suggestions :'}
  </div>
  <ul style="margin:0;padding-left:16px;">
    ${picked.map(s => `<li>${s}</li>`).join('')}
  </ul>
</div>`;

    await ChatMessage.create({
      content,
      whisper: gmUsers,
      speaker: { alias: isEn ? 'Complication' : 'Complication' },
      style: CONST.CHAT_MESSAGE_STYLES.OTHER,
    });

  } catch (err) {
    console.warn('Failed to whisper complication suggestions:', err);
  }
}

