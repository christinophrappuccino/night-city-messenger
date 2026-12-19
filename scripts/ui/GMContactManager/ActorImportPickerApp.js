/**
 * Actor Import Picker — Quick Import Actor as NPC contact
 * @file scripts/ui/GMContactManager/ActorImportPickerApp.js
 * @module night-city-messenger
 * @description GM-only searchable list of world actors that can be imported as
 *   master contacts. Picking an actor closes this window and opens Admin →
 *   Contacts on a new contact pre-filled and linked to that actor
 *   (see ContactsTab.startCreateFromActor).
 *
 *   Importable = NOT player-owned AND not already linked to a master contact.
 *   Extends BaseApplication (ApplicationV2 + HandlebarsApplicationMixin).
 */

import { ncmNotify } from '../../utils/notify.js';
import { MODULE_ID, TEMPLATES } from '../../utils/constants.js';
import { log, isPersonActor, isPlayerCharacter } from '../../utils/helpers.js';
import { BaseApplication } from '../BaseApplication.js';
import { firstRole } from '../../utils/cpr.js';

export class ActorImportPickerApp extends BaseApplication {

  /** GM tool — follows the Admin Panel theme + text size (utils/adminTheme.js). */
  static ADMIN_THEMED = true;

  get masterContactService() { return game.nightcity?.masterContactService; }

  static DEFAULT_OPTIONS = foundry.utils.mergeObject(super.DEFAULT_OPTIONS, {
    id: 'ncm-actor-import-picker',
    classes: ['ncm-app', 'ncm-actor-import-picker'],
    window: {
      title: 'Import Actor as Contact',
      icon: 'fas fa-user-plus',
      resizable: true,
      minimizable: true,
    },
    position: {
      width: 440,
      height: 560,
    },
    actions: {
      pickActor: ActorImportPickerApp._onPickActor,
    },
  }, { inplace: false });

  static PARTS = {
    main: { template: TEMPLATES.ACTOR_IMPORT_PICKER },
  };

  // ═══════════════════════════════════════════════════════════
  //  Data Preparation
  // ═══════════════════════════════════════════════════════════

  async _prepareContext(options) {
    // Actor IDs already linked to a master contact — hide these.
    const linkedActorIds = new Set(
      (this.masterContactService?.getAll?.() ?? [])
        .map(c => c.actorId)
        .filter(Boolean)
    );

    const actors = (game.actors?.contents ?? [])
      .filter(a => !isPlayerCharacter(a) && isPersonActor(a) && !linkedActorIds.has(a.id))
      .map(a => {
        // CPR roles are actor items (type 'role'), not actor.system.role.
        const roleItem = firstRole(a);
        const roleLabel = (roleItem?.name || '').toUpperCase();
        const hasImg = !!a.img && !a.img.includes('mystery-man');
        return {
          id: a.id,
          name: a.name,
          img: a.img,
          hasImg,
          initial: (a.name || '?').charAt(0).toUpperCase(),
          roleLabel,
          search: `${a.name} ${roleLabel}`.toLowerCase(),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      actors,
      total: actors.length,
    };
  }

  // ═══════════════════════════════════════════════════════════
  //  Lifecycle — DOM wiring
  // ═══════════════════════════════════════════════════════════

  _onRender(context, options) {
    super._onRender(context, options);

    const input = this.element?.querySelector('.ncm-aip__search-input');
    if (!input) return;

    // Live client-side filtering — no re-render, so focus is preserved.
    const rows = Array.from(this.element.querySelectorAll('.ncm-aip__row'));
    const countEl = this.element.querySelector('.ncm-aip__count b');

    // Rows hide via the `hidden` attribute, NOT an inline `style.display` —
    // the row's stylesheet rule is `display:flex !important`, which beats an
    // inline `none`, so the list never visibly narrowed (2026-09 tester report).
    // actor-import-picker.css pairs it with `[hidden] { display:none !important }`.
    const applyFilter = () => {
      const q = input.value.toLowerCase().trim();
      let visible = 0;
      for (const row of rows) {
        const match = !q || (row.dataset.search || '').includes(q);
        row.hidden = !match;
        if (match) visible++;
      }
      if (countEl) countEl.textContent = visible;
    };

    input.addEventListener('input', applyFilter);

    // Enter picks the top match: the single visible row, or — when several
    // remain — the first whose name starts with the query, else the first
    // visible row (the list is alphabetical, so this is the one at the top).
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const q = input.value.toLowerCase().trim();
      const shown = rows.filter(r => !r.hidden);
      if (!shown.length || (!q && shown.length > 1)) return;
      e.preventDefault();
      const pick = shown.length === 1
        ? shown[0]
        : (shown.find(r => (r.dataset.search || '').startsWith(q)) || shown[0]);
      pick.click();
    });

    input.focus();
  }

  // ═══════════════════════════════════════════════════════════
  //  Action Handlers
  // ═══════════════════════════════════════════════════════════

  static async _onPickActor(event, target) {
    const actorId = target.dataset.actorId;
    if (!actorId) return;

    await this.close();

    // Admin → Contacts opens its edit form pre-filled from the actor (ContactsTab.startCreateFromActor).
    const panel = await game.nightcity?.openAdminTab?.('contacts', { select: { create: 'actor', actorId } });
    if (panel) log.info(`Admin: Importing actor ${actorId} as new contact`);
    else ncmNotify.warn('NCM | Could not open Admin → Contacts.');
  }
}
