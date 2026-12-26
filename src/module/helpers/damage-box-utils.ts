/**
 * Damage Box Utilities for SRA2
 *
 * Pure functions for operating on damage box arrays (light[] and severe[]).
 * Extracted from combat-helpers.ts to eliminate triple duplication across
 * ICE / vehicle / character damage application.
 *
 * These functions mutate the array in-place and return a boolean indicating
 * whether the application succeeded, so callers can handle overflow.
 */

/**
 * Fill the first empty (false) slot in a damage box array.
 * Mutates the array in place.
 *
 * @returns true if a slot was found and filled, false if all slots are already full (overflow)
 */
export function fillFirstEmptyBox(boxes: boolean[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    if (!boxes[i]) {
      boxes[i] = true;
      return true;
    }
  }
  return false;
}

/**
 * Check whether all boxes in an array are filled.
 */
export function allBoxesFull(boxes: boolean[]): boolean {
  return boxes.length > 0 && boxes.every((b) => b === true);
}

/**
 * Count the number of filled (true) boxes.
 */
export function countFilledBoxes(boxes: boolean[]): number {
  return boxes.filter(Boolean).length;
}

/**
 * Reset all boxes in an array to false (clear all damage of a severity).
 * Returns a new array, does not mutate.
 */
export function clearBoxes(boxes: boolean[]): boolean[] {
  return boxes.map(() => false);
}

/**
 * Does this actor carry at least one severe wound?
 */
export function hasSevereWound(actor: any): boolean {
  const severe = actor?.system?.damage?.severe;
  return Array.isArray(severe) && severe.some((wound: boolean) => wound === true);
}

/**
 * Does a severe wound force this actor's rolls to disadvantage? Not while the
 * wound is ignored (Stim patch and the like): `ignored` is the choice made for
 * the roll at hand, and defaults to the one stored on the actor.
 */
export function isSevereWoundPenaltyActive(actor: any, ignored?: boolean): boolean {
  if (!hasSevereWound(actor)) return false;
  return !(ignored ?? actor?.system?.ignoreSevereWound === true);
}

/**
 * Does this change of an actor's severe wound boxes leave none checked?
 * (False for a change that does not touch them.) Once healed, a wound is no
 * longer ignored: the next one counts again.
 */
export function clearsSevereWounds(severeChange: unknown): boolean {
  return Array.isArray(severeChange) && !severeChange.some(Boolean);
}
