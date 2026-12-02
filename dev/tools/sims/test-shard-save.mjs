// Sim: Save a mailed shard to inventory (Discord, 2026-12-02: "is there an easy way to download the shard to a
// character's inventory from within Messenger?").
//   rules     copyPageData gives every entry a fresh id and spends what a click could use twice (eddies claimed,
//             bank drained, programs copySpent / no charges / not uploadable, a disguise never blown); copyItemData keeps only this
//             character's session, points at the copy's own journal, records where it came from
//   status    saveStatus: ok / own / saved / once / off / destroyed / not-shard / no-actor; a GM skips once + off
//   GM save   the copy is the character's own item with its OWN journal of copied entries; the original and its
//             journal are untouched except `savedBy`; a second save is refused; two at once make one copy;
//             a failed item write deletes the half-made journal
//   relay     a player asks the GM (SHARD_SAVE_REQUEST → SHARD_SAVE_RESULT through gmRequest); the GM refuses a
//             character the sender does not own and a shard that is not in mail they can read
//   wiring    both templates, the viewer action, the socket handler, the setting and its layout row
// Drives the REAL DataShardService / shardAccess / gmRequest on the shared mock world.
import { readFileSync } from 'fs';
import { pathToFileURL, fileURLToPath } from 'url';
import { createMockWorld } from './lib/world.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const imp = (p) => import(pathToFileURL(`${ROOT}/${p}`).href);
const read = (p) => readFileSync(`${ROOT}/${p}`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : (fail++, console.error('FAIL:', name)); };
const tick = () => new Promise((r) => setTimeout(r, 0));
const MID = 'night-city-messenger';

const shardFlags = (journalId, extra = {}) => ({
  [MID]: {
    isDataShard: true, journalId,
    config: { encrypted: true, encryptionMode: 'shard', encryptionType: 'ICE', encryptionDC: 15 },
    state: { decrypted: false, sessions: { a1: { hackAttempts: 2, hackedLayers: ['login'] }, a2: { hackAttempts: 1 }, 'gm-override': { loggedIn: true } } },
    original: { name: 'Chip', img: 'chip.webp' },
    ...extra,
  },
});
const page = (id, contentType, contentData) => ({ id, name: id, ownership: { default: -1 }, flags: { [MID]: { type: 'shard-message', messageId: `m-${id}`, contentType, contentData } } });
const mailPage = (id, atts) => ({ id, name: id, ownership: { default: -1 }, flags: { [MID]: { messageId: id, attachments: atts } } });

const world = await createMockWorld({
  users: [{ id: 'gm1', name: 'GM', isGM: true }, { id: 'p1', name: 'Rache' }, { id: 'p2', name: 'Kofi' }],
  actors: [
    { id: 'a1', name: 'Juno', type: 'character', owners: ['p1'], ownership: { default: 0, p1: 3 }, items: [] },
    { id: 'a2', name: 'Mara', type: 'character', owners: ['p2'], ownership: { default: 0, p2: 3 }, items: [] },
  ],
  items: [
    { id: 'i1', name: 'Data Shard: Ledger', img: 'ledger.webp', folder: 'fold', ownership: { default: 0 }, flags: shardFlags('js') },
    { id: 'i2', name: 'Data Shard: Unmailed', flags: shardFlags('js2') },
    { id: 'i3', name: 'Data Shard: Wiped', flags: shardFlags('js3', { state: { destroyed: true, sessions: {} } }) },
    { id: 'plain', name: 'Gum' },
  ],
  journals: [
    { id: 'js', name: 'Ledger — Shard', ownership: { default: 2 }, flags: { [MID]: { type: 'data-shard' } }, pages: [
      page('pe', 'eddies', { amount: 500 }),
      page('pb', 'banking', { balance: 9000 }),
      page('pc', 'eddies', { amount: 50, claimed: true, claimedBy: 'zz' }),
      page('pn', 'note', { text: 'hello' }),
      page('pp', 'payload', { name: 'ICEPICK.EXE', charges: 3, uploadable: true, effect: { type: 'scanner' } }),
      page('pm', 'malware', { name: 'invoice.pdf.exe', deployable: true, disguised: true, disguiseType: 'note', uploadable: true }),
    ] },
    { id: 'js2', name: 'Unmailed — Shard', ownership: { default: 2 }, pages: [] },
    { id: 'inbox1', name: 'Juno — Inbox', ownership: { default: 0, p1: 2 }, flags: { [MID]: { type: 'inbox', actorId: 'a1' } },
      pages: [mailPage('msg1', [{ itemId: 'i1', itemUuid: 'Item.i1', name: 'Ledger' }])] },
    { id: 'inbox2', name: 'Mara — Inbox', ownership: { default: 0, p2: 2 }, flags: { [MID]: { type: 'inbox', actorId: 'a2' } },
      pages: [mailPage('msg2', [{ itemId: 'i1', itemUuid: 'Item.i1', name: 'Ledger' }])] },
  ],
  realSettings: true,
});

