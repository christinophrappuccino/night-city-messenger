// NCM batch (Discord reports 2026-12-02: a "<div>" in the new-message pop-up, the Identity drawer showing one role or
// none, composer autosave writing the character every 30 s when nothing changed, and Save to inventory for a shard
// attached to mail). Run as a GM after reloading the world. No world writes. Whispers a PASS/FAIL card + a by-hand list.
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const MID = 'night-city-messenger';
  const base = `/modules/${MID}/scripts`;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');

    // 1. the new-mail toast shows plain text
    const { htmlToPreview } = await import(`${base}/utils/helpers.js`);
    check('A body\'s HTML becomes one line of plain text', htmlToPreview('<div>Meet me</div><div>at the bar &amp; grill</div>') === 'Meet me at the bar & grill');
    const ns = game.nightcity?.notificationService;
    if (ns?.showMessageNotification) {
      let shown = null;
      const real = ns.showToastV2, realBadge = ns._updateUnreadBadge;
      ns.showToastV2 = (o) => { shown = o; return null; };
      ns._updateUnreadBadge = () => {};
      try { ns.showMessageNotification({ messageId: `ncm-test-${Date.now()}`, fromName: 'Test', subject: 'Toast', preview: '<div>Hello</div><div>there</div>' }); }
      finally { ns.showToastV2 = real; ns._updateUnreadBadge = realBadge; }
      check('The new-message toast has no <div> in it', shown && !/<\/?div/i.test(shown.detail), shown?.detail);
    } else check('Notification service not found (skipped)', true);

    // 2. the Identity drawer lists every role with its rank
    const pc = game.actors.find((a) => a.type === 'character' && a.items.some((i) => i.type === 'role'));
    if (pc) {
      const { MessageViewerApp } = await import(`${base}/ui/MessageViewer/MessageViewerApp.js`);
      const src = MessageViewerApp.prototype._prepareContext?.toString() || '';
      check('The drawer reads roles from the character\'s role items', /roleItems\(viewingActor\)/.test(src) && !/system\?\.role/.test(src));
      const roles = pc.items.filter((i) => i.type === 'role').map((r) => r.name);
      check(`${pc.name} holds ${roles.length} role(s): ${roles.join(', ')}`, true);
    } else check('No character with a role item to check (skipped)', true);

    // 3. autosave skips an unchanged draft
    const { MessageComposerApp } = await import(`${base}/ui/MessageComposer/MessageComposerApp.js`);
    check('Autosave skips a draft that has not changed', /_lastDraftSig/.test(MessageComposerApp.prototype._performAutoSave.toString()));

    // 4. Save a mailed shard to inventory (read-only: saveStatus only)
    const ds = game.nightcity?.dataShardService;
    check('The shard service can save to inventory', ['saveStatus', 'saveToInventory', 'handleSaveRequest'].every((f) => typeof ds?.[f] === 'function'));
    let setting = null; try { setting = game.settings.get(MID, 'shardSaveToInventory'); } catch { /* not registered */ }
    check('The "Players Can Save Mailed Shards" setting exists', typeof setting === 'boolean', `value: ${setting}`);
    const worldShard = game.items.find((i) => ds?.isDataShard?.(i));
    const pcForSave = game.actors.find((a) => a.type === 'character' && a.hasPlayerOwner);
    if (worldShard && pcForSave) {
      const st = ds.saveStatus(worldShard, pcForSave, { asGM: false });
      check(`"${worldShard.name}" for ${pcForSave.name}, as a player would see it: ${st.code}`, ['ok', 'saved', 'once', 'off', 'destroyed'].includes(st.code));
    } else check('No world shard and player character to check (skipped)', true);
  } catch (err) {
    check('The test ran without an error', false, err.message);
  }
  const ok = results.every((r) => r.pass);
  const rows = results.map((r) => `<li>${r.pass ? '✔' : '✘'} ${Handlebars.escapeExpression(r.name)}${r.note ? ` — <i>${Handlebars.escapeExpression(String(r.note))}</i>` : ''}</li>`).join('');
  ChatMessage.create({ whisper: [game.user.id], content: `<b>NCM Discord batch 2026-12-02: ${ok ? 'PASS ✔' : 'FAIL ✘'}</b><ul>${rows}</ul><p style="font-size:12px">By hand:<br>
    1. As a player, receive a message with two lines (or a bold word): the pop-up shows plain text, no &lt;div&gt;.<br>
    2. Give a character two role items (Solo + Netrunner). Open their Messenger → Identity drawer: it reads "Solo 4 / Netrunner 2".<br>
    3. Shard composer → System Log: type in a line's message field. Letters go in; only Enter starts the next line. (This is PR #7 — merge it first.)<br>
    4. Open a composer, type, wait past 30 s with the character sheet open: it saves once ("Saved hh:mm"), then the sheet stops refreshing while you leave the draft alone.<br>
    5. Mail a world shard (one with an Eddies entry) to a player. As the player, open the message: the shard card has a Save button. Click it (GM online): "saved to … inventory", the button reads Saved, the shard is in the character sheet's gear and on the Agent's Shards tab as Inventory.<br>
    6. Open the saved copy: same entries, the Eddies entry already claimed, a program reads SPENT COPY (no Run / Deploy; not offered on a terminal's Upload). A disguised program still shows its cover. Claim the eddies and run the program on the mailed one: both still work. Delete the copy from the sheet: the button reads Saved (once per character); as GM you can still save it again.<br>
    7. Module Settings → Shards: switch "Players Can Save Mailed Shards" off. The player's button disappears; yours stays.</p>` });
})();
