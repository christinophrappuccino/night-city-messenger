// NCM batch (Aegaeon, 2026-12-29: "changing a network's signal on one scene changes it on every scene"). Run as the GM
// after reloading the world. It makes two throwaway scenes, moves YOU between them, checks the signal, then deletes both
// and puts you back. Players are not moved. Whispers a PASS/FAIL card + a by-hand list.
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const M = 'night-city-messenger', ns = game.nightcity, net = ns.networkService, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const home = game.scenes.viewed, homeNet = net.currentNetworkId, made = [];
  const st = () => `${net.currentNetworkId} ${net.signalStrength}%${net.isDeadZone ? ' (no signal)' : ''}`;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    if (net.simple) throw new Error('Simple network mode is on (Network simulation is off): there is nothing to test');
    const make = async (name, flags = {}) => { const s = await Scene.create({ name, width: 500, height: 500, padding: 0, navigation: false, flags: { [M]: flags } }); made.push(s); return s; };
    const a = await make('NCM Signal Test A'), b = await make('NCM Signal Test B', { networkAvailability: { DARKNET: true }, defaultNetwork: 'DARKNET', networkSignal: { DARKNET: 88 } });
    const go = async (s) => { await s.view(); await sleep(700); };
    const def = net.getNetwork('CITINET').signalStrength;
    await go(a); await net.switchNetwork('CITINET'); await sleep(200);
    check('A new scene uses the default', net.signalStrength === def, st());
    await net.setSceneSignal(a.id, 'CITINET', 35); await sleep(300);
    check('A level set here changes this scene at once', net.signalStrength === 35, st());
    check('Other scenes and the network itself are unchanged', net.signalFor('CITINET', b.id) === def && net.getNetwork('CITINET').signalStrength === def, `other scene ${net.signalFor('CITINET', b.id)}%`);
    await go(b); check('Moving to a scene with a start network: on it, at that scene\'s level', st() === 'DARKNET 88%', st());
    await net.switchNetwork('CITINET'); await b.setFlag(M, 'probe', 1); await b.view(); await sleep(400);
    check('A scene edit keeps the network you picked', net.currentNetworkId === 'CITINET', st());
    await go(a); check('Back on the first scene: its own level', st() === 'CITINET 35%', st());
    await net.toggleDeadZone(a.id, true); await sleep(500); check('Dead zone on: no signal', net.isDeadZone && net.signalStrength === 0, st());
    await net.setSceneSignal(a.id, 'CITINET', 60); await sleep(300); check('A level set in a dead zone shows no signal', net.signalStrength === 0, st());
    await net.toggleDeadZone(a.id, false); await sleep(500); check('Dead zone off: the level it was given', st() === 'CITINET 60%', st());
    await net.setSceneSignal(a.id, 'CITINET', 0); await sleep(400);
    check('0%: it does not reach this scene, and you are moved off it', net.currentNetworkId !== 'CITINET' && !net.getAvailableNetworks().some((n) => n.id === 'CITINET'), st());
    await net.setSceneSignal(a.id, 'CITINET', null); await sleep(400);
    check('Back to the default: the entry is gone, and you are back on it', st() === `CITINET ${def}%` && a.getFlag(M, 'networkSignal')?.CITINET === undefined, st());
    // the real tab
    await net.setSceneSignal(a.id, 'CITINET', 35);
    const app = ns.openAdminTab('networks', { popout: true, select: 'view:scene' }); await sleep(1500);
    const el = document.querySelector('.ncm-net2-dialcol[data-network-id="CITINET"]');
    check('This scene shows "Set here" with a reset button', !!el?.querySelector('.ncm-net2-dialsrc__t.is-own') && !!el?.querySelector('[data-op="sigReset"]'));
    el?.querySelector('[data-op="sigReset"]')?.click(); await sleep(900);
    check('The reset button puts it back', net.sceneSignalOf('CITINET', a.id) === null && !document.querySelector('.ncm-net2-dialcol[data-network-id="CITINET"] .is-own'), st());
    const step = document.querySelector('.ncm-net2-dialcol[data-network-id="CITINET"] [data-dial-step="1"]'); step?.click(); await sleep(1200);
    check('The ▲ button beside the number sets it for this scene', net.sceneSignalOf('CITINET', a.id) === Math.min(100, def + 1) && net.getNetwork('CITINET').signalStrength === def, `${net.sceneSignalOf('CITINET', a.id)}%`);
    (await app)?.close?.();
  } catch (err) { check('The test ran to the end', false, err.message); console.error(err); }
  try { if (home) { await home.view(); await sleep(500); } } catch (e) { console.warn(e); }
  for (const s of made) { try { await s.delete(); } catch (e) { console.warn(e); } }
  try { if (net.currentNetworkId !== homeNet) await net.switchNetwork(homeNet); } catch { /* not here */ }
  const bad = results.filter((r) => !r.pass).length;
  const rows = results.map((r) => `<li style="color:${r.pass ? '#1a7f37' : '#c62828'}"><b>${r.pass ? 'PASS' : 'FAIL'}</b> ${foundry.utils.escapeHTML?.(r.name) ?? r.name}${r.note ? ` <i>(${r.note})</i>` : ''}</li>`).join('');
  await ChatMessage.create({ whisper: [game.user.id], content: `<h3>Signal per scene: ${bad ? `${bad} FAILED` : 'all passed'} (${results.length})</h3><ul>${rows}</ul>
    <b>By hand, with a player logged in on the scene:</b><ol><li>Drag CitiNet to 20%: their bars drop at once, and mail they send arrives garbled.</li>
    <li>Pull the dead-zone lever: they get the No signal warning. Write a mail (it is held), lift the lever: it arrives, not garbled if the signal is good.</li>
    <li>Set CitiNet to 0%: they move to another network, with a notice.</li><li>Have them reload while on a dead-zone scene: no signal from the start.</li></ol>` });
  return { bad, results };
})();
