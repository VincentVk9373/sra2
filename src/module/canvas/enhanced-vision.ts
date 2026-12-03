/**
 * Enhanced vision on the canvas: thermographic and low-light vision.
 *
 * A metatype grants one of them (thermographic for trolls and dwarves,
 * low-light for elves and orks), and so can an active feat (cybereyes,
 * goggles, a trait, a power). On a scene with token vision, a token whose
 * character has:
 * - thermographic vision sees the heat signature of warm tokens (living
 *   beings, vehicles and drones) that stand in the dark, as long as nothing
 *   blocks its line of sight. Such a token shows as a false-colour heat
 *   shape, not as its usual picture. It also makes out the scenery in the
 *   dark, in cold, dim tones (world setting, on by default). What is cold
 *   (ICE, astral forms) stays hidden in the dark;
 * - low-light vision amplifies the light there is: as long as the scene is
 *   not in total darkness (darkness level below 1), it sees the scenery and
 *   the tokens that stand in the dark, without colours. In total darkness it
 *   has nothing to amplify, and only brightens the dim light around light
 *   sources.
 * Either way what is lit is seen normally, and a door seen in the dark can
 * be opened.
 *
 * Nothing is stored on tokens: it all follows the character's metatype and
 * feats. Each vision is also a regular detection mode and a regular vision
 * mode, that a GM can give to any token in its configuration. A token whose
 * vision mode was set by hand keeps it: only the detection is added.
 */

import { ASTRAL_AURA_VERTEX, debounceWithMaxWait, isAstralFormToken, requestCutout } from './astral-vision.js';

declare const foundry: any;
declare const canvas: any;
declare const CONFIG: any;
declare const CONST: any;
declare const game: any;
declare const Hooks: any;
declare const PIXI: any;
declare const ui: any;

const SYSTEM_ID = 'sra2';
/** Ids of the detection mode and of the vision mode of each vision */
export const THERMOGRAPHIC_ID = 'sra2Thermographic';
export const LOW_LIGHT_ID = 'sra2LowLight';
/** World setting: thermographic vision also shows the scenery in the dark */
const SETTING_SCENERY = 'thermographicScenery';
/** Name under which the heat signature asks for the cut-out figure of a disc token */
const CUTOUT_REASON = 'heat';

export type EnhancedVision = 'thermographic' | 'lowLight';

/** Checkbox of each vision, on metatypes and on feats */
const VISION_FIELDS: Record<EnhancedVision, string> = {
  thermographic: 'thermographicVision',
  lowLight: 'lowLightVision',
};

/** Feat types that can grant a vision: implants, gear, traits and powers */
export const VISION_FEAT_TYPES = ['trait', 'cyberware', 'equipment', 'power', 'adept-power'];

/** Actor types that give off heat: living beings, and the engine of vehicles and drones */
const WARM_ACTOR_TYPES = ['character', 'vehicle'];

/** Scene darkness level from which there is no light left to amplify */
const TOTAL_DARKNESS = 1;

/**
 * Look of the scenery seen by its heat alone: no colour, cold tint, dim.
 * (Vision source values, the same a token configuration would hold.)
 */
const SCENERY_LOOK = { color: '#4050ff', attenuation: 0, brightness: -0.6, saturation: -1, contrast: 0.3 };

/**
 * Look of what low-light vision shows in the dark: no colour, and dimmer as
 * the scene gets darker (brightness at darkness levels 0 and 1).
 */
const LOW_LIGHT_LOOK = { color: null, attenuation: 0, saturation: -1, contrast: 0 };
const LOW_LIGHT_BRIGHTNESS = [0, -0.5];

/** Room left around a token for the glow of its heat signature, in screen pixels */
const HEAT_FILTER_PADDING = 20;
/** Speed of the shimmer of heat signatures */
const HEAT_ANIMATION_SPEED = 1.5;

/** Does this actor have this vision? From its metatype, or from one of its active feats. */
export function hasEnhancedVision(actor: any, vision: EnhancedVision): boolean {
  const field = VISION_FIELDS[vision];
  return (actor?.items ?? []).some((i: any) => {
    if (i.system?.[field] !== true) return false;
    if (i.type === 'metatype') return true;
    return i.type === 'feat' && VISION_FEAT_TYPES.includes(i.system.featType) && i.system.active !== false;
  });
}