// a socket manager: one handler per op (as gmRequest expects) and a log of what was sent
const sm = { handlers: {}, emits: [], register(op, fn) { this.handlers[op] = fn; }, emit(op, d) { this.emits.push({ op, d }); } };
const folders = [];
game.nightcity = {
  socketManager: sm, soundService: { play() {} }, eventBus: { emit() {} },
  messageRepository: { getSubfolderPath: async (p) => { folders.push(p.join('/')); return { id: 'saved-folder' }; }, getShardFolder: async () => ({ id: 'shards' }) },
};

const { SOCKET_OPS, SOCKET_TRUST } = await imp('scripts/utils/constants.js');
const { copyPageData, copyItemData, saveRefusal } = await imp('scripts/rules/shardCopy.js');
const { userHasItemInMail, userCanReachShard } = await imp('scripts/utils/shardAccess.js');
const { payloadCanRun, applyContentIntent } = await imp('scripts/utils/contentIntents.js');
const { DataShardService } = await imp('scripts/services/DataShardService.js');
const svc = new DataShardService();
const gm = world.users.get('gm1'), p1 = world.users.get('p1'), p2 = world.users.get('p2');
const asUser = (u) => { game.user = u; };
const A1 = () => game.actors.get('a1'), A2 = () => game.actors.get('a2');
const I1 = () => game.items.get('i1');

