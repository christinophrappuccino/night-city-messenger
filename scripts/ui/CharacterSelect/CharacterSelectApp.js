/**
 * Character Select Application
 * @file scripts/ui/CharacterSelect/CharacterSelectApp.js
 * @module night-city-messenger
 * @description Character select screen for NCM. Roster + spotlight layout.
 *   Roles resolved from actor items (CPR stores roles as item type 'role').
 *   Search bar for GM with many characters. Smooth transition animations.
 */

import { ncmNotify } from '../../utils/notify.js';
import { BaseApplication } from '../BaseApplication.js';
import { MODULE_ID } from '../../utils/constants.js';
import { log, isGM, isHiddenCharacter, isPlayerCharacter } from '../../utils/helpers.js';
import { MessageRepository } from '../../data/MessageRepository.js';
import { gmInboxRoster } from '../../utils/inboxRoster.js';
import { roleItems, roleRank } from '../../utils/cpr.js';

const CONNECT_STEP_DELAY_MS = 400;
const SUCCESS_HOLD_MS = 1000;
const PORTRAIT_COLORS = ['cyan', 'gold', 'purple', 'red'];

/** CPR role → role ability name mapping (from CPR system data) */
const ROLE_ABILITY_MAP = {
  exec: 'Teamwork', fixer: 'Operator', lawman: 'Backup', media: 'Credibility',
  medtech: 'Medicine', netrunner: 'Interface', nomad: 'Moto',
  rockerboy: 'Charismatic Impact', solo: 'Combat Awareness', tech: 'Maker',
};

export class CharacterSelectApp extends BaseApplication {

