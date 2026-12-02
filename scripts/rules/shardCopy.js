/**
 * Saving a mailed shard into a character's inventory: what the copy is (Discord, 2026-12-02).
 * @file scripts/rules/shardCopy.js
 * @module night-city-messenger
 *
 * A shard attached to mail is usually a world item the player has no rights on. "Save to inventory"
 * puts a COPY on the character: their own item with its OWN journal holding every entry. A snapshot,
 * not a window (the Admin archive copies are windows; see archiveShardsToItems): destroying, editing
 * or corrupting the saved copy never touches the original, and the GM editing the original never
 * changes the copy.
 *
 * The copy keeps the shard's locks, integrity damage and this character's progress through them
 * (their session, the decrypted flag), so it opens exactly as the mailed one did for them. It does
 * NOT carry anything that can be used twice: an unclaimed Eddies entry arrives claimed, a bank
 * account arrives drained, and a program (payload or malware) arrives SPENT — `copySpent`, no
 * charges, not uploadable. The money and the programs stay usable on the original. `copySpent` is
 * its own flag, never `executed` / `deployed`: those reveal a disguised program, and a copy must not
 * blow a trojan's cover. Each character saves a given shard once (`savedBy` on the original). A GM is
 * held by neither rule.
 *
 * Every copied entry gets a NEW entry id (`messageId`). The GM's content writes find an entry by that
 * id across every journal (SiphonFlow `_findPayloadPage`), so a copy sharing the original's id could
 * take a claim meant for the original, or the other way round.
 *
 * Pure: no Foundry calls. DataShardService runs the writes. Sim: dev/tools/sims/test-shard-save.mjs.
 */

import { MODULE_ID, CONTENT_TYPES } from '../utils/constants.js';
import { shardTerm as T, withArticle } from '../utils/shardTerm.js';

/** What a refused save says, by code (saveStatus / the relay). */
export function saveRefusal(code) {
  const one = T('one', 'lower');
  switch (code) {
    case 'off': return `Your GM has switched off saving ${T('shortMany', 'lower')} from mail.`;
    case 'no-actor': return `Open the inbox of a character to save the ${one} to.`;
    case 'not-owner': return 'You can only save to a character you own.';
    case 'not-shard': return `That is not ${withArticle(one)}.`;
    case 'destroyed': return `That ${one} has been wiped. There is nothing left to save.`;
    case 'own': return `That ${one} is already in this character's inventory.`;
    case 'saved': return `A copy of that ${one} is already in this character's inventory.`;
    case 'once': return `This character has saved that ${one} before. Ask your GM for another copy.`;
    case 'no-gm': return 'No GM is connected. Saving needs your GM online; try again then.';
    case 'timeout': return 'Your GM did not answer in time. Try again.';
    case 'gone': return `That ${one} no longer exists where it was sent from. Ask your GM.`;
    case 'refused': return `You can only save ${withArticle(one)} that was mailed to you, into your own character.`;
    default: return `The ${one} could not be saved.`;
  }
}

/** Content types that are programs: they arrive spent on a copy. */
export const PROGRAM_TYPES = Object.freeze([CONTENT_TYPES.PAYLOAD, CONTENT_TYPES.MALWARE]);

/**
 * A journal page's data for the copy: a fresh entry id, and anything a click could use again spent.
 * @param {object} page a page's toObject()
 * @param {{newId?: (oldId: string) => string}} [o] newId: the copy's entry id (required for real copies; see the file note)
 * @returns {object} the same object, changed in place
 */
export function copyPageData(page, { newId = null } = {}) {
  const f = page?.flags?.[MODULE_ID];
  if (!f) return page;
  if (newId && f.messageId) f.messageId = newId(f.messageId);
  const cd = f.contentData;
  if (!cd || typeof cd !== 'object') return page;
  if (f.contentType === CONTENT_TYPES.EDDIES && !cd.claimed) {
    f.contentData = { ...cd, claimed: true, claimedBy: null, copied: true };
  } else if (f.contentType === CONTENT_TYPES.BANKING && !cd.siphoned) {
    f.contentData = { ...cd, siphoned: true, copied: true };
  } else if (PROGRAM_TYPES.includes(f.contentType)) {
    // Spent, but not run: `executed` / `deployed` would reveal a disguised program's real face.
    f.contentData = { ...cd, copySpent: true, charges: 0, uploadable: false };
  }
  return page;
}

/** Is this a program on a saved copy (it cannot run, deploy or upload)? */
export const isCopySpent = (cd) => !!cd?.copySpent;

/**
 * The item data for the copy, from the original's toObject().
 * @param {object} src the original item's toObject()
 * @param {object} o
 * @param {object} o.state the original's state (defaults filled in)
 * @param {string} o.actorId the character receiving the copy
 * @param {string} o.journalId the copy's own journal
 * @param {{uuid:string, name:string, messageId?:string|null, at:string}} o.from where it was saved from
 * @returns {object}
 */
export function copyItemData(src, { state = {}, actorId, journalId, from }) {
  const data = { ...src, flags: { ...(src.flags || {}) } };
  for (const k of ['_id', 'folder', 'sort', 'ownership', '_stats']) delete data[k];
  const f = { ...(data.flags[MODULE_ID] || {}) };
  const session = state.sessions?.[actorId];
  // Only this character's progress goes along; the GM's override session and everyone else's stay behind.
  f.state = { ...state, sessions: session ? { [actorId]: session } : {}, destroyed: false };
  f.journalId = journalId;
  f.savedFrom = { uuid: from.uuid, name: from.name || '', messageId: from.messageId || null, at: from.at };
  delete f.shardArchive;   // a copy is never a window on someone else's journal
  delete f.savedBy;        // who saved the ORIGINAL is the original's business
  data.flags[MODULE_ID] = f;
  return data;
}