// ═══ 1. rules ═══
{
  const e = copyPageData({ flags: { [MID]: { contentType: 'eddies', contentData: { amount: 500 } } } });
  ok(e.flags[MID].contentData.claimed === true && e.flags[MID].contentData.amount === 500, 'an unclaimed eddies entry arrives claimed, amount kept');
  const b = copyPageData({ flags: { [MID]: { contentType: 'banking', contentData: { balance: 9 } } } });
  ok(b.flags[MID].contentData.siphoned === true, 'a bank account arrives drained');
  const c = copyPageData({ flags: { [MID]: { contentType: 'eddies', contentData: { amount: 5, claimed: true, claimedBy: 'zz' } } } });
  ok(c.flags[MID].contentData.claimedBy === 'zz' && !c.flags[MID].contentData.copied, 'an eddies entry already claimed is left as it was');
  const n = copyPageData({ flags: { [MID]: { contentType: 'note', contentData: { text: 'x' } } } });
  ok(n.flags[MID].contentData.text === 'x' && !n.flags[MID].contentData.copied, 'other entries are copied as they are');
  ok(copyPageData({ name: 'bare' }).name === 'bare', 'a page with no NCM flags passes through');
  const pl = copyPageData({ flags: { [MID]: { messageId: 'm1', contentType: 'payload', contentData: { charges: 3, uploadable: true } } } }, { newId: (id) => id + '-c' });
  ok(pl.flags[MID].messageId === 'm1-c', 'the entry gets the new id');
  ok(pl.flags[MID].contentData.copySpent === true && pl.flags[MID].contentData.charges === 0 && pl.flags[MID].contentData.uploadable === false, 'a payload arrives spent: no charges, not uploadable');
  ok(!pl.flags[MID].contentData.executed, 'spent is not "executed" (which would blow a disguise)');
  const ml = copyPageData({ flags: { [MID]: { contentType: 'malware', contentData: { deployable: true, disguised: true } } } });
  ok(ml.flags[MID].contentData.copySpent === true && !ml.flags[MID].contentData.deployed && ml.flags[MID].contentData.disguised === true, 'malware arrives spent, not deployed, disguise kept');
  ok(!payloadCanRun(pl.flags[MID].contentData) && payloadCanRun({ charges: 3 }), 'a spent copy cannot run; a fresh program can');
  ok(!payloadCanRun({ copySpent: true }) && !payloadCanRun({ copySpent: true, executed: true, charges: 5 }), 'copySpent beats any charges left');
  const dep = applyContentIntent('malware', { deployable: true, copySpent: true }, { action: 'deploy' }, { actorId: 'a1' });
  ok(dep.ok === false, 'the GM refuses a deploy intent on a spent copy');
  ok(applyContentIntent('malware', { deployable: true }, { action: 'deploy' }, { actorId: 'a1' }).ok === true, 'and still allows one on the original');

  const d = copyItemData({ _id: 'x', folder: 'f', sort: 3, ownership: { default: 0 }, _stats: {}, name: 'S', flags: { [MID]: { journalId: 'old', shardArchive: { sourceId: 'q' }, savedBy: { a9: 't' }, config: { a: 1 } }, other: { keep: 1 } } },
    { state: { decrypted: true, sessions: { a1: { hackAttempts: 2 }, a2: {}, 'gm-override': {} } }, actorId: 'a1', journalId: 'new', from: { uuid: 'Item.i1', name: 'S', messageId: 'msg1', at: 'T' } });
  ok(!('_id' in d) && !('folder' in d) && !('sort' in d) && !('ownership' in d) && !('_stats' in d), 'the copy drops id, folder, sort, ownership and stats');
  ok(d.flags[MID].journalId === 'new' && d.flags[MID].config.a === 1 && d.flags.other.keep === 1, 'the copy points at its own journal and keeps the config and other modules\' flags');
  ok(JSON.stringify(Object.keys(d.flags[MID].state.sessions)) === '["a1"]' && d.flags[MID].state.decrypted === true, 'only this character\'s session goes along; decrypted is kept');
  ok(!d.flags[MID].shardArchive && !d.flags[MID].savedBy, 'never an archive window; the original\'s savedBy stays behind');
  ok(d.flags[MID].savedFrom.uuid === 'Item.i1' && d.flags[MID].savedFrom.messageId === 'msg1', 'the copy records where it came from');
  ok(/GM/.test(saveRefusal('no-gm')) && saveRefusal('weird').length > 0, 'every refusal has words');
}

// ═══ 2. who may copy what ═══
asUser(gm);
ok(userHasItemInMail('p1', I1()) && userHasItemInMail('p2', I1()), 'a shard attached to their mail is in each player\'s mail');
ok(!userHasItemInMail('p1', game.items.get('i2')), 'a shard that was never mailed is not');
ok(userCanReachShard('p1', I1()), 'the reach rule still finds a mailed shard (refactor kept it)');

// ═══ 3. status ═══
asUser(p1);
ok(svc.saveStatus(I1(), A1()).code === 'ok', 'a mailed world shard: ok');
ok(svc.saveStatus(I1(), null).code === 'no-actor', 'no character: no-actor');
ok(svc.saveStatus(game.items.get('plain'), A1()).code === 'not-shard', 'an ordinary item: not-shard');
ok(svc.saveStatus(game.items.get('i3'), A1()).code === 'destroyed', 'a wiped shard: destroyed');

