/**
 * Data model for Metatype items
 * Metatypes define maximum values for character attributes
 */
export class MetatypeDataModel extends foundry.abstract.TypeDataModel<any, Item> {
  static override defineSchema(): any {
    const fields = foundry.data.fields;
    
    return {
      description: new fields.HTMLField({
        required: true,
        initial: ""
      }),
      gmDescription: new fields.HTMLField({
        required: false,
        initial: "",
        label: "SRA2.GM_DESCRIPTION"
      }),
      maxStrength: new fields.NumberField({
        required: true,
        initial: 4,
        min: 1,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.MAX_STRENGTH"
      }),
      maxAgility: new fields.NumberField({
        required: true,
        initial: 4,
        min: 1,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.MAX_AGILITY"
      }),
      maxWillpower: new fields.NumberField({
        required: true,
        initial: 4,
        min: 1,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.MAX_WILLPOWER"
      }),
      maxLogic: new fields.NumberField({
        required: true,
        initial: 4,
        min: 1,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.MAX_LOGIC"
      }),
      maxCharisma: new fields.NumberField({
        required: true,
        initial: 4,
        min: 1,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.MAX_CHARISMA"
      }),
      anarchyBonus: new fields.NumberField({
        required: true,
        initial: 0,
        min: 0,
        max: 10,
        integer: true,
        label: "SRA2.METATYPES.ANARCHY_BONUS"
      }),
      // Sees heat: warm tokens and the scenery in the dark (trolls, dwarves)
      thermographicVision: new fields.BooleanField({
        required: true,
        initial: false,
        label: "SRA2.VISION.THERMOGRAPHIC"
      }),
      // Amplifies light: sees in the dark unless the scene is in total darkness (elves, orks)
      lowLightVision: new fields.BooleanField({
        required: true,
        initial: false,
        label: "SRA2.VISION.LOW_LIGHT"
      }),
      reference: new fields.StringField({
        required: false,
        initial: "",
        label: "SRA2.REFERENCE"
      })
    };
  }

  override prepareDerivedData(): void {
    // Metatypes don't have a cost, they're character features
    // No derived data needed for now
  }
}

