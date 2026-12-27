import * as DiceRoller from '../helpers/dice-roller.js';
import * as ItemSearch from '../../../item-search.js';
import * as SheetHelpers from '../helpers/sheet-helpers.js';
import * as CombatHelpers from '../helpers/combat-helpers.js';
import { WEAPON_TYPES } from '../models/item-feat.js';
import { DELAYS, RR_MAX, SKILL_SLUGS } from '../config/constants.js';
import { debounceSearchInput, handleSearchFocus, handleSearchBlur } from '../helpers/search-utils.js';
import { getAstralAbilities, getAstralStates, canEnterAstralState } from '../canvas/astral-vision.js';
import { hasSevereWound } from '../helpers/damage-box-utils.js';

/**
 * Character Sheet Application
 */
export class CharacterSheet extends ActorSheet {
  /** Active section for tabbed navigation */
  private _activeSection: string = 'identity';

  /** AbortController for document-level event listeners */
  private _sheetAbortController: AbortController | null = null;

  static override get defaultOptions(): DocumentSheet.Options<Actor> {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['sra2', 'sheet', 'actor', 'character'],
      template: 'systems/sra2/templates/actor-character-sheet.hbs',
      width: 900,
      height: 800,
      tabs: [],
      dragDrop: [
        { dragSelector: '.metatype-item', dropSelector: null },
        { dragSelector: '.feat-item', dropSelector: null },
        { dragSelector: '.skill-item', dropSelector: null },
        { dragSelector: '.specialization-item', dropSelector: null }
      ],
      submitOnChange: true,
    });
  }

  override async getData(): Promise<any> {
    const context = super.getData() as any;

    console.log('CharacterSheet.getData - DEBUG:', {
      'this.actor.id': this.actor.id,
      'this.actor.name': this.actor.name,
      'this.actor.type': this.actor.type,
      'stack': new Error().stack?.split('\n').slice(1, 5).join('\n')
    });

    context.system = this.actor.system;
    const systemData = context.system as any;

    this._initializeDamageArrays(context, systemData);
    this._loadAnarchyData(context, systemData);

    const actorStrength = (this.actor.system as any).attributes?.strength || 0;
    const rawFeats = this.actor.items.filter((item: any) => item.type === 'feat');
    const allFeats = SheetHelpers.enrichFeats(rawFeats, actorStrength, SheetHelpers.calculateFinalDamageValue, this.actor);
    const linkedVehicles = await this._loadLinkedVehicles(actorStrength, allFeats);

    this._enrichFeatsByType(context, allFeats, linkedVehicles);
    context.linkedCreatures = await this._loadLinkedCreatures();
    this._loadSkillsAndSpecializations(context);

    context.activeSection = this._activeSection;
    context.isGM = (game as any).user?.isGM ?? false;
    const damage = systemData.damage || {};
    context.hasSevereDamage = (Array.isArray(damage.severe) ? damage.severe : [false]).some((b: boolean) => b);
    // Stim patch toggle: offered while there is a severe wound to ignore
    context.ignoreSevereWound = systemData.ignoreSevereWound === true;
    context.showIgnoreSevereWound = context.hasSevereDamage || context.ignoreSevereWound;

    return context;
  }

  private _initializeDamageArrays(_context: any, systemData: any): void {
    // Ensure damage arrays are properly initialized
    if (!systemData.damage) {
      systemData.damage = {
        light: [false, false],
        severe: [false],
        incapacitating: false
      };
    } else {
      // Ensure arrays exist and have at least the minimum length
      if (!Array.isArray(systemData.damage.light)) {
        systemData.damage.light = [false, false];
      } else if (systemData.damage.light.length < 2) {
        while (systemData.damage.light.length < 2) {
          systemData.damage.light.push(false);
        }
      }

      if (!Array.isArray(systemData.damage.severe)) {
        systemData.damage.severe = [false];
      }

      if (typeof systemData.damage.incapacitating !== 'boolean') {
        systemData.damage.incapacitating = false;
      }
    }

    // Ensure anarchySpent array is properly initialized
    if (!Array.isArray(systemData.anarchySpent)) {
      systemData.anarchySpent = [false, false, false];
    } else if (systemData.anarchySpent.length < 3) {
      while (systemData.anarchySpent.length < 3) {
        systemData.anarchySpent.push(false);
      }
    }
  }

  private _loadAnarchyData(context: any, systemData: any): void {
    // Get metatype (there should be only one)
    const metatypes = this.actor.items.filter((item: any) => item.type === 'metatype');
    context.metatype = metatypes.length > 0 ? metatypes[0] : null;

    // Calculate base anarchy (3 + metatype bonus) and bonus anarchy (from feats) for display purposes
    const metatypeAnarchyBonus = context.metatype ? (context.metatype.system as any).anarchyBonus || 0 : 0;
    context.baseAnarchy = 3 + metatypeAnarchyBonus;

    // Calculate bonus anarchy from active feats
    const activeFeats = this.actor.items.filter((item: any) =>
      item.type === 'feat' && item.system.active === true
    );
    let bonusAnarchy = 0;
    activeFeats.forEach((feat: any) => {
      bonusAnarchy += feat.system.bonusAnarchy || 0;
    });
    context.bonusAnarchy = bonusAnarchy;

    // Create separate arrays for base and bonus anarchy trackers with correct indices
    const anarchySpent = systemData.anarchySpent || [];
    context.baseAnarchySpent = anarchySpent.slice(0, context.baseAnarchy).map((value: boolean, index: number) => ({
      value: value,
      index: index
    }));
    context.bonusAnarchySpent = anarchySpent.slice(context.baseAnarchy).map((value: boolean, index: number) => ({
      value: value,
      index: context.baseAnarchy + index
    }));

    // Prepare temp anarchy (bonus temporaire)
    const tempAnarchy = systemData.tempAnarchy || 0;
    context.tempAnarchy = tempAnarchy;
    const tempAnarchySpent = systemData.tempAnarchySpent || [];
    context.tempAnarchySpent = Array.from({ length: tempAnarchy }, (_, index) => ({
      value: tempAnarchySpent[index] || false,
      index: index
    }));
  }

  private async _loadLinkedVehicles(actorStrength: number, _allFeats: any[]): Promise<any[]> {
    // Get linked vehicle actors
    const linkedVehicleUuids = (this.actor.system as any).linkedVehicles || [];
    const linkedVehicles: any[] = [];
    for (const uuid of linkedVehicleUuids) {
      try {
        const vehicleActor = await fromUuid(uuid) as any;
        if (vehicleActor && vehicleActor.type === 'vehicle') {
          // Get weapons from vehicle
          const vehicleWeapons: any[] = [];
          const vehicleItems = vehicleActor.items || [];
          for (const item of vehicleItems) {
            const itemSystem = item.system as any;
            if (item.type === 'feat' && itemSystem.featType === 'weapon') {
              // Enrich weapon with character's stats for display
              const enrichedWeapon = SheetHelpers.enrichFeats([item], actorStrength, SheetHelpers.calculateFinalDamageValue, this.actor)[0];
              vehicleWeapons.push({
                _id: item.id,
                uuid: item.uuid,
                name: item.name,
                img: item.img,
                type: 'vehicle-weapon',
                vehicleUuid: uuid,
                vehicleName: vehicleActor.name,
                weaponId: item.id,
                system: {
                  ...itemSystem,
                  finalDamageValue: enrichedWeapon.finalDamageValue,
                  rrEntries: enrichedWeapon.rrEntries || [],
                  crr: itemSystem.crr || 0 // Include CRR for display
                }
              });
            }
          }

          // Calculate vehicle level (base 1 + bonuses + options, excluding weapons)
          const vehicleSystem = vehicleActor.system as any;
          let vehicleLevel = 1; // Base level
          vehicleLevel += vehicleSystem.autopilotBonus || 0;
          vehicleLevel += vehicleSystem.speedBonus || 0;
          vehicleLevel += vehicleSystem.handlingBonus || 0;
          vehicleLevel += vehicleSystem.armorBonus || 0;
          if (vehicleSystem.isFlying) vehicleLevel += 1;
          if (vehicleSystem.weaponMountImprovement) vehicleLevel += 1;
          if (vehicleSystem.autopilotUnlocked) vehicleLevel += 3;
          if (vehicleSystem.additionalDroneCount) vehicleLevel += vehicleSystem.additionalDroneCount * 2;
          if (vehicleSystem.isFixed) vehicleLevel -= 1;
          const narrativeEffects = vehicleSystem.narrativeEffects || [];
          // Handle both old format (strings) and new format (objects with text, isNegative, value)
          const narrativeEffectsCount = narrativeEffects.filter((effect: any) => {
            if (typeof effect === 'string') {
              return effect && effect.trim() !== '';
            } else if (effect && typeof effect === 'object') {
              const hasText = effect.text && effect.text.trim() !== '';
              const hasValue = effect.value !== undefined && effect.value !== null && effect.value !== 0;
              return hasText && hasValue;
            }
            return false;
          }).length;
          vehicleLevel += narrativeEffectsCount;

          // Check vehicle damage status
          const vehicleDamage = vehicleActor.system?.damage || {};
          const vehicleSevereDamage = Array.isArray(vehicleDamage.severe) ? vehicleDamage.severe : [false];
          const hasSevereDamage = vehicleSevereDamage.some((box: boolean) => box === true);
          const isIncapacitating = vehicleDamage.incapacitating === true;

          // Format vehicle actor data to match feat structure for template compatibility
          linkedVehicles.push({
            _id: vehicleActor.id,
            uuid: vehicleActor.uuid,
            name: vehicleActor.name,
            img: vehicleActor.img,
            type: 'vehicle-actor',
            system: {
              featType: 'vehicle',
              controlMode: vehicleSystem.controlMode || 'autonomous',
              autopilot: vehicleActor.system?.attributes?.autopilot || 0,
              structure: vehicleActor.system?.attributes?.structure || 0,
              handling: vehicleActor.system?.attributes?.handling || 0,
              speed: vehicleActor.system?.attributes?.speed || 0,
              armor: vehicleActor.system?.attributes?.armor || 0,
              weaponInfo: vehicleActor.system?.weaponInfo || '',
              calculatedCost: vehicleActor.system?.calculatedCost || 0,
              description: vehicleActor.system?.description || '',
              level: vehicleLevel,
              damage: vehicleActor.system?.damage || { light: [false, false], severe: [false], incapacitating: false },
              damageThresholds: vehicleActor.system?.damageThresholds || { light: 0, severe: 0, incapacitating: 0 }
            },
            weapons: vehicleWeapons, // Add weapons array to vehicle
            hasSevereDamage: hasSevereDamage, // Add damage status for V2 template
            isIncapacitating: isIncapacitating, // Add incapacitating status for V2 template
            narrativeEffectsTooltip: SheetHelpers.formatNarrativeEffectsTooltip(narrativeEffects, vehicleActor.system?.description, [], vehicleActor.system) // Add narrative effects tooltip
          });
        }
      } catch (error) {
        console.warn(`Failed to load vehicle actor ${uuid}:`, error);
      }
    }
    return linkedVehicles;
  }

  /**
   * Creatures linked to the character (spirits, sprites, companions…): actors
   * of their own, listed with what matters at a glance. One that no longer
   * exists is skipped.
   */
  private async _loadLinkedCreatures(): Promise<any[]> {
    const creatures: any[] = [];
    for (const uuid of (this.actor.system as any).linkedCreatures || []) {
      try {
        const creature = await fromUuid(uuid) as any;
        if (!creature || creature.documentName !== 'Actor') continue;

        const damage = creature.system?.damage || {};
        const entry: any = {
          uuid: creature.uuid,
          name: creature.name,
          img: creature.img,
          hasSevereDamage: hasSevereWound(creature),
          isIncapacitating: damage.incapacitating === true
        };
        // A spirit is either materialised or in astral form
        if (getAstralAbilities(creature).astralBeing) {
          const inAstralForm = creature.system?.astralState === 'astral';
          entry.stateIcon = inAstralForm ? 'fa-ghost' : 'fa-person';
          entry.stateLabel = `SRA2.CHARACTER.ASTRAL_STATE.${inAstralForm ? 'ASTRAL' : 'MATERIALIZED'}`;
        }
        creatures.push(entry);
      } catch (error) {
        console.warn(`Failed to load linked creature ${uuid}:`, error);
      }
    }
    creatures.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return creatures;
  }

  private _enrichFeatsByType(context: any, allFeats: any[], linkedVehicles: any[]): void {
    // Linked vehicle actors only (vehicle feat type has been retired)

    // Enrich cyberdecks with damage thresholds
    const cyberdeckFeats = allFeats.filter((feat: any) => feat.system.featType === 'cyberdeck');
    cyberdeckFeats.forEach((cyberdeck: any) => {
      const baseFirewall = cyberdeck.system.firewall || 1;
      const firewallMalus = cyberdeck.system.firewallMalus || 0;
      const effectiveFirewall = Math.max(0, baseFirewall - firewallMalus);
      cyberdeck.effectiveFirewall = effectiveFirewall;
      const baseAttack = cyberdeck.system.attack || 0;
      const attackMalus = cyberdeck.system.attackMalus || 0;
      cyberdeck.effectiveAttack = Math.max(0, baseAttack - attackMalus);
      cyberdeck.cyberdeckDamageThresholds = {
        light: effectiveFirewall,
        severe: effectiveFirewall * 2,
        incapacitating: effectiveFirewall * 3
      };
      // Calculate base light damage boxes (2, or 3 if cyberdeckBonusLightDamage is checked)
      const baseLightBoxes = (cyberdeck.system.cyberdeckBonusLightDamage === true) ? 3 : 2;

      // Ensure cyberdeckDamage exists
      if (!cyberdeck.system.cyberdeckDamage) {
        cyberdeck.system.cyberdeckDamage = {
          light: Array(baseLightBoxes).fill(false),
          severe: [false],
          incapacitating: false
        };
      } else {
        // Ensure arrays exist and have correct length
        if (!Array.isArray(cyberdeck.system.cyberdeckDamage.light)) {
          cyberdeck.system.cyberdeckDamage.light = Array(baseLightBoxes).fill(false);
        } else {
          // Adjust array size based on bonus
          const currentLength = cyberdeck.system.cyberdeckDamage.light.length;
          if (currentLength < baseLightBoxes) {
            // Add missing boxes (preserve existing values)
            while (cyberdeck.system.cyberdeckDamage.light.length < baseLightBoxes) {
              cyberdeck.system.cyberdeckDamage.light.push(false);
            }
          } else if (currentLength > baseLightBoxes) {
            // Remove excess boxes (from the end, preserve existing values)
            while (cyberdeck.system.cyberdeckDamage.light.length > baseLightBoxes) {
              cyberdeck.system.cyberdeckDamage.light.pop();
            }
          }
        }
        if (!Array.isArray(cyberdeck.system.cyberdeckDamage.severe)) {
          cyberdeck.system.cyberdeckDamage.severe = [false];
        }
        if (typeof cyberdeck.system.cyberdeckDamage.incapacitating !== 'boolean') {
          cyberdeck.system.cyberdeckDamage.incapacitating = false;
        }
      }
    });

    context.featsByType = {
      trait: allFeats.filter((feat: any) => feat.system.featType === 'trait'),
      contact: allFeats.filter((feat: any) => feat.system.featType === 'contact'),
      awakened: allFeats.filter((feat: any) => feat.system.featType === 'awakened'),
      adeptPower: allFeats.filter((feat: any) =>
        feat.system.featType === 'adept-power' ||
        (feat.system.featType === 'weapon' && feat.system.isAdeptPowerWeapon === true)
      ),
      equipment: allFeats.filter((feat: any) => feat.system.featType === 'equipment'),
      armor: allFeats.filter((feat: any) => feat.system.featType === 'armor'),
      cyberware: allFeats.filter((feat: any) => feat.system.featType === 'cyberware'),
      cyberdeck: cyberdeckFeats,
      vehicle: [...linkedVehicles], // Only linked vehicle actors (vehicle feat type retired)
      weapon: allFeats.filter((feat: any) => feat.system.featType === 'weapon' && !feat.system.isSpell),
      spell: allFeats.filter((feat: any) =>
        feat.system.featType === 'spell' || feat.system.isSpell === true
      ),
      connaissance: allFeats.filter((feat: any) => feat.system.featType === 'connaissance'),
      power: allFeats.filter((feat: any) => feat.system.featType === 'power'),
      emerged: allFeats.filter((feat: any) => feat.system.featType === 'emerged'),
      complexForm: allFeats.filter((feat: any) => feat.system.featType === 'complex-form'),
    };

    // Sort all feat categories alphabetically by name
    for (const key of Object.keys(context.featsByType)) {
      context.featsByType[key].sort((a: any, b: any) => (a.name || '').localeCompare(b.name || ''));
    }

    // Enrich cyberdecks with cyber attack dice pool (Piratage/Cybercombat + Volonté)
    context.featsByType.cyberdeck = context.featsByType.cyberdeck.map((cyberdeck: any) => {
      const cyberdeckSystem = cyberdeck.system as any;

      // Find Cracking skill with Cybercombat specialization
      const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        'spec_cybercombat',
        SKILL_SLUGS.CRACKING,
        { defaultAttribute: 'willpower', lookupBySlug: true }
      );

      // Get cyberdeck's own RR list
      const itemRRList = (cyberdeckSystem.rrList || []).map((rrEntry: any) => ({
        ...rrEntry,
        featName: cyberdeck.name
      }));

      // Calculate dice pool and RR
      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        skillSpecResult,
        itemRRList,
        cyberdeck.name
      );

      cyberdeck.cyberAttackDicePool = poolResult.totalDicePool;
      cyberdeck.cyberAttackRR = poolResult.totalRR;

      return cyberdeck;
    });

    // Enrich weapons with dice pool and RR calculations (for V2 template)
    context.featsByType.weapon = context.featsByType.weapon.map((weapon: any) => {
      const weaponSystem = weapon.system as any;
      const weaponType = weaponSystem.weaponType;

      // Get weapon type and linked skills
      let weaponLinkedSkill = '';
      let weaponLinkedSpecialization = '';

      if (weaponType && weaponType !== 'custom-weapon') {
        const weaponStats = WEAPON_TYPES[weaponType as keyof typeof WEAPON_TYPES];
        if (weaponStats) {
          weaponLinkedSkill = weaponStats.linkedSkill || '';
          weaponLinkedSpecialization = weaponStats.linkedSpecialization || '';
        }
      }

      // Get final linked skills (from weapon type or custom)
      const finalAttackSkill = weaponLinkedSkill || weaponSystem.linkedAttackSkill || '';
      const finalAttackSpec = weaponLinkedSpecialization || weaponSystem.linkedAttackSpecialization || '';

      // Determine default attribute: finalAttackSkill is now a slug from WEAPON_TYPES
      let defaultAttribute: string;
      const skillExists = this.actor.items.some((i: any) =>
        i.type === 'skill' && (i.system.slug === finalAttackSkill || i.name === finalAttackSkill)
      );

      if (!skillExists && finalAttackSkill) {
        defaultAttribute = finalAttackSkill === SKILL_SLUGS.CLOSE_COMBAT ? 'strength' : 'agility';
      } else {
        defaultAttribute = 'strength';
      }

      // Find skill/spec using unified helper (finalAttackSkill is a slug)
      const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        finalAttackSpec,
        finalAttackSkill,
        { defaultAttribute, lookupBySlug: true }
      );

      // Calculate dice pool and RR using unified helper
      // Pass item's own RR list - all RR in weaponSystem.rrList come directly from the weapon itself
      // (enrichFeats doesn't modify weaponSystem.rrList, it only creates feat.rrEntries)
      // So we keep ALL RR entries, including those that target skills/specs/attributes
      const itemRRList = (weaponSystem.rrList || []);

      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        skillSpecResult,
        itemRRList,
        weapon.name
      );

      // Add dice pool and RR to weapon
      weapon.totalDicePool = poolResult.totalDicePool;
      weapon.rr = poolResult.totalRR;

      // Also store spec info for potential specialization display later
      if (skillSpecResult.specName) {
        weapon.attackSpecName = skillSpecResult.specName;
        weapon.attackSpecLevel = skillSpecResult.specLevel;
      }

      return weapon;
    });

    // Enrich vehicle weapons with dice pool and RR calculations (for V2 template)
    for (const vehicle of context.featsByType.vehicle) {
      if (vehicle.type === 'vehicle-actor' && vehicle.weapons) {
        vehicle.weapons = vehicle.weapons.map((weapon: any) => {
          const weaponSystem = weapon.system as any;

          // For vehicle/drone weapons controlled by owner, use engineering (Spé : Armes contrôlées à distance)
          const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
            this.actor,
            'spec_remote-controlled-weapons',
            SKILL_SLUGS.ENGINEERING,
            { defaultAttribute: 'logic', lookupBySlug: true }
          );

          // Calculate dice pool and RR using unified helper
          const poolResult = SheetHelpers.calculateAttackPool(
            this.actor,
            skillSpecResult,
            weaponSystem.rrList || [],
            weapon.name
          );

          // Add dice pool and RR to weapon
          weapon.totalDicePool = poolResult.totalDicePool;
          weapon.rr = poolResult.totalRR;

          // Store skill/spec info for roll dialog preselect
          weapon.linkedAttackSkill = SKILL_SLUGS.ENGINEERING;
          weapon.linkedAttackSpecialization = 'spec_remote-controlled-weapons';
          weapon.linkedDefenseSkill = SKILL_SLUGS.ATHLETICS;
          weapon.linkedDefenseSpecialization = 'spec_ranged-defense';

          return weapon;
        });
      }
    }

    // Enrich spells with dice pool and RR calculations (for V2 template)
    context.featsByType.spell = context.featsByType.spell.map((spell: any) => {
      const spellSystem = spell.system as any;

      // Get spell specialization type and map it to the specialization name
      // If isSpell is true but spellSpecializationType is not set, default to 'combat'
      const spellSpecType = spellSystem.spellSpecializationType || 'combat';
      const spellSpecMap: Record<string, string> = {
        'combat': 'Spé: Sorts de combat',
        'detection': 'Spé: Sorts de détection',
        'health': 'Spé: Sorts de santé',
        'illusion': "Spé: Sorts d'illusion",
        'manipulation': 'Spé: Sorts de manipulation',
        'counterspell': 'Spé: Contresort'
      };
      const finalAttackSpec = spellSpecMap[spellSpecType] || 'Spé: Sorts de combat';

      // Find skill/spec using unified helper
      const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        finalAttackSpec,
        SKILL_SLUGS.SORCERY,
        { isSpell: true, spellSpecType, defaultAttribute: 'willpower', lookupBySlug: true }
      );

      // Calculate dice pool and RR using unified helper
      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        skillSpecResult,
        spellSystem.rrList || [],
        spell.name
      );

      // Add dice pool and RR to spell
      spell.totalDicePool = poolResult.totalDicePool;
      spell.rr = poolResult.totalRR;

      // Calculate VD for display under spell name
      const spellType = spellSystem.spellType || 'indirect';
      if (spellType !== 'direct') {
        const willpower = (this.actor.system as any)?.attributes?.willpower || 0;
        const damageBonus = spellSystem.damageValueBonus || 0;
        const bonusStr = damageBonus >= 0 ? `+${damageBonus}` : `${damageBonus}`;
        spell.displayVD = `VD: ${willpower + damageBonus} (${game.i18n!.localize('SRA2.ATTRIBUTES.WILLPOWER_SHORT')}${bonusStr})`;
      }

      // Also store spec info for potential specialization display later
      if (skillSpecResult.specName) {
        spell.attackSpecName = skillSpecResult.specName;
        spell.attackSpecLevel = skillSpecResult.specLevel;
      }

      return spell;
    });

    // Enrich complex forms with dice pool and RR calculations (for V2 template)
    context.featsByType.complexForm = context.featsByType.complexForm.map((cf: any) => {
      const cfSystem = cf.system as any;

      const cfSpecType = cfSystem.complexFormSpecializationType || 'formes-complexes';
      const cfSpecMap: Record<string, string> = {
        'formes-complexes': 'Spé: Formes complexes',
        'compilation': 'Spé: Compilation',
        'decompilation': 'Spé: Décompilation'
      };
      const finalAttackSpec = cfSpecMap[cfSpecType] || 'Spé: Formes complexes';

      const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        finalAttackSpec,
        SKILL_SLUGS.TECHNOMANCER,
        { isSpell: true, spellSpecType: cfSpecType, defaultAttribute: 'logic', lookupBySlug: true }
      );

      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        skillSpecResult,
        cfSystem.rrList || [],
        cf.name
      );

      cf.totalDicePool = poolResult.totalDicePool;
      cf.rr = poolResult.totalRR;

      if (skillSpecResult.specName) {
        cf.attackSpecName = skillSpecResult.specName;
        cf.attackSpecLevel = skillSpecResult.specLevel;
      }

      return cf;
    });

    // Enrich powers with dice pool and RR calculations (for V2 template)
    context.featsByType.power = context.featsByType.power.map((power: any) => {
      const powerSystem = power.system as any;

      // Get linked attack skill and specialization (used for the dice roll)
      const linkedAttackSkill = powerSystem.linkedAttackSkill || '';
      const linkedAttackSpec = powerSystem.linkedAttackSpecialization || '';

      // Determine default attribute: use strength as default
      const defaultAttribute = 'strength';

      // Find skill/spec using unified helper
      const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        linkedAttackSpec,
        linkedAttackSkill,
        { defaultAttribute }
      );

      // Get all RR sources for the power
      const rawPowerRRList = powerSystem.rrList || [];
      const powerRRList = rawPowerRRList.map((rrEntry: any) => ({
        ...rrEntry,
        featName: power.name
      }));

      // Calculate dice pool with all RR sources using unified helper
      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        skillSpecResult,
        powerRRList,
        power.name
      );

      power.totalDicePool = poolResult.totalDicePool;
      power.rr = poolResult.totalRR;
      power.skillName = skillSpecResult.skillName;
      power.specName = skillSpecResult.specName;

      return power;
    });

    // Keep the feats array for backwards compatibility
    context.feats = allFeats;

    // Flag for template: has matrix access (active cyberdeck or emerged/technomancer)
    const hasActiveCyberdeck = context.featsByType.cyberdeck.some((cd: any) => cd.system.active === true);
    const hasActiveEmerged = allFeats.some((f: any) => f.system.featType === 'emerged' && f.system.active === true);
    context.hasActiveCyberdeck = hasActiveCyberdeck;
    context.hasMatrixAccess = hasActiveCyberdeck || hasActiveEmerged;

    this._prepareAstralStateContext(context);

    // Get bookmarked items (skills, specializations, weapons, spells)
    const bookmarkedItems = this.actor.items.filter((item: any) =>
      (item.type === 'skill' || item.type === 'specialization' || item.type === 'feat') &&
      item.system.bookmarked === true
    );
    context.bookmarkedItems = bookmarkedItems;
  }

  private _loadSkillsAndSpecializations(context: any): void {
    // Get skills (sorted alphabetically)
    const skills = this.actor.items
      .filter((item: any) => item.type === 'skill')
      .sort((a: any, b: any) => a.name.localeCompare(b.name));

    // Get all specializations (sorted alphabetically)
    const allSpecializations = this.actor.items
      .filter((item: any) => item.type === 'specialization')
      .sort((a: any, b: any) => a.name.localeCompare(b.name));

    // Organize specializations by linked skill using helper
    const { bySkill: specializationsBySkill, unlinked: unlinkedSpecializations, orphan: orphanSpecializations } =
      SheetHelpers.organizeSpecializationsBySkill(allSpecializations, this.actor.items.contents);

    // Calculate RR for attributes first (needed for skills and specializations)
    const attributesRR = {
      strength: Math.min(RR_MAX, this.calculateRR('attribute', 'strength')),
      agility: Math.min(RR_MAX, this.calculateRR('attribute', 'agility')),
      willpower: Math.min(RR_MAX, this.calculateRR('attribute', 'willpower')),
      logic: Math.min(RR_MAX, this.calculateRR('attribute', 'logic')),
      charisma: Math.min(RR_MAX, this.calculateRR('attribute', 'charisma'))
    };

    // Add specializations to each skill and calculate RR
    context.skills = skills.map((skill: any) => {
      // Get linked attribute label for the skill
      const linkedAttribute = skill.system?.linkedAttribute || 'strength';
      skill.linkedAttributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${linkedAttribute.toUpperCase()}`);

      // Calculate RR for this skill (skill RR + attribute RR, max 3)
      const skillRR = this.calculateRR('skill', skill.name);
      const attributeRR = (attributesRR as any)[linkedAttribute] || 0;
      skill.rr = Math.min(3, skillRR + attributeRR);

      // Calculate total dice pool (attribute + skill rating)
      const attributeValue = (this.actor.system as any).attributes[linkedAttribute] || 0;
      const skillRating = skill.system?.rating || 0;
      skill.totalDicePool = attributeValue + skillRating;

      // Get specializations for this skill and add calculated ratings (sorted alphabetically)
      const specs = (specializationsBySkill.get(skill.id) || []).sort((a: any, b: any) => a.name.localeCompare(b.name));
      skill.specializations = specs.map((spec: any) => {
        const parentRating = skill.system?.rating || 0;
        // Add properties directly to the spec object instead of creating a new one
        spec.parentRating = parentRating;
        spec.effectiveRating = parentRating + 2;  // Specialization adds +2 to skill rating
        spec.parentSkillName = skill.name;

        // Get linked attribute label for the specialization
        const specLinkedAttribute = spec.system?.linkedAttribute || 'strength';
        spec.linkedAttributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${specLinkedAttribute.toUpperCase()}`);

        // Calculate RR for this specialization (attribute RR + skill RR + spec RR, max 3)
        const specRR = this.calculateRR('specialization', spec.name);
        const specAttributeRR = (attributesRR as any)[specLinkedAttribute] || 0;
        const parentSkillRR = skillRR; // RR of the parent skill
        spec.rr = Math.min(3, specAttributeRR + parentSkillRR + specRR);

        // Calculate total dice pool (attribute + effective rating)
        const specAttributeValue = (this.actor.system as any).attributes[specLinkedAttribute] || 0;
        spec.totalDicePool = specAttributeValue + spec.effectiveRating;

        return spec;
      });
      return skill;
    });

    // Add unlinked specializations with attribute labels and RR (sorted alphabetically)
    context.unlinkedSpecializations = unlinkedSpecializations
      .sort((a: any, b: any) => a.name.localeCompare(b.name))
      .map((spec: any) => {
        const linkedAttribute = spec.system?.linkedAttribute || 'strength';
        spec.linkedAttributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${linkedAttribute.toUpperCase()}`);

        // Calculate RR for this specialization (spec RR + attribute RR, max 3)
        // Note: unlinked specializations don't have a parent skill, so only attribute + spec RR
        const specRR = this.calculateRR('specialization', spec.name);
        const attributeRR = (attributesRR as any)[linkedAttribute] || 0;
        spec.rr = Math.min(3, specRR + attributeRR);

        // Calculate total dice pool (attribute only, since no skill linked)
        const attributeValue = (this.actor.system as any).attributes[linkedAttribute] || 0;
        spec.totalDicePool = attributeValue;

        return spec;
      });

    // Add orphan specializations (skill specified but not on actor) - sorted alphabetically
    // These are displayed in red/strikethrough to indicate they're unusable
    context.orphanSpecializations = orphanSpecializations
      .sort((a: any, b: any) => a.name.localeCompare(b.name))
      .map((spec: any) => {
        const linkedAttribute = spec.system?.linkedAttribute || 'strength';
        spec.linkedAttributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${linkedAttribute.toUpperCase()}`);

        // Orphan specs are unusable, but we still show their theoretical values
        const specRR = this.calculateRR('specialization', spec.name);
        const attributeRR = (attributesRR as any)[linkedAttribute] || 0;
        spec.rr = Math.min(3, specRR + attributeRR);

        // Calculate total dice pool (attribute only, since skill is missing)
        const attributeValue = (this.actor.system as any).attributes[linkedAttribute] || 0;
        spec.totalDicePool = attributeValue;

        return spec;
      });

    // Store attributesRR in context
    context.attributesRR = attributesRR;

    // Get phantom RRs (RR on skills/specs not owned by the actor)
    const allPhantomRRs = SheetHelpers.getPhantomRRs(this.actor);

    // Separate phantom specs that have their linked skill on the actor
    // These will be displayed under their related skill
    const phantomSpecsWithSkill: any[] = [];
    const phantomRRsWithoutSkill: any[] = [];

    for (const phantom of allPhantomRRs) {
      if (phantom.type === 'specialization' && phantom.linkedSkillOnActor && phantom.linkedSkillName) {
        phantomSpecsWithSkill.push(phantom);
      } else {
        phantomRRsWithoutSkill.push(phantom);
      }
    }

    // Attach phantom specs to their linked skills
    for (const skill of context.skills) {
      const linkedPhantomSpecs = phantomSpecsWithSkill.filter((phantom: any) => {
        const phantomLinkedSkill = (phantom.linkedSkillName || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const actorSkillSlug = (skill.system?.slug || '').toLowerCase();
        const actorSkillName = skill.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        // Match by slug (canonical) or by normalized name (backward compat)
        return phantomLinkedSkill === actorSkillSlug || phantomLinkedSkill === actorSkillName;
      });
      skill.phantomSpecializations = linkedPhantomSpecs;
    }

    // Store remaining phantom RRs (skills and specs without linked skill on actor)
    context.phantomRRs = phantomRRsWithoutSkill;
  }

  override async close(options?: Application.CloseOptions): Promise<void> {
    // Clean up document-level event listeners
    this._sheetAbortController?.abort();
    this._sheetAbortController = null;
    return super.close(options);
  }

  override activateListeners(html: JQuery): void {
    super.activateListeners(html);

    const el = html[0] as HTMLElement;

    // Set up AbortController for document-level listeners
    this._sheetAbortController?.abort();
    this._sheetAbortController = new AbortController();
    const signal = this._sheetAbortController.signal;

    // Helper to bind click handlers to elements matching a selector
    const bindClick = (selector: string, handler: (event: Event) => void) => {
      el.querySelectorAll<HTMLElement>(selector).forEach(elem => {
        elem.addEventListener('click', handler);
      });
    };

    // Helper to bind change handlers to elements matching a selector
    const bindChange = (selector: string, handler: (event: Event) => void) => {
      el.querySelectorAll<HTMLElement>(selector).forEach(elem => {
        elem.addEventListener('change', handler);
      });
    };

    // Switch sheet button
    bindClick('[data-action="switch-sheet"]', this._onSwitchSheet.bind(this));

    // Section navigation
    bindClick('.section-nav .nav-item', this._onSectionNavigation.bind(this));

    // Edit metatype
    bindClick('[data-action="edit-metatype"]', this._onEditMetatype.bind(this));

    // Delete metatype
    bindClick('[data-action="delete-metatype"]', this._onDeleteMetatype.bind(this));

    // Edit feat
    bindClick('[data-action="edit-feat"]', this._onEditFeat.bind(this));

    // Delete feat
    bindClick('[data-action="delete-feat"]', this._onDeleteFeat.bind(this));

    // Open vehicle sheet
    bindClick('[data-action="open-vehicle"]', this._onOpenVehicle.bind(this));

    // Unlink vehicle
    bindClick('[data-action="unlink-vehicle"]', this._onUnlinkVehicle.bind(this));

    // Set vehicle control mode
    bindClick('[data-action="set-vehicle-control-mode"]', this._onSetVehicleControlMode.bind(this));

    // Linked creatures (spirits, sprites, companions…): open sheet, unlink
    bindClick('[data-action="open-creature"]', this._onOpenCreature.bind(this));
    bindClick('[data-action="unlink-creature"]', this._onUnlinkCreature.bind(this));

    // Set cyberdeck connection mode
    bindClick('[data-action="set-character-connection-mode"]', this._onSetConnectionMode.bind(this));
    el.querySelectorAll<HTMLElement>('[data-action="show-connection-mode-menu"], [data-action="show-connection-mode-menu-header"]').forEach(elem => {
      elem.addEventListener('click', (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const target = event.currentTarget as HTMLElement;
        const menu = target.closest('.connection-mode-selector')?.querySelector('.connection-mode-menu') as HTMLElement
          || target.closest('.connection-mode-badge')?.querySelector('.connection-mode-menu') as HTMLElement;
        if (menu) menu.classList.toggle('visible');
      });
    });

    // Set character astral state (the states offered depend on the actor's feats)
    bindClick('[data-action="set-character-astral-state"]', this._onSetAstralState.bind(this));
    el.querySelectorAll<HTMLElement>('[data-action="show-astral-state-menu"], [data-action="show-astral-state-menu-header"]').forEach(elem => {
      elem.addEventListener('click', (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const target = event.currentTarget as HTMLElement;
        const menu = target.closest('.astral-state-selector')?.querySelector('.astral-state-menu') as HTMLElement
          || target.closest('.astral-state-badge')?.querySelector('.astral-state-menu') as HTMLElement;
        if (menu) menu.classList.toggle('visible');
      });
    });

    // Edit skill
    bindClick('[data-action="edit-skill"]', this._onEditSkill.bind(this));

    // Delete skill
    bindClick('[data-action="delete-skill"]', this._onDeleteSkill.bind(this));

    // Edit specialization
    bindClick('[data-action="edit-specialization"]', this._onEditSpecialization.bind(this));

    // Delete specialization
    bindClick('[data-action="delete-specialization"]', this._onDeleteSpecialization.bind(this));

    // Roll attribute
    bindClick('[data-action="roll-attribute"]', this._onRollAttribute.bind(this));

    // Roll skill
    bindClick('[data-action="roll-skill"]', this._onRollSkill.bind(this));

    // Quick roll skill (from dice badge)
    bindClick('[data-action="quick-roll-skill"]', this._onQuickRollSkill.bind(this));

    // Roll specialization
    bindClick('[data-action="roll-specialization"]', this._onRollSpecialization.bind(this));

    // Quick roll specialization (from dice badge)
    bindClick('[data-action="quick-roll-specialization"]', this._onQuickRollSpecialization.bind(this));

    // Roll phantom RR (RR on skill/spec not owned)
    bindClick('[data-action="roll-phantom-rr"]', this._onRollPhantomRR.bind(this));

    // Roll orphan specialization (spec exists but linked skill doesn't)
    bindClick('[data-action="roll-orphan-spec"]', this._onRollOrphanSpec.bind(this));

    // Send catchphrase to chat
    bindClick('[data-action="send-catchphrase"]', this._onSendCatchphrase.bind(this));

    // Toggle bookmark - use event delegation to work with dynamically rendered items
    el.addEventListener('click', (event: MouseEvent) => {
      const target = (event.target as HTMLElement).closest('[data-action="toggle-bookmark"]');
      if (target) this._onToggleBookmark.call(this, event);
    });

    // Click on bookmarked item in header
    bindClick('.bookmark-item', this._onBookmarkItemClick.bind(this));

    // Handle damage tracker checkboxes - explicit handler to ensure data is saved
    bindChange('input[name^="system.damage"]', this._onDamageChange.bind(this));
    bindChange('input[name^="system.anarchySpent"]', this._onAnarchyChange.bind(this));
    bindChange('input[name^="system.tempAnarchySpent"]', this._onTempAnarchyChange.bind(this));
    bindClick('[data-action="add-temp-anarchy"]', this._onAddTempAnarchy.bind(this));

    // Ignore the severe wound penalty (Stim patch…)
    bindClick('[data-action="toggle-ignore-severe-wound"]', this._onToggleIgnoreSevereWound.bind(this));

    // Handle cyberdeck firewall malus buttons
    bindClick('[data-action="increase-fw-malus"]', this._onChangeFwMalus.bind(this, 1));
    bindClick('[data-action="decrease-fw-malus"]', this._onChangeFwMalus.bind(this, -1));

    // Handle cyberdeck attack malus buttons
    bindClick('[data-action="increase-att-malus"]', this._onChangeAttMalus.bind(this, 1));
    bindClick('[data-action="decrease-att-malus"]', this._onChangeAttMalus.bind(this, -1));

    // Handle cyberdeck connection lock toggle
    bindClick('[data-action="toggle-connection-lock"]', this._onToggleConnectionLock.bind(this));

    // Handle cyberdeck damage tracker checkboxes
    bindChange('input[name*=".cyberdeckDamage."]', this._onCyberdeckDamageChange.bind(this));

    // Handle vehicle damage tracker checkboxes
    bindChange('input[name^="vehicle-damage."]', this._onVehicleDamageChange.bind(this));

    // Roll cyberdeck attack
    bindClick('[data-action="roll-cyberdeck-attack"]', this._onRollCyberdeckAttack.bind(this));

    // Roll weapon
    bindClick('[data-action="roll-weapon"]', this._onRollWeapon.bind(this));

    // Roll spell
    bindClick('[data-action="roll-spell"]', this._onRollSpell.bind(this));

    // Roll power
    bindClick('[data-action="roll-power"]', this._onRollPower.bind(this));

    // Roll complex form
    bindClick('[data-action="roll-complex-form"]', this._onRollComplexForm.bind(this));

    // Roll vehicle weapon (mounted weapon using character skills)
    bindClick('[data-action="roll-vehicle-weapon"]', this._onRollVehicleWeaponFromSheet.bind(this));

    // Roll vehicle weapon with autopilot
    bindClick('[data-action="roll-vehicle-weapon-autopilot"]', this._onRollVehicleWeaponAutopilot.bind(this));

    // Roll vehicle autopilot
    bindClick('[data-action="roll-vehicle-autopilot"]', this._onRollVehicleAutopilot.bind(this));

    // Handle rating changes
    el.querySelectorAll<HTMLElement>('.rating-input').forEach(elem => {
      elem.addEventListener('change', this._onRatingChange.bind(this));
    });

    // Skill search
    el.querySelectorAll<HTMLElement>('.skill-search-input').forEach(elem => {
      elem.addEventListener('input', this._onSkillSearch.bind(this));
      elem.addEventListener('focus', this._onSkillSearchFocus.bind(this));
      elem.addEventListener('blur', this._onSkillSearchBlur.bind(this));
    });

    // Close skill search results when clicking outside
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const skillSearchContainer = el.querySelector('.skill-search-container');
      if (skillSearchContainer && !skillSearchContainer.contains(target)) {
        const results = el.querySelector('.skill-search-results') as HTMLElement;
        if (results) results.style.display = 'none';
      }
    }, { signal });

    // Feat search
    el.querySelectorAll<HTMLElement>('.feat-search-input').forEach(elem => {
      elem.addEventListener('input', this._onFeatSearch.bind(this));
      elem.addEventListener('focus', this._onFeatSearchFocus.bind(this));
      elem.addEventListener('blur', this._onFeatSearchBlur.bind(this));
    });

    // Close feat search results when clicking outside
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const featSearchContainer = el.querySelector('.feat-search-container');
      if (featSearchContainer && !featSearchContainer.contains(target)) {
        const results = el.querySelector('.feat-search-results') as HTMLElement;
        if (results) results.style.display = 'none';
      }
    }, { signal });

    // Make feat items draggable
    el.querySelectorAll<HTMLElement>('.feat-item').forEach(item => {
      item.setAttribute('draggable', 'true');
      item.addEventListener('dragstart', this._onDragStart.bind(this));
    });

    // Make skill items draggable
    el.querySelectorAll<HTMLElement>('.skill-item').forEach(item => {
      item.setAttribute('draggable', 'true');
      item.addEventListener('dragstart', this._onDragStart.bind(this));
    });

    // Make specialization items draggable
    el.querySelectorAll<HTMLElement>('.specialization-item').forEach(item => {
      item.setAttribute('draggable', 'true');
      item.addEventListener('dragstart', this._onDragStart.bind(this));
    });

    // Make vehicle actor items draggable
    el.querySelectorAll<HTMLElement>('.vehicle-actor-item').forEach(item => {
      item.setAttribute('draggable', 'true');
      item.addEventListener('dragstart', this._onDragStart.bind(this));
    });
  }

  /**
   * Handle form submission to update actor data
   */
  protected override async _updateObject(_event: Event, formData: any): Promise<any> {
    // Parse formatted number fields (e.g. "12 500" → 12500)
    if (typeof formData['system.resources.yens'] === 'string') {
      formData['system.resources.yens'] = parseInt(formData['system.resources.yens'].replace(/\s/g, '').replace(/,/g, '')) || 0;
    }
    // Expand form data (handles nested properties like "system.attribute.strength")
    const expandedData = foundry.utils.expandObject(formData) as any;
    // Don't process damage here - _onDamageChange handles it directly
    // Remove damage from expandedData if present to avoid conflicts
    if (expandedData.system?.damage !== undefined) {
      delete expandedData.system.damage;
    }
    return this.actor.update(expandedData);
  }

  /**
   * Handle section navigation
   */
  private _onSectionNavigation(event: Event): void {
    const section = SheetHelpers.handleSectionNavigation(event, this.form as HTMLElement);
    if (section) {
      this._activeSection = section;
    }
  }

  // Generic item handlers using SheetHelpers
  private async _onEditMetatype(event: Event): Promise<void> { return SheetHelpers.handleEditItem(event, this.actor); }
  private async _onDeleteMetatype(event: Event): Promise<void> { return SheetHelpers.handleDeleteItem(event, this.actor, this.render.bind(this)); }
  private async _onEditFeat(event: Event): Promise<void> { return SheetHelpers.handleEditItem(event, this.actor); }
  private async _onDeleteFeat(event: Event): Promise<void> { return SheetHelpers.handleDeleteItem(event, this.actor); }
  private async _onEditSkill(event: Event): Promise<void> { return SheetHelpers.handleEditItem(event, this.actor); }
  private async _onDeleteSkill(event: Event): Promise<void> { return SheetHelpers.handleDeleteItem(event, this.actor); }
  private async _onEditSpecialization(event: Event): Promise<void> { return SheetHelpers.handleEditItem(event, this.actor); }
  private async _onDeleteSpecialization(event: Event): Promise<void> { return SheetHelpers.handleDeleteItem(event, this.actor); }

  /**
   * Handle opening a linked vehicle actor sheet
   */
  private async _onOpenVehicle(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;

    if (!vehicleUuid) return;

    try {
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (vehicleActor && vehicleActor.sheet) {
        vehicleActor.sheet.render(true);
      }
    } catch (error) {
      console.error('Error opening vehicle sheet:', error);
      ui.notifications?.error(game.i18n!.localize('SRA2.FEATS.VEHICLE.OPEN_SHEET_ERROR'));
    }
  }

  /**
   * Handle unlinking a vehicle actor from the character
   */
  private async _onUnlinkVehicle(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;

    if (!vehicleUuid) return;

    const linkedVehicles = (this.actor.system as any).linkedVehicles || [];
    const updatedLinkedVehicles = linkedVehicles.filter((uuid: string) => uuid !== vehicleUuid);

    await (this.actor as any).update({ 'system.linkedVehicles': updatedLinkedVehicles });

    // Optionally unlink the vehicle's token prototype (set actorLink to false)
    try {
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (vehicleActor) {
        await vehicleActor.update({ 'prototypeToken.actorLink': false });
      }
    } catch (error) {
      console.warn('Could not update vehicle token prototype:', error);
      // Continue anyway - unlinking from character is more important
    }

    ui.notifications?.info(game.i18n!.localize('SRA2.FEATS.VEHICLE_UNLINKED'));
  }

  /**
   * Open the sheet of a linked creature
   */
  private async _onOpenCreature(event: Event): Promise<void> {
    event.preventDefault();
    const creatureUuid = (event.currentTarget as HTMLElement).dataset.creatureUuid;
    if (!creatureUuid) return;

    try {
      const creature = await fromUuid(creatureUuid as any) as any;
      creature?.sheet?.render(true);
    } catch (error) {
      console.error('Error opening creature sheet:', error);
      ui.notifications?.error(game.i18n!.localize('SRA2.CREATURE.OPEN_SHEET_ERROR'));
    }
  }

  /**
   * Unlink a creature from the character. Its actor is left alone.
   */
  private async _onUnlinkCreature(event: Event): Promise<void> {
    event.preventDefault();
    const creatureUuid = (event.currentTarget as HTMLElement).dataset.creatureUuid;
    if (!creatureUuid) return;

    const linkedCreatures = (this.actor.system as any).linkedCreatures || [];
    await (this.actor as any).update({
      'system.linkedCreatures': linkedCreatures.filter((uuid: string) => uuid !== creatureUuid)
    });

    ui.notifications?.info(game.i18n!.localize('SRA2.CREATURE.UNLINKED'));
  }

  private async _onSetConnectionMode(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const connectionMode = element.dataset.connectionMode;
    if (!connectionMode) return;

    await this.actor.update({ 'system.connectionMode': connectionMode } as any);
  }

  /**
   * Astral state badge: the current state and the states the actor's feats
   * allow. "physical" reads as "dual nature" or "materialised" for beings that
   * are dual-natured in the flesh. The badge is hidden for mundane characters,
   * but stays while a state is active so they can always return to physical.
   */
  private _prepareAstralStateContext(context: any): void {
    const abilities = getAstralAbilities(this.actor);
    const current: string = (this.actor.system as any).astralState ?? 'physical';
    const physical = abilities.astralBeing ? { label: 'MATERIALIZED', icon: 'fa-person', css: 'dual' }
      : abilities.dual ? { label: 'DUAL', icon: 'fa-yin-yang', css: 'dual' }
      : { label: 'PHYSICAL', icon: 'fa-person', css: 'physical' };
    const displays: Record<string, { label: string; icon: string; css: string }> = {
      physical,
      perception: { label: 'PERCEPTION', icon: 'fa-eye', css: 'perception' },
      projection: { label: 'PROJECTION', icon: 'fa-ghost', css: 'projection' },
      astral: { label: 'ASTRAL', icon: 'fa-ghost', css: 'astral' },
    };
    const toOption = (state: string) => {
      const display = displays[state] ?? physical;
      return { state, icon: display.icon, css: display.css, label: `SRA2.CHARACTER.ASTRAL_STATE.${display.label}`, active: state === current };
    };
    const options = getAstralStates(this.actor).map(toOption);
    context.astralState = { current: toOption(current), options, hasMenu: options.some(option => !option.active) };
    context.showAstralState = options.length > 1 || abilities.dual || current !== 'physical';
  }

  private async _onSetAstralState(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const astralState = element.dataset.astralState;
    if (!astralState || !canEnterAstralState(this.actor, astralState)) return;

    await this.actor.update({ 'system.astralState': astralState } as any);
  }

  private async _onSetVehicleControlMode(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;
    const controlMode = element.dataset.controlMode;
    if (!vehicleUuid || !controlMode) return;

    try {
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (vehicleActor) {
        await vehicleActor.update({ 'system.controlMode': controlMode });
      }
    } catch (error) {
      console.warn('Could not update vehicle control mode:', error);
    }
  }

  /**
   * Get detailed RR sources for a given skill, specialization, or attribute
   */
  private getRRSources(itemType: 'skill' | 'specialization' | 'attribute', itemName: string): Array<{ featName: string, rrValue: number }> {
    return SheetHelpers.getRRSources(this.actor, itemType, itemName);
  }

  /**
   * Calculate Risk Reduction (RR) from active feats for a given skill, specialization, or attribute
   */
  private calculateRR(itemType: 'skill' | 'specialization' | 'attribute', itemName: string): number {
    return SheetHelpers.calculateRR(this.actor, itemType, itemName);
  }

  /**
   * Handle rating changes for items
   */
  private async _onRatingChange(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLInputElement;
    const itemId = element.dataset.itemId;
    const newRating = parseInt(element.value);

    if (!itemId || isNaN(newRating)) return;

    const item = this.actor.items.get(itemId);
    if (item) {
      await item.update({ system: { rating: newRating } } as any);
    }
  }

  /**
   * Handle rolling a specialization
   */
  private async _onRollSpecialization(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;
    const effectiveRating = parseInt(element.dataset.effectiveRating || '0');

    if (!itemId) return;

    const specialization = this.actor.items.get(itemId);
    if (!specialization || specialization.type !== 'specialization') return;

    const specSystem = specialization.system as any;
    const linkedAttribute = specSystem.linkedAttribute || 'strength';
    const linkedSkillName = specSystem.linkedSkill;
    const attributeValue = (this.actor.system as any).attributes?.[linkedAttribute] || 0;

    // Get the linked skill to get its rating
    const linkedSkill = linkedSkillName ? this.actor.items.find((i: any) => i.type === 'skill' && (i.name === linkedSkillName || i.system?.slug === linkedSkillName)) : null;
    const skillRating = linkedSkill ? (linkedSkill.system as any).rating || 0 : 0;

    // Get RR sources
    const specRRSources = this.getRRSources('specialization', specialization.name);
    const attributeRRSources = this.getRRSources('attribute', linkedAttribute);
    const skillRRSources = linkedSkillName ? this.getRRSources('skill', linkedSkillName) : [];
    const allRRSources = [...specRRSources, ...skillRRSources, ...attributeRRSources];

    DiceRoller.handleRollRequest({
      itemType: 'specialization',
      itemName: specialization.name,
      itemId: specialization.id ?? undefined,
      specName: specialization.name,
      specLevel: attributeValue + effectiveRating,  // Total dice pool (attribute + effectiveRating)
      skillName: linkedSkillName,
      skillLevel: skillRating,  // Just the skill rating (without attribute)
      linkedAttribute: linkedAttribute,
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name,
      rrList: allRRSources
    });
  }

  /**
   * Handle quick rolling a skill (from dice badge click) - opens dialog
   */
  private async _onQuickRollSkill(event: Event): Promise<void> {
    // Simply call the regular roll skill function which opens the dialog
    return this._onRollSkill(event);
  }

  /**
   * Handle quick rolling a specialization (from dice badge click) - opens dialog
   */
  private async _onQuickRollSpecialization(event: Event): Promise<void> {
    // Simply call the regular roll specialization function which opens the dialog
    return this._onRollSpecialization(event);
  }


  /**
   * Handle rolling an attribute
   */
  private async _onRollAttribute(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const attributeName = element.dataset.attribute;

    if (!attributeName) return;

    const attributeValue = (this.actor.system as any).attributes?.[attributeName] || 0;
    const attributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${attributeName.toUpperCase()}`);

    // Get RR sources for this attribute
    const rrSources = this.getRRSources('attribute', attributeName);

    DiceRoller.handleRollRequest({
      itemType: 'attribute',
      itemName: attributeLabel,
      skillName: attributeLabel,
      skillLevel: attributeValue,
      linkedAttribute: attributeName,
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name,
      rrList: rrSources
    });
  }

  /**
   * Handle rolling a phantom RR (RR on a skill/spec not owned by the actor)
   * Pre-selects the associated skill if present, or the spec without +2 bonus
   */
  private async _onRollPhantomRR(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const phantomName = element.dataset.phantomName;
    const phantomSlug = element.dataset.phantomSlug;
    const phantomType = element.dataset.phantomType as 'skill' | 'specialization';

    if (!phantomName) return;

    // Use the pre-calculated phantom data (same source as the sheet display)
    const phantomRRs = SheetHelpers.getPhantomRRs(this.actor);
    const phantom = phantomRRs.find(p =>
      (phantomSlug && p.slug === phantomSlug) ||
      p.name === phantomName ||
      ItemSearch.normalizeSearchText(p.name) === ItemSearch.normalizeSearchText(phantomName)
    );

    if (!phantom) return;

    const linkedAttribute = phantom.linkedAttribute;

    // Collect RR: phantom sources + skill/attribute RR if actor has the linked skill
    let rrList = [...phantom.sources];
    let associatedSkill: any = null;

    if (phantom.linkedSkillOnActor && phantom.linkedSkillName) {
      associatedSkill = this.actor.items.find((i: any) =>
        i.type === 'skill' && (i.system?.slug === phantom.linkedSkillName || ItemSearch.normalizeSearchText(i.name) === ItemSearch.normalizeSearchText(phantom.linkedSkillName!))
      );
    }

    if (associatedSkill) {
      // Actor has the linked skill: combine skill RR + attribute RR + phantom RR
      const skillRRSources = this.getRRSources('skill', associatedSkill.name);
      const attributeRRSources = this.getRRSources('attribute', linkedAttribute);
      rrList = [...skillRRSources, ...attributeRRSources, ...rrList];

      DiceRoller.handleRollRequest({
        itemType: 'skill',
        itemName: associatedSkill.name,
        skillName: associatedSkill.name,
        skillLevel: phantom.totalDicePool,
        linkedAttribute: linkedAttribute,
        actorId: this.actor.id ?? undefined,
        actorUuid: this.actor.uuid,
        actorName: this.actor.name,
        rrList
      });
    } else {
      // No linked skill on actor: use phantom data directly
      const attributeRRSources = this.getRRSources('attribute', linkedAttribute);
      rrList = [...attributeRRSources, ...rrList];
      const attributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${linkedAttribute.toUpperCase()}`);

      DiceRoller.handleRollRequest({
        itemType: phantomType,
        itemName: `${phantom.name} (${attributeLabel})`,
        skillName: phantomType === 'skill' ? phantom.name : undefined,
        specName: phantomType === 'specialization' ? phantom.name : undefined,
        skillLevel: phantom.totalDicePool,
        linkedAttribute: linkedAttribute,
        actorId: this.actor.id ?? undefined,
        actorUuid: this.actor.uuid,
        actorName: this.actor.name,
        rrList
      });
    }
  }

  /**
   * Handle rolling an orphan specialization (spec exists but linked skill doesn't)
   * Rolls at attribute level with the spec's RR bonus
   */
  private async _onRollOrphanSpec(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const specName = element.dataset.specName;
    const linkedAttribute = element.dataset.attribute;

    if (!specName || !linkedAttribute) return;

    const attributeLabel = game.i18n!.localize(`SRA2.ATTRIBUTES.${linkedAttribute.toUpperCase()}`);

    // Get RR sources for this specialization
    const rrSources = this.getRRSources('specialization', specName);

    DiceRoller.handleRollRequest({
      itemType: 'specialization',
      itemName: `${specName} (${attributeLabel})`,
      skillName: specName,
      skillLevel: 0, // No skill level since the linked skill doesn't exist
      linkedAttribute: linkedAttribute,
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name,
      rrList: rrSources
    });
  }

  /**
   * Handle rolling a skill
   */
  private async _onRollSkill(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) return;

    const skill = this.actor.items.get(itemId);
    if (!skill || skill.type !== 'skill') return;

    const skillSystem = skill.system as any;
    const rating = skillSystem.rating || 0;
    const linkedAttribute = skillSystem.linkedAttribute || 'strength';
    const attributeValue = (this.actor.system as any).attributes?.[linkedAttribute] || 0;

    // Get RR sources for skill and attribute
    const skillRRSources = this.getRRSources('skill', skill.name);
    const attributeRRSources = this.getRRSources('attribute', linkedAttribute);
    const allRRSources = [...skillRRSources, ...attributeRRSources];

    DiceRoller.handleRollRequest({
      itemType: 'skill',
      itemName: skill.name,
      itemId: skill.id ?? undefined,
      itemRating: rating,
      skillName: skill.name,
      skillLevel: attributeValue + rating,  // Total dice pool (attribute + rating)
      linkedAttribute: linkedAttribute,
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name,
      rrList: allRRSources
    });
  }

  /**
   * Apply damage to a defender
   * Delegates to CombatHelpers.applyDamage
   */
  static async applyDamage(defenderUuid: string, damageValue: number, defenderName: string, damageType: 'physical' | 'mental' = 'physical'): Promise<void> {
    return CombatHelpers.applyDamage(defenderUuid, damageValue, defenderName, damageType);
  }

  /**
   * Handle drag start for feat items and vehicle actors
   * For vehicle actors, allow dragging them to the map
   */
  protected override _onDragStart(event: DragEvent): void {
    const itemId = (event.currentTarget as HTMLElement).dataset.itemId;
    // A linked vehicle or creature is dragged as its actor (to the map)
    const vehicleUuid = (event.currentTarget as HTMLElement).dataset.vehicleUuid
      || (event.currentTarget as HTMLElement).dataset.creatureUuid;

    // Check if this is a linked vehicle actor
    if (vehicleUuid) {
      const dragData = {
        type: 'Actor',
        uuid: vehicleUuid,
      };
      event.dataTransfer?.setData('text/plain', JSON.stringify(dragData));
      return;
    }

    if (!itemId) return;

    const item = this.actor.items.get(itemId);
    if (!item) return;

    // Default: drag the item itself
    const dragData = {
      type: 'Item',
      uuid: item.uuid,
    };

    event.dataTransfer?.setData('text/plain', JSON.stringify(dragData));
  }

  /**
   * Override to handle dropping feats, skills, and vehicle actors anywhere on the sheet
   */
  protected override async _onDrop(event: DragEvent): Promise<any> {
    // First try to handle item drops (feats, skills, etc.)
    const handled = await SheetHelpers.handleItemDrop(event, this.actor);
    if (handled) return undefined;

    // Then try to handle vehicle actor drops
    const vehicleHandled = await SheetHelpers.handleVehicleActorDrop(event, this.actor);
    if (vehicleHandled) return undefined;

    return super._onDrop(event);
  }

  /**
   * Handle skill search input
   */
  private searchTimeout: any = null;

  private async _onSkillSearch(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const searchTerm = ItemSearch.normalizeSearchText(input.value.trim());
    const resultsDiv = input.parentElement?.querySelector('.skill-search-results') as HTMLElement;
    this.searchTimeout = debounceSearchInput(this.searchTimeout, searchTerm, resultsDiv, DELAYS.SEARCH_DEBOUNCE,
      async () => this._performSkillSearch(searchTerm, resultsDiv));
  }

  /**
   * Perform the actual skill search in compendiums and world items
   */
  private async _performSkillSearch(searchTerm: string, resultsDiv: HTMLElement): Promise<void> {
    // Store search term for potential creation
    this.lastSearchTerm = searchTerm;

    // Use the helper function to search everywhere
    const existingItemsCheck = (itemName: string) =>
      ItemSearch.itemExistsOnActor(this.actor, 'skill', itemName);

    const results = await ItemSearch.searchItemsEverywhere(
      'skill',
      searchTerm,
      undefined,
      existingItemsCheck
    );

    // Display results
    this._displaySkillSearchResults(results, resultsDiv);
  }

  /**
   * Display skill search results
   */
  private lastSearchTerm: string = '';

  private _displaySkillSearchResults(results: any[], resultsDiv: HTMLElement): void {
    // Check if exact match exists on the actor
    const formattedSearchTerm = this.lastSearchTerm
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');

    const exactMatchOnActor = this.actor.items.find((i: any) =>
      i.type === 'skill' && ItemSearch.normalizeSearchText(i.name) === ItemSearch.normalizeSearchText(this.lastSearchTerm)
    );

    let html = '';

    // If no results at all, show only the create button with message
    if (results.length === 0) {
      html = `
        <div class="search-result-item no-results-create">
          <div class="no-results-text">
            ${game.i18n!.localize('SRA2.SKILLS.SEARCH_NO_RESULTS')}
          </div>
          <button class="create-skill-btn" data-skill-name="${this.lastSearchTerm}">
            <i class="fas fa-plus"></i> ${game.i18n!.localize('SRA2.SKILLS.CREATE_SKILL')}
          </button>
        </div>
      `;
    } else {
      // Display search results
      for (const result of results) {
        const disabledClass = result.alreadyExists ? 'disabled' : '';
        const buttonText = result.alreadyExists ? '✓' : game.i18n!.localize('SRA2.SKILLS.ADD_SKILL');

        html += `
          <div class="search-result-item ${disabledClass}">
            <div class="result-info">
              <span class="result-name">${result.name}</span>
              <span class="result-pack">${result.source}</span>
            </div>
            <button class="add-skill-btn" data-uuid="${result.uuid}" ${result.alreadyExists ? 'disabled' : ''}>
              ${buttonText}
            </button>
          </div>
        `;
      }

      // Add create button if exact match doesn't exist on actor
      if (!exactMatchOnActor) {
        html += `
          <div class="search-result-item create-new-item">
            <div class="result-info">
              <span class="result-name"><i class="fas fa-plus-circle"></i> ${formattedSearchTerm}</span>
              <span class="result-pack">${game.i18n!.localize('SRA2.SKILLS.CREATE_NEW')}</span>
            </div>
            <button class="create-skill-btn-inline" data-skill-name="${this.lastSearchTerm}">
              ${game.i18n!.localize('SRA2.SKILLS.CREATE')}
            </button>
          </div>
        `;
      }
    }

    resultsDiv.innerHTML = html;
    resultsDiv.style.display = 'block';

    // Attach click handlers to buttons
    resultsDiv.querySelectorAll<HTMLElement>('.add-skill-btn').forEach(btn => {
      btn.addEventListener('click', this._onAddSkillFromSearch.bind(this));
    });
    resultsDiv.querySelectorAll<HTMLElement>('.create-skill-btn, .create-skill-btn-inline').forEach(btn => {
      btn.addEventListener('click', this._onCreateNewSkill.bind(this));
    });

    // Make entire result items clickable (except disabled ones and create button)
    resultsDiv.querySelectorAll<HTMLElement>('.search-result-item:not(.disabled):not(.no-results-create):not(.create-new-item)').forEach(item => {
      item.addEventListener('click', (event) => {
        // Don't trigger if clicking directly on the button
        if ((event.target as HTMLElement).closest('.add-skill-btn')) return;

        // Find the button in this item and trigger its click
        const button = item.querySelector('.add-skill-btn') as HTMLButtonElement;
        if (button && !button.disabled) {
          button.click();
        }
      });
    });

    // Make create items clickable on the entire row
    resultsDiv.querySelectorAll<HTMLElement>('.search-result-item.create-new-item').forEach(item => {
      item.addEventListener('click', (event) => {
        // Don't trigger if clicking directly on the button
        if ((event.target as HTMLElement).closest('.create-skill-btn-inline')) return;

        // Find the button and trigger its click
        const button = item.querySelector('.create-skill-btn-inline') as HTMLElement;
        if (button) {
          button.click();
        }
      });
    });
  }

  /**
   * Handle adding a skill from search results
   */
  private async _onAddSkillFromSearch(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();

    const button = event.currentTarget as HTMLButtonElement;
    const uuid = button.dataset.uuid;

    if (!uuid) return;

    // Get the skill from the compendium
    const skill = await fromUuid(uuid as any) as any;

    if (!skill) {
      ui.notifications?.error(game.i18n!.localize('SRA2.SKILLS.NOT_FOUND'));
      return;
    }

    // Check if skill already exists
    const existingSkill = this.actor.items.find((i: any) =>
      i.type === 'skill' && (i.name === skill.name || (skill.system?.slug && i.system?.slug === skill.system.slug))
    );

    if (existingSkill) {
      ui.notifications?.warn(game.i18n!.format('SRA2.SKILLS.ALREADY_EXISTS', { name: skill.name }));
      return;
    }

    // Add the skill to the actor
    await this.actor.createEmbeddedDocuments('Item', [skill.toObject()]);

    // Mark button as added
    button.textContent = '✓';
    button.disabled = true;
    button.closest('.search-result-item')?.classList.add('disabled');

    ui.notifications?.info(`${skill.name} ${game.i18n!.localize('SRA2.SKILLS.ADD_SKILL')}`);
  }

  /**
   * Handle skill search focus
   */
  private _onSkillSearchFocus(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    handleSearchFocus(input, input.parentElement?.querySelector('.skill-search-results') as HTMLElement);
    return Promise.resolve();
  }

  /**
   * Handle skill search blur
   */
  private _onSkillSearchBlur(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const resultsDiv = input.parentElement?.querySelector('.skill-search-results') as HTMLElement;
    handleSearchBlur((event as FocusEvent).relatedTarget as HTMLElement | null, resultsDiv, DELAYS.SEARCH_HIDE);
    return Promise.resolve();
  }

  /**
   * Handle creating a new skill from search
   */
  private async _onCreateNewSkill(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();

    const button = event.currentTarget as HTMLButtonElement;
    const skillName = button.dataset.skillName;

    if (!skillName) return;

    // Capitalize first letter of each word
    const formattedName = skillName
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');

    // Create the new skill with default values
    const skillData = {
      name: formattedName,
      type: 'skill',
      system: {
        rating: 1,
        linkedAttribute: 'strength',
        description: ''
      }
    } as any;

    // Add the skill to the actor
    const createdItems = await this.actor.createEmbeddedDocuments('Item', [skillData]) as any;

    if (createdItems && createdItems.length > 0) {
      const newSkill = createdItems[0] as any;

      // Clear the search input and hide results
      const sheetEl = this.element instanceof HTMLElement ? this.element : (this.element as any)?.[0] as HTMLElement;
      const searchInput = sheetEl?.querySelector('.skill-search-input') as HTMLInputElement;
      if (searchInput) {
        searchInput.value = '';
      }

      const resultsDiv = sheetEl?.querySelector('.skill-search-results') as HTMLElement;
      if (resultsDiv) {
        resultsDiv.style.display = 'none';
      }

      // Open the skill sheet for editing
      if (newSkill && newSkill.sheet) {
        setTimeout(() => {
          newSkill.sheet.render(true);
        }, DELAYS.SHEET_RENDER);
      }

      ui.notifications?.info(game.i18n!.format('SRA2.SKILLS.SKILL_CREATED', { name: formattedName }));
    }
  }

  /**
   * FEAT SEARCH FUNCTIONS
   */

  private featSearchTimeout: any = null;
  private lastFeatSearchTerm: string = '';

  /**
   * Handle feat search input
   */
  private async _onFeatSearch(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const searchTerm = ItemSearch.normalizeSearchText(input.value.trim());
    const resultsDiv = input.parentElement?.querySelector('.feat-search-results') as HTMLElement;
    this.featSearchTimeout = debounceSearchInput(this.featSearchTimeout, searchTerm, resultsDiv, DELAYS.SEARCH_DEBOUNCE,
      async () => this._performFeatSearch(searchTerm, resultsDiv));
  }

  /**
   * Perform the actual feat search in compendiums and world items
   */
  private async _performFeatSearch(searchTerm: string, resultsDiv: HTMLElement): Promise<void> {
    // Store search term for potential creation
    this.lastFeatSearchTerm = searchTerm;

    // Use searchItemsEverywhere to search across actor, world, and compendiums
    const searchResults = await ItemSearch.searchItemsEverywhere(
      'feat',
      searchTerm,
      this.actor,
      (itemName: string) => {
        // Check if feat already exists on actor
        return this.actor.items.some((i: any) =>
          i.type === 'feat' && i.name === itemName
        );
      }
    );

    // Convert SearchResult[] to the format expected by _displayFeatSearchResults
    const results: any[] = [];
    for (const result of searchResults) {
      // Get the item to access featType
      let featType = '';
      try {
        const item = await fromUuid(result.uuid as any);
        if (item && (item as any).system) {
          featType = (item as any).system.featType || '';
        }
      } catch (error) {
        console.warn('Could not load item for featType:', error);
      }

      results.push({
        name: result.name,
        uuid: result.uuid,
        pack: result.source,
        featType: featType,
        exists: result.alreadyExists || false
      });
    }

    // Display results
    this._displayFeatSearchResults(results, resultsDiv);
  }

  /**
   * Display feat search results
   */
  private _displayFeatSearchResults(results: any[], resultsDiv: HTMLElement): Promise<void> {
    // Check if exact match exists on the actor
    const formattedSearchTerm = this.lastFeatSearchTerm
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');

    const exactMatchOnActor = this.actor.items.find((i: any) =>
      i.type === 'feat' && ItemSearch.normalizeSearchText(i.name) === ItemSearch.normalizeSearchText(this.lastFeatSearchTerm)
    );

    let html = '';

    // If no results at all, show only the create button with message and type selector
    if (results.length === 0) {
      html = `
        <div class="search-result-item no-results-create">
          <div class="no-results-text">
            ${game.i18n!.localize('SRA2.FEATS.SEARCH_NO_RESULTS')}
          </div>
          <select class="feat-type-selector">
            <option value="equipment">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.EQUIPMENT')}</option>
            <option value="trait">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.TRAIT')}</option>
            <option value="contact">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CONTACT')}</option>
            <option value="awakened">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.AWAKENED')}</option>
            <option value="adept-power">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.ADEPT_POWER')}</option>
            <option value="cyberware">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CYBERWARE')}</option>
            <option value="cyberdeck">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CYBERDECK')}</option>
            <option value="weapon">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.WEAPON')}</option>
            <option value="spell">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.SPELL')}</option>
            <option value="connaissance">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.KNOWLEDGE')}</option>
          </select>
          <button class="create-feat-btn" data-feat-name="${this.lastFeatSearchTerm}">
            <i class="fas fa-plus"></i> ${game.i18n!.localize('SRA2.FEATS.CREATE')}
          </button>
        </div>
      `;
    } else {
      // Display search results
      for (const result of results) {
        const disabledClass = result.exists ? 'disabled' : '';
        const buttonText = result.exists ? '✓' : game.i18n!.localize('SRA2.FEATS.ADD_FEAT');
        const featTypeLabel = game.i18n!.localize(`SRA2.FEATS.FEAT_TYPE.${result.featType.toUpperCase().replace('-', '_')}`);

        html += `
          <div class="search-result-item ${disabledClass}">
            <div class="result-info">
              <span class="result-name">${result.name}</span>
              <span class="result-pack">${result.pack} - ${featTypeLabel}</span>
            </div>
            <button class="add-feat-btn" data-uuid="${result.uuid}" ${result.exists ? 'disabled' : ''}>
              ${buttonText}
            </button>
          </div>
        `;
      }

      // Add create button if exact match doesn't exist on actor
      if (!exactMatchOnActor) {
        html += `
          <div class="search-result-item create-new-item">
            <div class="result-info">
              <span class="result-name"><i class="fas fa-plus-circle"></i> ${formattedSearchTerm}</span>
              <span class="result-pack">${game.i18n!.localize('SRA2.FEATS.CREATE_NEW')}</span>
            </div>
            <select class="feat-type-selector-inline">
              <option value="equipment">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.EQUIPMENT')}</option>
              <option value="trait">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.TRAIT')}</option>
              <option value="contact">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CONTACT')}</option>
              <option value="awakened">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.AWAKENED')}</option>
              <option value="adept-power">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.ADEPT_POWER')}</option>
              <option value="cyberware">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CYBERWARE')}</option>
              <option value="cyberdeck">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.CYBERDECK')}</option>
                <option value="weapon">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.WEAPON')}</option>
              <option value="spell">${game.i18n!.localize('SRA2.FEATS.FEAT_TYPE.SPELL')}</option>
            </select>
            <button class="create-feat-btn-inline" data-feat-name="${this.lastFeatSearchTerm}">
              ${game.i18n!.localize('SRA2.FEATS.CREATE')}
            </button>
          </div>
        `;
      }
    }

    resultsDiv.innerHTML = html;
    resultsDiv.style.display = 'block';

    // Attach click handlers
    resultsDiv.querySelectorAll<HTMLElement>('.add-feat-btn').forEach(btn => {
      btn.addEventListener('click', this._onAddFeatFromSearch.bind(this));
    });
    resultsDiv.querySelectorAll<HTMLElement>('.create-feat-btn, .create-feat-btn-inline').forEach(btn => {
      btn.addEventListener('click', this._onCreateNewFeat.bind(this));
    });

    // Make entire result items clickable (except disabled ones and create button)
    resultsDiv.querySelectorAll<HTMLElement>('.search-result-item:not(.disabled):not(.no-results-create):not(.create-new-item)').forEach(item => {
      item.addEventListener('click', (event) => {
        // Don't trigger if clicking directly on the button
        if ((event.target as HTMLElement).closest('.add-feat-btn')) return;

        // Find the button in this item and trigger its click
        const button = item.querySelector('.add-feat-btn') as HTMLButtonElement;
        if (button && !button.disabled) {
          button.click();
        }
      });
    });

    // Make create items clickable on the entire row
    resultsDiv.querySelectorAll<HTMLElement>('.search-result-item.create-new-item').forEach(item => {
      item.addEventListener('click', (event) => {
        // Don't trigger if clicking directly on the button or select
        if ((event.target as HTMLElement).closest('.create-feat-btn-inline, .feat-type-selector-inline')) return;

        // Find the button and trigger its click
        const button = item.querySelector('.create-feat-btn-inline') as HTMLElement;
        if (button) {
          button.click();
        }
      });
    });

    return Promise.resolve();
  }

  /**
   * Handle adding a feat from search results
   */
  private async _onAddFeatFromSearch(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();

    const button = event.currentTarget as HTMLButtonElement;
    const uuid = button.dataset.uuid;

    if (!uuid) return;

    // Get the feat from the compendium
    const feat = await fromUuid(uuid as any) as any;

    if (!feat) {
      ui.notifications?.error(game.i18n!.localize('SRA2.FEATS.NOT_FOUND'));
      return;
    }

    // Check if feat already exists
    const existingFeat = this.actor.items.find((i: any) =>
      i.type === 'feat' && i.name === feat.name
    );

    if (existingFeat) {
      ui.notifications?.warn(game.i18n!.format('SRA2.FEATS.ALREADY_EXISTS', { name: feat.name }));
      return;
    }

    // Add the feat to the actor
    await this.actor.createEmbeddedDocuments('Item', [feat.toObject()]);

    // Mark button as added
    button.textContent = '✓';
    button.disabled = true;
    button.closest('.search-result-item')?.classList.add('disabled');

    ui.notifications?.info(`${feat.name} ${game.i18n!.localize('SRA2.FEATS.ADD_FEAT')}`);
  }

  /**
   * Handle feat search focus
   */
  private _onFeatSearchFocus(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    handleSearchFocus(input, input.parentElement?.querySelector('.feat-search-results') as HTMLElement);
    return Promise.resolve();
  }

  /**
   * Handle feat search blur
   */
  private _onFeatSearchBlur(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const resultsDiv = input.parentElement?.querySelector('.feat-search-results') as HTMLElement;
    handleSearchBlur((event as FocusEvent).relatedTarget as HTMLElement | null, resultsDiv, DELAYS.SEARCH_HIDE);
    return Promise.resolve();
  }

  /**
   * Handle sending a catchphrase to chat
   */
  private async _onSendCatchphrase(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const catchphrase = element.dataset.catchphrase;

    if (!catchphrase) return;

    // Create the chat message
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: `<div class="sra2-catchphrase">${catchphrase}</div>`
    };

    await ChatMessage.create(messageData as any);
  }

  /**
   * Handle damage tracker checkbox changes
   */
  private async _onDamageChange(event: Event): Promise<void> {
    event.stopPropagation(); // Prevent form auto-submit to avoid double update

    const input = event.currentTarget as HTMLInputElement;
    const name = input.name;
    const checked = input.checked;

    // Get current damage from actor data (read from _source for persisted values)
    const actorSource = (this.actor as any)._source;
    const currentDamage = actorSource?.system?.damage || (this.actor.system as any).damage || {
      light: [false, false],
      severe: [false],
      incapacitating: false
    };

    // Use helper to parse and update damage
    const updatedDamage = SheetHelpers.parseDamageCheckboxChange(name, checked, currentDamage);
    if (!updatedDamage) return;

    // Update the actor with the complete damage object. The update renders
    // the sheet wherever it is open: the other users see the wound (and the
    // "ignored" toggle that goes with it) change too.
    await this.actor.update({
      'system.damage': updatedDamage
    } as any);

    // Force re-render to update CSS classes in template
    this.render(false);
  }

  /**
   * Toggle "severe wound ignored" (Stim patch…): while on, the character's
   * rolls are no longer forced to disadvantage by its severe wound.
   */
  private async _onToggleIgnoreSevereWound(event: Event): Promise<void> {
    event.preventDefault();
    const current = (this.actor.system as any).ignoreSevereWound === true;
    await this.actor.update({ 'system.ignoreSevereWound': !current } as any);
  }

  /**
   * Handle firewall malus increase/decrease (from Acid ICE)
   */
  private async _onChangeFwMalus(delta: number, event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;
    if (!itemId) return;

    const item = this.actor.items.get(itemId);
    if (!item) return;

    const currentMalus = (item.system as any).firewallMalus || 0;
    const baseFirewall = (item.system as any).firewall || 1;
    const newMalus = Math.max(0, Math.min(baseFirewall, currentMalus + delta));

    if (newMalus !== currentMalus) {
      await item.update({ 'system.firewallMalus': newMalus } as any);
    }
  }

  /**
   * Handle cyberdeck attack malus change (from Blocker ICE)
   */
  private async _onChangeAttMalus(delta: number, event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;
    if (!itemId) return;

    const item = this.actor.items.get(itemId);
    if (!item) return;

    const currentMalus = (item.system as any).attackMalus || 0;
    const baseAttack = (item.system as any).attack || 0;
    const newMalus = Math.max(0, Math.min(baseAttack, currentMalus + delta));

    if (newMalus !== currentMalus) {
      await item.update({ 'system.attackMalus': newMalus } as any);
    }
  }

  /**
   * Handle toggling cyberdeck connection lock (Blaster/Glue ICE effect)
   */
  private async _onToggleConnectionLock(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;
    if (!itemId) return;

    const item = this.actor.items.get(itemId);
    if (!item) return;

    const current = (item.system as any).connectionLocked || false;
    await item.update({ 'system.connectionLocked': !current } as any);
  }

  private async _onCyberdeckDamageChange(event: Event): Promise<void> {
    event.stopPropagation(); // Prevent form auto-submit to avoid double update

    const input = event.currentTarget as HTMLInputElement;
    const name = input.name;
    const checked = input.checked;

    // Extract item ID from name (format: items.{itemId}.system.cyberdeckDamage.xxx)
    const itemIdMatch = name.match(/^items\.([^.]+)\./);
    if (!itemIdMatch || !itemIdMatch[1]) return;

    const itemId = itemIdMatch[1];
    const item = this.actor.items.get(itemId);
    if (!item) return;

    // Get current cyberdeckDamage from item data (read from _source for persisted values)
    const itemSource = (item as any)._source;
    const currentDamage = itemSource?.system?.cyberdeckDamage || (item.system as any).cyberdeckDamage || {
      light: [false, false],
      severe: [false],
      incapacitating: false
    };

    // Use helper to parse and update damage
    const updatedDamage = SheetHelpers.parseDamageCheckboxChange(name, checked, currentDamage);
    if (!updatedDamage) return;

    // Update the item with the complete cyberdeckDamage object
    await item.update({
      'system.cyberdeckDamage': updatedDamage
    } as any, { render: false });

    // Force re-render to update CSS classes in template
    this.render(false);
  }

  /**
   * Handle vehicle damage tracker checkbox changes
   * Input name format: vehicle-damage.{uuid}.{light|severe|incapacitating}.{index?}
   */
  private async _onVehicleDamageChange(event: Event): Promise<void> {
    event.stopPropagation();

    const input = event.currentTarget as HTMLInputElement;
    const name = input.name;
    const checked = input.checked;

    // Parse: vehicle-damage.{uuid}.{type}.{index?}
    const match = name.match(/^vehicle-damage\.(.+)\.(light|severe|incapacitating)(?:\.(\d+))?$/);
    if (!match) return;

    const vehicleUuid = match[1];
    const damageType = match[2] as 'light' | 'severe' | 'incapacitating';
    const index = match[3] !== undefined ? parseInt(match[3], 10) : null;

    // Load the vehicle actor
    const vehicleActor = await fromUuid(vehicleUuid as any) as any;
    if (!vehicleActor) return;

    // Get current damage from source
    const sourceDamage = vehicleActor._source?.system?.damage || vehicleActor.system?.damage || {
      light: [false, false],
      severe: [false],
      incapacitating: false
    };

    const updatedDamage: any = {
      light: Array.isArray(sourceDamage.light) ? [...sourceDamage.light] : [false, false],
      severe: Array.isArray(sourceDamage.severe) ? [...sourceDamage.severe] : [false],
      incapacitating: typeof sourceDamage.incapacitating === 'boolean' ? sourceDamage.incapacitating : false
    };

    if (damageType === 'incapacitating') {
      updatedDamage.incapacitating = checked;
    } else if (index !== null) {
      while (updatedDamage[damageType].length <= index) {
        updatedDamage[damageType].push(false);
      }
      updatedDamage[damageType][index] = checked;
    }

    await vehicleActor.update({
      'system.damage': updatedDamage
    } as any);

    this.render(false);
  }

  /**
   * Handle anarchy tracker checkbox changes
   */
  private async _onAnarchyChange(event: Event): Promise<void> {
    event.stopPropagation(); // Prevent form auto-submit to avoid double update

    const input = event.currentTarget as HTMLInputElement;
    const name = input.name;
    const checked = input.checked;

    // Parse the name to extract the index
    // Expected format: system.anarchySpent.0, system.anarchySpent.1, etc.
    const match = name.match(/^system\.anarchySpent\.(\d+)$/);
    if (!match || !match[1]) return;

    const index = parseInt(match[1], 10);

    // Ensure anarchySpent array exists
    const currentAnarchySpent = (this.actor.system as any).anarchySpent || [false, false, false];
    const anarchySpent = [...currentAnarchySpent];

    // Ensure array has minimum length
    while (anarchySpent.length < 3) {
      anarchySpent.push(false);
    }

    // Update the appropriate index
    if (index >= 0 && index < anarchySpent.length) {
      anarchySpent[index] = checked;

      // Update the actor
      await (this.actor as any).update({ 'system.anarchySpent': anarchySpent }, { render: false });

      // Force re-render to update CSS classes in template (e.g., {{#if this}}checked{{/if}})
      this.render(false);
    }
  }

  /**
   * Handle temp anarchy tracker checkbox changes - decrements temp anarchy on click
   */
  private async _onTempAnarchyChange(event: Event): Promise<void> {
    event.stopPropagation();
    event.preventDefault();

    const tempAnarchy = (this.actor.system as any).tempAnarchy || 0;

    // Decrement temp anarchy (minimum 0)
    const newTempAnarchy = Math.max(0, tempAnarchy - 1);

    // Adjust tempAnarchySpent array to match new value
    const currentTempAnarchySpent = (this.actor.system as any).tempAnarchySpent || [];
    const tempAnarchySpent = [...currentTempAnarchySpent];

    // Remove the last element
    if (tempAnarchySpent.length > newTempAnarchy) {
      tempAnarchySpent.pop();
    }

    // Update the actor
    await (this.actor as any).update({
      'system.tempAnarchy': newTempAnarchy,
      'system.tempAnarchySpent': tempAnarchySpent
    }, { render: false });

    // Force re-render
    this.render(false);
  }

  /**
   * Handle click on + to add temp anarchy
   */
  private async _onAddTempAnarchy(event: Event): Promise<void> {
    event.stopPropagation();
    event.preventDefault();

    const tempAnarchy = (this.actor.system as any).tempAnarchy || 0;
    const newTempAnarchy = tempAnarchy + 1;

    // Extend tempAnarchySpent array
    const currentTempAnarchySpent = (this.actor.system as any).tempAnarchySpent || [];
    const tempAnarchySpent = [...currentTempAnarchySpent, false];

    // Update the actor
    await (this.actor as any).update({
      'system.tempAnarchy': newTempAnarchy,
      'system.tempAnarchySpent': tempAnarchySpent
    }, { render: false });

    // Force re-render
    this.render(false);
  }

  /**
   * Handle toggling bookmark on an item
   */
  private async _onToggleBookmark(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    // With event delegation, find the closest element with data-action="toggle-bookmark"
    const target = event.target as HTMLElement;
    let element = target.closest('[data-action="toggle-bookmark"]') as HTMLElement;

    // If target is the icon itself, get the parent link
    if (!element && target.tagName === 'I' && target.parentElement) {
      element = target.parentElement as HTMLElement;
      if (!element.hasAttribute('data-action')) {
        element = element.closest('[data-action="toggle-bookmark"]') as HTMLElement;
      }
    }

    if (!element) return;

    const itemId = element.dataset.itemId;
    if (!itemId) return;

    // Use the shared helper
    await SheetHelpers.toggleItemBookmark(this.actor, itemId, this);
  }

  /**
   * Handle clicking on a bookmarked item in the header
   */
  private async _onBookmarkItemClick(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;
    const itemType = element.dataset.itemType;

    if (!itemId) return;

    const item = this.actor.items.get(itemId);
    if (!item) return;

    // Roll the item based on its type
    if (itemType === 'skill') {
      // Call _onRollSkill with a fake event containing the item ID
      const fakeEvent = {
        preventDefault: () => { },
        currentTarget: { dataset: { itemId: itemId } }
      } as any;
      await this._onRollSkill(fakeEvent);
    } else if (itemType === 'specialization') {
      // Find the effective rating for this specialization
      const specSystem = item.system as any;
      const linkedSkillName = specSystem.linkedSkill;
      const parentSkill = this.actor.items.find((i: any) => i.type === 'skill' && (i.name === linkedSkillName || i.system?.slug === linkedSkillName));
      const effectiveRating = parentSkill ? (parentSkill.system as any).rating || 0 : 0;

      const fakeEvent = {
        preventDefault: () => { },
        currentTarget: {
          dataset: {
            itemId: itemId,
            effectiveRating: effectiveRating.toString()
          }
        }
      } as any;
      await this._onRollSpecialization(fakeEvent);
    } else if (itemType === 'feat') {
      const featType = (item.system as any).featType;
      const isSpell = (item.system as any).isSpell === true;

      // If isSpell is true, treat as spell regardless of featType
      if (isSpell || featType === 'spell') {
        const fakeEvent = {
          preventDefault: () => { },
          currentTarget: { dataset: { itemId: itemId } }
        } as any;
        await this._onRollSpell(fakeEvent);
      } else if (featType === 'weapon') {
        const fakeEvent = {
          preventDefault: () => { },
          currentTarget: { dataset: { itemId: itemId } }
        } as any;
        await this._onRollWeapon(fakeEvent);
      } else if (featType === 'cyberdeck') {
        const fakeEvent = {
          preventDefault: () => { },
          currentTarget: { dataset: { itemId: itemId } }
        } as any;
        await this._onRollCyberdeckAttack(fakeEvent);
      }
    }
  }

  /**
   * Handle rolling a vehicle weapon from the character sheet
   */
  private async _onRollVehicleWeaponFromSheet(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;
    const weaponId = element.dataset.weaponId;

    if (!vehicleUuid || !weaponId) {
      console.error("SRA2 | Missing vehicle UUID or weapon ID");
      return;
    }

    await this._onRollVehicleWeapon(vehicleUuid, weaponId);
  }

  /**
   * Handle rolling a vehicle weapon using autopilot
   */
  private async _onRollVehicleWeaponAutopilot(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;
    const weaponId = element.dataset.weaponId;

    if (!vehicleUuid || !weaponId) {
      console.error("SRA2 | Missing vehicle UUID or weapon ID");
      return;
    }

    try {
      // Get vehicle actor
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (!vehicleActor || vehicleActor.type !== 'vehicle') {
        ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.INVALID_VEHICLE'));
        return;
      }

      // Get weapon from vehicle
      const weapon = vehicleActor.items.get(weaponId);
      if (!weapon || (weapon.system as any).featType !== 'weapon') {
        ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.INVALID_WEAPON'));
        return;
      }

      const autopilot = (vehicleActor.system as any)?.attributes?.autopilot || 0;
      if (autopilot <= 0) {
        ui.notifications?.warn(game.i18n!.localize('SRA2.ATTRIBUTES.NO_DICE'));
        return;
      }

      // Prepare complete weapon roll request data using combat-helpers
      const rollRequestData = CombatHelpers.prepareVehicleWeaponRollRequest(
        vehicleActor,
        weapon,
        WEAPON_TYPES
      );

      // Call dice roller with prepared data
      DiceRoller.handleRollRequest(rollRequestData);
    } catch (error) {
      console.error("SRA2 | Error rolling vehicle weapon with autopilot:", error);
      ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.ROLL_ERROR'));
    }
  }

  /**
   * Handle rolling one of a linked vehicle's own attributes: Autopilot or
   * Handling (data-vehicle-attribute, Autopilot by default)
   */
  private async _onRollVehicleAutopilot(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const vehicleUuid = element.dataset.vehicleUuid;
    const attribute: CombatHelpers.VehicleRollAttribute =
      element.dataset.vehicleAttribute === 'handling' ? 'handling' : 'autopilot';

    if (!vehicleUuid) {
      console.error("SRA2 | Missing vehicle UUID");
      return;
    }

    try {
      // Get vehicle actor
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (!vehicleActor || vehicleActor.type !== 'vehicle') {
        ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.INVALID_VEHICLE'));
        return;
      }

      const label = game.i18n!.localize(
        attribute === 'autopilot' ? 'SRA2.FEATS.VEHICLE.AUTOPILOT_SHORT' : CombatHelpers.VEHICLE_ROLL_ATTRIBUTES[attribute]
      );
      const rollRequestData = CombatHelpers.prepareVehicleAttributeRollRequest(vehicleActor, attribute, label);
      if (!rollRequestData) {
        ui.notifications?.warn(game.i18n!.localize('SRA2.ATTRIBUTES.NO_DICE'));
        return;
      }

      DiceRoller.handleRollRequest(rollRequestData);
    } catch (error) {
      console.error("SRA2 | Error rolling vehicle attribute:", error);
      ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.ROLL_ERROR'));
    }
  }

  /**
   * Handle rolling a vehicle weapon (mounted weapon) using character stats
   */
  private async _onRollVehicleWeapon(vehicleUuid: string, weaponId: string): Promise<void> {
    try {
      // Get vehicle actor
      const vehicleActor = await fromUuid(vehicleUuid as any) as any;
      if (!vehicleActor || vehicleActor.type !== 'vehicle') {
        ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.INVALID_VEHICLE'));
        return;
      }

      // Get weapon from vehicle
      const weapon = vehicleActor.items.get(weaponId);
      if (!weapon || (weapon.system as any).featType !== 'weapon') {
        ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.INVALID_WEAPON'));
        return;
      }

      // Use _rollWeaponOrSpell logic but with character stats and CRR
      const itemSystem = weapon.system as any;
      const weaponType = itemSystem.weaponType;

      // Get CRR (Contrôle Récupération Réduction) for mounted weapons
      const crr = itemSystem.crr || 0;

      // Get item RR list
      // Pass item's own RR list - all RR in itemSystem.rrList come directly from the weapon itself
      // (enrichFeats doesn't modify itemSystem.rrList, it only creates feat.rrEntries)
      // So we keep ALL RR entries, including those that target skills/specs/attributes
      const itemRRList = (itemSystem.rrList || []).map((rrEntry: any) => ({
        ...rrEntry,
        featName: weapon.name
      }));

      // Vehicle-level RR list: untargeted (generic) entries apply to rolls made
      // through the drone, so include them in the owner's remote-control roll.
      // Targeted entries flow through getRRSources (linked vehicles scan).
      const vehicleOwnRRList = (vehicleActor.system as any).rrList || [];
      vehicleOwnRRList.forEach((rrEntry: any) => {
        if (!(rrEntry.rrTarget || '') && (rrEntry.rrValue || 0) > 0) {
          itemRRList.push({
            ...rrEntry,
            featName: vehicleActor.name
          });
        }
      });

      // For vehicle/drone weapons controlled by owner, use engineering slug
      const finalAttackSkill = SKILL_SLUGS.ENGINEERING;
      const finalAttackSpec = 'spec_remote-controlled-weapons';

      // Defense is always athletics slug for drone weapons
      const finalDefenseSkill = SKILL_SLUGS.ATHLETICS;
      const finalDefenseSpec = 'spec_ranged-defense';

      // Find character's attack skill and specialization using unified helper
      const attackSkillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        finalAttackSpec,
        finalAttackSkill,
        { defaultAttribute: 'logic', lookupBySlug: true }
      );

      const attackSkillName = attackSkillSpecResult.skillName;
      const attackSkillLevel = attackSkillSpecResult.skillLevel;
      const attackSpecName = attackSkillSpecResult.specName;
      const attackSpecLevel = attackSkillSpecResult.specLevel;
      const attackLinkedAttribute = attackSkillSpecResult.linkedAttribute;

      // Find character's defense skill and specialization using unified helper
      const defenseSkillSpecResult = SheetHelpers.findAttackSkillAndSpec(
        this.actor,
        finalDefenseSpec,
        finalDefenseSkill,
        { defaultAttribute: 'agility', lookupBySlug: true }
      );

      const defenseSkillName = defenseSkillSpecResult.skillName;
      const defenseSkillLevel = defenseSkillSpecResult.skillLevel;
      const defenseSpecName = defenseSkillSpecResult.specName;
      const defenseSpecLevel = defenseSkillSpecResult.specLevel;
      const defenseLinkedAttribute = defenseSkillSpecResult.linkedAttribute;

      // Calculate final damage value using helper
      const baseDamageValue = itemSystem.damageValue || '0';
      let damageValueBonus = itemSystem.damageValueBonus || 0;

      // Add bonus from active feats that match the weapon's type
      const activeFeats = this.actor.items.filter((item: any) =>
        item.type === 'feat' &&
        item.system.active === true &&
        item.system.weaponDamageBonus > 0 &&
        item.system.weaponTypeBonus === weaponType
      );

      activeFeats.forEach((activeFeat: any) => {
        damageValueBonus += activeFeat.system.weaponDamageBonus || 0;
      });

      // Limit total bonus to 2 maximum
      damageValueBonus = Math.min(damageValueBonus, 2);

      // Calculate final numeric damage value (resolved with actor attributes)
      const actorAttributes = (this.actor.system as any)?.attributes || {};
      const finalNumericDamage = SheetHelpers.calculateFinalNumericDamageValue(
        baseDamageValue,
        actorAttributes,
        damageValueBonus
      );
      const finalDamageValue = finalNumericDamage.toString();

      // Calculate attack pool with all RR sources using unified helper
      const poolResult = SheetHelpers.calculateAttackPool(
        this.actor,
        attackSkillSpecResult,
        itemRRList,
        weapon.name
      );
      const allRRSources = poolResult.allRRSources;

      // Add CRR as a special RR entry if > 0
      if (crr > 0) {
        allRRSources.push({
          rrType: 'attribute',
          rrValue: crr,
          rrTarget: 'CRR',
          featName: weapon.name
        });
      }

      DiceRoller.handleRollRequest({
        itemType: 'weapon',
        weaponType: weaponType,
        itemName: `${weapon.name} (${vehicleActor.name})`,
        itemId: weapon.id,
        itemRating: itemSystem.rating || 0,
        itemActive: itemSystem.active,

        // Merged linked skills (for fallback selection in dialog)
        linkedAttackSkill: finalAttackSkill, // 'Ingénierie'
        linkedAttackSpecialization: finalAttackSpec,
        linkedDefenseSkill: finalDefenseSkill,
        linkedDefenseSpecialization: finalDefenseSpec,
        linkedAttribute: attackLinkedAttribute,

        // Weapon properties
        isWeaponFocus: itemSystem.isWeaponFocus || false,
        damageValue: finalDamageValue,
        meleeRange: itemSystem.meleeRange,
        shortRange: itemSystem.shortRange,
        mediumRange: itemSystem.mediumRange,
        longRange: itemSystem.longRange,

        // Attack skill/spec from character (based on weapon links) - these are used for selection
        skillName: attackSkillName,
        skillLevel: attackSkillLevel,
        specName: attackSpecName,
        specLevel: attackSpecLevel,

        // Defense skill/spec from character (based on weapon links) - these are used for defense selection
        defenseSkillName: defenseSkillName,
        defenseSkillLevel: defenseSkillLevel,
        defenseSpecName: defenseSpecName,
        defenseSpecLevel: defenseSpecLevel,
        defenseLinkedAttribute: defenseLinkedAttribute,

        // Actor information (character, not vehicle)
        actorId: this.actor.id ?? undefined,
        actorUuid: this.actor.uuid,
        actorName: this.actor.name || '',

        // RR List (merged: item RR + skill/spec/attribute RR + CRR)
        rrList: allRRSources,

        // Mark as vehicle weapon
        isVehicleWeapon: true,
        vehicleUuid: vehicleUuid,
        vehicleName: vehicleActor.name
      });
    } catch (error) {
      console.error('Error rolling vehicle weapon:', error);
      ui.notifications?.error(game.i18n!.localize('SRA2.VEHICLE.ROLL_ERROR'));
    }
  }

  /**
   * Handle rolling a weapon
   */
  /**
   * Handle rolling a cyberdeck attack (Piratage/Cybercombat + Volonté)
   */
  private async _onRollCyberdeckAttack(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) {
      console.error("SRA2 | No cyberdeck ID found");
      return;
    }

    const cyberdeck = this.actor.items.get(itemId);
    if (!cyberdeck || cyberdeck.type !== 'feat') return;

    const cyberdeckSystem = cyberdeck.system as any;
    const baseAttack = cyberdeckSystem.attack || 0;
    const attackMalus = cyberdeckSystem.attackMalus || 0;
    const attackValue = Math.max(0, baseAttack - attackMalus);

    // Find Cracking skill with Cybercombat specialization
    const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
      this.actor,
      'spec_cybercombat',
      SKILL_SLUGS.CRACKING,
      { defaultAttribute: 'willpower', lookupBySlug: true }
    );

    // Get cyberdeck's own RR list
    const itemRRList = (cyberdeckSystem.rrList || []).map((rrEntry: any) => ({
      ...rrEntry,
      featName: cyberdeck.name
    }));

    const poolResult = SheetHelpers.calculateAttackPool(
      this.actor,
      skillSpecResult,
      itemRRList,
      cyberdeck.name || ''
    );

    DiceRoller.handleRollRequest({
      itemType: 'cyberdeck-attack',
      itemName: cyberdeck.name || '',
      itemId: cyberdeck.id ?? undefined,
      itemRating: cyberdeckSystem.rating || 0,
      itemActive: cyberdeckSystem.active,

      // Cybercombat uses Cracking (Cybercombat) + Volonté
      linkedAttackSkill: SKILL_SLUGS.CRACKING,
      linkedAttackSpecialization: 'spec_cybercombat',
      linkedDefenseSkill: SKILL_SLUGS.CRACKING,
      linkedDefenseSpecialization: 'spec_cybercombat',
      linkedAttribute: skillSpecResult.linkedAttribute,

      // Damage value = cyberdeck attack rating
      damageValue: attackValue.toString(),
      damageType: 'matrix',
      meleeRange: 'ok',
      shortRange: 'ok',
      mediumRange: 'ok',
      longRange: 'ok',

      // Attack skill/spec
      skillName: skillSpecResult.skillName,
      skillLevel: skillSpecResult.skillLevel,
      specName: skillSpecResult.specName,
      specLevel: skillSpecResult.specLevel,

      // Actor information
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name || '',

      // RR List
      rrList: poolResult.allRRSources,

      isSpellDirect: false,
      isMagicRoll: false,
      isHealingRoll: false,
      isTechnomancerRoll: false,
    });
  }

  private async _onRollWeapon(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) {
      console.error("SRA2 | No weapon ID found");
      return;
    }

    const weapon = this.actor.items.get(itemId);
    if (!weapon || weapon.type !== 'feat') return;

    await this._rollWeaponOrSpell(weapon, 'weapon');
  }

  /**
   * Handle rolling a spell
   */
  private async _onRollSpell(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) {
      console.error("SRA2 | No spell ID found");
      return;
    }

    const spell = this.actor.items.get(itemId);
    if (!spell || spell.type !== 'feat') return;

    await this._rollWeaponOrSpell(spell, 'spell');
  }

  /**
   * Handle rolling a complex form
   */
  private async _onRollComplexForm(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) {
      console.error("SRA2 | No complex form ID found");
      return;
    }

    const complexForm = this.actor.items.get(itemId);
    if (!complexForm || complexForm.type !== 'feat') return;

    await this._rollWeaponOrSpell(complexForm, 'complex-form');
  }

  /**
   * Handle rolling a power
   */
  private async _onRollPower(event: Event): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const itemId = element.dataset.itemId;

    if (!itemId) {
      console.error("SRA2 | No power ID found");
      return;
    }

    const power = this.actor.items.get(itemId);
    if (!power || power.type !== 'feat') return;

    await this._rollPower(power);
  }

  /**
   * Handle rolling a weapon or spell
   */
  private async _rollWeaponOrSpell(item: any, type: 'weapon' | 'spell' | 'complex-form'): Promise<void> {
    const itemSystem = item.system as any;

    // Check if this is a spell or complex form
    const isComplexForm = type === 'complex-form';
    const isSpell = type === 'spell' || itemSystem.isSpell === true || isComplexForm;
    const spellType = isSpell ? (itemSystem.spellType || 'indirect') : null;

    // Get weapon type and linked skills
    const weaponType = itemSystem.weaponType;
    let weaponLinkedSkill = '';
    let weaponLinkedSpecialization = '';
    let weaponLinkedDefenseSkill = '';
    let weaponLinkedDefenseSpecialization = '';

    if (weaponType && weaponType !== 'custom-weapon') {
      // Pre-defined weapon: get from WEAPON_TYPES
      const weaponStats = WEAPON_TYPES[weaponType as keyof typeof WEAPON_TYPES];
      if (weaponStats) {
        weaponLinkedSkill = weaponStats.linkedSkill || '';
        weaponLinkedSpecialization = weaponStats.linkedSpecialization || '';
        weaponLinkedDefenseSkill = weaponStats.linkedDefenseSkill || '';
        weaponLinkedDefenseSpecialization = weaponStats.linkedDefenseSpecialization || '';
      }
    }

    // Get all RR sources for the item and enrich with featName
    // Pass item's own RR list - all RR in itemSystem.rrList come directly from the weapon/spell itself
    // (enrichFeats doesn't modify itemSystem.rrList, it only creates feat.rrEntries)
    // So we keep ALL RR entries, including those that target skills/specs/attributes
    const itemRRList = (itemSystem.rrList || []).map((rrEntry: any) => ({
      ...rrEntry,
      featName: item.name  // Add featName (the item name itself)
    }));

    // For spells, force specific skills
    let finalAttackSkill = weaponLinkedSkill || itemSystem.linkedAttackSkill || '';
    let finalAttackSpec = weaponLinkedSpecialization || itemSystem.linkedAttackSpecialization || '';
    let finalDefenseSkill = weaponLinkedDefenseSkill || itemSystem.linkedDefenseSkill || '';
    let finalDefenseSpec = weaponLinkedDefenseSpecialization || itemSystem.linkedDefenseSpecialization || '';

    if (isSpell) {
      if (isComplexForm) {
        // Complex form: force skill to technomancer slug
        finalAttackSkill = SKILL_SLUGS.TECHNOMANCER;
        const cfSpecType = itemSystem.complexFormSpecializationType || 'formes-complexes';
        const cfSpecMap: Record<string, string> = {
          'formes-complexes': 'Spé: Formes complexes',
          'compilation': 'Spé: Compilation',
          'decompilation': 'Spé: Décompilation'
        };
        finalAttackSpec = cfSpecMap[cfSpecType] || 'Spé: Formes complexes';
      } else {
        // Spell: force attack skill to sorcery slug
        finalAttackSkill = SKILL_SLUGS.SORCERY;
        const spellSpecType = itemSystem.spellSpecializationType || 'combat';
        const spellSpecMap: Record<string, string> = {
          'combat': 'Spé: Sorts de combat',
          'detection': 'Spé: Sorts de détection',
          'health': 'Spé: Sorts de santé',
          'illusion': 'Spé: Sorts d\'illusion',
          'manipulation': 'Spé: Sorts de manipulation',
          'counterspell': 'Spé: Contresort'
        };
        finalAttackSpec = spellSpecMap[spellSpecType] || 'Spé: Sorts de combat';
      }

      if (spellType === 'direct') {
        // Direct spell / instantaneous form: no defense
        finalDefenseSkill = '';
        finalDefenseSpec = '';
      } else {
        // Indirect spell / maintained form: force defense to athletics slug
        finalDefenseSkill = SKILL_SLUGS.ATHLETICS;
        finalDefenseSpec = 'spec_ranged-defense';
      }
    }

    // Find actor's skill and specialization using unified helper
    const spellSpecType = isSpell ? (itemSystem.spellSpecializationType || 'combat') : undefined;

    // Determine default attribute. Derive it from the weapon's linked skill slug
    // (world/compendium data or canonical map) so it is correct whether or not the
    // actor owns the skill. If the skill IS owned, findAttackSkillAndSpec still uses
    // the skill item's own linkedAttribute in priority.
    let defaultAttribute: string;
    if (isComplexForm) {
      defaultAttribute = 'logic';
    } else if (isSpell) {
      defaultAttribute = 'willpower';
    } else {
      defaultAttribute = SheetHelpers.getDefaultAttributeForSkill(finalAttackSkill) || 'strength';
    }

    const skillSpecResult = SheetHelpers.findAttackSkillAndSpec(
      this.actor,
      finalAttackSpec,
      finalAttackSkill,
      {
        isSpell,
        spellSpecType,
        defaultAttribute,
        lookupBySlug: true
      }
    );

    const attackSkillName = skillSpecResult.skillName;
    const attackSkillLevel = skillSpecResult.skillLevel;
    const attackSpecName = skillSpecResult.specName;
    const attackSpecLevel = skillSpecResult.specLevel;
    const attackLinkedAttribute = skillSpecResult.linkedAttribute;

    // Calculate final damage value (base + bonus)
    // For spells, damage value is calculated differently
    let finalDamageValue: string;

    if (isSpell) {
      if (spellType === 'direct') {
        finalDamageValue = '0';
      } else {
        const willpower = (this.actor.system as any).attributes?.willpower || 1;
        finalDamageValue = willpower.toString();
      }
    } else {
      const baseDamageValue = itemSystem.damageValue || '0';
      let damageValueBonus = itemSystem.damageValueBonus || 0;

      // Add bonus from active feats that match the weapon's type
      // This applies to all weapons, including adept power weapons
      const weaponType = itemSystem.weaponType || '';
      const activeFeats = this.actor.items.filter((item: any) =>
        item.type === 'feat' &&
        item.system.active === true &&
        item.system.weaponDamageBonus > 0 &&
        item.system.weaponTypeBonus === weaponType
      );

      activeFeats.forEach((activeFeat: any) => {
        damageValueBonus += activeFeat.system.weaponDamageBonus || 0;
      });

      // Limit total bonus to 2 maximum
      damageValueBonus = Math.min(damageValueBonus, 2);

      // Calculate final numeric damage value (resolved with actor attributes)
      const actorAttributes = (this.actor.system as any)?.attributes || {};
      const finalNumericDamage = SheetHelpers.calculateFinalNumericDamageValue(
        baseDamageValue,
        actorAttributes,
        damageValueBonus
      );
      finalDamageValue = finalNumericDamage.toString();
    }

    // Calculate attack pool with all RR sources using unified helper
    const poolResult = SheetHelpers.calculateAttackPool(
      this.actor,
      skillSpecResult,
      itemRRList,
      item.name
    );
    const allRRSources = poolResult.allRRSources;

    // Debug: Log the values being passed to roll dialog
    console.log('SRA2 | _rollWeaponOrSpell - Values passed to roll dialog:', {
      itemName: item.name,
      itemRating: itemSystem.rating || 0,
      skillName: attackSkillName,
      skillLevel: attackSkillLevel,
      specName: attackSpecName,
      specLevel: attackSpecLevel,
      linkedAttackSkill: finalAttackSkill,
      linkedAttackSpecialization: finalAttackSpec
    });

    DiceRoller.handleRollRequest({
      itemType: type,
      weaponType: weaponType,
      itemName: item.name,
      itemId: item.id,
      itemRating: itemSystem.rating || 0,
      itemActive: itemSystem.active,

      // Merged linked skills
      linkedAttackSkill: finalAttackSkill,
      linkedAttackSpecialization: finalAttackSpec,
      linkedDefenseSkill: finalDefenseSkill,
      linkedDefenseSpecialization: finalDefenseSpec,
      linkedAttribute: attackLinkedAttribute,

      // Weapon properties
      isWeaponFocus: itemSystem.isWeaponFocus || false,
      damageValue: finalDamageValue,  // FINAL damage value (base + bonus, or VOL for indirect spells, or 0 for direct spells)
      damageType: isComplexForm
        ? 'matrix'  // Complex forms deal matrix damage
        : (isSpell && spellType === 'direct'
          ? 'mental'  // Direct spells deal mental damage
          : (itemSystem.damageType || 'physical')),  // Use weapon's damageType, default to physical
      // For spells, all ranges are "ok"
      meleeRange: isSpell ? 'ok' : (itemSystem.meleeRange || 'none'),
      shortRange: isSpell ? 'ok' : (itemSystem.shortRange || 'none'),
      mediumRange: isSpell ? 'ok' : (itemSystem.mediumRange || 'none'),
      longRange: isSpell ? 'ok' : (itemSystem.longRange || 'none'),

      // Attack skill/spec from actor (based on weapon links)
      skillName: attackSkillName,
      skillLevel: attackSkillLevel,
      specName: attackSpecName,
      specLevel: attackSpecLevel,

      // Actor information
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name || '',

      // RR List (merged: item RR + skill/spec/attribute RR)
      rrList: allRRSources,

      // Spell-specific properties
      spellType: isSpell ? spellType : undefined,  // 'direct' or 'indirect' for spells
      isSpellDirect: isSpell && spellType === 'direct',  // Flag for direct spells (no defense)

      // Essence penalty flags
      isMagicRoll: !isComplexForm && (isSpell || (itemSystem.isMagic === true)),
      isHealingRoll: !isComplexForm && isSpell && (itemSystem.spellSpecializationType === 'health'),
      isTechnomancerRoll: isComplexForm,
    });
  }

  /**
   * Handle rolling a power
   */
  private async _rollPower(power: any): Promise<void> {
    const powerSystem = power.system as any;

    // Get linked attack and defense skills
    const linkedAttackSkill = powerSystem.linkedAttackSkill || '';
    const linkedAttackSpec = powerSystem.linkedAttackSpecialization || '';
    const linkedDefenseSkill = powerSystem.linkedDefenseSkill || '';
    const linkedDefenseSpec = powerSystem.linkedDefenseSpecialization || '';

    // Get all RR sources for the power
    const rawPowerRRList = powerSystem.rrList || [];
    const powerRRList = rawPowerRRList.map((rrEntry: any) => ({
      ...rrEntry,
      featName: power.name
    }));

    // Determine default attribute from the linked skill slug (falls back to strength)
    const defaultAttribute = SheetHelpers.getDefaultAttributeForSkill(linkedAttackSkill) || 'strength';

    // Find attack skill/spec using unified helper (used for the dice roll)
    const attackSkillSpecResult = SheetHelpers.findAttackSkillAndSpec(
      this.actor,
      linkedAttackSpec,
      linkedAttackSkill,
      { defaultAttribute }
    );

    // Calculate dice pool with all RR sources using unified helper
    const poolResult = SheetHelpers.calculateAttackPool(
      this.actor,
      attackSkillSpecResult,
      powerRRList,
      power.name
    );
    const allRRSources = poolResult.allRRSources;

    // Calculate damage value (base + bonus)
    const baseDamageValue = powerSystem.damageValue || '0';
    let damageValueBonus = powerSystem.damageValueBonus || 0;

    // Limit total bonus to 2 maximum
    damageValueBonus = Math.min(damageValueBonus, 2);

    // Calculate final numeric damage value (resolved with actor attributes)
    const actorAttributes = (this.actor.system as any)?.attributes || {};
    const finalNumericDamage = SheetHelpers.calculateFinalNumericDamageValue(
      baseDamageValue,
      actorAttributes,
      damageValueBonus
    );
    const finalDamageValue = finalNumericDamage.toString();

    DiceRoller.handleRollRequest({
      itemType: 'power',
      itemName: power.name,
      itemId: power.id,
      itemRating: powerSystem.rating || 0,
      itemActive: powerSystem.active,

      // Attack skill/spec (used for the dice roll)
      skillName: attackSkillSpecResult.skillName,
      skillLevel: attackSkillSpecResult.skillLevel,
      specName: attackSkillSpecResult.specName,
      specLevel: attackSkillSpecResult.specLevel,
      linkedAttribute: attackSkillSpecResult.linkedAttribute,

      // Merged linked skills (for attack/defense)
      linkedAttackSkill: linkedAttackSkill,
      linkedAttackSpecialization: linkedAttackSpec,
      linkedDefenseSkill: linkedDefenseSkill,
      linkedDefenseSpecialization: linkedDefenseSpec,

      // Weapon properties
      damageValue: finalDamageValue,
      meleeRange: powerSystem.meleeRange || 'none',
      shortRange: powerSystem.shortRange || 'none',
      mediumRange: powerSystem.mediumRange || 'none',
      longRange: powerSystem.longRange || 'none',

      // Actor information
      actorId: this.actor.id ?? undefined,
      actorUuid: this.actor.uuid,
      actorName: this.actor.name || '',

      // RR List
      rrList: allRRSources,

      // Mark as power
      isPower: true
    });
  }

  /**
   * Handle creating a new feat from search
   */
  private async _onCreateNewFeat(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();

    const button = event.currentTarget as HTMLButtonElement;
    const featName = button.dataset.featName;

    if (!featName) return;

    // Get the feat type from the selector
    const selector = button.parentElement?.querySelector('.feat-type-selector, .feat-type-selector-inline') as HTMLSelectElement;
    const featType = selector ? selector.value : 'equipment';

    // Capitalize first letter of each word
    const formattedName = featName
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');

    // Create the new feat with default values
    const featData = {
      name: formattedName,
      type: 'feat',
      system: {
        description: '',
        rating: 0,
        cost: 'free-equipment',
        active: true,
        featType: featType,
        rrType: [],
        rrValue: [],
        rrTarget: [],
        bonusLightDamage: 0,
        bonusSevereDamage: 0,
        bonusPhysicalThreshold: 0,
        bonusMentalThreshold: 0,
        bonusAnarchy: 0,
        essenceCost: 0
      }
    } as any;

    // Add the feat to the actor
    const createdItems = await this.actor.createEmbeddedDocuments('Item', [featData]) as any;

    if (createdItems && createdItems.length > 0) {
      const newFeat = createdItems[0] as any;

      // Clear the search input and hide results
      const sheetEl = this.element instanceof HTMLElement ? this.element : (this.element as any)?.[0] as HTMLElement;
      const searchInput = sheetEl?.querySelector('.feat-search-input') as HTMLInputElement;
      if (searchInput) {
        searchInput.value = '';
      }

      const resultsDiv = sheetEl?.querySelector('.feat-search-results') as HTMLElement;
      if (resultsDiv) {
        resultsDiv.style.display = 'none';
      }

      // Open the feat sheet for editing
      if (newFeat && newFeat.sheet) {
        setTimeout(() => {
          newFeat.sheet.render(true);
        }, DELAYS.SHEET_RENDER);
      }

      ui.notifications?.info(game.i18n!.format('SRA2.FEATS.FEAT_CREATED', { name: formattedName }));
    }
  }

  /**
   * Handle switching between sheet types (V1 <-> V2)
   */
  private async _onSwitchSheet(event: Event): Promise<void> {
    event.preventDefault();

    // Dynamic import to avoid circular dependency (character-sheet ↔ character-sheet-v2)
    const { CharacterSheetV2 } = await import('./character-sheet-v2.js');

    // Determine target sheet class based on current sheet type
    const isV2 = this instanceof CharacterSheetV2;

    // Store actor reference and close current sheet
    const actor = this.actor;
    await this.close();

    // Create a new sheet instance with the target class
    // Use CharacterSheet if currently V2, otherwise use CharacterSheetV2
    const targetSheetClass = isV2 ? CharacterSheet : CharacterSheetV2;
    const newSheet = new targetSheetClass(actor);

    // Reopen the sheet with the new class
    setTimeout(() => {
      newSheet.render(true);
    }, DELAYS.SHEET_RENDER);
  }
}

