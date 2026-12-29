// Sim: network signal per scene + the scene gaps closed with it (Aegaeon, 2026-12-29).
//   A. the rule: a scene's own level, else the network's default; 0% = it does not reach the scene
//   B. a PLAYER's client (real NetworkService + DocumentSyncBridge + the real socket / login steps): the level follows the
//      scene and changes under them; login applies the scene; the dead-zone lever reaches people already there; a network
//      that does not reach moves them on, and back; a redraw keeps their own choice; a dead zone never shows signal
//   C. held mail is garbled by the signal it goes out on, not the one it was written in
//   D. writes: GM only, one scene, reset removes the entry
//   E. every reader asks the rule (terminal uplink, node console, notifications, API, Overview, composer, viewer)
// Run: node dev/tools/sims/test-scene-signal.mjs
import { pathToFileURL, fileURLToPath } from 'url';
import fs from 'fs';
import { createMockWorld } from './lib/world.mjs';
const ROOT = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');
const imp = (p) => import(pathToFileURL(`${ROOT}/${p}`).href);
const read = (p) => fs.readFileSync(`${ROOT}/${p}`, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.error('FAIL:', n)); };
const M = 'night-city-messenger';
const tick = () => new Promise((r) => setTimeout(r, 0));

// ═══ A. the rule ═══
const S = await imp('scripts/utils/sceneSignal.js');
const citi = { id: 'CITINET', signalStrength: 75 };
ok(S.resolveSignal(undefined, citi) === 75 && S.resolveSignal({}, citi) === 75 && S.resolveSignal({ OTHER: 5 }, citi) === 75, 'no entry = the network\'s default (existing worlds unchanged)');
ok(S.resolveSignal({ CITINET: 35 }, citi) === 35 && S.resolveSignal({ CITINET: 0 }, citi) === 0 && S.resolveSignal({ CITINET: 75 }, citi) === 75, 'an entry wins, 0 included');
ok(S.ownSignal({ CITINET: 75 }, 'CITINET') === 75 && S.ownSignal({}, 'CITINET') === null && S.ownSignal({ CITINET: null }, 'CITINET') === null && S.ownSignal({ CITINET: 'x' }, 'CITINET') === null, 'set to exactly the default is still "set here"; junk is not');
ok(S.clampSignal(140) === 100 && S.clampSignal(-3) === 0 && S.clampSignal('33.6') === 34 && S.defaultSignal({}) === 75 && S.defaultSignal({ signalStrength: 0 }) === 0, 'clamped, whole numbers, 75 when a network has none, 0 kept');

// ═══ the client ═══
class App { static DEFAULT_OPTIONS = {}; }
const world = await createMockWorld({
  users: [{ id: 'gm', isGM: true }, { id: 'p1', name: 'Sam', character: { id: 'V', name: 'V' } }], realSettings: true,
  scenes: [
    { id: 'A', name: 'Market' },
    { id: 'B', name: 'Lab', flags: { [M]: { networkAvailability: { CORPNET: true }, networkSignal: { CITINET: 30 } } } },
    { id: 'DEAD', name: 'Tunnel', flags: { [M]: { deadZone: true } } },
    { id: 'START', name: 'Den', flags: { [M]: { networkAvailability: { DARKNET: true }, defaultNetwork: 'DARKNET', networkSignal: { DARKNET: 88 } } } },
    { id: 'LOCK', name: 'Vault', flags: { [M]: { networkAvailability: { CORPNET: true }, defaultNetwork: 'CORPNET' } } },
    { id: 'ONLYLOCK', name: 'Black site', flags: { [M]: { networkAvailability: { CORPNET: true }, networkSignal: { CITINET: 0, DATA_POOL: 0 } } } },
    { id: 'NONE', name: 'Bunker', flags: { [M]: { networkSignal: { CITINET: 0, DATA_POOL: 0 } } } },
  ],
});
foundry.applications = { api: { ApplicationV2: App, DialogV2: App, HandlebarsApplicationMixin: (X) => class extends X {} } };
globalThis.Application = App; globalThis.FormApplication = App; globalThis.Dialog = App;
globalThis.Handlebars ??= { registerHelper() {}, SafeString: String };
let viewed = 'A';
Object.defineProperty(game.scenes, 'viewed', { get: () => game.scenes.get(viewed) });
globalThis.canvas = { get scene() { return game.scenes.get(viewed); } };
game.user = world.users.get('p1');