export function hasThermographicVision(actor: any): boolean {
  return hasEnhancedVision(actor, 'thermographic');
}

export function hasLowLightVision(actor: any): boolean {
  return hasEnhancedVision(actor, 'lowLight');
}

/**
 * Does this token give off heat? Living beings and vehicles do; ICE and
 * tokens that are on the astral plane only do not.
 */
export function hasHeatSignature(token: any): boolean {
  const actor = token?.actor;
  if (!actor || !WARM_ACTOR_TYPES.includes(actor.type)) return false;
  return !isAstralFormToken(token);
}

/** Does this token look through its character's thermographic vision? (Not an astral form: it has no eyes.) */
export function seesHeat(token: any): boolean {
  return hasThermographicVision(token?.actor) && !isAstralFormToken(token);
}

/** Does this token look through its character's low-light vision? (Not an astral form: it has no eyes.) */
export function seesInLowLight(token: any): boolean {
  return hasLowLightVision(token?.actor) && !isAstralFormToken(token);
}

/** Darkness level of the viewed scene, from 0 (daylight) to 1 (total darkness) */
function darknessLevel(): number {
  const level = Number(canvas?.environment?.darknessLevel ?? canvas?.scene?.environment?.darknessLevel ?? 0);
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

/** Is there some light left on the scene for low-light vision to amplify? */
export function hasAmbientLight(): boolean {
  return darknessLevel() < TOTAL_DARKNESS;
}

/** World setting: does thermographic vision also show the scenery in the dark? */
function showsScenery(): boolean {
  try {
    return game.settings?.get(SYSTEM_ID, SETTING_SCENERY) !== false;
  } catch (err) {
    return true;
  }
}

/**
 * The vision through which this token looks at the scenery, if any. Only
 * when its vision mode was left to the default: one chosen by hand is kept.
 * With both visions, low-light comes first wherever it works (it shows more
 * than heat does); thermographic vision takes over in total darkness.
 */
export function getInnateSight(token: any): EnhancedVision | null {
  if ((token?.document?.sight?.visionMode ?? 'basic') !== 'basic') return null;
  const lowLight = seesInLowLight(token);
  if (lowLight && hasAmbientLight()) return 'lowLight';
  if (seesHeat(token) && showsScenery()) return 'thermographic';
  return lowLight ? 'lowLight' : null;
}

/** Does this token see the scenery in the dark, as far as its line of sight goes? */
export function seesSceneryInTheDark(token: any): boolean {
  const sight = getInnateSight(token);
  return sight === 'thermographic' || (sight === 'lowLight' && hasAmbientLight());
}

/* -------------------------------------------- */
/*  Heat signature look                         */
/* -------------------------------------------- */

/**
 * Fragment shader of a heat signature: the token's picture is replaced by a
 * false-colour shape, white-hot at its core and cooling towards its outline,
 * with a faint glow around it.
 */
const HEAT_FRAGMENT = `
precision mediump float;
varying vec2 vTextureCoord;
uniform sampler2D uSampler;
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform float time;

const float PADDING = ${HEAT_FILTER_PADDING}.0;
const float PI = 3.14159265359;
const float DIST = 6.0;
const float ANGLES = 10.0;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float inside(vec2 uv) {
  return step(3.5, step(inputClamp.x, uv.x) + step(inputClamp.y, uv.y) + step(uv.x, inputClamp.z) + step(uv.y, inputClamp.w));
}
float shapeAlpha(vec2 uv) {
  return texture2D(uSampler, uv).a * inside(uv);
}

// Thermal camera palette, from the coolest to the hottest
vec3 heatColor(float t) {
  vec3 c = mix(vec3(0.18, 0.03, 0.42), vec3(0.74, 0.06, 0.5), smoothstep(0.0, 0.25, t));
  c = mix(c, vec3(0.96, 0.2, 0.12), smoothstep(0.2, 0.45, t));
  c = mix(c, vec3(1.0, 0.56, 0.06), smoothstep(0.4, 0.65, t));
  c = mix(c, vec3(1.0, 0.9, 0.32), smoothstep(0.6, 0.85, t));
  return mix(c, vec3(1.0, 1.0, 0.9), smoothstep(0.85, 1.0, t));
}

void main(void) {
  // Work at the scale of the token, whatever its size on screen: the filter
  // area is the token plus the padding of the filter on each side
  float size = max(16.0, min(inputSize.x, inputSize.y) - 2.0 * PADDING);
  vec2 px = inputSize.zw * min(size / 64.0, 2.0);
  vec2 uv = vTextureCoord;
  vec4 src = texture2D(uSampler, uv) * inside(uv);

  // How much of the shape lies around this pixel (1 deep inside, 0 far away)
  float near = 0.0;
  for (float i = 0.0; i < ANGLES; i++) {
    float angle = i * 2.0 * PI / ANGLES;
    vec2 dir = vec2(cos(angle), sin(angle)) * px * 1.5;
    for (float d = 1.0; d <= DIST; d++) {
      near += (DIST - d + 1.0) * smoothstep(0.5, 1.0, shapeAlpha(uv + dir * d));
    }
  }
  near /= ANGLES * DIST * (DIST + 1.0) / 2.0;

  // Hottest at the core of the body, cooler towards its outline; the lines
  // of the drawing show as differences of temperature, and the warmth
  // shimmers slowly
  vec3 rgb = src.a > 0.0 ? src.rgb / src.a : vec3(0.0);
  float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
  vec2 np = vTextureCoord * inputSize.xy / (size / 6.0);
  float shimmer = noise(np * 0.6 + vec2(time * 0.15, -time * 0.1));
  float heat = 0.33 + 0.52 * smoothstep(0.5, 1.0, near) + 0.3 * (lum - 0.5) + 0.12 * (shimmer - 0.5);
  vec3 body = heatColor(clamp(heat, 0.0, 1.0));

  // Warm air around the shape
  float halo = near * (1.0 - smoothstep(0.35, 1.0, src.a)) * 0.9;
  halo = min(1.0 - src.a, halo);

  gl_FragColor = vec4(body * src.a, src.a) + vec4(heatColor(0.1) * halo, halo);
}`;

let heatFilter: any = null;

/** The filter drawing heat signatures, shared by every token (PIXI is not available at import time) */
function getHeatFilter(): any {
  if (heatFilter) return heatFilter;
  class HeatSignatureFilter extends PIXI.Filter {
    constructor() {
      super(ASTRAL_AURA_VERTEX, HEAT_FRAGMENT, { time: 0 });
      (this as any).padding = HEAT_FILTER_PADDING;
    }

    apply(filterManager: any, input: any, output: any, clearMode: any): void {
      const uniforms = (this as any).uniforms;
      uniforms.time = canvas.photosensitiveMode ? 0 : ((canvas.app.ticker.lastTime / 1000) * HEAT_ANIMATION_SPEED) % 3600;
      filterManager.applyFilter(this, input, output, clearMode);
    }
  }
  heatFilter = new HeatSignatureFilter();
  return heatFilter;
}

/** Is this token currently shown as a heat signature? */
function showsAsHeat(token: any): boolean {
  return !!heatFilter && token.visible && token.detectionFilter === heatFilter;
}

/* -------------------------------------------- */
/*  Detection                                   */
/* -------------------------------------------- */

/**
 * Detection given by a character's own visions, tested when Foundry's
 * visibility test found nothing: as far as the line of sight goes. Low-light
 * comes first: a token it shows is seen plainly, not as a heat signature.
 */
const INNATE_DETECTIONS: Array<{ id: string; sees: (token: any) => boolean }> = [
  { id: LOW_LIGHT_ID, sees: seesInLowLight },
  { id: THERMOGRAPHIC_ID, sees: seesHeat },
];

/** Active vision sources of the tokens the current user looks through that match a condition */
function viewerSources(condition: (token: any) => boolean): any[] {
  return canvas.effects?.visionSources?.filter((source: any) => source.active && condition(source.object)) ?? [];
}

/**
 * Was this token only kept hidden by Foundry's visibility test? (And not
 * because it is hidden from the user for another reason, which an enhanced
 * vision must not override.)
 */
function failedVisibilityTestOnly(token: any): boolean {
  if (!canvas.visibility?.tokenVision) return false;
  if (token.isPreview || token._preview?._previewType === 'config') return false;
  if (token.document.hidden && !game.user?.isGM) return false;
  if (token.layer?.active && token.document.visible && ui.placeables?.isEntryVisible(token) === false) return false;
  return true;
}

/**
 * The detection mode through which a token of the current user sees this
 * one, thanks to its character's own visions. (A detection mode set on the
 * viewer's token itself is tested by Foundry.)
 */
function getInnateDetection(target: any): any {
  let config: any = null;
  for (const { id, sees } of INNATE_DETECTIONS) {
    const mode = CONFIG.Canvas.detectionModes[id];
    if (!mode) continue;
    const sources = viewerSources(viewer => sees(viewer) && !(id in (viewer.document?.detectionModes ?? {})));
    if (sources.length === 0) continue;
    config ??= canvas.visibility._createVisibilityTestConfig(
      target.document.getVisibilityTestPoints(), { tolerance: 0, object: target });
    const settings = { id, enabled: true, range: Infinity };
    if (sources.some((source: any) => mode.testVisibility(source, settings, config))) return mode;
  }
  return null;
}

/**
 * Register the detection modes, the vision modes and the canvas classes of
 * enhanced vision (call during init, after the astral canvas classes).
 * Each subclass behaves exactly like its parent unless such a vision is involved.
 */
export function registerEnhancedVisionCanvasClasses(): void {
  const { DetectionMode, VisionMode } = foundry.canvas.perception;

  // Thermographic detection: warm tokens in line of sight, lit or not
  class ThermographicDetectionMode extends DetectionMode {
    static getDetectionFilter(): any {
      return getHeatFilter();
    }

    _canDetect(visionSource: any, target: any, level: any): boolean {
      if (!super._canDetect(visionSource, target, level)) return false;
      return hasHeatSignature(target);
    }
  }
  CONFIG.Canvas.detectionModes[THERMOGRAPHIC_ID] = new (ThermographicDetectionMode as any)({
    id: THERMOGRAPHIC_ID,
    label: 'SRA2.VISION.THERMOGRAPHIC',
    type: DetectionMode.DETECTION_TYPES.SIGHT,
  });

  // Low-light detection: any token in line of sight, unless the scene is in total darkness
  class LowLightDetectionMode extends DetectionMode {
    _canDetect(visionSource: any, target: any, level: any): boolean {
      return hasAmbientLight() && super._canDetect(visionSource, target, level);
    }
  }
  CONFIG.Canvas.detectionModes[LOW_LIGHT_ID] = new (LowLightDetectionMode as any)({
    id: LOW_LIGHT_ID,
    label: 'SRA2.VISION.LOW_LIGHT',
    type: DetectionMode.DETECTION_TYPES.SIGHT,
  });

  // Thermographic vision mode: the scenery in the dark, by its heat alone. Lights are seen normally.
  CONFIG.Canvas.visionModes[THERMOGRAPHIC_ID] = new VisionMode({
    id: THERMOGRAPHIC_ID,
    label: 'SRA2.VISION.THERMOGRAPHIC',
    lighting: {
      background: { visibility: VisionMode.LIGHTING_VISIBILITY.REQUIRED },
    },
    vision: {
      darkness: { adaptive: false },
      defaults: SCENERY_LOOK,
    },
  });

  // Low-light vision mode: what is in the dark without colours, and dim light as bright as bright light
  CONFIG.Canvas.visionModes[LOW_LIGHT_ID] = new VisionMode({
    id: LOW_LIGHT_ID,
    label: 'SRA2.VISION.LOW_LIGHT',
    lighting: {
      levels: { [VisionMode.LIGHTING_LEVELS.DIM]: VisionMode.LIGHTING_LEVELS.BRIGHT },
      background: { visibility: VisionMode.LIGHTING_VISIBILITY.REQUIRED },
    },
    vision: {
      darkness: { adaptive: false },
      defaults: { ...LOW_LIGHT_LOOK, color: undefined, brightness: LOW_LIGHT_BRIGHTNESS[0] },
    },
  });

  // Token: seen through an enhanced vision when nothing else shows it, and
  // looking at the scenery through its own
  const BaseToken = CONFIG.Token.objectClass;
  class EnhancedVisionToken extends BaseToken {
    get isVisible(): boolean {
      const visible = super.isVisible;
      if (visible || !failedVisibilityTestOnly(this)) return visible;
      const mode = getInnateDetection(this);
      if (!mode) return false;
      (this as any).detectionFilter = mode.constructor.getDetectionFilter() ?? null;
      return true;
    }

    _getVisionSourceData(): any {
      const data = super._getVisionSourceData();
      const sight = getInnateSight(this);
      if (!sight) return data;
      // The token's own sight range is left alone: it still decides which
      // tokens are plainly seen in the dark. Only the view of the scenery
      // reaches as far as the line of sight.
      const reach = Math.max(data.radius ?? 0, canvas.dimensions.maxR);
      if (sight === 'thermographic') return { ...data, ...SCENERY_LOOK, visionMode: THERMOGRAPHIC_ID, radius: reach };
      const [bright, dark] = LOW_LIGHT_BRIGHTNESS as [number, number];
      return {
        ...data,
        ...LOW_LIGHT_LOOK,
        brightness: bright + (dark - bright) * darknessLevel(),
        visionMode: LOW_LIGHT_ID,
        // Nothing to amplify in total darkness
        radius: hasAmbientLight() ? reach : data.radius,
      };
    }
  }
  CONFIG.Token.objectClass = EnhancedVisionToken;

  // Door control: a door seen in the dark through an enhanced vision can be used
  const BaseDoorControl = CONFIG.Canvas.doorControlClass;
  class EnhancedVisionDoorControl extends BaseDoorControl {
    get isVisible(): boolean {
      if (super.isVisible) return true;
      const wall = (this as any).wall;
      if (wall.document.door === CONST.WALL_DOOR_TYPES.SECRET && !game.user?.isGM) return false;
      const sources = viewerSources(seesSceneryInTheDark);
      if (sources.length === 0) return false;
      // Same test points as Foundry: one on each side of the door
      const ray = wall.toRay();
      const [x, y] = wall.midpoint;
      const [dx, dy] = [-ray.dy, ray.dx];
      const t = 3 / (Math.abs(dx) + Math.abs(dy));
      const points = [{ x: x + t * dx, y: y + t * dy }, { x: x - t * dx, y: y - t * dy }];
      return points.some(p => sources.some((source: any) => source.shape?.contains(p.x, p.y)));
    }
  }
  CONFIG.Canvas.doorControlClass = EnhancedVisionDoorControl;
}

/* -------------------------------------------- */
/*  Settings and hooks                          */
/* -------------------------------------------- */

/**
 * Recompute what every token sees and how it shows, after an enhanced vision
 * changed somewhere. Each token rebuilds its vision source: Foundry's own
 * vision refresh keeps the look the source was created with.
 */
function refreshEnhancedVision(): void {
  if (!canvas?.ready) return;
  for (const token of canvas.tokens.placeables) {
    token.initializeVisionSource();
    token.renderFlags.set({ refreshVisibility: true });
  }
  canvas.perception.update({ refreshVision: true });
}

/** Register the world settings of enhanced vision (call during init) */
export function registerEnhancedVisionSettings(): void {
  game.settings.register(SYSTEM_ID, SETTING_SCENERY, {
    name: 'SRA2.SETTINGS.THERMOGRAPHIC_SCENERY.TITLE',
    hint: 'SRA2.SETTINGS.THERMOGRAPHIC_SCENERY.DESC',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
    onChange: () => refreshEnhancedVision(),
  });
}

/** Register hooks (call once at startup) */
export function registerEnhancedVisionHooks(): void {
  // A disc token seen by its heat shows its cut-out figure, not a hot disc
  Hooks.on('refreshToken', (token: any, flags: any) => {
    if (!flags?.refreshVisibility && !flags?.refreshMesh) return;
    requestCutout(token, CUTOUT_REASON, showsAsHeat(token));
  });
  // Visions follow metatypes and feats: one added, removed or edited changes
  // what its character sees
  const onItemChange = (item: any) => {
    if (item.parent?.documentName !== 'Actor') return;
    if (item.type === 'metatype' || item.type === 'feat') refreshEnhancedVision();
  };
  Hooks.on('createItem', onItemChange);
  Hooks.on('updateItem', onItemChange);
  Hooks.on('deleteItem', onItemChange);
  // Low-light vision follows the darkness of the scene, which changes
  // gradually: recompute once it has settled, and regularly on the way
  let lastDarkness: number | null = null;
  const scheduleRefresh = debounceWithMaxWait(() => refreshEnhancedVision(), 100, 500);
  Hooks.on('initializeCanvasEnvironment', () => {
    const darkness = darknessLevel();
    if (darkness === lastDarkness) return;
    lastDarkness = darkness;
    if (canvas?.ready && canvas.tokens?.placeables.some((token: any) => token.vision && seesInLowLight(token))) scheduleRefresh();
  });
}
