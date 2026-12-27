/**
 * Augmented reality (AR) vision on the canvas.
 *
 * A character that is connected to the Matrix (in AR, or in VR) sees which
 * of the tokens in view are connected equipment, what could be reached from
 * the Matrix: vehicles and drones, devices (cameras, locks…), servers and
 * ICE, and the characters that carry wireless gear (cyberware, a cyberdeck)
 * and are connected themselves. Such a token keeps its picture, with a glowing
 * outline and scanlines over it.
 *
 * It only marks tokens the user already sees: nothing shows through walls or
 * in the dark. A character that goes offline or disconnects loses the
 * overlay, and its own gear stops showing to others. Bioware has no wireless
 * link, and technomancers are not equipment: neither shows.
 *
 * Like the astral plane, it is computed client-side from the tokens the user
 * looks through, and nothing is stored on tokens. Looking at the astral
 * plane comes first: its auras replace the tokens' pictures.
 */

import { ASTRAL_AURA_VERTEX, currentViewers, debounceWithMaxWait, isAstralFormToken, perceivesAstral } from './astral-vision.js';

declare const canvas: any;
declare const game: any;
declare const Hooks: any;
declare const PIXI: any;

const SYSTEM_ID = 'sra2';
/** World setting: connected characters see connected equipment on the canvas */
const SETTING_AR_VISION = 'arVision';

/** Connection modes in which a character is on the Matrix */
export const ONLINE_CONNECTION_MODES = ['ar', 'cold-sim', 'hot-sim'];
/** Actor types that are Matrix entities by nature */
const MATRIX_ACTOR_TYPES = ['vehicle', 'ice', 'server'];
/** Feat types that are wireless gear carried by a character */
const WIRELESS_FEAT_TYPES = ['cyberware', 'cyberdeck'];

/** Colour of the overlay (the cyan of the interface) */
const AR_COLOR = [0.1, 0.9, 1.0];
/** Room left around a token for its outline, in screen pixels */
const AR_FILTER_PADDING = 16;
const AR_ANIMATION_SPEED = 1.5;

/**
 * Is this actor on the Matrix? A character in AR or in VR, a device with its
 * wireless link on; vehicles, drones, servers and ICE always are.
 */
export function isMatrixConnected(actor: any): boolean {
  if (!actor) return false;
  if (MATRIX_ACTOR_TYPES.includes(actor.type)) return true;
  if (actor.type === 'device') return actor.system?.connected === true;
  if (actor.type === 'character') return ONLINE_CONNECTION_MODES.includes(actor.system?.connectionMode ?? 'ar');
  return false;
}

/** Does this character carry wireless gear? Active cyberware (not bioware) or an active cyberdeck. */
export function hasWirelessGear(actor: any): boolean {
  return (actor?.items ?? []).some((i: any) =>
    i.type === 'feat' &&
    WIRELESS_FEAT_TYPES.includes(i.system?.featType) &&
    i.system.active !== false &&
    i.system.isBioware !== true);
}

/** Does this token look at the world through augmented reality? (Not an astral form: it is not on the Matrix.) */
export function seesAR(token: any): boolean {
  return !isAstralFormToken(token) && isMatrixConnected(token?.actor);
}

/**
 * Is this token connected equipment, as seen in AR? What is on the Matrix;
 * for a character, only one that carries wireless gear.
 */
export function isConnectedEquipment(token: any): boolean {
  const actor = token?.actor;
  if (isAstralFormToken(token) || !isMatrixConnected(actor)) return false;
  return actor.type !== 'character' || hasWirelessGear(actor);
}

/** World setting: is AR vision shown on the canvas? */
function isARVisionEnabled(): boolean {
  try {
    return game.settings?.get(SYSTEM_ID, SETTING_AR_VISION) !== false;
  } catch (err) {
    return true;
  }
}

/**
 * Does the user currently look through augmented reality? Through at least
 * one connected token, and through none that looks at the astral plane.
 */