  static DEFAULT_OPTIONS = {
    id: 'ncm-character-select',
    classes: ['ncm-app', 'ncm-character-select-window'],
    position: { width: 800, height: 560 },
    window: {
      title: 'Night City Messenger',
      icon: 'fas fa-satellite-dish',
      resizable: true,
      minimizable: true,
    },
    actions: {
      'select-entry': CharacterSelectApp._onSelectEntry,
      'jack-in': CharacterSelectApp._onJackIn,
    },
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/character-select/character-select.hbs`,
    },
  };

  /** @type {string|null} Currently selected entry ID */
  _selectedId = null;

  /** @type {boolean} Whether a jack-in sequence is in progress */
  _jackingIn = false;

  /** @type {number} Saved scroll position for roster list */
  _savedScrollTop = 0;

  // ═══════════════════════════════════════════════════════
  //  Data Preparation
  // ═══════════════════════════════════════════════════════

  async _prepareContext(options) {
    const networkService = game.nightcity?.networkService;
    const signalStrength = networkService?.signalStrength ?? 100;
    const isDeadZone = networkService?.isDeadZone ?? false;
    const currentNetwork = networkService?.currentNetwork;
    const networkName = isDeadZone ? 'NO SIGNAL' : (currentNetwork?.name || 'CITINET');
    const networkOnline = !isDeadZone && signalStrength > 0;

    const activeBarCount = isDeadZone ? 0
      : signalStrength >= 80 ? 4
      : signalStrength >= 50 ? 3
      : signalStrength >= 25 ? 2
      : signalStrength > 0 ? 1 : 0;
    const signalBars = [1, 2, 3, 4].map(i => ({ on: i <= activeBarCount }));

    const characters = this._buildCharacterList();
    const npcs = isGM() ? this._buildNpcList(characters) : [];

    if (!this._selectedId && characters.length) {
      this._selectedId = characters[0].id;
    }

    const isAdminSelected = this._selectedId === '__admin__';
    const selectedCharacter = isAdminSelected
      ? null
      : [...characters, ...npcs].find(c => c.id === this._selectedId) || null;

    let adminStats = null;
    if (isAdminSelected) {
      adminStats = this._getAdminStats();
    }

    return {
      isGM: isGM(),
      characters,
      npcs,
      selectedCharacter,
      isAdminSelected,
      adminStats,
      networkName,
      networkOnline,
      signalPercent: signalStrength,
      signalBars,
    };
  }

  // ═══════════════════════════════════════════════════════
  //  Character List — role data from actor items
  // ═══════════════════════════════════════════════════════

  _buildCharacterList() {
    const actors = game.actors?.contents || [];
    const characters = [];

    for (const actor of actors) {
      if (!isGM() && !actor.isOwner) continue;
      if (actor.type !== 'character' || isHiddenCharacter(actor.id)) continue;
      // A GM's unowned characters are NPCs, and list with the rest of them.
      if (isGM() && !isPlayerCharacter(actor) && actor.id !== game.user.character?.id) continue;

      const email = game.nightcity?.contactRepository?.getActorEmail?.(actor.id)
        || actor.getFlag?.(MODULE_ID, 'emailHandle')
        || actor.getFlag?.(MODULE_ID, 'email')
        || null;

      // ── Resolve roles from actor items (CPR stores roles as items) ──
      const roles = roleItems(actor);
      let roleLabel = 'Unknown Role';
      if (roles.length > 0) {
        const roleParts = roles.map(r => {
          const rank = roleRank(r);
          return `${r.name} ${rank}`;
        });
        roleLabel = roleParts.join(' / ');
      }

      const stats = this._getCharacterStats(actor.id);

      const colorIndex = actor.id.split('').reduce((s, c) => s + c.charCodeAt(0), 0) % PORTRAIT_COLORS.length;
      const hasCustomImg = actor.img && !actor.img.includes('mystery-man');

      characters.push({
        id: actor.id,
        name: actor.name,
        img: hasCustomImg ? actor.img : null,
        initial: (actor.name?.[0] || '?').toUpperCase(),
        colorClass: PORTRAIT_COLORS[colorIndex],
        roleLabel,
        email,
        selected: actor.id === this._selectedId,
        unreadCount: stats.unread,
        totalMessages: stats.total,
        shardCount: stats.shards,
        draftCount: stats.drafts,
      });
    }

    // Most unread first — matches the unread badge shown on each roster row, so the
    // visible ordering lines up with the visible counts. Ties break by total message
    // count (desc), then name (asc) for a stable order.
    characters.sort((a, b) =>
      (b.unreadCount - a.unreadCount)
      || (b.totalMessages - a.totalMessages)
      || a.name.localeCompare(b.name)
    );

    return characters;
  }

  /** GM: every NPC inbox, sheet or no sheet. Shard counts are only read for the one on show, since a world can hold hundreds. */
  _buildNpcList(characters) {
    const listed = new Set(characters.map((c) => c.id));
    return gmInboxRoster().filter((r) => r.kind !== 'player' && !listed.has(r.id)).map((r) => {
      const colorIndex = r.id.split('').reduce((s, c) => s + c.charCodeAt(0), 0) % PORTRAIT_COLORS.length;
      const selected = r.id === this._selectedId;
      return {
        id: r.id, name: r.name, img: r.img || null, initial: (r.name?.[0] || '?').toUpperCase(), colorClass: PORTRAIT_COLORS[colorIndex],
        roleLabel: r.sub || (r.kind === 'system' ? 'System address' : 'NPC'), email: r.email || null, selected, search: r.search,
        unreadCount: r.unread, totalMessages: r.total, shardCount: selected ? this._getCharacterStats(r.id).shards : 0, draftCount: 0,
      };
    });
  }

  _getCharacterStats(actorId) {
    const stats = { unread: 0, total: 0, shards: 0, drafts: 0 };
    try {
      // Resolve the actor's inbox by flag-based identity (legacy-name fallback
      // is handled inside identifyInbox) — current worlds use human-readable
      // journal names, so a `NCM-Inbox-<id>` name lookup finds nothing.
      const journal = game.journal?.find(j => {
        const inbox = MessageRepository.identifyInbox(j);
        return inbox && inbox.ownerId === actorId;
      });
      if (journal) {
        for (const page of journal.pages) {
          const flags = page.flags?.[MODULE_ID];
          if (!flags?.messageId) continue;
          if (flags.status?.deleted || flags.status?.spam) continue;
          stats.total++;
          if (!flags.status?.read && !flags.status?.sent) stats.unread++;
          if (flags.status?.draft) stats.drafts++;
        }
      }

      const actor = game.actors.get(actorId);
      if (actor) {
        for (const item of actor.items) {
          const config = item.getFlag(MODULE_ID, 'shardConfig') || item.getFlag(MODULE_ID, 'config');
          if (config) stats.shards++;
        }
      }
    } catch (err) {
      log.debug('CharacterSelect: Error getting stats for', actorId, err);
    }
    return stats;
  }

  _getAdminStats() {
    let totalUnread = 0;
    let actorCount = 0;
    const networkCount = game.nightcity?.networkService?.getAllNetworks?.()?.length ?? 0;
    const alertCount = 0;

    for (const actor of (game.actors?.contents || [])) {
      if (actor.type !== 'character' || isHiddenCharacter(actor.id)) continue;
      actorCount++;
      const stats = this._getCharacterStats(actor.id);
      totalUnread += stats.unread;
    }

    return { totalUnread, actorCount, networkCount, alertCount };
  }

  // ═══════════════════════════════════════════════════════
  //  Post-Render — wire up search
  // ═══════════════════════════════════════════════════════

  _onRender(context, options) {
    super._onRender(context, options);

    // Wire search input
    const searchInput = this.element?.querySelector('[data-el="roster-search"]');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => this._onSearchInput(e));
    }

    // Restore scroll position
    const listEl = this.element?.querySelector('.ncm-cs__roster-list');
    if (listEl && this._savedScrollTop) {
      listEl.scrollTop = this._savedScrollTop;
    }
  }

  _onSearchInput(event) {
    const query = (event.target.value || '').toLowerCase().trim();
    const entries = this.element?.querySelectorAll('.ncm-cs__entry:not(.admin)') || [];

    for (const entry of entries) {
      const name = entry.querySelector('.ncm-cs__entry-name')?.textContent?.toLowerCase() || '';
      const role = entry.querySelector('.ncm-cs__entry-role')?.textContent?.toLowerCase() || '';
      const matches = !query || name.includes(query) || role.includes(query) || (entry.dataset.search || '').includes(query);
      entry.style.display = matches ? '' : 'none';
    }
    // A section with nobody left in it loses its heading.
    this.element?.querySelectorAll('.ncm-cs__divider[data-section]').forEach((d) => {
      const any = [...(this.element.querySelectorAll(`.ncm-cs__entry[data-section="${d.dataset.section}"]`) || [])].some((e) => e.style.display !== 'none');
      d.style.display = any ? '' : 'none';
    });
  }

  // ═══════════════════════════════════════════════════════
  //  Actions
  // ═══════════════════════════════════════════════════════

  static _onSelectEntry(event, target) {
    if (this._jackingIn) return;
    const entryId = target.closest('[data-entry-id]')?.dataset.entryId;
    if (!entryId) return;

    // Save scroll position before re-render
    const listEl = this.element?.querySelector('.ncm-cs__roster-list');
    if (listEl) this._savedScrollTop = listEl.scrollTop;

    this._selectedId = entryId;
    this.render(true);
  }

  static _onJackIn(event, target) {
    if (this._jackingIn) return;
    if (!this._selectedId) {
      ncmNotify.warn('NCM | Select a character first.');
      return;
    }
    if (this._selectedId === '__admin__') {
      this._enterAdmin();
      return;
    }
    this._jackIn(this._selectedId);
  }

  // ═══════════════════════════════════════════════════════
  //  Jack In Sequence
  // ═══════════════════════════════════════════════════════

  async _jackIn(actorId) {
    this._jackingIn = true;
    const el = this.element;
    if (!el) return;

    const actor = game.actors.get(actorId);
    const email = game.nightcity?.contactRepository?.getActorEmail?.(actorId) || '';

    const roster = el.querySelector('[data-el="roster"]');
    if (roster) roster.classList.add('locked');

    const conName = el.querySelector('[data-el="con-name"]');
    const conEmail = el.querySelector('[data-el="con-email"]');
    if (conName) conName.textContent = actor?.name || 'Unknown';
    if (conEmail) conEmail.textContent = email;

    const btn = el.querySelector('[data-el="jack-in-btn"]');
    if (btn) btn.classList.add('connecting');

    const rosterSub = el.querySelector('[data-el="roster-sub"]');
    if (rosterSub) rosterSub.textContent = 'Connecting...';

    const overlay = el.querySelector('[data-el="connecting-overlay"]');
    if (overlay) overlay.classList.add('active');

    const steps = el.querySelectorAll('[data-el="con-steps"] .ncm-cs__con-step');
    for (let i = 0; i < steps.length; i++) {
      await this._delay(CONNECT_STEP_DELAY_MS);
      if (!this.rendered) return;

      if (i > 0) {
        steps[i - 1].classList.remove('active');
        steps[i - 1].classList.add('done');
        const prevIcon = steps[i - 1].querySelector('i');
        if (prevIcon) prevIcon.className = 'fas fa-check';
      }

      steps[i].classList.add('active');
      const curIcon = steps[i].querySelector('i');
      if (curIcon) curIcon.className = 'fas fa-circle-notch fa-spin';
    }

    await this._delay(CONNECT_STEP_DELAY_MS);
    if (!this.rendered) return;
    const lastStep = steps[steps.length - 1];
    if (lastStep) {
      lastStep.classList.remove('active');
      lastStep.classList.add('done');
      const lastIcon = lastStep.querySelector('i');
      if (lastIcon) lastIcon.className = 'fas fa-check';
    }

    const successOverlay = el.querySelector('[data-el="success-overlay"]');
    const successName = el.querySelector('[data-el="success-name"]');
    if (successName) successName.textContent = actor?.name || game.nightcity?.masterContactService?.getContact?.(actorId)?.name || 'Unknown';
    if (overlay) overlay.classList.remove('active');
    if (successOverlay) successOverlay.classList.add('active');

    if (btn) {
      btn.classList.remove('connecting');
      btn.classList.add('connected');
      btn.innerHTML = '<i class="fas fa-check"></i> Connected';
    }

    try {
      await game.user.setFlag(MODULE_ID, 'lastCharacterId', actorId);
    } catch (err) {
      log.debug('CharacterSelect: Could not save lastCharacterId', err);
    }

    await this._delay(SUCCESS_HOLD_MS);
    if (!this.rendered) return;

    const pos = this._capturePosition();
    await this._fadeOutAndClose();

    // Email setup intercept
    const emailService = game.nightcity?.emailService;
    if (!isGM() && actor && emailService?.isSetupRequired() && !emailService.hasEmail(actor)) {
      try {
        const email = await game.nightcity.openEmailSetup?.(actor);
        if (!email) {
          game.nightcity?.showCharacterSelect?.();
          return;
        }
      } catch (err) {
        log.debug('CharacterSelect: Email setup error', err);
      }
    }

    game.nightcity?.openInbox?.(actorId);
  }

  async _enterAdmin() {
    const pos = this._capturePosition();
    await this._fadeOutAndClose();
    game.nightcity?.openAdmin?.();
  }

  // ═══════════════════════════════════════════════════════
  //  Transition Helpers
  // ═══════════════════════════════════════════════════════

  _capturePosition() {
    return { ...this.position };
  }

  async _fadeOutAndClose() {
    const el = this.element;
    if (el) {
      el.classList.add('ncm-fade-out');
      await this._delay(200);
    }
    await this.close();
  }

  _delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