// ═══ 4. a GM saves directly ═══
asUser(gm);
const journalsBefore = game.journal.size;
const r1 = await svc.saveToInventory(I1(), A1(), { messageId: 'msg1' });
ok(r1.success === true, `GM save succeeds (${r1.error || ''})`);
const copy = A1().items.find((i) => i.getFlag(MID, 'savedFrom')?.uuid === 'Item.i1');
ok(!!copy && copy.name === 'Data Shard: Ledger' && copy.img === 'ledger.webp', 'the copy is on the character with the original\'s name and art');
const cj = game.journal.get(copy?.getFlag(MID, 'journalId'));
ok(game.journal.size === journalsBefore + 1 && cj && cj.id !== 'js', 'the copy has its own new journal');
ok(cj?.folder === 'saved-folder' && folders.at(-1) === 'Data Shards/Saved/Juno', 'filed under Data Shards / Saved / the character');
ok(cj?.pages.size === 6, 'every entry was copied');
const origIds = new Set(game.journal.get('js').pages.contents.map((p) => p.flags[MID].messageId));
const copyIds = cj ? cj.pages.contents.map((p) => p.flags[MID].messageId) : [];
ok(copyIds.length === 6 && copyIds.every((id) => !origIds.has(id)) && new Set(copyIds).size === 6, 'every copied entry has a new, unique entry id');
ok(cj?.pages.get('pe')?.flags[MID].messageId.startsWith('m-pe-c-'), 'the new id reads as a copy of the old one');
const cpp = cj?.pages.get('pp')?.flags[MID].contentData, opp = game.journal.get('js').pages.get('pp').flags[MID].contentData;
ok(cpp?.copySpent === true && cpp.charges === 0 && cpp.uploadable === false && opp.charges === 3 && opp.uploadable === true && !opp.copySpent, 'payload: spent on the copy, untouched on the original');
const cpm = cj?.pages.get('pm')?.flags[MID].contentData;
ok(cpm?.copySpent === true && cpm.disguised === true && !cpm.deployed && !game.journal.get('js').pages.get('pm').flags[MID].contentData.copySpent, 'malware: spent on the copy, still disguised, untouched on the original');
const cpe = cj?.pages.get('pe'), ope = game.journal.get('js').pages.get('pe');
ok(cpe?.flags[MID].contentData.claimed === true && !ope.flags[MID].contentData.claimed, 'eddies: spent on the copy, still claimable on the original');
ok(cj?.pages.get('pb')?.flags[MID].contentData.siphoned === true && !game.journal.get('js').pages.get('pb').flags[MID].contentData.siphoned, 'bank: drained on the copy only');
ok(cj?.getFlag(MID, 'linkedItemId') === copy?.id, 'the copy\'s journal names its item');
const cs = copy?.getFlag(MID, 'state');
ok(cs && JSON.stringify(Object.keys(cs.sessions)) === '["a1"]' && cs.sessions.a1.hackAttempts === 2 && cs.decrypted === false, 'the copy keeps the lock and Juno\'s progress, nobody else\'s');
ok(I1().getFlag(MID, 'savedBy')?.a1, 'the original remembers Juno saved it');
ok(I1().getFlag(MID, 'journalId') === 'js' && game.journal.get('js').pages.size === 6, 'the original keeps its journal and entries');
ok(svc.saveStatus(I1(), A1()).code === 'saved', 'status is now saved');
const r1b = await svc.saveToInventory(I1(), A1());
ok(r1b.success === false && r1b.code === 'saved' && A1().items.filter((i) => i.getFlag(MID, 'savedFrom')).length === 1, 'a second save is refused and makes nothing');
ok(svc.saveStatus(copy, A1()).code === 'own', 'the copy itself is already theirs');

// once per character
await copy.delete();
asUser(p1);
ok(svc.saveStatus(I1(), A1()).code === 'once', 'after deleting the copy, a player cannot save it again');
asUser(gm);
ok(svc.saveStatus(I1(), A1()).code === 'ok', 'a GM still can');

