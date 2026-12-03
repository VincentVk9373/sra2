import { Migration } from "./migration.mjs";

// Metatype names (all languages, normalized) that have an enhanced vision
const VISION_METATYPE_NAMES = {
  thermographicVision: [
    'Troll', 'Trollin', 'Тролль',
    'Nain', 'Naine', 'Dwarf', 'Zwerg', 'Zwergin', 'Дварф', 'Дворф', 'Гном',
  ],
  lowLightVision: [
    'Elfe', 'Elf', 'Elfin', 'Эльф',
    'Ork', 'Orc', 'Orque', 'Orkin', 'Орк',
  ],
};

/**
 * Migration 14.6.0: enhanced vision of existing metatypes.
 *
 * Thermographic and low-light vision (14.6.0) read two new checkboxes on
 * metatypes. The metatypes of the system compendiums have them checked
 * (thermographic for trolls and dwarves, low-light for elves and orks); the
 * copies already owned by characters are recognised here by their name and
 * get them too. A metatype that already has a vision checked is left alone.
 * World actors, unlinked tokens placed on scenes, world items and world
 * compendiums are updated. System and module compendiums are not touched.
 */
export class Migration_14_6_0 extends Migration {
  get code() {
    return "migration-14.6.0";
  }

  get version() {
    return "14.6.0";
  }

  _normalize(text) {
    if (!text) return '';
    return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  }

  _matches(name, names) {
    const normalized = this._normalize(name);
    return names.some(n => this._normalize(n) === normalized);
  }

  /** Metatype updates: check the vision matching the metatype's name */
  _computeMetatypeUpdates(items) {
    const updates = [];
    for (const item of items) {
      if (item.type !== 'metatype') continue;
      // A vision already checked: the metatype was set up by hand
      if (item.system?.thermographicVision || item.system?.lowLightVision) continue;
      for (const [field, names] of Object.entries(VISION_METATYPE_NAMES)) {
        if (!this._matches(item.name, names)) continue;
        updates.push({ _id: item.id, [`system.${field}`]: true });
        break;
      }
    }
    return updates;
  }

  async _migrateEmbedded(owner, label) {
    const updates = this._computeMetatypeUpdates(owner.items);
    if (updates.length > 0) {
      await owner.updateEmbeddedDocuments('Item', updates);
      console.log(`SRA2 | Migration 14.6.0: enhanced vision given to ${label}`);
    }
    return updates.length;
  }

  async migrate() {
    console.log("SRA2 | Starting migration 14.6.0: thermographic and low-light vision of metatypes");
    let total = 0;

    // World actors
    for (const actor of game.actors) {
      total += await this._migrateEmbedded(actor, `actor "${actor.name}"`);
    }

    // Unlinked tokens placed on scenes: a metatype their token overrides is
    // their own copy (the others follow the actor migrated above)
    for (const scene of game.scenes) {
      for (const token of scene.tokens) {
        if (token.actorLink) continue;
        try {
          if (token.actor) total += await this._migrateEmbedded(token.actor, `token "${token.name}" (scene "${scene.name}")`);
        } catch (e) {
          console.warn(`SRA2 | Migration 14.6.0: failed on token "${token.name}" (scene "${scene.name}")`, e);
        }
      }
    }

    // World items
    const worldUpdates = this._computeMetatypeUpdates(game.items);
    if (worldUpdates.length > 0) await Item.updateDocuments(worldUpdates);
    total += worldUpdates.length;

    // World compendiums (system and module compendiums are left to their package)
    for (const pack of game.packs) {
      if (pack.metadata?.packageType !== 'world') continue;
      if (pack.documentName !== 'Item' && pack.documentName !== 'Actor') continue;
      const wasLocked = pack.locked;
      if (wasLocked) await pack.configure({ locked: false });
      try {
        const documents = await pack.getDocuments();
        if (pack.documentName === 'Actor') {
          for (const actor of documents) {
            total += await this._migrateEmbedded(actor, `compendium actor "${actor.name}"`);
          }
        } else {
          const packUpdates = this._computeMetatypeUpdates(documents);
          if (packUpdates.length > 0) await Item.updateDocuments(packUpdates, { pack: pack.collection });
          total += packUpdates.length;
        }
      } catch (e) {
        console.warn(`SRA2 | Migration 14.6.0: failed on pack "${pack.title}"`, e);
      } finally {
        if (wasLocked) await pack.configure({ locked: true });
      }
    }

    console.log(`SRA2 | Migration 14.6.0 complete — ${total} metatype(s) updated`);
  }
}