const { NetworkService } = await imp('scripts/services/NetworkService.js');
const { DocumentSyncBridge: Bridge } = await imp('scripts/integrations/DocumentSyncBridge.js');
const deepMerge = foundry.utils.mergeObject; foundry.utils.mergeObject = (a, b) => ({ ...a, ...b });   // class load only: DEFAULT_OPTIONS hold functions
const { registerNetworkSystem } = await imp('scripts/init/registerNetworkSystem.js');
foundry.utils.mergeObject = deepMerge;
const { MessageService } = await imp('scripts/services/MessageService.js');
const { EVENTS, SOCKET_OPS } = await imp('scripts/utils/constants.js');

let events = [], sent = [], sounds = [];
const subs = {};
const bus = { emit: (e, d) => { events.push([e, d]); (subs[e] || []).forEach((f) => f(d)); }, on: (e, f) => { (subs[e] ||= []).push(f); return f; }, off() {} };
const ops = {};
let flushes = 0;
Object.assign(game.nightcity, {
  eventBus: bus, stateManager: {}, soundService: { play: (s) => sounds.push(s) },
  socketManager: { emit: (op, d) => sent.push([op, d]), register: (op, fn) => { ops[op] = fn; } },
  settingsManager: { get: (k) => game.settings.get(M, k), set: (k, v) => game.settings.set(M, k, v) },
  timeService: { getCurrentTimeMs: () => 1e6, getCurrentTime: () => new Date(1e6).toISOString() },
  messageService: { flushQueue: async () => { flushes++; }, onDelivered() {} },
});
Bridge._eventBus = bus;
const steps = {};
registerNetworkSystem({ register: (phase, prio, name, fn, o = {}) => { steps[name] = { phase, prio, fn, ...o }; } });

// Everything Foundry tells this player's client, whoever wrote it
world.hooks.on('updateScene', (sc, ch) => world.as('p1', () => Bridge._onSceneUpdate(sc, foundry.utils.expandObject(ch), 'gm')));
const reset = () => { events = []; sent = []; sounds = []; world.toasts.length = 0; flushes = 0; };
/** Log in as the player with a scene already drawn: Foundry's first canvasReady comes BEFORE ready. */
let mine = [];   // the last login's hooks: a real reload drops them
const login = (scene) => {
  viewed = scene; reset(); for (const k of Object.keys(subs)) delete subs[k];
  for (const [k, id] of mine) world.hooks.off(k, id); mine = [];
  const on = world.hooks.on; world.hooks.on = (k, f) => { const id = on(k, f); mine.push([k, id]); return id; };
  const n = new NetworkService(); world.hooks.on = on; game.nightcity.networkService = n;
  steps['Network socket handlers'].fn(); steps['Connection on the first scene'].fn(); return n;
};
const go = async (scene) => { viewed = scene; world.hooks.callAll('canvasReady', canvas); await tick(); };
const gm = (fn) => world.as('gm', fn);
const flag = (scene, key, v) => gm(() => game.scenes.get(scene).setFlag(M, key, v));
const socketDead = (sceneId, isDead) => ops[SOCKET_OPS.NETWORK_STATE_CHANGED]({ type: 'deadZone', sceneId, isDead }, 'gm');
const st = (n) => `${n.currentNetworkId} ${n.signalStrength}${n.isDeadZone ? ' dead' : ''}`;
const count = (e) => events.filter((x) => x[0] === e).length;

