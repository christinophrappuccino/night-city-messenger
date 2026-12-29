// test-public-api — the v2 API (scripts/integrations/publicApi.js, docs/API.md; stage 2, step 18). Calls every
// method as a GM and as a player against mocked services and checks the contract: every result is { ok: true, data }
// or { ok: false, code, error } with a known code; nothing throws, even when a service does; outputs are plain
// (no functions, no class instances); permissions match the UI's (owner or GM; directory GM-only); events can be
// listened to and not emitted; the object is frozen; docs/API.md names every method and code.
// Run: node dev/tools/sims/test-public-api.mjs   (NCM_ROOT=<dir> to check another checkout)
import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const ROOT = path.resolve(process.env.NCM_ROOT || fileURLToPath(new URL('../../../', import.meta.url)));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m); } };
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const lib = path.join(ROOT, 'scripts/integrations/publicApi.js');
if (!existsSync(lib)) { ok(false, 'scripts/integrations/publicApi.js exists'); console.log(`test-public-api: ${pass} passed, ${fail} failed`); process.exit(1); }

// ── a world: a GM, a player who owns V, an NPC nobody owns ──
const users = { gm: { id: 'gm', isGM: true }, p1: { id: 'p1', isGM: false } };
let me = users.gm;
const actor = (id, name, owner) => ({ id, name, get isOwner() { return me.isGM || me.id === owner; }, items: { get: () => null } });
const V = actor('V', 'V', 'p1'), NPC = actor('N', 'Rogue', null);
const actors = Object.assign([V, NPC], { get: (id) => [V, NPC].find((a) => a.id === id) || null });
const flagged = (o) => Object.assign(o, { flags: {}, getFlag(m, k) { return this.flags[k] ?? null; }, async setFlag(m, k, v) { this.flags[k] = v; }, async unsetFlag(m, k) { delete this.flags[k]; } });
const shard = flagged({ id: 'sh1', uuid: 'Item.sh1', name: 'Shard' }), term = flagged({ id: 't1', uuid: 'Item.t1', name: 'Box' }), card = flagged({ id: 'k1', uuid: 'Item.k1', name: 'Keycard' });
const hudTimers = { v: [] };
globalThis.CONFIG = { Item: { documentClass: { create: async () => undefined, createDocuments: async ([d]) => { calls.push(['Item.create', d.type]); return [flagged({ id: 'new-t', uuid: 'Item.new-t', name: d.name, delete: async () => {} })]; } } } }; /* like CPR: create() returns nothing */
const calls = [];
const hooks = new Map(); let hookId = 0;
globalThis.Hooks = { on: (n, fn) => { const id = ++hookId; hooks.set(id, { n, fn }); return id; }, off: (n, id) => hooks.delete(id), callAll: (n, d) => { for (const h of hooks.values()) if (h.n === n) h.fn(d); }, once() {} };
globalThis.fromUuidSync = (u) => ({ 'Item.sh1': shard, 'Item.t1': term, 'Item.k1': card }[u] ?? null);
let boom = false;
const msgs = [
  { messageId: 'm1', subject: 'Job', body: '<p>Meet at <b>Afterlife</b></p>', from: 'fixer@x', to: 'v@x', timestamp: '2045-01-02T00:00:00.000Z', status: { read: false }, toActorId: 'V' },
  { messageId: 'm0', subject: 'Old', body: 'hi', timestamp: '2045-01-01T00:00:00.000Z', status: { read: true } },
  { messageId: 'mx', subject: 'Gone', body: '', timestamp: '2045-01-03T00:00:00.000Z', status: { deleted: true } },
];
globalThis.game = {
  get user() { return me; }, documentTypes: { Item: ['base', 'gear', 'weapon'] },
  actors, items: { get: (id) => ({ sh1: shard, t1: term, k1: card }[id] ?? null) }, scenes: { get: (id) => (id === 's1' ? { id: 's1' } : null) },
  settings: { get: (m, k) => (k === 'networkSimulationEnabled' ? true : k === 'conversationsEnabled' ? false : k === 'callsEnabled' ? true : k === 'hudTimers' ? hudTimers.v : undefined), set: async (m, k, v) => { if (k === 'hudTimers') hudTimers.v = v; } },
  nightcity: {
    messageService: {
      sendMessage: async (d) => { calls.push(['send', d]); if (boom) throw new Error('kaboom'); return { success: true, messageId: 'new1' }; },
      getMessages: async (id) => { calls.push(['get', id]); return id === 'V' ? structuredClone(msgs) : []; },
      markAsRead: async (a, m) => ({ success: m === 'm1' }),
    },
    contactRepository: { getContacts: async (id) => [{ id: 'c1', name: 'Rogue', email: 'rogue@afterlife', actorId: 'N', trust: 4 }] },
    callService: {
      placeCall: async (n, as) => { calls.push(['placeCall', n, as]); return n === '555-0000' ? { ok: false, error: 'Not in service.' } : { ok: true, call: { id: 'call-1', secret: 'x' } }; },
      getLog: async (id) => [{ callId: 'c1', direction: 'out', other: { name: 'Rogue', number: '555-1234' }, outcome: 'answered', seconds: 42, startedAt: 5, gameTime: '2045', seen: true, heardBy: ['GM spy'] }],
    },
    masterContactService: {
      addContact: async (d) => { calls.push(['addContact', d.name]); return { success: true, contact: { id: 'd2', name: d.name } }; },
      updateContact: async (id, ch) => { calls.push(['updateContact', id, ch]); return { success: true, contact: { id } }; },
      pushToPlayer: async (id, actorId) => { calls.push(['pushToPlayer', id, actorId]); return { success: true }; }, getAll: () => [{ id: 'd1', name: 'Rogue', email: 'rogue@afterlife', notes: 'GM secret' }], getContact: (id) => (id === 'd1' ? { id: 'd1', name: 'Rogue', email: 'rogue@afterlife' } : null) },
    portraitService: { resolvePortrait: (c) => (c?.id === 'd1' ? 'img/rogue.webp' : null) },
    contactGroupService: {
      pushGroupToPlayer: async (g, a) => (g === 'gm1' ? { success: true, shared: 2, failed: ['Ghost'], internal: {} } : { success: false, shared: 0, failed: [], error: 'Group not found' }),
      groupsFor: ({ actorId }) => [...(actorId ? [{ id: 'g1', name: 'Crew', scope: 'actor', ownerActorId: actorId, members: [{}, {}] }] : []), ...(me.isGM ? [{ id: 'gm1', name: 'Fixers', scope: 'master', members: [{}] }] : [])],
      findGroup(id, ctx) { return this.groupsFor(ctx).find((g) => g.id === id) || (id === 'gm1' ? { id: 'gm1', name: 'Fixers', members: [] } : null); },
      recipientsFor: (g) => ({ recipients: [{ actorId: 'V', contactId: null, email: 'v@x', name: 'V', secret: 'x' }], unresolved: [] }),
    },
    networkService: { signalFor: (n, sceneId) => (sceneId === 's1' ? 35 : 80), getAvailableNetworksFor: (id) => (id === 's1' ? [{ id: 'CORP', name: 'Arasaka LAN', type: 'corp', security: { password: 'x' } }] : []), getSceneNetworkConfig: (id) => ({ deadZone: false, defaultNetwork: 'CORP', networkAvailability: {} }), currentNetwork: { id: 'CITINET', name: 'CitiNet', type: 'public', security: { password: 'hunter2' } }, signalStrength: 80, isDeadZone: false, simple: false, getAvailableNetworks: () => [{ id: 'CITINET', name: 'CitiNet', type: 'public', security: {} }], getNode: (id) => (id === 'n1' ? { id: 'n1' } : null),
      getNetwork: (id) => (['CITINET', 'DARK'].includes(id) ? { id } : null), simpleMode: false,
      switchNetwork: async (id) => (id === 'DARK' ? { success: false, reason: 'auth_required' } : { success: true }) },
    timeService: { getCurrentTime: () => '2045-01-05T12:00:00.000Z', getCurrentTimeMs: () => 1, getProviderInfo: () => ({ mode: 'manual' }) },
    dataShardService: { isDataShard: (i) => i === shard,
      getShardMessages: async () => [{ id: 'e1', subject: 'Vault', from: 'sec', contentType: 'credentials', contentData: { entries: [{ host: 'arasaka.lobby', user: 'ito', secret: 'hunter2', note: 'staff' }] }, timestamp: 't', body: 'x' }, { id: 'e2', subject: 'memo', contentType: 'text', envelope: 'file', file: { filename: 'a.txt' } }],
      addMessage: async (i, d) => { calls.push(['addMessage', d.subject, d.envelope]); return d.subject === 'full' ? { success: false, full: true } : { success: true, messageId: 'me1' }; } },
    terminalService: { isTerminal: (i) => i === term || i?.id === 'new-t',
      convertToTerminal: async (i, c) => { calls.push(['convert', c?.mailboxStyle]); return { success: true, journalId: 'j1' }; },
      addAccount: async (i, a) => ({ success: true, accountId: `acct_${a.username}` }),
      saveFileFolder: async (i, f) => { calls.push(['folder', f.scope, f.path]); return { success: true, folder: f }; },
      addAccountMessage: async (i, scope, d) => { calls.push(['termFile', scope, d.file?.filename]); return { success: true, messageId: 'tf1' }; } },
    openInbox: (a, m) => calls.push(['openInbox', a, m]), composeMessage: (o) => calls.push(['compose', o]),
    openDataShard: (i) => calls.push(['openShard', i.id]), openTerminal: (i) => calls.push(['openTerminal', i.id]), openNode: (n) => calls.push(['openNode', n]),
  },
};
globalThis.foundry = { utils: { deepClone: (x) => structuredClone(x) } };