export function isARVisionActive(viewers: any[]): boolean {
  if (!isARVisionEnabled()) return false;
  return viewers.some(seesAR) && !viewers.some(perceivesAstral);
}

/* -------------------------------------------- */
/*  Look                                        */
/* -------------------------------------------- */

/**
 * Fragment shader of connected equipment seen in AR: the token keeps its
 * picture, slightly tinted, under scanlines that slide down it and a band of
 * light that sweeps it now and then, with a glowing outline that pulses
 * slowly.
 */
const AR_FRAGMENT = `
precision mediump float;
varying vec2 vTextureCoord;
uniform sampler2D uSampler;
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform vec3 glowColor;
uniform float time;
uniform float zoom;
uniform float tokenAlpha;

const float PI = 3.14159265359;
const float DIST = 5.0;
const float ANGLES = 10.0;

float inside(vec2 uv) {
  return step(3.5, step(inputClamp.x, uv.x) + step(inputClamp.y, uv.y) + step(uv.x, inputClamp.z) + step(uv.y, inputClamp.w));
}
// The picture as if the token were opaque: its own opacity (a hidden token
// is half transparent for the GM…) comes baked in the input
vec4 opaque(vec2 uv) {
  return min(texture2D(uSampler, uv) / tokenAlpha, 1.0) * inside(uv);
}
float shapeAlpha(vec2 uv) {
  return opaque(uv).a;
}

void main(void) {
  vec2 px = inputSize.zw * zoom;
  vec2 uv = vTextureCoord;
  vec4 src = opaque(uv);

  // How much of the shape lies around this pixel (1 deep inside, 0 far away)
  float near = 0.0;
  for (float i = 0.0; i < ANGLES; i++) {
    float angle = i * 2.0 * PI / ANGLES;
    vec2 dir = vec2(cos(angle), sin(angle)) * px * 1.2;
    for (float d = 1.0; d <= DIST; d++) {
      near += (DIST - d + 1.0) * smoothstep(0.5, 1.0, shapeAlpha(uv + dir * d));
    }
  }
  near /= ANGLES * DIST * (DIST + 1.0) / 2.0;

  float pulse = 0.78 + 0.22 * sin(time * 1.7);

  // Scanlines a few pixels apart, sliding down, and a band of light that
  // sweeps the picture every few seconds
  float y = vTextureCoord.y * inputSize.y / zoom;
  float scan = 0.5 + 0.5 * sin(y * PI / 2.5 - time * 3.0);
  float band = fract(time * 0.22) * 1.6 - 0.3;
  float sweep = 1.0 - smoothstep(0.0, 0.07, abs(vTextureCoord.y / max(inputClamp.w, 0.0001) - band));

  vec3 rgb = src.a > 0.0 ? src.rgb / src.a : vec3(0.0);
  vec3 body = mix(rgb, rgb * 0.8 + glowColor * 0.3, 0.3 + 0.2 * scan);
  // Brighter towards the outline, and under the sweeping band
  float rim = 1.0 - smoothstep(0.5, 1.0, near);
  body += glowColor * (0.55 * rim * pulse + 0.35 * sweep);

  // Glowing outline around the shape
  float halo = near * (1.0 - smoothstep(0.35, 1.0, src.a)) * 2.6 * pulse;
  halo = min(1.0 - src.a, halo);

  // The whole look, outline included, takes the opacity of the token back
  gl_FragColor = (vec4(body * src.a, src.a) + vec4(glowColor * halo, halo)) * tokenAlpha;
}`;

/**
 * Opacity of the object a filter is applied to, as the shader needs it: never
 * so low that dividing by it blows up (such a token cannot be seen anyway).
 */
export function getFilterTargetAlpha(target: { worldAlpha?: number } | null | undefined): number {
  const alpha = Number(target?.worldAlpha);
  if (!Number.isFinite(alpha)) return 1;
  return Math.min(1, Math.max(0.05, alpha));
}

let arFilter: any = null;