// ═══ 5. a player asks the GM ═══
asUser(p2);
const pending = svc.saveToInventory(I1(), A2(), { messageId: 'msg2' });
await tick();
const req = sm.emits.find((e) => e.op === SOCKET_OPS.SHARD_SAVE_REQUEST);
ok(req && req.d.itemUuid === 'Item.i1' && req.d.actorId === 'a2' && req.d.messageId === 'msg2' && req.d.requestId, 'the player sends the request with a request id');
asUser(gm);
const handled = await svc.handleSaveRequest(req.d, 'p2');
ok(handled.success === true, `the GM lands it (${handled.error || ''})`);
asUser(p2);   // the answer arrives on the player's client
sm.handlers[SOCKET_OPS.SHARD_SAVE_RESULT]({ ...handled, requestId: req.d.requestId, userId: 'p2' }, 'gm1');
const r2 = await pending;
ok(r2.success === true && A2().items.some((i) => i.getFlag(MID, 'savedFrom')?.uuid === 'Item.i1'), 'the player gets the answer and the copy is on Mara');

// a forged answer from a player is ignored
asUser(p1);
const pend2 = svc.saveToInventory(game.items.get('i2'), A1());
await tick();
const req2 = sm.emits.filter((e) => e.op === SOCKET_OPS.SHARD_SAVE_REQUEST).at(-1);
let settled = false; pend2.then(() => { settled = true; });
sm.handlers[SOCKET_OPS.SHARD_SAVE_RESULT]({ success: true, requestId: req2?.d.requestId }, 'p2');
await tick();
ok(req2 && !settled, 'an answer from a player is not taken as the GM\'s');
sm.handlers[SOCKET_OPS.SHARD_SAVE_RESULT]({ success: false, code: 'once', requestId: req2?.d.requestId }, 'gm1');
await pend2;

// refusals on the GM side
asUser(gm);
const notMine = await svc.handleSaveRequest({ itemUuid: 'Item.i1', actorId: 'a2' }, 'p1');
ok(notMine.code === 'refused', 'a character the sender does not own: refused');
const notMailed = await svc.handleSaveRequest({ itemUuid: 'Item.i2', actorId: 'a1' }, 'p1');
ok(notMailed.code === 'refused' && !A1().items.some((i) => i.getFlag(MID, 'savedFrom')?.uuid === 'Item.i2'), 'a shard not in their mail: refused, nothing made');
const gone = await svc.handleSaveRequest({ itemUuid: 'Item.nope', actorId: 'a1' }, 'p1');
ok(gone.code === 'gone', 'a shard that no longer exists: gone');
const againOnce = await svc.handleSaveRequest({ itemUuid: 'Item.i1', actorId: 'a1' }, 'p1');
ok(againOnce.code === 'once', 'the GM re-reads once-per-character for a player\'s request');

// no GM online
asUser(p1);
const gmUser = world.users.get('gm1'); gmUser.active = false;
const sentBefore = sm.emits.length;
const noGm = await svc.saveToInventory(game.items.get('i2'), A1());
ok(noGm.code === 'no-gm' && sm.emits.length === sentBefore, 'no GM online: the player is told, nothing is sent');
gmUser.active = true;
const notOwner = await svc.saveToInventory(game.items.get('i2'), A2());
ok(notOwner.code === 'not-owner', 'saving into someone else\'s character is refused on the player side');

// the setting
asUser(gm);
await game.settings.set(MID, 'shardSaveToInventory', false);
asUser(p2);
ok(svc.saveStatus(game.items.get('i2'), A2()).code === 'off', 'switched off: a player is told so');
asUser(gm);
ok(svc.saveStatus(game.items.get('i2'), A2()).code === 'ok', 'switched off: a GM still can');
await game.settings.set(MID, 'shardSaveToInventory', true);

// ═══ 6. two saves at once make one copy ═══
asUser(gm);
const [x, y] = await Promise.all([svc.saveToInventory(game.items.get('i2'), A1()), svc.saveToInventory(game.items.get('i2'), A1())]);
ok([x, y].filter((r) => r.success).length === 1 && A1().items.filter((i) => i.getFlag(MID, 'savedFrom')?.uuid === 'Item.i2').length === 1, 'two saves at once: one copy, one refusal');