// ═══ B1. the level follows the scene ═══
let n = login('A');
ok(st(n) === 'CITINET 75', `login on an ordinary scene: CitiNet at its default (${st(n)})`);
await go('B'); ok(st(n) === 'CITINET 30' && !world.toasts.length, 'move to a scene with its own level: same network, that level, no notice');
await go('A'); ok(st(n) === 'CITINET 75', 'back: the default again');
ok(n.signalFor('CITINET', 'B') === 30 && n.signalFor('CITINET', 'A') === 75 && n.signalFor('NOPE') === 0, 'any scene can be asked without viewing it');
await gm(() => n.setSceneSignal('A', 'CITINET', 42)); ok(n.signalStrength === 42, 'the GM drags the meter: a player on the scene has it at once');
const sig = events.find((x) => x[0] === EVENTS.NETWORK_CHANGED && x[1].type === 'signal');
ok(sig && sig[1].sceneId === 'A' && sig[1].isCurrentScene === true, 'and the screens are told (type "signal", which scene)');
await gm(() => n.setSceneSignal('B', 'CITINET', 12)); ok(n.signalStrength === 42 && n.signalFor('CITINET', 'B') === 12, 'a level set on another scene leaves this one alone');
await gm(() => n.updateNetwork('CITINET', { signalStrength: 60 })); Bridge._onSettingUpdate({ key: `${M}.coreNetworkOverrides` });
ok(n.signalStrength === 42 && n.signalFor('CITINET', 'START') === 60, 'a new default changes the scenes without a level, not this one');
await gm(() => n.setSceneSignal('A', 'CITINET', null)); ok(n.signalStrength === 60 && !('CITINET' in game.scenes.get('A').flags[M].networkSignal), 'reset: the entry is gone and the default is back');
await gm(() => n.updateNetwork('CITINET', { signalStrength: 75 })); await gm(() => n.setSceneSignal('B', 'CITINET', 30));

// ═══ B2. login ═══
n = login('DEAD'); ok(n.isDeadZone && n.signalStrength === 0 && !world.toasts.length && !sounds.length && !count(EVENTS.NETWORK_DISCONNECTED) && !sent.length, 'login in a dead zone: no signal from the start, and nothing announced');
await go('B'); ok(st(n) === 'CITINET 30', '…then a scene with signal: back on, at that scene\'s level');
n = login('START'); ok(st(n) === 'DARKNET 88', `login on a scene with a start network: on it, at the scene's level (${st(n)})`);
n = login('LOCK'); ok(n.currentNetworkId === 'CITINET', 'a start network that needs a login: CitiNet');
const step = steps['Connection on the first scene'], hello = steps['Network hello (player → GM)'];
ok(step.phase === 'ready' && step.feature === 'networks' && hello.phase === 'postReady', 'the login step runs in ready, before the hello that tells the GM');

// ═══ B3. the dead-zone lever ═══
n = login('A'); reset();
await flag('A', 'deadZone', true); socketDead('A', true);
ok(n.isDeadZone && n.signalStrength === 0 && count(EVENTS.NETWORK_DISCONNECTED) === 1, 'lever down with the player on the scene: no signal, said once');
await gm(() => n.updateNetwork('CITINET', { signalStrength: 90 })); Bridge._onSettingUpdate({ key: `${M}.coreNetworkOverrides` });
ok(n.signalStrength === 0 && n.isDeadZone, 'editing the network in a dead zone shows no signal');
await gm(() => n.setSceneSignal('A', 'CITINET', 33)); ok(n.signalStrength === 0, 'nor does setting a level on the scene');
reset(); await flag('A', 'deadZone', false); socketDead('A', false);
ok(st(n) === 'CITINET 33' && count(EVENTS.NETWORK_CONNECTED) === 1 && flushes === 1, 'lever up: signal back at the scene\'s level, once, and held mail goes');
await gm(() => n.setSceneSignal('A', 'CITINET', null)); await gm(() => n.updateNetwork('CITINET', { signalStrength: 75 }));
n = login('A'); await flag('B', 'deadZone', true); socketDead('B', true); ok(!n.isDeadZone, 'a lever on another scene does nothing here'); await flag('B', 'deadZone', false);