/** The filter drawing connected equipment, shared by every token (PIXI is not available at import time) */
function getARFilter(): any {
  if (arFilter) return arFilter;
  class ARVisionFilter extends PIXI.Filter {
    constructor() {
      super(ASTRAL_AURA_VERTEX, AR_FRAGMENT, { glowColor: AR_COLOR, time: 0, zoom: 1, tokenAlpha: 1 });
      (this as any).padding = AR_FILTER_PADDING;
    }

    apply(filterManager: any, input: any, output: any, clearMode: any, currentState?: any): void {
      const uniforms = (this as any).uniforms;
      // Keep the outline the same size on the map whatever the zoom
      uniforms.zoom = Math.min(2, Math.max(0.35, canvas.stage?.worldTransform?.d ?? 1));
      uniforms.time = canvas.photosensitiveMode ? 0 : ((canvas.app.ticker.lastTime / 1000) * AR_ANIMATION_SPEED) % 3600;
      // The filter is shared: each token brings its own opacity
      uniforms.tokenAlpha = getFilterTargetAlpha(currentState?.target);
      filterManager.applyFilter(this, input, output, clearMode);
    }
  }
  arFilter = new ARVisionFilter();
  return arFilter;
}

/** Mark a token as connected equipment, or restore its normal look */
function setARMark(token: any, marked: boolean): void {
  const mesh = token.mesh;
  if (!mesh) return;
  const filters: any[] = mesh.filters ?? [];
  if (!marked) {
    if (arFilter && filters.includes(arFilter)) mesh.filters = filters.filter(f => f !== arFilter);
    return;
  }
  const filter = getARFilter();
  // First in the chain: Foundry's own filters apply to the marked picture
  if (!filters.includes(filter)) mesh.filters = [filter, ...filters];
}

/** Recompute which tokens show as connected equipment for the current user */
export function refreshARVision(): void {
  if (!canvas?.ready) return;
  const active = isARVisionActive(currentViewers());
  for (const token of canvas.tokens.placeables) {
    // Only what is plainly seen: not a token made out through a detection
    // mode (a heat signature in the dark…), which has a look of its own
    setARMark(token, active && token.visible && !token.detectionFilter && isConnectedEquipment(token));
  }
}

/* -------------------------------------------- */
/*  Settings and hooks                          */
/* -------------------------------------------- */

/**
 * Delayed refresh: token visibility is only up to date once Foundry has
 * finished its own perception update.
 */
const scheduleARRefresh = debounceWithMaxWait(() => refreshARVision(), 50, 150);

/** Register the world setting of AR vision (call during init) */
export function registerARVisionSettings(): void {
  game.settings.register(SYSTEM_ID, SETTING_AR_VISION, {
    name: 'SRA2.SETTINGS.AR_VISION.TITLE',
    hint: 'SRA2.SETTINGS.AR_VISION.DESC',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
    onChange: () => scheduleARRefresh(),
  });
}

/** Register hooks (call once at startup) */
export function registerARVisionHooks(): void {
  // Who looks, and what is in view
  for (const hook of ['canvasReady', 'sightRefresh', 'controlToken', 'createToken', 'deleteToken']) {
    Hooks.on(hook, () => scheduleARRefresh());
  }
  Hooks.on('refreshToken', (_token: any, flags: any) => {
    if (flags?.refreshVisibility || flags?.refreshMesh) scheduleARRefresh();
  });
  // Going online or offline, switching a device on or off, leaving for the astral plane
  Hooks.on('updateActor', (_actor: any, changes: any) => {
    const system = changes?.system;
    if (system?.connectionMode !== undefined || system?.connected !== undefined || system?.astralState !== undefined) {
      scheduleARRefresh();
    }
  });
  // Wireless gear is a matter of feats: one added, removed or toggled
  const onItemChange = (item: any) => {
    if (item.parent?.documentName === 'Actor' && item.type === 'feat') scheduleARRefresh();
  };
  Hooks.on('createItem', onItemChange);
  Hooks.on('updateItem', onItemChange);
  Hooks.on('deleteItem', onItemChange);
}