// ═══ 7. a failed item write leaves no journal behind ═══
const realCreate = A2().createEmbeddedDocuments;
A2().createEmbeddedDocuments = async () => { throw new Error('server said no'); };
const before = game.journal.size;
const bad = await svc.saveToInventory(game.items.get('i2'), A2());
ok(bad.success === false && game.journal.size === before && !game.items.get('i2').getFlag(MID, 'savedBy')?.a2, 'a failed save deletes its journal and marks nothing');
A2().createEmbeddedDocuments = realCreate;

// ═══ 8. wiring ═══
ok(SOCKET_TRUST.SHARD_SAVE_REQUEST === 'request' && SOCKET_TRUST.SHARD_SAVE_RESULT === 'result', 'both ops have a trust class');
const handlers = read('scripts/integrations/SocketHandlers.js');
ok(/register\(SOCKET_OPS\.SHARD_SAVE_REQUEST[\s\S]{0,200}isPrimaryGM\(\)[\s\S]{0,300}handleSaveRequest\(data, sender\)[\s\S]{0,300}SHARD_SAVE_RESULT, \{ \.\.\.result, requestId: data\?\.requestId, userId: sender \}/.test(handlers), 'one GM handles the request with the server-checked sender and answers with the request id');
const viewer = read('scripts/ui/MessageViewer/MessageViewerApp.js');
ok(/'save-shard': async function/.test(viewer) && /save: isShard \? this\._shardSaveButton\(this\._resolveAttachedShard\(att\)\)/.test(viewer) && /save: this\._shardSaveButton\(item\)/.test(viewer), 'the viewer has the action and builds the button for attachments and the Shards tab');
for (const t of ['templates/message-viewer/partials/message-detail.hbs', 'templates/message-viewer/message-viewer.hbs']) {
  const s = read(t);
  ok(/data-action="save-shard"/.test(s) && /data-tooltip="\{\{ncm-tip this\.save\.tip\}\}"/.test(s), `${t}: the Save button, tooltip escaped`);
}
ok(/data-shard-message=/.test(read('templates/message-viewer/message-viewer.hbs')) && !/ncm-viewer__shard-item"[^>]*data-message-id/.test(read('templates/message-viewer/message-viewer.hbs')), 'Shards tab rows carry the message as data-shard-message, never data-message-id');
ok(/'shardSaveToInventory'/.test(read('scripts/ui/settingsLayout.js')), 'the setting has a place in Module Settings');

// every way a program runs, deploys or uploads refuses a spent copy
const siphon = read('scripts/ui/content/SiphonFlow.js');
ok(/export async function runMalwareDeploy[\s\S]{0,600}if \(cd\.copySpent\)/.test(siphon), 'runMalwareDeploy refuses a spent copy');
ok(/export async function runPayloadExecute[\s\S]{0,600}if \(cd\.copySpent\)/.test(siphon), 'runPayloadExecute refuses a spent copy');
ok(/cd\.deployed \|\| cd\.honeypot \|\| cd\.copySpent/.test(siphon), 'the GM-side malware check refuses a spent copy');
const rend = read('scripts/ui/content/ContentRenderers.js');
ok(/canDeploy: !!cd\.deployable && !cd\.deployed && !cd\.copySpent/.test(rend) && /canRun: !cd\.copySpent &&/.test(rend), 'no Deploy / Run button on a spent copy');
ok(/const revealed = cd\.sniffed \|\| cd\.executed \|\| cd\.deployed \|\| cd\.tripped;/.test(rend), 'copySpent is not one of the things that reveal a disguise');
const body = read('templates/content/content-body.hbs');
ok((body.match(/SPENT COPY/g) || []).length === 2, 'both program templates say SPENT COPY');
ok(/cd\.copySpent \|\| \(isMal/.test(read('scripts/ui/ProgramDeck/ProgramDeckApp.js')), 'the Program Deck shows a spent copy as spent');

console.log(`test-shard-save: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
