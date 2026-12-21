// test-phone-ice-book — Aegaeon 2026-12-21, on a payphone as a player:
// (1) a contact still behind ICE showed its name AND number in the booth's Book (and so in Speed dial, the Agent's
//     Calls → Contacts, a call screen from them, a voicemail notice, the call log, the Contacts window's Call button);
// (2) "contacts in groups don't display": the Book lists only contacts that carry a number, so a group member saved
//     with no number never showed, with nothing on screen to say why. The Book now says how many it left out.
// Drives the REAL phoneBook / contactsWithoutNumber / shownOther / savedContactFor / bookHtml / CallHud._other.
// Run: node dev/tools/sims/test-phone-ice-book.mjs
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'url';
import { createMockWorld } from './lib/world.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const imp = (p) => import(pathToFileURL(`${ROOT}/${p}`).href);
const read = (p) => fs.readFileSync(`${ROOT}/${p}`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m); } };
const M = 'night-city-messenger';
const quietInfo = console.info; console.info = () => {};

const ICE = { id: 'ice1', name: 'Mr. Blue Eyes', phone: '+72 NC WAT-0777', encrypted: true, masterContactId: 'mbe' };
const JUDY = { id: 'k1', name: 'Judy', phone: '+72 NC WAT-0142' };
const CREW = { id: 'k2', name: 'Crewmate (no number)', phone: '' };
const CREW2 = { id: 'k3', name: 'Another crewmate', phone: '' };
const ICE_NONUM = { id: 'ice2', name: 'Locked, no number', phone: '', encrypted: true };

const world = await createMockWorld({
  users: [{ id: 'gm1', name: 'GM', isGM: true }, { id: 'p1', name: 'Aegaeon' }],
  actors: [{ id: 'v', name: 'V', type: 'character', owners: ['p1'], flags: { [M]: {
    contacts: [JUDY, ICE, CREW, CREW2, ICE_NONUM],
    contactGroups: [{ id: 'g1', name: 'Crew', members: [{ email: '', name: CREW.name, hint: {} }] }],
  } } }],
  realSettings: true,
});
const PN = await imp('scripts/utils/phoneNumbering.js');
globalThis.game.nightcity = {
  callService: { enabled: true, get homeCode() { return PN.defaultNumberContext(); }, get numberContext() { return PN.defaultNumberContext(); }, lines: () => ({}), numberForContact: (c) => c?.phone || '' },
  masterContactService: { getContact: (id) => (id === 'mbe' ? { id, name: 'Mr. Blue Eyes', email: 'mbe@nowhere.net' } : null), getByActorId: () => null },
};

// ═══ 1. the rule ═══
ok(PN.iceLocked(ICE) && !PN.iceLocked(JUDY) && !PN.iceLocked(null), 'iceLocked = the contact still carries encrypted');
const callFromIce = { number: ICE.phone, name: 'Mr. Blue Eyes', contactId: 'mbe' };
ok(PN.savedContactFor([ICE], callFromIce) === null, 'savedContactFor never matches a locked contact (by number)');
ok(PN.savedContactFor([ICE], { contactId: 'mbe', number: '' }) === null, '…nor by its directory link');
ok(PN.savedContactFor([ICE], callFromIce, { includeLocked: true })?.id === 'ice1', 'includeLocked still finds it ("you already hold this one")');
ok(PN.savedContactFor([{ ...ICE, encrypted: false }], callFromIce)?.id === 'ice1', 'after the breach (encrypted:false) it matches again');

// ═══ 2. the Book (payphone + Agent Calls) ═══
const T = await imp('scripts/ui/MessageViewer/callsTab.js');
const book = await world.as('p1', () => T.phoneBook({ actorId: 'v' }));
ok(book.length === 1 && book[0].name === 'Judy', 'the Book lists Judy only: the locked contact is gone, number-less ones are not listed');
ok(!JSON.stringify(book).includes('Blue Eyes') && !JSON.stringify(book).includes('0777'), 'neither the locked name nor its number is anywhere in the book');
const missing = await world.as('p1', () => T.contactsWithoutNumber('v'));
ok(missing === 2, `two contacts have no number (the locked one is not counted, so its existence is not hinted): got ${missing}`);
ok(T.contactsWithoutNumber(null) === 0 && T.contactsWithoutNumber('nobody') === 0, 'no character: nothing missing');

// ═══ 3. the booth's touchscreen markup ═══
const B = await imp('scripts/ui/Calls/boothMarkup.js');
const html = B.bookHtml(book, { noNumber: missing });
ok(html.includes('Judy') && !html.includes('Blue Eyes') && !html.includes('0777'), 'the Book screen shows Judy, not the locked contact');
ok(html.includes('2 contacts have no number.'), 'the Book says how many contacts it left out');
ok(B.bookHtml(book, { noNumber: 1 }).includes('1 contact has no number.'), 'singular wording');
ok(!B.bookHtml(book).includes('no number'), 'nothing to say when every contact has a number');
ok(B.bookHtml([], { noNumber: 3 }).includes('No numbers in your Agent.') && B.bookHtml([], { noNumber: 3 }).includes('3 contacts have no number.'), 'an empty book still explains why');
const speed = B.speedHtml(book);
ok(!speed.includes('Blue Eyes') && !speed.includes('0777'), 'Speed dial never shows the locked contact');

// ═══ 4. a call log row / voicemail from the locked contact ═══
const contacts = game.actors.get('v').getFlag(M, 'contacts');
const row = await world.as('p1', () => T.shownOther({ other: callFromIce }, book, PN.defaultNumberContext(), contacts));
ok(row.name !== 'Mr. Blue Eyes' && !row.known, `a call from the locked contact names no one (got "${row.name}")`);
ok(row.saved === true, '…and offers no Save (they already hold the contact; saving would make a duplicate)');
const judyRow = await world.as('p1', () => T.shownOther({ other: { number: JUDY.phone } }, book, PN.defaultNumberContext(), contacts));
ok(judyRow.name === 'Judy' && judyRow.known, 'Judy still reads as Judy');

// ═══ 5. the real call screen ═══
const { CallHud } = await imp('scripts/ui/Calls/CallHud.js');
const hud = { service: { homeCode: null }, _gmView: false, _savedFor: CallHud.prototype._savedFor };
const scr = await world.as('p1', () => CallHud.prototype._other.call(hud, { from: callFromIce, to: { actorId: 'v' } }, 'callee'));
ok(!scr.known && scr.name === ICE.phone, `the call screen shows only the number, as for a stranger (got "${scr.name}")`);

// ═══ 6. wiring guards ═══
const booth = read('scripts/ui/Calls/PayphoneBooth.js');
ok(/this\._noNumber = contactsWithoutNumber\(/.test(booth) && /bookHtml\(this\._book, \{ noNumber: this\._noNumber/.test(booth), 'the booth counts the missing contacts and hands the count to the Book');
const tab = read('scripts/ui/MessageViewer/callsTab.js');
ok(/noNumber: n, noNumberOne/.test(tab) && /contactsWithoutNumber\(viewer\.actorId\)/.test(tab), 'the Agent Calls tab uses the same count (locked contacts no longer counted as "no number")');
const cm = read('scripts/ui/ContactManager/ContactManagerApp.js');
ok(/contact\._callNumber = calls\?\.enabled && !contact\.encrypted \?/.test(cm), 'the Contacts window gives a locked contact no Call button (its title carried the number)');

console.info = quietInfo;
console.log(`test-phone-ice-book: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