// ═══ B4. a network that does not reach ═══
n = login('START'); reset(); await go('A');
ok(st(n) === 'CITINET 75' && world.toasts.length === 1 && /DarkNet doesn't reach this scene\. You're on CitiNet now\./.test(world.toasts[0].msg), `no start network and mine doesn't reach: moved, with a notice (${st(n)}: ${world.toasts.map((t) => t.msg).join(" / ")})`);
ok(sent.some(([, d]) => d.type === 'switch' && d.networkId === 'CITINET'), 'the GM is told which network they are on now');
ok(events.find((x) => x[1]?.previousNetworkId === 'DARKNET')?.[1].noticed === true && /data\.network && !data\.noticed/.test(read('scripts/services/NotificationService.js')), 'one notice, not a second "Network Switched"');
reset(); await flag('A', 'networkAvailability', { DARKNET: true }); ok(st(n) === 'DARKNET 50' && /DarkNet is back/.test(world.toasts[0]?.msg), 'it reaches again: back on it');
reset(); await flag('A', 'networkAvailability', { DARKNET: false }); ok(n.currentNetworkId === 'CITINET' && world.toasts.length === 1, 'the GM switches it off while they are on it: moved, with a notice');
await n.switchNetwork('DATA_POOL'); reset(); await flag('A', 'networkAvailability', { DARKNET: true });
ok(n.currentNetworkId === 'DATA_POOL' && !world.toasts.length, 'but not off a network they picked themselves since');
await go('LOCK'); await go('START'); reset(); await go('START'); world.hooks.callAll('updateWorldTime'); n.syncScene();
ok(n.currentNetworkId === 'DARKNET' && !world.toasts.length, 'settled: more syncs do nothing');
// lost on one scene, then a scene whose start network they are already on
n = login('START'); await go('A'); await flag('A', 'networkAvailability', {});
await flag('B', 'networkAvailability', { DARKNET: true }); await flag('B', 'defaultNetwork', 'CITINET'); await go('B'); n.syncScene(); n.syncScene();
ok(n.currentNetworkId === 'CITINET', 'a start network they are already on wins over an older lost one, and stays');
await flag('B', 'defaultNetwork', null); await flag('B', 'networkAvailability', { CORPNET: true });

// ═══ B5. 0% ═══
n = login('A'); reset(); await gm(() => n.setSceneSignal('A', 'CITINET', 0));
ok(st(n) === 'DATA_POOL 60' && !n.getAvailableNetworks().some((x) => x.id === 'CITINET'), 'an Everywhere network at 0% here: off the list, players on it moved');
ok(n.getAvailableNetworksFor('B').some((x) => x.id === 'CITINET'), 'and untouched on other scenes');
reset(); await gm(() => n.setSceneSignal('A', 'DATA_POOL', 0)); ok(n.isDeadZone && n.isNodeDead && /Nothing else reaches here/.test(world.toasts[0]?.msg), 'nothing left that reaches: no signal');
await gm(() => n.setSceneSignal('A', 'DATA_POOL', null)); ok(st(n) === 'DATA_POOL 60', 'one back up: signal again');
await gm(() => n.setSceneSignal('A', 'CITINET', null)); ok(st(n) === 'CITINET 75', 'CitiNet back: home again');
n = login('NONE'); ok(n.isDeadZone && n.signalStrength === 0, 'login where nothing reaches: no signal');
n = login('ONLYLOCK'); ok(n.isDeadZone && n.getAvailableNetworks().map((x) => x.id).join() === 'CORPNET', 'only a locked network reaches: no signal, but it is listed');
ok((await n.switchNetwork('CORPNET')).reason === 'auth_required', '…and still asks for the login');
n._authenticatedNetworks.add('CORPNET'); reset(); await n.switchNetwork('CORPNET');
ok(st(n) === 'CORPNET 95' && count(EVENTS.NETWORK_CONNECTED) === 1, 'logged in: on it, signal back');
// a node carries a network onto the scene; 0% still wins
n = login('A'); await gm(() => n.saveNode({ networkId: 'DARKNET', sceneId: 'A', name: 'Drop' })); ok(n.getAvailableNetworks().some((x) => x.id === 'DARKNET'), 'a node carries DarkNet in');
await gm(() => n.setSceneSignal('A', 'DARKNET', 0)); ok(!n.getAvailableNetworks().some((x) => x.id === 'DARKNET'), 'at 0% it does not reach, node or not'); await gm(() => n.setSceneSignal('A', 'DARKNET', null));

