/**
 * Signal per scene — the one rule (2026-12-29, Aegaeon: "stronger in one scene than another").
 * @file scripts/utils/sceneSignal.js
 * @module night-city-messenger
 *
 * A network has ONE number of its own (`signalStrength`), its DEFAULT. A scene may set its own level for it, in the
 * scene flag `networkSignal` { [networkId]: 0-100 }. No entry = the default, so a world that never sets one is unchanged.
 * 0 = the network does not reach the scene. Pure; NetworkService.signalFor is the way in for everything with a world.
 */

export const SIGNAL_FLAG = 'networkSignal';
/** What a network with no number of its own counts as. */
export const FALLBACK_SIGNAL = 75;

/** Any number → a whole 0..100. */
export const clampSignal = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

/** The network's own number: its default signal. */
export function defaultSignal(network) {
  const v = network?.signalStrength;
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? FALLBACK_SIGNAL : clampSignal(v);
}

/**
 * The level a scene sets for a network, or null when it follows the default.
 * @param {object|null} levels  the scene's `networkSignal` flag
 * @param {string} networkId
 * @returns {number|null}
 */
export function ownSignal(levels, networkId) {
  const v = levels?.[networkId];
  return typeof v === 'number' && Number.isFinite(v) ? clampSignal(v) : null;
}

/** The signal a network has on a scene: the scene's own level, else the network's default. */
export function resolveSignal(levels, network) {
  return ownSignal(levels, network?.id) ?? defaultSignal(network);
}