const { buildApiV2, API_CODES, API_V2_VERSION } = await import(pathToFileURL(lib).href);
const api = buildApiV2();

// ── the result contract, checked on every call below ──
const plain = (v, seen = new Set()) => {
  if (v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v)) return true;
  if (typeof v === 'function') return false;
  if (seen.has(v)) return true; seen.add(v);
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) return false;
  return Object.values(v).every((x) => plain(x, seen));
};
const shapes = [];
const call = async (label, p) => {
  let r; let threw = null;
  try { r = await p(); } catch (e) { threw = e; }
  const good = !threw && r && typeof r === 'object' && (r.ok === true ? 'data' in r : (r.ok === false && API_CODES.includes(r.code) && typeof r.error === 'string'));
  shapes.push([label, good, threw?.message, r]);
  return r || {};
};

// ═══ GM ═══
me = users.gm;
let r = await call('features.list', async () => ({ ok: true, data: api.features.list() }));
ok(Array.isArray(r.data) && r.data.some((f) => f.name === 'networks' && f.on === true) && r.data.some((f) => f.name === 'conversations' && f.on === false), 'features.list: each feature and whether it is on');
ok(api.features.has('networks') === true && api.features.has('nope') === false, 'features.has');
r = await call('time.now', async () => ({ ok: true, data: api.time.now() }));
ok(r.data === '2045-01-05T12:00:00.000Z' && api.time.nowMs() === 1 && api.time.provider()?.mode === 'manual', 'time: now / nowMs / provider');

