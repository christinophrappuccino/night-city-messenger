// NCM batch (Discord 2026-12-12: a scheduled message counted down ~163,000 hours on Simple Calendar, ticked while the
// calendar was paused, and did not show in the NPC's inbox; the Schedule Message macro opened on today's date).
// Run as a GM after reloading the world. No world writes. Whispers a PASS/FAIL card + a by-hand list.
(async () => {
  const results = [];
  const check = (name, pass, note = '') => results.push({ name, pass: !!pass, note });
  const MID = 'night-city-messenger';
  const base = `/modules/${MID}/scripts`;
  try {
    if (!game.user.isGM) throw new Error('Run as a GM');
    const ts = game.nightcity?.timeService;
    const info = ts?.getProviderInfo?.();
    check(`Clock: ${info?.effectiveLabel || '?'} reads ${ts?.getCurrentTime?.() || '?'}`, !!info, 'should be your calendar date, not today');

    // 1. the composer schedules on the game clock
    const src = await (await fetch(`${base}/ui/MessageComposer/MessageComposerApp.js`, { cache: 'no-store' })).text();
    check('The composer schedules with useGameTime: true', /scheduleMessage\(\s*messageData,\s*deliveryTime,\s*\{\s*useGameTime:\s*true/.test(src));
    check('The old real-clock flag is gone', !/scheduleGameTime/.test(src));

    // 2. the inbox Scheduled list finds a contact-only NPC's mail
    const ms = game.nightcity?.messageService;
    check('MessageService.senderInboxIdOf exists', typeof ms?.senderInboxIdOf === 'function');
    const npc = (game.nightcity?.masterContactService?.getAll?.() || []).find((c) => !c.actorId && !c.identityOf);
    if (npc && ms?.senderInboxIdOf) check(`${npc.name} (no character sheet): scheduled mail lists in its own inbox`, ms.senderInboxIdOf({ fromContactId: npc.id }) === npc.id);
    else check('No contact-only NPC to check (skipped)', true);

    // 3. the pending queue: any entry still on the real clock was made before this fix
    const old = (game.nightcity?.schedulingService?.getPending?.() || []).filter((e) => e.useGameTime === false);
    check(`Pending scheduled messages on the real clock: ${old.length}`, true, old.length ? 'made before the fix: cancel and schedule again' : '');

    // 4. the shipped macro (the WORLD copy updates only through Admin → Tools → Import / Reinstall Macros)
    const pack = game.packs.get(`${MID}.ncm-macros-gm`);
    const docs = pack ? await pack.getDocuments() : [];
    const shipped = docs.find((m) => m.name === 'Schedule Message');
    check('The shipped Schedule Message macro opens on game time', /timeService/.test(shipped?.command || '') && /useGameTime: true/.test(shipped?.command || ''));
    const world = game.macros.find((m) => m.name === 'Schedule Message' && m.getFlag(MID, 'managed'));
    if (world) check('Your world copy is the new one', world.command === shipped?.command, 'if not: Admin → Tools → Import / Reinstall Macros');
  } catch (err) {
    check('The test ran without an error', false, err.message);
  }
  const ok = results.every((r) => r.pass);
  const rows = results.map((r) => `<li>${r.pass ? '✔' : '✘'} ${Handlebars.escapeExpression(r.name)}${r.note ? ` — <i>${Handlebars.escapeExpression(String(r.note))}</i>` : ''}</li>`).join('');
  ChatMessage.create({ whisper: [game.user.id], content: `<b>NCM scheduled mail on the game clock: ${ok ? 'PASS ✔' : 'FAIL ✘'}</b><ul>${rows}</ul><p style="font-size:12px">By hand (time provider = your calendar module):<br>
    1. Admin → Messages → new message from an NPC, Schedule: the box opens on the calendar date. Pick 10 minutes later, send. Outbox shows ~10 minutes, not 163,000 hours.<br>
    2. Pause the calendar: the countdown holds. Advance the calendar past it: the message is delivered.<br>
    3. Do the same from an NPC with no character sheet: the message is listed in that NPC's inbox under Scheduled.<br>
    4. Reinstall macros (Admin → Tools), run Schedule Message: "Deliver at (game time)" opens one hour after the calendar time; schedule it and check the Outbox.</p>` });
})();