// ═══ B6. a redraw keeps their choice ═══
n = login('START'); await n.switchNetwork('CITINET'); await go('START'); ok(n.currentNetworkId === 'CITINET', 'same scene drawn again: their own pick stays');
await gm(() => n.setSceneSignal('START', 'DATA_POOL', 40)); ok(n.currentNetworkId === 'CITINET', '…and a scene edit does not undo it');
await go('A'); await go('START'); ok(n.currentNetworkId === 'DARKNET', 'leaving and coming back applies the start network again');
await go('DEAD'); ok(n.isDeadZone); await go('START'); ok(st(n) === 'DARKNET 88', 'through a dead zone: back on, at the scene\'s level');

// ═══ C. held mail ═══
const ms = Object.create(MessageService.prototype);
const stamp = (d) => { ms._stampSignal(d); return d.signalDegradation || null; };
n = login('A'); const mail = {};
await go('DEAD'); ok(stamp(mail) === null, 'written in a dead zone: held, not garbled');
await go('A'); mail.signalDegradation = { corruptionLevel: 'heavy' }; ok(stamp(mail) === null, 'sent on 75%: clean, and an old stamp is dropped');
await gm(() => n.setSceneSignal('A', 'CITINET', 15)); ok(stamp(mail)?.corruptionLevel === 'heavy' && mail.signalDegradation.originalSignal === 15, 'sent on this scene\'s 15%: garbled by that');
await gm(() => n.setSceneSignal('A', 'CITINET', 40)); ok(stamp(mail)?.corruptionLevel === 'moderate', '40%: moderately');
ok(gm(() => stamp(mail)) === null, 'never the GM\'s'); await gm(() => n.setSceneSignal('A', 'CITINET', 15));
{ // the real flush, a message to several people held in the dead zone
  const out = []; const q = Object.create(MessageService.prototype);
  Object.assign(q, { _restoreQueue() {}, _saveQueue() {}, _syncQueueToGm() {}, _relayMessage: async (d) => { out.push(structuredClone(d)); return { success: true }; },
    _messageQueue: [{ messageId: 'm1', _fanout: [{}, {}], signalDegradation: { corruptionLevel: 'heavy', originalSignal: 0 } }] });
  await q.flushQueue(); ok(out[0]?.signalDegradation?.originalSignal === 15, 'held mail to several people is stamped when it goes out too');
  await gm(() => n.setSceneSignal('A', 'CITINET', null));
  q._messageQueue = [{ messageId: 'm2', _fanout: [{}, {}], signalDegradation: { corruptionLevel: 'heavy', originalSignal: 0 } }];
  await q.flushQueue(); ok(out[1] && !out[1].signalDegradation, '…clean on a good signal, even one held by an older version');
}