r = await call('messages.send (GM as contact)', () => api.messages.send({ toActorId: 'V', fromContactId: 'd1', subject: 'Hi', body: 'x' }));
ok(r.ok && r.data.messageId === 'new1' && calls.at(-1)[1].fromContactId === 'd1' && calls.at(-1)[1].priority === 'normal', 'messages.send as GM from a directory contact goes to MessageService.sendMessage');
r = await call('messages.send (no to)', () => api.messages.send({ fromActorId: 'V' }));
ok(r.ok === false && r.code === 'BAD_INPUT', 'messages.send without a recipient: BAD_INPUT');
boom = true;
r = await call('messages.send (service throws)', () => api.messages.send({ toActorId: 'N', fromActorId: 'V', subject: 's', body: 'b' }));
boom = false;
ok(r.ok === false && r.code === 'FAILED' && /kaboom/.test(r.error), 'a service that throws becomes FAILED — the API never throws');
r = await call('messages.listFor', () => api.messages.listFor('V'));
ok(r.ok && r.data.map((m) => m.id).join() === 'm1,m0', 'messages.listFor: newest first, deleted left out');
ok(r.data[0].preview === 'Meet at Afterlife' && !('body' in r.data[0]) && r.data[0].read === false, 'summaries carry a text preview, not the body');
r = await call('messages.listFor unread', () => api.messages.listFor('V', { unreadOnly: true, limit: 1 }));
ok(r.ok && r.data.length === 1 && r.data[0].id === 'm1', 'listFor: unreadOnly + limit');
r = await call('messages.markRead', () => api.messages.markRead('V', 'm1'));
ok(r.ok && r.data.messageId === 'm1', 'messages.markRead');
r = await call('messages.markRead missing', () => api.messages.markRead('V', 'zzz'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'markRead on an unknown message: NOT_FOUND');
r = await call('contacts.listFor', () => api.contacts.listFor('V'));
ok(r.ok && r.data[0].email === 'rogue@afterlife' && r.data[0].trust === 4, 'contacts.listFor');
r = await call('contacts.resolveName', () => api.contacts.resolveName({ contactId: 'd1' }));
ok(r.ok && typeof r.data === 'string', `contacts.resolveName gives a name (${r.data})`);
r = await call('contacts.resolvePortrait', () => api.contacts.resolvePortrait('d1'));
ok(r.ok && r.data === 'img/rogue.webp', 'contacts.resolvePortrait');
r = await call('directory.list (GM)', () => api.directory.list());
ok(r.ok && r.data.length === 1 && !('notes' in r.data[0]), 'directory.list for the GM, without GM-only fields in the summary');
r = await call('directory.get', () => api.directory.get('d1'));
ok(r.ok && r.data.id === 'd1', 'directory.get');
r = await call('groups.list (GM)', () => api.groups.list());
ok(r.ok && r.data.some((g) => g.scope === 'master' && g.members === 1), 'groups.list: the GM sees the master groups, with a member count');
r = await call('groups.recipientsFor', () => api.groups.recipientsFor('gm1'));
ok(r.ok && r.data.recipients[0].actorId === 'V' && !('secret' in r.data.recipients[0]), 'groups.recipientsFor: plain recipients only');
r = await call('networks.status', () => api.networks.status());
ok(r.ok && r.data.network.name === 'CitiNet' && r.data.signal === 80 && r.data.deadZone === false && r.data.simple === false && !('security' in r.data.network), 'networks.status: no network passwords leave');
r = await call('networks.available', () => api.networks.available());
ok(r.ok && r.data[0].id === 'CITINET' && r.data[0].signal === 80 && !('security' in r.data[0]), 'networks.available, with each signal here (2.4.0)');
for (const [label, fn, want] of [
  ['open.inbox', () => api.open.inbox('V', { messageId: 'm1' }), 'openInbox'], ['open.composer', () => api.open.composer({ subject: 's' }), 'compose'],
  ['open.shard (uuid)', () => api.open.shard('Item.sh1'), 'openShard'], ['open.terminal (id)', () => api.open.terminal('t1'), 'openTerminal'], ['open.node', () => api.open.node('n1'), 'openNode']]) {
  r = await call(label, fn); ok(r.ok && calls.at(-1)[0] === want, `${label} opens it`);
}
r = await call('open.shard (a terminal)', () => api.open.shard('t1'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'open.shard on something that is not a shard: NOT_FOUND (no toast)');
r = await call('open.node missing', () => api.open.node('zz'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'open.node on an unknown node: NOT_FOUND');

// ═══ writes (API 2.1.0) — GM ═══
r = await call('directory.add', () => api.directory.add({ name: 'Kerry' }));
ok(r.ok && r.data.contactId === 'd2' && calls.at(-1)[0] === 'addContact', 'directory.add: the GM adds through MasterContactService.addContact');
r = await call('directory.add no name', () => api.directory.add({}));
ok(r.ok === false && r.code === 'BAD_INPUT', 'directory.add with no name: BAD_INPUT');
r = await call('directory.update', () => api.directory.update('d1', { notes: 'x' }));
ok(r.ok && calls.at(-1)[0] === 'updateContact', 'directory.update');
r = await call('directory.update missing', () => api.directory.update('zz', {}));
ok(r.ok === false && r.code === 'NOT_FOUND', 'directory.update on an unknown contact: NOT_FOUND');
r = await call('directory.pushToPlayer', () => api.directory.pushToPlayer('d1', 'V'));
ok(r.ok && calls.at(-1).join() === 'pushToPlayer,d1,V', 'directory.pushToPlayer');
r = await call('groups.push', () => api.groups.push('gm1', 'V'));
ok(r.ok && r.data.shared === 2 && r.data.failed.join() === 'Ghost' && !('internal' in r.data), 'groups.push: plain result (shared / failed)');
r = await call('groups.push missing', () => api.groups.push('nope', 'V'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'groups.push on an unknown group: NOT_FOUND');
r = await call('calls.place as contact', () => api.calls.place('555-1234', { contactId: 'd1' }));
ok(r.ok && r.data.callId === 'call-1' && calls.at(-1)[2].contactId === 'd1' && !('secret' in r.data), 'calls.place: the GM may call as a directory contact; only the call id comes back');
r = await call('calls.place refused', () => api.calls.place('555-0000'));
ok(r.ok === false && r.code === 'FAILED' && /Not in service/.test(r.error), 'calls.place: the call service\'s refusal comes back as FAILED with its words');
r = await call('calls.logFor', () => api.calls.logFor('V'));
ok(r.ok && r.data[0].otherName === 'Rogue' && r.data[0].seconds === 42 && !('heardBy' in r.data[0]), 'calls.logFor: plain entries, never who listened in');
r = await call('networks.set', () => api.networks.set('CITINET'));
ok(r.ok, 'networks.set: the GM switches this client');
r = await call('networks.set refused', () => api.networks.set('DARK'));
ok(r.ok === false && /auth required/.test(r.error), 'networks.set: the network service\'s reason comes back');
r = await call('networks.set unknown', () => api.networks.set('NOPE'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'networks.set on an unknown network: NOT_FOUND');

// ═══ player (owns V) ═══
// ── 2.2.0: shards, items, terminals, hud, networks.forScene (GM) ──
r = await call('shards.entries', () => api.shards.entries('sh1'));
ok(r.ok && r.data.length === 2 && r.data[0].contentType === 'credentials' && !('body' in r.data[0]) && r.data[1].filename === 'a.txt', 'shards.entries: summaries, no bodies');
r = await call('shards.credentials', () => api.shards.credentials('Item.sh1'));
ok(r.ok && r.data.length === 1 && r.data[0].host === 'arasaka.lobby' && r.data[0].note === 'staff' && !JSON.stringify(r.data).includes('hunter2'), 'shards.credentials: the logins, never the secret');
r = await call('shards.addEntry', () => api.shards.addEntry('sh1', { from: 'Arasaka', body: 'frames', file: { filename: 'cam1.vid' } }));
ok(r.ok && r.data.messageId === 'me1' && calls.some((c) => c[0] === 'addMessage' && c[1] === 'cam1.vid' && c[2] === 'file'), 'shards.addEntry: a file entry, named by its file');
r = await call('shards.addEntry full', () => api.shards.addEntry('sh1', { subject: 'full' }));
ok(r.ok === false && r.code === 'FAILED' && /full/.test(r.error), 'a full shard: FAILED, says so');
r = await call('shards.entries not a shard', () => api.shards.entries('t1'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'shards.entries on a terminal: NOT_FOUND');
r = await call('items.setKeyTag', () => api.items.setKeyTag('k1', 'arasaka:staff'));
ok(r.ok && r.data.keyTag === 'arasaka:staff' && card.flags.keyTag === 'arasaka:staff', 'items.setKeyTag writes the tag');
r = await call('items.keyTag', () => api.items.keyTag('k1'));
ok(r.ok && r.data.keyTag === 'arasaka:staff', 'items.keyTag reads it');
r = await call('items.setKeyTag clear', () => api.items.setKeyTag('k1', null));
ok(r.ok && r.data.keyTag === null && !('keyTag' in card.flags), 'null clears it');
r = await call('items.setKeyTag bad', () => api.items.setKeyTag('k1', '  '));
ok(r.ok === false && r.code === 'BAD_INPUT', 'a blank tag: BAD_INPUT');
r = await call('terminals.create', () => api.terminals.create({ name: 'Security console', config: { mailboxStyle: 'tty' }, accounts: [{ username: 'sec' }] }));
ok(r.ok && r.data.uuid === 'Item.new-t' && r.data.accountIds[0] === 'acct_sec' && calls.some((c) => c[0] === 'Item.create' && c[1] === 'gear') && calls.some((c) => c[0] === 'convert' && c[1] === 'tty'), 'terminals.create: a gear item, made a terminal, with its accounts');
r = await call('terminals.addFile', () => api.terminals.addFile('t1', { filename: 'cam1.vid', path: '/footage/', body: 'x' }));
ok(r.ok && calls.some((c) => c[0] === 'folder' && c[1] === '__shared__' && c[2] === 'footage') && calls.some((c) => c[0] === 'termFile' && c[1] === '__shared__' && c[2] === 'cam1.vid'), 'terminals.addFile: the shared drive, the folder made first');
r = await call('terminals.registerCommand', () => api.terminals.registerCommand({ name: 'Alarm', help: 'fire it', run: () => 'ALARM' }));
ok(r.ok && r.data.name === 'alarm', 'terminals.registerCommand');
r = await call('terminals.registerCommand reserved', () => api.terminals.registerCommand({ name: 'logout', run: () => '' }));
ok(r.ok === false && r.code === 'BAD_INPUT', "NCM's own commands can't be taken");
r = await call('terminals.commands', () => api.terminals.commands());
ok(r.ok && r.data.length === 1 && r.data[0].help === 'fire it', 'terminals.commands lists it (plain)');
r = await call('terminals.unregisterCommand', () => api.terminals.unregisterCommand('alarm'));
ok(r.ok && (await api.terminals.commands()).data.length === 0, 'terminals.unregisterCommand');
r = await call('hud.countdown', () => api.hud.countdown({ id: 'resp', title: 'Response', count: '3 rounds', tone: 'red' }));
ok(r.ok && r.data.count === '3 rounds' && r.data.expiresAt === null && hudTimers.v.length === 1, 'hud.countdown: a fixed line');
r = await call('hud.countdown again', () => api.hud.countdown({ id: 'resp', title: 'Response', count: '2 rounds', tone: 'nope', icon: 'evil"><script' }));
ok(r.ok && r.data.gmOnly === false && hudTimers.v.length === 1 && r.data.count === '2 rounds' && r.data.tone === 'amber' && r.data.icon === null, 'the same id updates it; a bad tone or icon falls back');
r = await call('hud.countdown timed', () => api.hud.countdown({ title: 'Generator', seconds: 18 }));
ok(r.ok && r.data.expiresAt === 1 + 18000 && hudTimers.v.length === 2, 'seconds count down on NCM\'s clock');
r = await call('hud.countdown bad', () => api.hud.countdown({ title: 'x' }));
ok(r.ok === false && r.code === 'BAD_INPUT', 'no seconds and no count: BAD_INPUT');
r = await call('hud.countdown gm', () => api.hud.countdown({ id: 'gen', title: 'Generator', count: '3', gmOnly: true }));
ok(r.ok && r.data.gmOnly === true, 'gmOnly is kept'); await api.hud.clear('gen');
r = await call('hud.timers', () => api.hud.timers());
ok(r.ok && r.data.length === 2, 'hud.timers');
r = await call('hud.clear', () => api.hud.clear('resp'));
ok(r.ok && hudTimers.v.length === 1, 'hud.clear');
r = await call('hud.clear unknown', () => api.hud.clear('nope'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'an unknown timer: NOT_FOUND');
r = await call('networks.forScene', () => api.networks.forScene('s1'));
ok(r.ok && r.data.networks[0].id === 'CORP' && r.data.networks[0].signal === 35 && !('security' in r.data.networks[0]) && r.data.defaultNetwork === 'CORP' && r.data.deadZone === false, 'networks.forScene: that scene\'s networks, plain');
r = await call('networks.forScene unknown', () => api.networks.forScene('nope'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'an unknown scene: NOT_FOUND');

me = users.p1;
for (const [label, fn] of [['p: shards.entries', () => api.shards.entries('sh1')], ['p: shards.credentials', () => api.shards.credentials('sh1')], ['p: shards.addEntry', () => api.shards.addEntry('sh1', { subject: 'x' })],
  ['p: items.setKeyTag', () => api.items.setKeyTag('k1', 'x')], ['p: terminals.create', () => api.terminals.create({ name: 'x' })], ['p: terminals.addFile', () => api.terminals.addFile('t1', { filename: 'x' })],
  ['p: hud.countdown', () => api.hud.countdown({ title: 'x', count: '1' })], ['p: hud.clear', () => api.hud.clear('x')]]) {
  r = await call(label, fn); ok(r.ok === false && r.code === 'NOT_GM', `${label.slice(3)}: GM only`);
}
r = await call('p: items.keyTag', () => api.items.keyTag('k1'));
ok(r.ok, 'a player can read a key tag');
r = await call('p: hud.timers', () => api.hud.timers());
ok(r.ok, 'a player can read the timers');
r = await call('p: send as own', () => api.messages.send({ toActorId: 'N', fromActorId: 'V', subject: 's', body: 'b' }));
ok(r.ok, 'a player sends as their own character');
r = await call('p: send as NPC', () => api.messages.send({ toActorId: 'V', fromActorId: 'N', subject: 's', body: 'b' }));
ok(r.ok === false && r.code === 'NOT_OWNER', "a player cannot send as a character they don't own");
r = await call('p: send as contact', () => api.messages.send({ toActorId: 'V', fromContactId: 'd1' }));
ok(r.ok === false && r.code === 'NOT_GM', 'a player cannot send as a directory contact');
r = await call('p: list own', () => api.messages.listFor('V'));
ok(r.ok && r.data.length === 2, "a player reads their own character's mail");
r = await call('p: list other', () => api.messages.listFor('N'));
ok(r.ok === false && r.code === 'NOT_OWNER', "…and not someone else's");
r = await call('p: contacts other', () => api.contacts.listFor('N'));
ok(r.ok === false && r.code === 'NOT_OWNER', "a player cannot read another character's contacts");
r = await call('p: directory', () => api.directory.list());
ok(r.ok === false && r.code === 'NOT_GM', 'the directory is GM-only');
r = await call('p: directory.get', () => api.directory.get('d1'));
ok(r.ok === false && r.code === 'NOT_GM', 'directory.get is GM-only');
r = await call('p: groups', () => api.groups.list({ actorId: 'V' }));
ok(r.ok && r.data.length === 1 && r.data[0].scope === 'actor', "a player sees their character's own groups, not the GM's");
r = await call('p: GM group', () => api.groups.recipientsFor('gm1', { actorId: 'V' }));
ok(r.ok === false && r.code === 'NOT_FOUND', "a player cannot resolve the GM's group");
r = await call('p: open inbox other', () => api.open.inbox('N'));
ok(r.ok === false && r.code === 'NOT_OWNER', "a player cannot open another character's inbox");
for (const [label, fn] of [['p: directory.add', () => api.directory.add({ name: 'x' })], ['p: directory.update', () => api.directory.update('d1', {})],
  ['p: directory.push', () => api.directory.pushToPlayer('d1', 'V')], ['p: groups.push', () => api.groups.push('gm1', 'V')], ['p: networks.set', () => api.networks.set('CITINET')]]) {
  r = await call(label, fn); ok(r.ok === false && r.code === 'NOT_GM', `${label.slice(3)}: GM only`);
}
r = await call('p: calls.place as contact', () => api.calls.place('555-1234', { contactId: 'd1' }));
ok(r.ok === false && r.code === 'NOT_GM', 'a player cannot call as a directory contact');
r = await call('p: calls.place as NPC', () => api.calls.place('555-1234', { actorId: 'N' }));
ok(r.ok === false && r.code === 'NOT_OWNER', "a player cannot call as a character they don't own");
r = await call('p: calls.logFor other', () => api.calls.logFor('N'));
ok(r.ok === false && r.code === 'NOT_OWNER', "a player cannot read another character's call log");
r = await call('p: calls.logFor contact', () => api.calls.logFor('d1'));
ok(r.ok === false && r.code === 'NOT_GM', "a directory contact's call log is the GM's");
r = await call('p: unknown actor', () => api.messages.listFor('ghost'));
ok(r.ok === false && r.code === 'NOT_FOUND', 'an unknown actor: NOT_FOUND');

// simple network mode refuses nodes
game.settings.get = (m, k) => (k === 'networkSimulationEnabled' ? false : undefined);
const F = await import(pathToFileURL(path.join(ROOT, 'scripts/utils/features.js')).href); F._resetFeatureCache();
me = users.gm;
r = await call('open.node simple', () => api.open.node('n1'));
ok(r.ok === false && r.code === 'FEATURE_OFF', 'open.node in simple network mode: FEATURE_OFF');

// ═══ the contract over every call ═══
const bad = shapes.filter(([, good]) => !good);
ok(bad.length === 0, `every result is { ok, data } or { ok:false, code, error } and nothing threw (${bad.map(([l, , t]) => l + (t ? ': ' + t : '')).join('; ')})`);
const notPlain = shapes.filter(([, , , res]) => res && !plain(res));
ok(notPlain.length === 0, `every result is plain data (${notPlain.map(([l]) => l).join(', ')})`);
ok(shapes.length >= 60, `covered ${shapes.length} calls`);

// ═══ events: listen, never emit ═══
const heard = [];
const off = api.events.on('message:sent', (d) => heard.push(d.messageId));
Hooks.callAll('night-city-messenger.message:sent', { messageId: 'e1' });
off();
Hooks.callAll('night-city-messenger.message:sent', { messageId: 'e2' });
ok(heard.join() === 'e1', 'events.on hears a documented event; the returned function stops it');
ok(api.events.on('network:changed', () => {}) === null && api.events.on('message:sent', 'x') === null, 'only documented names, only functions');
ok(!('emit' in api.events) && !JSON.stringify(Object.keys(api)).includes('eventBus'), 'no emit, no raw event bus');
ok(Object.isFrozen(api) && Object.isFrozen(api.messages) && Object.isFrozen(api.open), 'the object and its namespaces are frozen');
// ── 2.3.0: other modules' buttons under a message, and quick-reply rules ──
{
  const { paintMessageActions, quickReplyShown, messageView } = await import(new URL('../../../scripts/utils/messageActions.js', import.meta.url));
  const r1 = await api.messages.addActions((m) => (m.id === 'mA' ? { note: 'Answer:', actions: [{ label: 'On my way', run: () => { globalThis.__picked = m.id; } }, { label: 'x', icon: 'bad icon' }] } : null), { id: 'sim' });
  ok(r1.ok && r1.data.id === 'sim', 'messages.addActions registers a provider under an id');
  ok((await api.messages.addActions('nope')).code === 'BAD_INPUT', 'a provider must be a function');
  const r2 = await api.messages.quickReply((m) => (m.id === 'mA' ? false : undefined), { id: 'sim' });
  ok(r2.ok && quickReplyShown({ id: 'mA' }, {}) === false && quickReplyShown({ id: 'mB' }, {}) === true, 'a quick-reply rule hides the box only where it says false');
  const v = messageView({ messageId: 'mA', subject: 'S', body: '<p>secret body</p>', status: { read: true } });
  ok(v.id === 'mA' && v.read === true && !('body' in v), 'providers see the headers, never the body');
  const root = globalThis.document?.createElement?.('div');
  if (root) {
    root.innerHTML = '<div class="ncm-viewer__detail"><div class="ncm-viewer__detail-actions"></div><div class="ncm-viewer__quick-reply"></div></div>';
    paintMessageActions(root, { messageId: 'mA' }, { actorId: 'a1', isGM: false });
    ok(root.querySelectorAll('[data-ext-action]').length === 1 && root.querySelector('.ncm-viewer__quick-reply').hidden === true, 'the inbox draws the valid buttons and hides the quick reply');
  }
  ok((await api.messages.removeActions('sim')).ok && (await api.messages.quickReply(null, { remove: 'sim' })).ok, 'both come off again by id');
  ok((await api.messages.removeActions('sim')).code === 'NOT_FOUND', 'removing twice says so');
}
ok(typeof api.directory.remove === 'function', 'directory.remove is there (2.3.0)');
ok((await api.directory.remove('')).code === 'BAD_INPUT' || (await api.directory.remove('')).code === 'NOT_GM', 'directory.remove needs a contactId (and the GM)');
ok(API_V2_VERSION === '2.4.0' && api.version === '2.4.0', 'version 2.4.0 (signal on each network of networks.available / forScene; nothing changed or removed)');

// ═══ wiring + docs ═══
const B = read('scripts/integrations/IntegrationBridge.js');
ok(/v2: buildApiV2\(\),/.test(B) && /apiVersion: '1\.2\.0'/.test(B), 'the bridge exposes it as api.v2 (v1 stays, apiVersion 1.2.0)');
const doc = existsSync(path.join(ROOT, 'docs/API.md')) ? read('docs/API.md') : '';
const methods = [];
for (const [ns, v] of Object.entries(api)) if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, f] of Object.entries(v)) if (typeof f === 'function') methods.push(`${ns}.${k}`);
const undocumented = methods.filter((m) => !doc.includes('`' + m));
ok(doc && undocumented.length === 0, `docs/API.md documents every method (${undocumented.join(', ')})`);
ok(API_CODES.every((c) => doc.includes('`' + c + '`')), 'docs/API.md lists every error code');

console.log(`test-public-api: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