// ═══ D. writes ═══
ok((await n.setSceneSignal('A', 'CITINET', 10)).success === false && n.sceneSignalOf('CITINET', 'A') === null, 'a player cannot set it');
ok((await gm(() => n.setSceneSignal('ZZ', 'CITINET', 10))).success === false && (await gm(() => n.setSceneSignal('A', 'ZZ', 10))).success === false && (await gm(() => n.setSceneSignal('A', 'CITINET', 'abc'))).success === false, 'unknown scene, unknown network, not a number: refused');
await gm(() => n.setSceneSignal('A', 'CITINET', 250)); ok(n.sceneSignalOf('CITINET', 'A') === 100, 'clamped');
await gm(() => n.setSceneSignal('A', 'DARKNET', 20)); await gm(() => n.setSceneSignal('A', 'CITINET', null)); ok(n.sceneSignalOf('DARKNET', 'A') === 20, 'reset removes one network\'s entry, not the others');
{ const w = world.writes.length; await gm(() => n.setSceneSignal('A', 'CITINET', null)); ok(world.writes.length === w, 'reset with nothing set writes nothing'); }
// the GM forcing themself somewhere by macro holds until they change scene
await gm(async () => { await n.switchNetwork('GOVNET', { force: true }); n.syncScene(); ok(n.currentNetworkId === 'GOVNET', 'a GM\'s own forced switch is not undone by a sync'); });

// ═══ E. readers ═══
const reads = ['MessageComposer/MessageComposerApp', 'MessageViewer/MessageViewerApp', 'NetworkNodes/NodeConsoleApp', 'Terminal/TerminalViewerApp', 'AdminPanel/tabs/OverviewTab'].map((f) => `scripts/ui/${f}.js`)
  .concat(['scripts/services/NotificationService.js', 'scripts/services/MessageService.js', 'scripts/services/CallService.js', 'scripts/integrations/publicApi.js']);
for (const f of reads) {
  const bad = read(f).split('\n').filter((l) => /\b(net|network|viaNetwork|viaNet|i\.network|n)\??\.signalStrength\b/.test(l) && !/n\.signalStrength \?\? 0, deadZone|net\.state !== |ns\.signalStrength \?\?/.test(l));
  ok(!bad.length, `${f} asks signalFor, not the network's own number: ${bad[0]?.trim().slice(0, 100)}`);
}
ok(!/_signalStrength/.test(read('scripts/services/NetworkService.js') + read('scripts/integrations/DocumentSyncBridge.js')), 'no stored copy of the live signal is left');
const { TerminalService } = await imp('scripts/services/TerminalService.js');
const term = Object.create(TerminalService.prototype);
const cfg = (wired) => { term.getConfig = () => ({ connection: { defaultNetworkId: 'CITINET', interfaces: [{ networkId: 'CITINET', wired }] } }); term.getState = () => ({ connection: { currentNetworkId: '__DEFAULT__' } }); return term.getUplink({}); };
n = login('A'); ok(cfg(false).networkId === 'CITINET', 'terminal: uplink on'); await go('NONE');
ok(cfg(false).networkId === null && cfg(false).cutNetworkId === 'CITINET' && cfg(true).networkId === 'CITINET', 'terminal: 0% cuts a wireless uplink, a wired one holds');
const { sceneNetworks } = await imp('scripts/utils/overviewModel.js');
const all = n.getAllNetworks();
ok(sceneNetworks(all, { id: 'x', signals: { CITINET: 20, DATA_POOL: 0 } }).map((x) => `${x.id}:${x.signal}`).join() === 'CITINET:20', 'Overview: a scene\'s own levels, 0% left out');
{ const { buildApiV2 } = await imp('scripts/integrations/publicApi.js'); const api = buildApiV2();
  const r = await api.networks.forScene('B'); ok(r.ok && r.data.networks.find((x) => x.id === 'CITINET').signal === 30, 'API: forScene gives each network\'s signal on that scene'); }
{ const hooked = []; const H = globalThis.Hooks; globalThis.Hooks = { on: (k, f) => hooked.push([k, f]) }; const real = Bridge._onSettingUpdate; const seen = [];
  Bridge._hookIds = []; (Bridge.initialize || Bridge.register).call(Bridge, bus); Bridge._onSettingUpdate = (s) => seen.push(s.key);
  for (const [k, f] of hooked) if (k === 'createSetting') f({ key: `${M}.coreNetworkOverrides` });
  Bridge._onSettingUpdate = real; globalThis.Hooks = H; ok(seen.length === 1, 'the first edit of a network in a world (it CREATES the setting) reaches players too'); }

console.log(`\ntest-scene-signal: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
