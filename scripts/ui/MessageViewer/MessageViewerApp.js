/**
 * Message Viewer Application
 * @file scripts/ui/MessageViewer/MessageViewerApp.js
 * @module night-city-messenger
 * @description Inbox window: message list (filterable, sortable, paginated),
 *   message detail panel, and quick-reply bar.
 *
 *   Sprint 2A changes:
 *     - _toggleDropdown() updated for new container classes (.ncm-network-badge, .ncm-tab-control)
 *     - _onDelegatedClick() adds 'close-window' action, fixes bulk action case names
 *     - _prepareContext() unchanged — already provides all data the new template needs
 *
 *   Sprint 2B changes:
 *     - Import getSecurityStripData, classifyAttachments, getFileIcon from designHelpers
 *     - _getEnrichedMessage() adds security strip data, classified attachments
 *     - _onDelegatedClick() adds breach-attachment, gm-force-breach, open-attachment handlers
 *     - New methods: _breachAttachment(), _gmForceBreachAttachment(), _openAttachment()
 *
 *   Sprint 2C changes:
 *     - Import getAvatarColor, getNetworkThemeClass, getNetworkAccentColor, getThreatBadgeData
 *     - _enrichMessageDisplay() adds avatarColor, networkThemeClass, networkAccentColor,
 *       showNetworkBadge, networkBadgeLabel, networkBadgeVariant, threatBadge
 *     - _enrichMessages() passes currentNetworkName for network badge visibility logic
 */

import { ncmNotify, escapeHtml } from '../../utils/notify.js';
import { ConversationPane, startConversationDialog } from './conversationPane.js';
import { gmInboxRoster, pushRecentInbox, ROSTER_GROUPS } from '../../utils/inboxRoster.js';
import { rowAsMessage } from '../../utils/conversations.js';
import { BaseApplication } from '../BaseApplication.js';
import { d10Odds } from '../../utils/rolls.js';
import { NetworkAuthDialog } from '../NetworkManagement/NetworkAuthDialog.js';
import {
  computeSignalBar,
  getInitials,
  getPriorityBadgeVariant,
  getSecurityStripData,
  classifyAttachments,
  getFileIcon,
  getAvatarColor,
  getNetworkThemeClass,
  getNetworkAccentColor,
  getThreatBadgeData,
} from '../../utils/designHelpers.js';
import { EVENTS, SOCKET_OPS, SEND_AS_FLAG } from '../../utils/constants.js';
import { pickSenderChoice } from '../../utils/identities.js';
import { openGuide } from '../../utils/guides.js';
import { getThreadMessages } from '../../utils/threading.js';
import { cleanHtml } from '../../utils/richText.js';
import { formatCyberDate, resolveMediaEmbed, resolveAnonSender, resolveAnonRecipient, resolveDisplayName, resolveDisplayPortrait, directoryEntryFor, canEncode as canEncodeShard, chatCardTime, isHiddenCharacter, isSelectableCharacter, getSetting, log, isPlayerCharacter, isAssistantGM } from '../../utils/helpers.js';
import { adjustWealth } from '../../utils/wealth.js';
import { roleItems, roleRank } from '../../utils/cpr.js';
import { saveRefusal } from '../../rules/shardCopy.js';
import { playerConfirm, playerDialog } from '../../utils/adminTheme.js';
import { selfKeys } from '../../utils/participants.js';
import { showNamePicker } from '../../utils/namePicker.js';
import { shardTerm as T, withArticle } from '../../utils/shardTerm.js';
import { DRAFTS_FLAG, readDrafts, draftRecipientName, draftLabel, draftKind, relativeAge } from '../../utils/drafts.js';
import { linkNumbers } from '../../utils/phoneNumbering.js';
import { scheduledRecipientLabel, scheduledRecipients, scheduledComposerState } from '../../services/SchedulingService.js';
import { callsState, buildCallsContext, wireCallsTab, handleCallsAction, missedCount } from './callsTab.js';
import { enrichContent, toggleSecretReveal, applySyslogFilter, openGalleryImage, closeGalleryLightbox, resolveEnvelope } from '../content/ContentRenderers.js';
import { runSiphon, runEddiesClaim, runCrack, runMalwareDeploy, runContentUnlock, runCamAction, runPayloadExecute, runPayloadKill, runPayloadSniff, toggleSchematicLock } from '../content/SiphonFlow.js';
import { ImagePopoutClass, renderTemplate } from '../../utils/compat.js';
import { paintMessageActions } from '../../utils/messageActions.js'; // API v2 2.3.0: other modules' buttons under a message

const MODULE_ID = 'night-city-messenger';
const MESSAGES_PER_PAGE = 25;
const DEBOUNCE_SEARCH_MS = 250;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 600;
const DEFAULT_SIDEBAR_WIDTH = 300;
const DIVIDER_RESET_WIDTH = DEFAULT_SIDEBAR_WIDTH;

const QUICK_REPLIES_DEFAULT = ['ACK', 'WILCO', 'NEGATIVE', 'On my way', 'Hold position'];

const SORT_LABELS = {
  newest: 'Newest',
  oldest: 'Oldest',
  unread: 'Unread',
  sender: 'Sender',
  priority: 'Priority',
};

const PRIORITY_ORDER = { critical: 0, urgent: 1, normal: 2 };

/**
 * Derive network pill color state from signal strength.
 * @param {number} signal — 0–100
 * @param {boolean} isDead — Dead zone flag
 * @returns {'strong'|'good'|'weak'|'critical'|'dead'}
 */
function getNetPillState(signal, isDead) {
  if (isDead || signal <= 0) return 'dead';
  if (signal < 25) return 'critical';
  if (signal < 50) return 'weak';
  if (signal < 80) return 'good';
  return 'strong';
}

/**
 * Derive primaryTab from the currentFilter value.
 * Message filters (inbox, unread, sent, saved, trash, spam) → 'messages'
 * Everything else maps directly.
 */
const MESSAGE_FILTERS = new Set(['inbox', 'unread', 'conversations', 'sent', 'saved', 'trash', 'spam']);
const GM_RECENT_INBOXES = 'ncm.inbox.gmRecent';
/** The folders that list mail rows, where Select can tick several at once. */
export const SELECTABLE_FILTERS = new Set(['inbox', 'unread', 'sent', 'saved', 'spam', 'trash', 'recovered']);
function getPrimaryTab(filter) {
  if (MESSAGE_FILTERS.has(filter)) return 'messages';
  if (filter === 'shards') return 'shards';
  if (filter === 'calls') return 'calls';
  // Scheduled and Drafts are chips inside Messages (2026-10-29, dev: "three tabs — Messages · Calls · Shards")
  return 'messages';
}

/**
 * Compute relative time string and recency flag from an ISO timestamp.
 * @param {string} isoTimestamp
 * @returns {{ relativeTime: string, isRecentMessage: boolean }}
 */
function computeRelativeTime(isoTimestamp) {
  if (!isoTimestamp) return { relativeTime: '', isRecentMessage: false };
  // Message timestamps are stamped in game time, so compare against game time.
  const now = game.nightcity?.timeService?.getCurrentTimeMs?.() ?? Date.now();
  const then = new Date(isoTimestamp).getTime();
  const diff = now - then;
  if (diff < 0) return { relativeTime: 'future', isRecentMessage: false };

  const MINUTE = 60000;
  const HOUR = 3600000;
  const DAY = 86400000;

  let relativeTime;
  if (diff < MINUTE) relativeTime = 'just now';
  else if (diff < HOUR) relativeTime = `${Math.floor(diff / MINUTE)}m ago`;
  else if (diff < DAY) relativeTime = `${Math.floor(diff / HOUR)}h ago`;
  else if (diff < DAY * 7) relativeTime = `${Math.floor(diff / DAY)}d ago`;
  else relativeTime = `${Math.floor(diff / DAY)}d ago`;

  return { relativeTime, isRecentMessage: diff < HOUR };
}

/**
 * Build a 3-char network pip label from a network name.
 * E.g. "DARKNET" → "DRK", "CORPNET" → "CRP", "CITINET" → "CIT"
 */
function getNetPipLabel(name) {
  if (!name) return '';
  const upper = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (upper.length <= 3) return upper;
  // Take first, middle, last consonant-rich chars
  return upper.substring(0, 3);
}

export class MessageViewerApp extends BaseApplication {

  /** Immersive window with a GM-only "GM view" header toggle (admin theme) — utils/adminTheme.js. */
  static GM_VIEW_TOGGLE = true;

  /** @override */
  static DEFAULT_OPTIONS = {
    id: 'ncm-message-viewer',
    classes: ['ncm-app', 'ncm-message-viewer-window'],
    position: { width: 880, height: 600 },
    window: {
      title: 'Night City Messenger',
      icon: 'fas fa-satellite-dish',
      resizable: true,
      minimizable: true,
    },
    actions: {},
  };

  static PARTS = {
    viewer: {
      template: `modules/${MODULE_ID}/templates/message-viewer/message-viewer.hbs`,
      // Foundry carries these over a redraw; _settleDetailScroll sends a newly opened message back to the top
      scrollable: ['.ncm-viewer__detail-body', '.ncm-viewer__thread-scroll'],
    },
  };

  /**
   * Personalized window title — the character's NET handle on their Agent
   * (the in-fiction device). Falls back to the product brand before a
   * character is resolved (e.g. transient first frame).
   * @override
   */
  get title() {
    const actor = this.actorId ? game.actors?.get(this.actorId) : null;
    if (!actor) return 'Night City Messenger';
    const email = actor.getFlag(MODULE_ID, 'email') || '';
    const handle = email ? email.split('@')[0] : actor.name;
    // Device name is customizable per player in the Theme Customizer.
    let agentName = 'Agent';
    try {
      const n = (game.settings.get(MODULE_ID, 'playerTheme')?.agentName || '').trim();
      if (n) agentName = n;
    } catch { /* default */ }
    return `${handle} // ${agentName}`;
  }

  /**
   * Clamp the window to a usable minimum size. The responsive layout degrades to
   * a single column at narrow widths, but below this it stops being legible.
   * @override
   */
  setPosition(position = {}) {
    if (typeof position.width === 'number') position.width = Math.max(360, position.width);
    if (typeof position.height === 'number') position.height = Math.max(400, position.height);
    const out = super.setPosition(position);
    // a size the player chose (a resize, not the opening size) is kept for the next time it opens
    if (this.rendered && !this.minimized && (typeof position.width === 'number' || typeof position.height === 'number')) this._rememberSize();
    return out;
  }

  /** Where this browser keeps the messenger's size, per user (localStorage: a per-player convenience). */
  static _sizeKey() { return `ncm-viewer-size:${game.user?.id || ''}`; }

  /**
   * The size the messenger opens at: the one the player last left it at; else, with Text Size above 100%, the default
   * grown by the same amount, so the header's controls are not cut off (tester 2026-11-08: it opened at 880×600 every
   * time and had to be resized after each close). Always fits the screen.
   * @returns {{width: number, height: number}|null}
   */
  static _openingSize() {
    const fit = ({ width, height }) => ({ width: Math.max(360, Math.min(Math.round(width), (globalThis.innerWidth || 1920) - 20)), height: Math.max(400, Math.min(Math.round(height), (globalThis.innerHeight || 1080) - 20)) });
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(this._sizeKey()) || 'null');
      if (Number(saved?.width) > 0 && Number(saved?.height) > 0) return fit(saved);
    } catch { /* storage blocked: fall through */ }
    let scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ncm-text-scale-base'));
    if (!(scale > 0)) scale = (Number(getSetting('playerTheme', {})?.textScale) || 100) / 100;
    if (!(scale > 1)) return null;
    const { width, height } = this.DEFAULT_OPTIONS.position;
    return fit({ width: width * scale, height: height * scale });
  }

  /** @private Keep the size the player resized to (only when it differs from the size it opened at). */
  _rememberSize() {
    const { width, height } = this.position || {};
    if (!(width > 0 && height > 0)) return;
    if (this._openedAt && Math.abs(this._openedAt.width - width) < 2 && Math.abs(this._openedAt.height - height) < 2) return;
    clearTimeout(this._sizeTimer);
    this._sizeTimer = setTimeout(() => {
      try { globalThis.localStorage?.setItem(MessageViewerApp._sizeKey(), JSON.stringify({ width: Math.round(width), height: Math.round(height) })); } catch { /* storage blocked */ }
    }, 400);
  }

  // ─────────────── Instance State (per-window, not global) ───────────────

  /** @type {string|null} ID of the currently viewing actor */
  actorId = null;

  /** @type {string|null} Currently selected message ID */
  selectedMessageId = null;
  selectedConversationId = null;

  /** @type {boolean} Whether the selected message's full thread transcript is showing */
  _threadExpanded = false;

  /** @type {string} Active category filter */
  currentFilter = 'inbox';

  /** @type {string} Active sort mode */
  currentSort = 'newest';

  /** @type {number} Current page */
  currentPage = 1;

  /** @type {string} Search term */
  searchTerm = '';
  /** The Chips tab's own search (the same box, its own term) and pill filter + keyboard cursor (2026-11-05). */
  shardSearch = '';
  _shardFilter = 'all';
  _shardCursor = -1;

  /** @type {boolean} Whether search bar is expanded */
  searchActive = false;

  /** @type {string|null} Network filter */
  networkFilter = null;

  /** @type {string} Density mode: compact | normal | comfortable */
  density = 'normal';

  /** @type {Array} Cached contacts for synchronous _findContact lookups */
  _cachedContacts = [];

  /** @type {number} Sidebar width in pixels */
  sidebarWidth = DEFAULT_SIDEBAR_WIDTH;

  /** @type {boolean} Whether the message list panel is collapsed */
  _listCollapsed = false;

  /** @type {Set<string>} IDs of bulk-selected messages */
  bulkSelected = new Set();

  /** @type {boolean} Select mode: rows tick instead of opening (the Select pill) */
  selectMode = false;

  /** @type {string|null} the last row ticked, for Shift-click ranges */
  _bulkAnchor = null;

  /** @type {{ids: string[], count: number}|null} what the last delete moved to Trash, for the strip's Undo */
  _trashNote = null;

  /** @type {Array|null} Cached messages from last load */
  _cachedMessages = null;

  /**
   * @type {{ fetchMessages: () => Promise<object[]> }|null}
   * Lazily-built message-source adapter (Terminal Expansion seam).
   * @see _createMessageSource
   */
  _source = null;

  /** @type {Array<string>} Message IDs on current page, for keyboard navigation */
  _lastPaginatedIds = [];

  /** @type {number|null} Search debounce timer */
  _searchDebounce = null;

  // ─────────────── Service Accessors ───────────────

  get messageService() { return game.nightcity?.messageService; }
  get contactRepository() { return game.nightcity?.contactRepository; }
  get networkService() { return game.nightcity?.networkService; }
  get timeService() { return game.nightcity?.timeService; }
  get soundService() { return game.nightcity?.soundService; }
  get stateManager() { return game.nightcity?.stateManager; }
  get messageAccessService() { return game.nightcity?.messageAccessService; }
  get iceService() { return game.nightcity?.iceService; }

  // ═══════════════════════════════════════════════════════════
  //  Lifecycle
  // ═══════════════════════════════════════════════════════════

  constructor(options = {}) {
    const size = options.position?.width ? null : MessageViewerApp._openingSize();
    super(size ? { ...options, position: { ...(options.position || {}), ...size } } : options);
    this._openedAt = size || { ...MessageViewerApp.DEFAULT_OPTIONS.position };
    this.actorId = options.actorId || game.user?.character?.id || null;
    this._loadPreferences();
    this._setupEventSubscriptions();
  }

  /**
   * @override Save scroll position before every re-render.
   * Covers selectMessage, EventBus-triggered renders, filter changes, etc.
   */
  async render(options) {
    this._saveScrollPosition();
    return super.render(options);
  }

  // ═══════════════════════════════════════════════════════════
  //  Helper Utilities
  // ═══════════════════════════════════════════════════════════

  _getViewingAsName() {
    if (!this.actorId) return 'Unknown';
    const actor = game.actors?.get(this.actorId);
    if (actor) return actor.name;
    // Virtual inbox — check master contacts
    const contact = game.nightcity?.masterContactService?.getContact(this.actorId);
    return contact?.name || 'Unknown';
  }

  /**
   * Look up a contact by email address from the viewer owner's contact list.
   * Uses a cached contact list to avoid async in render paths.
   * @param {string} address — Email address to search
   * @returns {object|null} Contact data or null
   */
  _findContact(address) {
    if (!address || !this._cachedContacts) return null;
    const normalized = address.toLowerCase();
    return this._cachedContacts.find(c =>
      c.email?.toLowerCase() === normalized
    ) || null;
  }

  /**
   * The viewer's own contact for a message's SENDER: by the stored address,
   * then by the master-directory address for that sender (mail stamped before
   * 2026-10-24 carries a synthesized name@nightcity.net while the player's
   * contact — added from a later message, or shared by the GM — holds the
   * directory address), then by the sender's actor / master id. Never used
   * for masked anonymous mail — those paths hide the Add button first.
   * @param {Object} msg
   * @returns {Object|null}
   */
  _findSenderContact(msg) {
    if (!msg || !this._cachedContacts) return null;
    const byAddress = this._findContact(msg.from);
    if (byAddress) return byAddress;
    const mcs = game.nightcity?.masterContactService;
    const entry = directoryEntryFor({ contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from });
    if (entry?.email && entry.email.toLowerCase() !== (msg.from || '').toLowerCase()) {
      const byDirectory = this._findContact(entry.email);
      if (byDirectory) return byDirectory;
    }
    if (entry?.id) {
      const byId = this._cachedContacts.find(c => c.masterContactId === entry.id);
      if (byId) return byId;
    }
    const byPhone = this._phoneOnlyContactFor(msg, entry);
    if (byPhone) return byPhone;
    // Each identity is its own contact: holding the main does not make an alias's mail "from a contact".
    if (entry && mcs?.identityRoleOf?.(entry)?.isAlias) return null;
    return this._cachedContacts.find(c =>
      msg.fromActorId && c.actorId === msg.fromActorId && (!c.masterContactId || !entry || c.masterContactId === entry.id)
    ) || null;
  }

  /**
   * A contact saved from a call (a number, no email) whose number is the sender's own line — so Add fills in their
   * email instead of making a second contact (tester 2026-11-08). Covers contacts saved before the call Save kept the
   * link. Only the identity's own line: an extra line or a burner never ties a number to a name.
   * @param {Object} msg @param {Object|null} entry - the sender's directory entry
   * @returns {Object|null}
   */
  _phoneOnlyContactFor(msg, entry) {
    const cs = game.nightcity?.callService;
    if (!cs?.line) return null;
    return this._cachedContacts.find((c) => {
      if (c.email || !c.phone) return false;
      const owner = cs.line(c.phone)?.owner, kind = cs.line(c.phone)?.kind;
      if (!owner || ['extra', 'burner'].includes(kind)) return false;
      if (entry?.id && owner.contactId === entry.id) return true;
      return !!msg.fromActorId && !owner.contactId && owner.actorId === msg.fromActorId && (!entry?.id || entry.actorId === msg.fromActorId);
    }) || null;
  }

  /**
   * What Add saves for a message's sender: the identity the mail came from, at the address it came from. The directory's
   * address only replaces one nobody holds (old mail stamped with a synthesized name@nightcity.net).
   * @param {Object} msg
   * @returns {{entry: object|null, email: string, isAlias: boolean}}
   */
  _senderToAdd(msg) {
    const mcs = game.nightcity?.masterContactService;
    const entry = directoryEntryFor({ contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from });
    const real = this.contactRepository?.verifyContact?.(msg.from)?.verified;
    return {
      entry,
      email: real ? msg.from : (entry?.email || msg.from),
      isAlias: !!(entry && mcs?.identityRoleOf?.(entry)?.isAlias),
    };
  }

  /**
   * Refresh the cached contact list for the viewer's owner.
   * Called during _prepareContext before any _findContact calls.
   */
  async _refreshContactCache() {
    if (!this.actorId || !this.contactRepository) {
      this._cachedContacts = [];
      return;
    }
    try {
      this._cachedContacts = await this.contactRepository.getContacts(this.actorId) || [];
    } catch {
      this._cachedContacts = [];
    }
  }

  _getThemePrefs() {
    try {
      return game.nightcity?.settingsManager?.getTheme?.() || {};
    } catch {
      return {};
    }
  }

  /**
   * Save the current scroll position of the message list before re-render.
   * Restored in _onRender() via this._savedScrollTop.
   */
  _saveScrollPosition() {
    const listEl = this.element?.querySelector('.ncm-viewer__msg-list');
    if (listEl) {
      this._savedScrollTop = listEl.scrollTop;
    }
  }

  /**
   * Where the open message (or thread) sits after a redraw. The same one keeps the reader's place, which Foundry carried
   * over (PARTS `scrollable`); a newly opened message starts at the top, a newly opened thread on the message you came
   * from. (Aegaeon 2026-12-26: any mail or network activity in the world sent a long email back to its first line.)
   * @param {HTMLElement} html @param {object|null} shown - the message this render drew (context.selectedMessage)
   */
  _settleDetailScroll(html, shown) {
    const thread = html.querySelector('.ncm-viewer__thread-scroll');
    const key = shown?.messageId ? `${this.actorId}|${thread ? 'thread' : 'mail'}|${shown.messageId}` : '';
    if (key === this._detailShown) return;
    this._detailShown = key;
    const body = html.querySelector('.ncm-viewer__detail-body');
    if (body) body.scrollTop = 0;
    if (thread) {
      const current = html.querySelector('.ncm-viewer__thread-entry--current');
      thread.scrollTop = current ? Math.max(0, current.offsetTop - (thread.clientHeight / 2) + (current.clientHeight / 2)) : 0;
    }
  }

  /** @override Read the Quick reply box at the moment Foundry swaps the old elements for the new ones. */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState(partId, newElement, priorElement, state);
    const input = priorElement.querySelector('.ncm-viewer__quick-reply-input');
    if (input) this._replyDraft = { of: this._replyShown, text: input.value, focused: input === document.activeElement, start: input.selectionStart, end: input.selectionEnd };
  }

  /**
   * Put back what was being typed in Quick reply, and the cursor, when a redraw shows the same message. Another message
   * starts with an empty box. While a thread is open there is no box: the text waits for it.
   * @param {HTMLElement} html @param {object|null} shown - the message this render drew
   */
  _keepQuickReply(html, shown) {
    const draft = this._replyDraft;
    this._replyShown = shown?.messageId ? `${this.actorId}|${shown.messageId}` : '';
    if (!draft) return;
    if (draft.of !== this._replyShown) { this._replyDraft = null; return; }
    const input = html.querySelector('.ncm-viewer__quick-reply-input');
    if (!input) { draft.focused = false; return; }
    this._replyDraft = null;
    input.value = draft.text;
    const free = !document.activeElement || document.activeElement === document.body;   // never take the cursor from another field
    if (draft.focused && free) { input.focus({ preventScroll: true }); input.setSelectionRange(draft.start, draft.end); }
  }

  /**
   * Does a mail event touch the inbox on screen? Everyone's mail events reach every client, and each one redrew every
   * open inbox. An event that names no inbox counts as ours. A contact id also stands for the inbox its mail lands in
   * (its character's, or for an NPC's alias the main identity's).
   * @param {{actorId?, toActorId?, fromActorId?, toContactId?, fromContactId?}} [data]
   */
  _isForThisInbox(data = {}) {
    const mcs = game.nightcity?.masterContactService;
    const inboxesOf = (id) => { const c = mcs?.getContact?.(id); return [id, c?.actorId, c?.identityOf].filter(Boolean); };
    const named = [data?.actorId, data?.toActorId, data?.fromActorId, data?.toContactId, data?.fromContactId].filter(Boolean);
    if (!named.length || !this.actorId) return true;
    const mine = new Set(inboxesOf(this.actorId));
    return named.some((id) => inboxesOf(id).some((x) => mine.has(x)));
  }

  /** Redraw for a mail event — only when it is about this inbox, or the GM has the inbox list open (its unread counts). */
  _onMailEvent(data) {
    if (this._isForThisInbox(data) || this.element?.querySelector('.ncm-viewer--drawer-open [data-gm-switch]')) this._debouncedRender();
  }

  _loadPreferences() {
    try {
      const prefs = game.nightcity?.settingsManager?.getInboxPrefs?.(this.actorId);
      if (prefs) {
        this.density = prefs.density || 'normal';
        this.currentSort = prefs.sort || 'newest';
        this.sidebarWidth = prefs.sidebarWidth || DEFAULT_SIDEBAR_WIDTH;
      }
    } catch { /* defaults are fine */ }
  }

  _savePreferences() {
    try {
      game.nightcity?.settingsManager?.setInboxPrefs?.(this.actorId, {
        density: this.density,
        sort: this.currentSort,
        sidebarWidth: this.sidebarWidth,
      });
    } catch { /* non-critical */ }
  }

  // ═══════════════════════════════════════════════════════════
  //  Network Helpers
  // ═══════════════════════════════════════════════════════════

  _getCurrentNetworkData() {
    try {
      return this.networkService?.currentNetwork || { name: 'CITINET', id: 'citinet' };
    } catch {
      return { name: 'CITINET', id: 'citinet' };
    }
  }

  _getAvailableNetworks() {
    try {
      return this.networkService?.getAvailableNetworks?.() || [];
    } catch {
      return [];
    }
  }

  /**
   * Build enriched network list for the selector dropdown.
   * Each network gets a `state` property: 'active' | 'available' | 'locked'.
   * Shows only networks the character can actually reach — out-of-range and
   * 0% signal networks are hidden (like real life, you don't see SSIDs you
   * can't connect to). `locked` (in range, needs auth) stays visible so the
   * player can still attempt authentication. Dead zones return [].
   * @returns {{ selectorNetworks: object[], availableCount: number }}
   */
  _buildSelectorNetworks() {
    const networkService = this.networkService;
    if (!networkService) return { selectorNetworks: [], availableCount: 0 };

    const isDeadZone = networkService.isDeadZone;
    // a node-made dead zone still lists the networks — as jammed / down rows (network nodes)
    if (isDeadZone && !networkService.isNodeDead) return { selectorNetworks: [], availableCount: 0 };
    const blocks = networkService.getSceneBlocks?.() ?? {};
    const nowMs = networkService._nowMs?.() ?? Date.now();

    const allNetworks = networkService.getAllNetworks?.() ?? [];
    const availableIds = new Set(
      (networkService.getAvailableNetworks?.() ?? []).map(n => n.id)
    );
    const currentId = networkService.currentNetworkId;

    const typeLabels = {
      public: 'Public Subnet',
      hidden: 'Hidden Subnet',
      corporate: 'Corporate Subnet',
      government: 'Government Subnet',
      custom: 'Custom Subnet',
    };

    const selectorNetworks = allNetworks.map(net => {
      const isAvailable = availableIds.has(net.id);
      const isActive = net.id === currentId;
      const requiresAuth = net.security?.requiresAuth ?? false;
      const isAuthenticated = networkService.isAuthenticated?.(net.id) ?? false;
      const isGM = game.user?.isGM ?? false;

      let state;
      const block = blocks[net.id];
      if (block) {
        state = 'jammed';
      } else if (!isAvailable) {
        state = 'unavailable';
      } else if (isActive) {
        state = 'active';
      } else if (requiresAuth && !isAuthenticated && !isGM) {
        state = 'locked';
      } else {
        state = 'available';
      }

      return {
        id: net.id,
        name: net.name,
        type: net.type,
        typeLabel: typeLabels[net.type] || 'Subnet',
        icon: net.theme?.icon ?? 'fa-wifi',
        color: net.theme?.color ?? '#19f3f7',
        theme: net.theme || {},
        signalStrength: networkService.signalFor?.(net) ?? 75,   // on this client's scene
        state,
        requiresAuth,
        isAuthenticated,
        isJammed: !!block,
        blockIcon: !block ? '' : block.state === 'jammed' ? 'fa-wave-square' : block.state === 'damaged' ? 'fa-triangle-exclamation' : 'fa-power-off',
        blockLabel: !block ? '' : block.state === 'jammed'
          ? `Jammed${block.until > nowMs ? ` · ${Math.max(1, Math.ceil((block.until - nowMs) / 60000))}m` : ''}`
          : block.state === 'damaged' ? 'Node damaged' : 'Node down',
      };
    })
    // Hide out-of-range / 0% signal — only show reachable networks (and the ones a node is cutting here).
    .filter(net => net.state === 'jammed' || (net.state !== 'unavailable' && net.signalStrength > 0));

    // Sort: active first, then available, then locked, then jammed
    const stateOrder = { active: 0, available: 1, locked: 2, jammed: 3 };
    selectorNetworks.sort((a, b) => (stateOrder[a.state] ?? 9) - (stateOrder[b.state] ?? 9));

    return { selectorNetworks, availableCount: selectorNetworks.filter(n => n.state !== 'jammed').length };
  }

  _signalToLevel(strength) {
    if (strength === 0) return 'dead';
    if (strength <= 25) return 'weak';
    if (strength <= 50) return 'fair';
    return 'strong';
  }

  _deriveConnectionStatus(signal, network) {
    const isDeadZone = this.networkService?.isDeadZone ?? false;
    if (isDeadZone) return 'NO_SIGNAL';
    if (!network || signal === 0) return 'NO_SIGNAL';
    if (signal <= 30) return 'DEGRADED';
    return 'CONNECTED';
  }

  /**
   * Derive decorative latency value.
   * Not real latency — atmospheric flavor based on network type and signal.
   * @param {object} network
   * @param {number} signal — 0-100
   * @returns {number} ms
   */
  _deriveLatency(network, signal = 100) {
    if (!network) return 999;
    const base = network.effects?.messageDelay ?? 0;
    const jitter = Math.floor(Math.random() * 40) + 12;
    // Worse signal = higher latency
    const signalPenalty = Math.floor((100 - signal) * 0.8);
    return Math.max(jitter, Math.floor(base * 0.1) + jitter + signalPenalty);
  }

  /**
   * Derive decorative encryption cipher label from network security level.
   * @param {object} network
   * @returns {string}
   */
  _deriveEncryptionCipher(network) {
    if (!network) return 'NONE';
    switch (network.security?.level) {
      case 'MAXIMUM': return 'RSA-4096';
      case 'HIGH':    return 'AES-256';
      case 'LOW':     return 'XOR-128';
      case 'NONE':    return 'NONE';
      default:        return 'AES-256';
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Context Preparation
  // ═══════════════════════════════════════════════════════════

  /** @override */
  async _prepareContext(options) {
    // ── Refresh contact cache for _findContact lookups ──
    await this._refreshContactCache();

    // ── Cache custom roles for role-colored avatars ──
    this._customRoles = game.nightcity?.masterContactService?.getCustomRoles?.() || [];

    // ── Messages: load → filter → sort → paginate → enrich ──
    const allMessages = await this._loadMessages();
    const folderMessages = this._applyFilters(allMessages);
    // MAIL / FILES solo (#37) — counted BEFORE the solo is applied (the chips
    // always show both totals) and then applied to the LIST, not hidden with
    // CSS: hiding rows would leave pagination counting things you can't see.
    const envMailCount = folderMessages.filter(m => m.envelope !== 'file').length;
    const envFileCount = folderMessages.length - envMailCount;
    const envMixed = !!(envMailCount && envFileCount);
    // Force-cleared when the folder isn't mixed, so a stale solo can never
    // empty a folder that has no chips left to undo it.
    const activeEnvFilter = envMixed ? (this._envFilter || 'all') : 'all';
    const filtered = activeEnvFilter === 'all'
      ? folderMessages
      : folderMessages.filter(m => (m.envelope === 'file') === (activeEnvFilter === 'file'));
    // Conversations sit in the list as one row each, by their latest line. They have no network, attachment or eddies to filter on.
    const convService = game.nightcity?.conversationService;
    const conversationsOn = !!convService?.enabled;
    const convRows = conversationsOn ? convService.rowsFor(this.actorId) : [];
    if (this.selectedConversationId && !convRows.some((r) => r.id === this.selectedConversationId)) this.selectedConversationId = null;
    const convShown = !['inbox', 'unread', 'conversations'].includes(this.currentFilter) || this.networkFilter || this._filterTags?.length ? [] : convRows.filter((r) => {
      if (this.currentFilter === 'unread' && !r.unread) return false;
      if (this.searchTerm && !`${r.title} ${r.preview}`.toLowerCase().includes(this.searchTerm.toLowerCase())) return false;
      const at = r.lastAt ? new Date(r.lastAt).getTime() : 0;
      if (this._dateRangeFrom && at < new Date(this._dateRangeFrom).getTime()) return false;
      if (this._dateRangeTo && at >= new Date(this._dateRangeTo).getTime() + 86400000) return false;
      return true;
    });
    const sorted = this._applySorting([...filtered, ...convShown.map(rowAsMessage)]);

    // Cache the full filtered list BEFORE pagination — _setPage uses this for maxPage
    this._cachedMessages = sorted;

    const paginated = this._applyPagination(sorted);

    // Store paginated IDs for keyboard navigation
    this._lastPaginatedIds = paginated.filter(m => !m.isConversation).map(m => m.messageId);

    // ── Actor/Contact identity for inbox header ──
    const viewingActor = this.actorId ? game.actors?.get(this.actorId) : null;
    let viewingAsName, viewingAsPortrait, viewingAsInitial, viewingAsEmail, viewingAsHandle;

    if (viewingActor) {
      viewingAsName = viewingActor.name;
      viewingAsPortrait = viewingActor.img || null;
      viewingAsInitial = getInitials(viewingActor.name || 'Unknown');
      viewingAsEmail = this.contactRepository?.getActorEmail?.(this.actorId)
        || game.nightcity?.masterContactService?.getByActorId?.(this.actorId)?.email || '';
      viewingAsHandle = viewingActor.getFlag?.('night-city-messenger', 'emailHandle') || viewingAsName;
    } else {
      // Virtual inbox — resolve from master contact
      const masterContact = game.nightcity?.masterContactService?.getContact(this.actorId);
      viewingAsName = masterContact?.name || 'Unknown Contact';
      viewingAsPortrait = masterContact?.portrait || null;
      viewingAsInitial = getInitials(viewingAsName);
      viewingAsEmail = masterContact?.email || '';
      viewingAsHandle = viewingAsName;
    }

    // Can this user change their identity?
    const canChangeIdentity = game.user.isGM || (game.nightcity?.emailService?.canPlayerBurn?.() ?? false);

    // The addresses this player can send from (the GM has Send-as in the composer instead).
    const sendAsChoices = this._sendAsChoices();

    // ── Sort options for dropdown template ──
    const sortOptions = Object.entries(SORT_LABELS).map(([id, label]) => ({
      id,
      label,
      active: id === this.currentSort,
    }));

    // ── Category counts ──
    const counts = this._computeCounts(allMessages);
    counts.conversations = convRows.filter((r) => r.unread > 0).length;
    counts.unread += counts.conversations;
    counts.total += convRows.length;

    // ── Feature 6: Scheduled messages ──
    const scheduledRaw = game.nightcity?.schedulingService?.getPending?.() || [];
    // Listed in the inbox its sent copy will land in: a contact-only NPC's inbox is keyed by the contact, and it
    // only ever matched fromActorId (Discord 2026-12-12: "doesn't list the scheduled message in the NPC's menu").
    const msgSvc = game.nightcity?.messageService;
    const scheduledMessages = scheduledRaw
      .filter(e => (msgSvc?.senderInboxIdOf?.(e.messageData || {}) ?? e.messageData?.fromActorId) === this.actorId)
      .map(e => ({
        scheduleId: e.scheduleId,
        toName: scheduledRecipientLabel(e.messageData),
        subject: e.messageData.subject || '(no subject)',
        deliveryTime: e.deliveryTime || '',
        useGameTime: e.useGameTime || false,
      }));
    counts.scheduled = scheduledMessages.length;

    // ── Feature 7: Data shards (inventory + received) ──
    const shardItems = this._buildShardItems(allMessages);
    counts.shards = shardItems.length;
    const shardCounts = {
      all: shardItems.length,
      received: shardItems.filter(s => s.isReceived).length,
      inventory: shardItems.filter(s => !s.isReceived).length,
      encrypted: shardItems.filter(s => s.isEncrypted).length,
    };
    // the list as shown: the pill filter (state now, so a search re-render keeps it) and the search box
    const shownShards = MessageViewerApp.filterShardItems(shardItems, this._shardFilter, this.shardSearch);
    if (this._shardCursor >= shownShards.length) this._shardCursor = shownShards.length - 1;

    // ── Feature: Drafts ──
    const draftItems = this._buildDraftItems();
    counts.drafts = draftItems.length;

    // ── Calls (the tab is built only while it is open; the badge = unseen missed calls) ──
    let calls = null;
    try {
      counts.callsMissed = await missedCount(this);
      if (getPrimaryTab(this.currentFilter) === 'calls') calls = await buildCallsContext(this);
    } catch (err) { console.warn('NCM | Calls tab failed:', err); calls = { off: true, reason: 'The phone could not load.' }; }

    // ── Selected message enrichment ──
    let selectedMessage = null;
    if (this.selectedMessageId) {
      selectedMessage = await this._getEnrichedMessage(this.selectedMessageId, allMessages);
    }

    // ── Network state ──
    const currentNetwork = this._getCurrentNetworkData();
    // conversation rows skip the mail enrichment and keep their place in the page
    const enrichedMail = await this._enrichMessages(paginated.filter(m => !m.isConversation), currentNetwork?.name);
    const enriched = [];
    { let i = 0; for (const m of paginated) enriched.push(m.isConversation ? { isConversation: true, ...m.conversation, selected: m.conversation.id === this.selectedConversationId, relTime: computeRelativeTime(m.conversation.lastAt).relativeTime, faces: m.conversation.faces.map((f) => ({ ...f, color: this._convHue(f.name) })) } : enrichedMail[i++]); }
    const availableNetworks = this._getAvailableNetworks();
    const signalStrength = this.networkService?.signalStrength ?? 100;
    const signalLevel = this._signalToLevel(signalStrength);
    const isDeadZone = this.networkService?.isDeadZone ?? false;
    const displayNetwork = isDeadZone
      ? { name: 'NO SIGNAL', id: 'dead_zone' }
      : currentNetwork;
    const { selectorNetworks, availableCount } = this._buildSelectorNetworks();
    const currentSceneName = game.scenes?.viewed?.name || 'Unknown Area';

    // Signal bar data for design system partial
    const signalData = computeSignalBar(signalStrength);
    const signalQuality = signalData.quality;
    const signalSegments = signalData.segments;

    // Unique networks present in messages (for network filter dropdown)
    const messageNetworks = [...new Set(
      allMessages.map(m => m.network).filter(Boolean)
    )].sort();

    // ── Player preferences ──
    const themePrefs = this._getThemePrefs();
    const quickReplies = themePrefs.quickReplies || QUICK_REPLIES_DEFAULT;

    // ── HUD strip data ──
    const connectionStatus = this._deriveConnectionStatus(signalStrength, currentNetwork);
    const queuedMessageCount = this.stateManager?.get('queuedMessageCount') ?? 0;
    const encryptionCipher = this._deriveEncryptionCipher(currentNetwork);
    const latencyMs = this._deriveLatency(currentNetwork, signalStrength);

    // ── v3.2: Two-tier navigation ──
    const primaryTab = getPrimaryTab(this.currentFilter);
    const isMessagesTab = primaryTab === 'messages';

    // ── v3.2: Network pill color state + signal bars ──
    const netPillState = getNetPillState(signalStrength, isDeadZone);
    // 4-bar signal strength indicator (mockup spec: 80%+=4, 50-79%=3, 25-49%=2, 1-24%=1, 0=0)
    const activeBarCount = isDeadZone ? 0
      : signalStrength >= 80 ? 4
      : signalStrength >= 50 ? 3
      : signalStrength >= 25 ? 2
      : signalStrength > 0 ? 1 : 0;
    const netPillBars = [1, 2, 3, 4].map(i => ({ active: i <= activeBarCount }));

    // ── v3.2: Identity drawer data ──
    // Every role the character holds, with its rank (CPR roles are actor items, and a character can have several).
    const viewingAsRole = roleItems(viewingActor)
      .map((r) => { const rank = roleRank(r); return rank ? `${r.name} ${rank}` : r.name; })
      .filter(Boolean).join(' / ');
    const ownedCharacters = game.user.isGM ? [] : this._buildOwnedCharacters();

    // ── Ambient Network State Strips ──
    const netEffects = currentNetwork?.effects || {};
    const netTheme = currentNetwork?.theme || {};
    const netId = (currentNetwork?.id || '').toLowerCase();

    // Signal strip: show when degraded (<50%) but not dead
    let ambientSignalStrip = null;
    if (!isDeadZone && signalStrength < 50 && signalStrength > 0) {
      const isCritical = signalStrength < 25;
      ambientSignalStrip = {
        variant: isCritical ? 'critical' : 'weak',
        label: isCritical ? 'Critical Signal' : 'Weak Signal',
        status: isCritical ? 'CORRUPTION RISK' : `DELAY +${Math.floor((100 - signalStrength) * 3)}MS`,
        detailHint: isCritical
          ? 'Critical signal — messages may be corrupted'
          : 'Weak signal — messages may be delayed',
      };
    }

    // Darknet anonymous strip: show when on a network with anonymity: true
    const ambientDarknet = !isDeadZone && !!netEffects.anonymity;

    // Traced strip: show when on a network with traced: true
    let ambientTraced = null;
    if (!isDeadZone && netEffects.traced) {
      const color = netTheme.color || '#4488ff';
      // Parse hex to rgb for CSS rgba()
      const r = parseInt(color.slice(1,3), 16) || 68;
      const g = parseInt(color.slice(3,5), 16) || 136;
      const b = parseInt(color.slice(5,7), 16) || 255;
      const isGovnet = netId === 'govnet' || !netEffects.canRoute;
      ambientTraced = {
        color,
        rgb: `${r},${g},${b}`,
        detail: isGovnet
          ? 'Walled garden — external routing disabled · All data classified'
          : 'All traffic logged — messages, metadata, routing',
        agencyIcon: isGovnet ? 'fa-shield-halved' : 'fa-eye',
        agencyName: netEffects.tracedBy || (isGovnet ? 'NCPD/Gov' : 'NetWatch'),
      };
    }

    // Network mode for CSS data attribute (used for body effects etc.)
    const networkMode = isDeadZone ? 'dead'
      : ambientDarknet ? 'darknet'
      : ambientTraced ? 'traced'
      : 'normal';

    // ── Assemble context ──
    return {
      // Identity
      viewingAsName,
      viewingAsPortrait,
      viewingAsInitial,
      viewingAsEmail,
      viewingAsHandle,
      viewingAsRole,
      canChangeIdentity,
      sendAsChoices,
      isGM: game.user.isGM,

      // v3.2 Navigation
      primaryTab,
      isMessagesTab,
      netPillState,
      netPillBars,

      // v3.2 Identity Drawer
      ownedCharacters,

      // Network
      currentNetwork: displayNetwork,
      realNetwork: currentNetwork,
      availableNetworks,
      signalStrength,
      signalLevel,
      signalQuality,
      signalSegments,
      isDeadZone,
      selectorDead: isDeadZone && !this.networkService?.isNodeDead,
      selectorNetworks,
      availableCount,
      currentSceneName,

      // Ambient Network State Strips
      networkMode,
      ambientSignalStrip,
      ambientDarknet,
      ambientTraced,

      // HUD Strip
      connectionStatus,
      queuedMessageCount,
      encryptionCipher,
      latencyMs,
      currentGameTime: formatCyberDate(this.timeService?.getCurrentTime?.() || new Date().toISOString()),

      // The exfil folder's label — GM-renameable (world setting). The tab AND
      // the per-message provenance chip both read it, so they can't drift.
      exfilFolderName: (this.settingsManager?.getExfilFolderName?.() || 'Exfil'),
      exfilFolderNameUpper: (this.settingsManager?.getExfilFolderName?.() || 'Exfil').toUpperCase(),

      // Messages
      messages: enriched,
      // MAIL / FILES solo chips (#37). Counts come from the WHOLE folder, not
      // the current page — computing them from the paginated slice would make
      // the chips lie (and make them vanish on page 2 of a mixed folder).
      envFilter: envMixed ? { mail: envMailCount, file: envFileCount } : null,
      activeEnvFilter,
      selectedMessage,
      totalMessages: sorted.length,
      totalPages: Math.max(1, Math.ceil(sorted.length / MESSAGES_PER_PAGE)),
      conversationsOn,
      selectedConversationId: this.selectedConversationId,
      currentPage: this.currentPage,

      // Filtering & Sorting
      currentFilter: this.currentFilter,
      sortOptions,
      currentSort: this.currentSort,
      sortLabel: SORT_LABELS[this.currentSort] || 'Sort',
      searchTerm: this.searchTerm,
      searchActive: this.searchActive,
      networkFilter: this.networkFilter,
      showNetworkFilter: messageNetworks.length > 1,
      messageNetworks,
      counts,
      // More ▾ (dev/mockups/inbox-cleanup-mock.html §2): the folders behind it, the open one as a chip, the new count
      ...MessageViewerApp.folderChips(counts, this.currentFilter, this.settingsManager?.getExfilFolderName?.() || 'Exfil'),

      // Active filter tags (for refinement bar tag pills)
      hasDateRange: !!(this._dateRangeFrom || this._dateRangeTo),
      dateRangeLabel: this._buildDateRangeLabel(),
      activeFilterTags: this._buildActiveFilterTags(),
      hasActiveFilters: !!(this._filterTags?.length),
      activeFilterCount: this._filterTags?.length || 0,

      // Feature 6-7: Special tab data
      scheduledMessages,
      shardItems: shownShards,
      shardFilter: this._shardFilter,
      shardSearching: !!this.shardSearch,
      // the one search box: its value and count follow the tab
      tabSearchTerm: getPrimaryTab(this.currentFilter) === 'shards' ? this.shardSearch : this.searchTerm,
      tabSearchCount: getPrimaryTab(this.currentFilter) === 'shards' ? shownShards.length : null,
      shardCounts,
      // The Shard Encoder's primary door. Hidden entirely when the GM has not
      // switched player authoring on OR when this character does not qualify
      // under the authoring gate, so there is no dead pill to click. Judged for
      // the character whose Agent is OPEN — not the remembered operator — since
      // that is who the Encoder will act as when it opens from here.
      canEncode: canEncodeShard(game.actors?.get(this.actorId) || null).ok,
      draftItems,
      calls,
      callsEnabled: !!game.nightcity?.callService?.enabled,

      // Layout
      density: this.density,
      sidebarWidth: this.sidebarWidth,
      listCollapsed: this._listCollapsed,

      // Bulk Actions (Select mode)
      ...this._bulkContext(isMessagesTab, enriched),

      // Quick Reply
      quickReplies,

      // Status Bar
      unreadCount: counts.unread || 0,
    };
  }

  // ═══════════════════════════════════════════════════════════
  //  Event Binding
  // ═══════════════════════════════════════════════════════════

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    const html = this.element;
    if (!html) return;
    // a re-render replaces the menus: drop the open one's document listeners
    this._hmenuOff?.(); this._hmenuOff = null; this._hmenuTrigger = null;
    if (this._shardCursor >= 0) queueMicrotask(() => this._paintShardCursor());

    // MOTION (#38) — stamp the entrance animations. Same discipline as the
    // terminal: this app re-renders on every click, so the row cascade must
    // only run when the LIST ITSELF changed (folder / filter / sort / search /
    // page / character), never when you merely select a message inside it.
    this._stampMotion(context);
    if (context.calls) {
      wireCallsTab(this, html);
      // opening the tab clears the "new" missed calls (after the list has shown them once)
      if (context.counts?.callsMissed) game.nightcity?.callService?.markSeen?.(this.actorId);
    }

    // Keep the frame title in sync with the active character — the window frame
    // builds once, but the singleton viewer switches actors, so refresh it here.
    const titleEl = this.window?.title ?? html.querySelector('.window-title');
    if (titleEl) titleEl.textContent = this.title;

    // Responsive single-column pane state (only consumed by the narrow container
    // query): show the detail when a message is open, else the list.
    const viewerEl = html.querySelector('.ncm-viewer');
    if (viewerEl) viewerEl.dataset.pane = (this.selectedMessageId || this.selectedConversationId) ? 'detail' : 'list';
    if (game.user.isGM && viewerEl?.classList.contains('ncm-viewer--drawer-open')) this._paintInboxSwitch();
    const convHost = html.querySelector('[data-conv-host]');
    if (convHost && this.selectedConversationId) { this._convPane ??= new ConversationPane({ actorId: () => this.actorId }); this._convPane.mount(convHost, this.selectedConversationId); }
    else this._convPane?.leave();

    // Track current network for change detection
    this._previousNetwork = this._getCurrentNetworkData();

    // ── Scroll preservation — restore saved scroll position ──
    if (this._savedScrollTop != null) {
      const listEl = html.querySelector('.ncm-viewer__msg-list');
      if (listEl) {
        listEl.scrollTop = this._savedScrollTop;
        this._savedScrollTop = null;
      }
    }

    this._settleDetailScroll(html, context?.selectedMessage);
    this._keepQuickReply(html, context?.selectedMessage);

    // Delegated click handler (bind once — element persists across renders)
    if (!this._delegatedClickBound) {
      html.addEventListener('click', (event) => this._onDelegatedClick(event));
      this._delegatedClickBound = true;
    }

    // Keyboard shortcuts (bind once — cleaned up in close())
    if (!this._keydownBound) {
      this._boundKeydown = (event) => this._onKeydown(event);
      document.addEventListener('keydown', this._boundKeydown);
      this._keydownBound = true;
    }

    // Search input
    const searchInput = html.querySelector('.ncm-viewer__search-input');
    if (searchInput && !searchInput._ncmBound) {
      searchInput.addEventListener('input', (event) => this._onSearchInput(event));
      searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') this._toggleSearch();
      });
      searchInput._ncmBound = true;
    }

    // Quick reply input — Enter to send
    const replyInput = html.querySelector('.ncm-viewer__quick-reply-input');
    if (replyInput && !replyInput._ncmBound) {
      replyInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          this._sendCustomReply();
        }
      });
      replyInput._ncmBound = true;
    }
    // Other modules' actions under the shown message, and their quick-reply rules (API v2 2.3.0, messages.addActions)
    try { paintMessageActions(html, context?.selectedMessage, { actorId: this.actorId ?? null, isGM: !!game.user?.isGM }); } catch (err) { console.warn('night-city-messenger | message actions', err); }

    // Bypass password input — removed, now handled via NetworkAuthDialog

    // Sidebar resize
    const divider = html.querySelector('.ncm-viewer__divider');
    if (divider && !divider._ncmBound) {
      divider.addEventListener('mousedown', (event) => {
        // Don't start drag if list is collapsed or if clicking the toggle button
        if (this._listCollapsed || event.target.closest('.ncm-viewer__collapse-toggle')) return;
        this._onDividerDrag(event);
      });
      divider.addEventListener('dblclick', (event) => {
        if (event.target.closest('.ncm-viewer__collapse-toggle')) return;
        if (this._listCollapsed) {
          this._toggleListPanel();
        } else {
          this.sidebarWidth = DIVIDER_RESET_WIDTH;
          this._savePreferences();
          this.render();
        }
      });
      divider._ncmBound = true;
    }

    // Apply collapsed state from instance property (survives re-render)
    if (this._listCollapsed) {
      html.querySelector('.ncm-viewer__split')?.classList.add('ncm-viewer__split--list-collapsed');
    }

    // ── Real-time clock — tick TIME display every second ──
    if (this._clockInterval) clearInterval(this._clockInterval);
    const timeValEl = html.querySelector('.ncm-viewer__hud-time-val');
    if (timeValEl) {
      this._clockInterval = setInterval(() => {
        try {
          const now = this.timeService?.getCurrentTime?.() || new Date().toISOString();
          timeValEl.textContent = formatCyberDate(now);
        } catch { /* non-critical */ }
      }, 1000);
    }

    // Feature 4 — Self-destruct timer — see _setupDestructFill()

    // ── Network access lockout countdown — see _setupLockoutCountdown() ──

    // ── WP-6: Trace countdown timer ──
    if (this._traceTimer) clearInterval(this._traceTimer);
    const traceEl = html.querySelector('.ncm-viewer__trace-bar-timer');
    if (traceEl?.dataset.traceExpires) {
      const expiresAt = traceEl.dataset.traceExpires;
      this._traceTimer = setInterval(async () => {
        const remaining = new Date(expiresAt).getTime() - this._nowMs();
        if (remaining <= 0) {
          clearInterval(this._traceTimer);
          this._traceTimer = null;
          traceEl.textContent = 'TRACED';
          traceEl.closest('.ncm-viewer__trace-bar')?.classList.add('ncm-viewer__trace-bar--complete');

          // Notify GM via socket
          const msg = this._getSelectedMessage();
          if (msg) {
            game.nightcity?.socketManager?.emit(SOCKET_OPS.TRACE_COMPLETE, {
              actorId: this.actorId,
              actorName: game.actors?.get(this.actorId)?.name,
              messageId: msg.messageId,
              network: msg.network,
              scene: game.scenes?.viewed?.name,
            });
            // Mark trace complete
            await this.messageService?.updateMessageFlags?.(this.actorId, msg.messageId, {
              traceCompleted: true,
            });
            ncmNotify.error('NCM | TRACE COMPLETE — Your location has been logged.');
          }
          return;
        }
        const m = Math.floor(remaining / 60000);
        const s = Math.floor((remaining % 60000) / 1000);
        traceEl.textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
      }, 1000);
    }

    // ── Keyboard navigation: scroll selected message into view ──
    if (this._scrollToMessageId) {
      const scrollTargetId = this._scrollToMessageId;
      this._scrollToMessageId = null;
      const el = html.querySelector(`[data-message-id="${scrollTargetId}"]`);
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    // ── Search: restore focus + cursor after render ──
    if (this._restoreSearchFocus) {
      const { value, cursorPos } = this._restoreSearchFocus;
      this._restoreSearchFocus = null;
      const input = html.querySelector('.ncm-viewer__search-input');
      if (input) {
        input.value = value;
        input.focus();
        const pos = Math.min(cursorPos, value.length);
        input.setSelectionRange(pos, pos);
      }
    }

    // ── Category pills: slide-in after tab switch ──
    if (this._pillsSlideFrom) {
      const direction = this._pillsSlideFrom;
      this._pillsSlideFrom = null;
      const track = html.querySelector('.ncm-viewer__pills-track');
      if (track) {
        // Start at offset position (no transition)
        track.classList.add(`ncm-viewer__pills-track--enter-${direction}`);
        // Next frame: enable transition and slide to center
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            track.classList.remove(`ncm-viewer__pills-track--enter-${direction}`);
            track.classList.add('ncm-viewer__pills-track--enter-active');
            // Clean up class after animation
            setTimeout(() => track.classList.remove('ncm-viewer__pills-track--enter-active'), 350);
          });
        });
      }
    }

    // ── Ambient Strip Animations ──
    this._setupAmbientAnimations(html);

    // ── Destruct bar fill percentage ──
    this._setupDestructFill(html);

    // ── Lockout timer (redesigned) ──
    this._setupLockoutCountdown(html);
  }

  /**
   * Set up ambient network strip animations — scramble text, relay hops, waveform.
   * All intervals stored for cleanup in close().
   * @param {HTMLElement} html — Root element
   */
  _setupAmbientAnimations(html) {
    // Clean up previous intervals
    if (this._ambientIntervals) {
      this._ambientIntervals.forEach(id => clearInterval(id));
    }
    if (this._ambientRAF) cancelAnimationFrame(this._ambientRAF);
    this._ambientIntervals = [];

    // ── Scramble text (darknet anonymous strip) ──
    const scrambleEl = html.querySelector('.ncm-viewer__anon-strip-scramble');
    if (scrambleEl) {
      const GLITCH = '░▒▓█▌▐╔╗╚╝║═╬┼▄▀■□';
      const id = setInterval(() => {
        let r = '';
        for (let i = 0; i < 6; i++) r += GLITCH[Math.floor(Math.random() * GLITCH.length)];
        scrambleEl.textContent = r;
      }, 800);
      this._ambientIntervals.push(id);
    }

    // ── Relay hop animation (darknet) ──
    const hops = html.querySelectorAll('.ncm-viewer__anon-strip-hop');
    if (hops.length) {
      let current = 0;
      const id = setInterval(() => {
        hops.forEach((h, i) => h.classList.toggle('ncm-viewer__anon-strip-hop--active', i === current));
        current = (current + 1) % hops.length;
      }, 600);
      this._ambientIntervals.push(id);
    }

    // ── Signal waveform animation (SVG path) ──
    const wavePath = html.querySelector('.ncm-viewer__signal-wave-path');
    if (wavePath) {
      const isCritical = html.querySelector('.ncm-viewer__signal-strip--critical');
      // Audit PERF-08: it redrew every animation frame forever, minimized or not, whatever the motion setting.
      // Now: ~12 redraws a second (the jitter reads the same), no drawing while minimized, it stops once removed, ONE still
      // frame when motion is off (OS reduced motion or the module's animation setting) — `waveAnimates` says which.
      const motion = waveAnimates(this.animationLevel, globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      let last = 0;
      const animate = (t = 0) => {
        if (!wavePath.isConnected) { this._ambientRAF = null; return; }
        if (motion && (this.minimized || t - last < WAVE_FRAME_MS)) { this._ambientRAF = requestAnimationFrame(animate); return; }
        last = t;
        const pts = [];
        const w = 200, mid = 6;
        if (isCritical) {
          // EKG-style: long flatlines with sharp spikes
          let x = 0;
          while (x <= w) {
            if (Math.random() < 0.07 && x > 10 && x < w - 10) {
              pts.push(`${x},${mid}`, `${x+2},${mid-4-Math.random()*2}`,
                `${x+4},${mid+4+Math.random()*2}`, `${x+6},${mid}`);
              x += 8;
            } else {
              pts.push(`${x},${(mid + (Math.random()-0.5)*0.4).toFixed(1)}`);
              x += 3;
            }
          }
        } else {
          // Gentle sine wave with jitter
          for (let x = 0; x <= w; x += 2) {
            const y = mid + Math.sin(x * 0.08 + Date.now() * 0.002) * 2
              + (Math.random() - 0.5) * 0.8;
            pts.push(`${x},${Math.max(1, Math.min(11, y)).toFixed(1)}`);
          }
        }
        wavePath.setAttribute('d', `M${pts.join(' L')}`);
        this._ambientRAF = motion ? requestAnimationFrame(animate) : null;
      };
      this._ambientRAF = requestAnimationFrame(animate);
    }
  }

  /**
   * Set up self-destruct fill bar width based on remaining time.
   * @param {HTMLElement} html
   */
  /**
   * Current time in epoch ms via the configured NCM time provider (real-time,
   * world-time, manual, disguised, …). Falls back to wall-clock if unavailable.
   * @returns {number}
   */
  _nowMs() {
    return game.nightcity?.timeService?.getCurrentTimeMs?.() ?? Date.now();
  }

  _setupDestructFill(html) {
    const msg = this._getSelectedMessage();
    if (!msg?.selfDestruct || msg.status?.sent) return;

    // GMs never trigger self-destruct — they can audit any inbox without
    // consuming messages. Timed expiry is handled authoritatively by the
    // GM-side reaper (MessageService.reapSelfDestruct).
    if (game.user.isGM) return;

    // Timed self-destruct opened after it already expired (recipient was away):
    // erase it on open instead of rendering a dead countdown.
    if (msg.selfDestruct.expiresAt
        && new Date(msg.selfDestruct.expiresAt).getTime() - this._nowMs() <= 0) {
      this._playDestructExpiration(msg);
      return;
    }

    const fillEl = html.querySelector('.ncm-viewer__destruct-bar-fill');
    const timerEl = html.querySelector('.ncm-viewer__destruct-bar-timer');
    const barEl = html.querySelector('.ncm-viewer__destruct-bar');
    const labelEl = html.querySelector('.ncm-viewer__destruct-bar-label');
    if (!fillEl || !timerEl || !barEl) return;
    if (!msg.selfDestruct.expiresAt) return;

    const expiresAt = new Date(msg.selfDestruct.expiresAt).getTime();
    const totalDuration = msg.selfDestruct.duration || 600000;
    let hasEscalated = false;
    let hasExpired = false;

    const updateFill = () => {
      const remaining = expiresAt - this._nowMs();

      if (remaining <= 0 && !hasExpired) {
        hasExpired = true;
        fillEl.style.width = '0%';
        timerEl.textContent = '00:00:00';
        barEl.classList.remove('ncm-viewer__destruct-bar--urgent');
        barEl.classList.add('ncm-viewer__destruct-bar--expired');
        if (labelEl) labelEl.textContent = 'Self-Destruct';
        clearInterval(this._destructFillTimer);
        // Trigger expiration animation
        this._playDestructExpiration(msg);
        return;
      }

      if (remaining <= 0) return;

      const pct = Math.max(0, Math.min(100, (remaining / totalDuration) * 100));
      fillEl.style.width = `${pct}%`;

      const h = Math.floor(remaining / 3600000);
      const m = Math.floor((remaining % 3600000) / 60000);
      const s = Math.floor((remaining % 60000) / 1000);
      timerEl.textContent = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;

      // Escalation: < 30 seconds remaining
      if (remaining <= 30000 && !hasEscalated) {
        hasEscalated = true;
        barEl.classList.add('ncm-viewer__destruct-bar--urgent');
        if (labelEl) labelEl.textContent = 'Self-Destruct Imminent';
        // Add red vignette to body
        const bodyEl = this.element?.querySelector('.ncm-viewer__detail-body');
        bodyEl?.classList.add('ncm-viewer__detail-body--destruct-warn');
      }
    };

    updateFill();
    if (this._destructFillTimer) clearInterval(this._destructFillTimer);
    this._destructFillTimer = setInterval(updateFill, 1000);
  }

  /**
   * Play the self-destruct expiration animation.
   * Injects a destruction overlay, blurs/dissolves the body,
   * then auto-deletes the message after the animation completes.
   * @param {object} msg — The self-destructing message
   */
  async _playDestructExpiration(msg) {
    // GMs never trigger self-destruct (the reaper handles timed expiry).
    if (game.user.isGM) return;
    // Guard against re-entry (re-render can re-invoke _setupDestructFill while
    // the 3s animation is mid-flight).
    if (this._destructing) return;
    this._destructing = true;
    if (this._destructFillTimer) { clearInterval(this._destructFillTimer); this._destructFillTimer = null; }

    const html = this.element;
    if (!html) { this._destructing = false; return; }

    const detailPanel = html.querySelector('.ncm-viewer__detail-panel');
    const bodyEl = html.querySelector('.ncm-viewer__detail-body');
    if (!detailPanel) { this._destructing = false; return; }

    // Add body dissolve
    bodyEl?.classList.add('ncm-viewer__detail-body--destroying');

    // Inject destruction overlay
    const overlay = document.createElement('div');
    overlay.className = 'ncm-destruct-expire';
    overlay.innerHTML = `
      <div class="ncm-destruct-expire__vignette"></div>
      <div class="ncm-destruct-expire__static"></div>
      <div class="ncm-destruct-expire__scanline"></div>
      <div class="ncm-destruct-expire__slices">
        <div class="ncm-destruct-expire__slice" style="top:12%;animation-delay:0.1s;"></div>
        <div class="ncm-destruct-expire__slice" style="top:28%;animation-delay:0.25s;"></div>
        <div class="ncm-destruct-expire__slice" style="top:45%;animation-delay:0.05s;"></div>
        <div class="ncm-destruct-expire__slice" style="top:63%;animation-delay:0.18s;"></div>
        <div class="ncm-destruct-expire__slice" style="top:78%;animation-delay:0.12s;"></div>
        <div class="ncm-destruct-expire__slice" style="top:91%;animation-delay:0.3s;"></div>
      </div>
      <div class="ncm-destruct-expire__center">
        <i class="fas fa-fire ncm-destruct-expire__icon"></i>
        <div class="ncm-destruct-expire__title">Data Destroyed</div>
        <div class="ncm-destruct-expire__sub">Self-destruct sequence complete.<br>Message permanently erased.</div>
      </div>
    `;

    detailPanel.style.position = 'relative';
    detailPanel.appendChild(overlay);

    // Trigger animation
    requestAnimationFrame(() => overlay.classList.add('ncm-destruct-expire--active'));
    this.soundService?.play?.('destruct');

    // Wait for animation, then delete and re-render
    await new Promise(r => setTimeout(r, 3000));

    // Permanently erase — self-destruct means non-recoverable (not just trashed).
    if (msg?.messageId) {
      await this.messageService?.permanentDelete?.(this.actorId, msg.messageId);
      game.nightcity?.notificationService?.refreshBadge?.();
      ncmNotify.warn('NCM | Self-destruct message expired and erased.');
    }

    this.selectedMessageId = null;
    this._cachedMessages = null;
    overlay.remove();
    this._destructing = false;
    this.render();
  }

  /**
   * Erase an "after read" self-destruct message once the reader leaves it
   * (navigates to another message or closes the viewer). No-op for anything
   * else. Hard delete so it can't be recovered from trash.
   * @param {string} messageId
   */
  async _destroyAfterReadIfNeeded(messageId) {
    if (!messageId) return;
    // GMs can read/audit after-read messages without consuming them.
    if (game.user.isGM) return;
    const msg = this._cachedMessages?.find(m => m.messageId === messageId);
    if (!msg) return;
    if (msg.status?.sent || msg.status?.deleted) return;
    if (msg.selfDestruct?.mode !== 'after_read') return;

    // Being the message that was open implies it was read (opening ⇒ markAsRead).
    await this.messageService?.permanentDelete?.(this.actorId, messageId);
    this._cachedMessages = null;
    game.nightcity?.notificationService?.refreshBadge?.();
    ncmNotify.warn('NCM | Self-destruct message erased after reading.');
  }

  /**
   * Set up lockout countdown for the redesigned lockout overlay.
   * @param {HTMLElement} html
   */
  _setupLockoutCountdown(html) {
    if (this._lockoutTimer) clearInterval(this._lockoutTimer);
    const timerEl = html.querySelector('.ncm-viewer__lockout-timer');
    if (!timerEl?.dataset.lockoutUntil) return;

    const until = new Date(timerEl.dataset.lockoutUntil).getTime();
    this._lockoutTimer = setInterval(async () => {
      const remaining = until - this._nowMs();
      if (remaining <= 0) {
        clearInterval(this._lockoutTimer);
        this._lockoutTimer = null;
        // Play access granted transition then re-render
        await this._playAccessGrantedTransition('Lockout expired — access restored...');
        this.render();
        return;
      }
      const m = Math.floor(remaining / 60000);
      const s = Math.floor((remaining % 60000) / 1000);
      timerEl.textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
    }, 1000);
  }

  // ═══════════════════════════════════════════════════════════
  //  Delegated Click Router
  // ═══════════════════════════════════════════════════════════

  async _onDelegatedClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;

    const action = target.dataset.action;
    const messageId = target.closest('[data-message-id]')?.dataset.messageId;
    if (action.startsWith('calls-')) { await handleCallsAction(this, action, target); return; }

    // One table entry per action (VIEWER_ACTIONS, after the class).
    this._clickEvent = event;   // Shift-click ranges in Select mode
    const run = VIEWER_ACTIONS[action];
    if (run) await run.call(this, target, messageId);
  }

  // ═══════════════════════════════════════════════════════════
  //  Search
  // ═══════════════════════════════════════════════════════════

  _onSearchInput(event) {
    const value = event.target.value;
    const cursorPos = event.target.selectionStart;

    if (this._searchDebounce) clearTimeout(this._searchDebounce);

    this._searchDebounce = setTimeout(() => {
      if (getPrimaryTab(this.currentFilter) === 'shards') { this.shardSearch = value.trim(); this._shardCursor = -1; }
      else { this.searchTerm = value.trim(); this.currentPage = 1; }
      this._restoreSearchFocus = { value, cursorPos: cursorPos ?? value.length };
      this.render();
    }, DEBOUNCE_SEARCH_MS);
  }

  // ═══════════════════════════════════════════════════════════
  //  Identity Drawer
  // ═══════════════════════════════════════════════════════════

  _toggleIdentityDrawer() {
    const viewer = this.element?.querySelector('.ncm-viewer');
    if (!viewer) return;
    const open = viewer.classList.toggle('ncm-viewer--drawer-open');
    if (open && game.user.isGM) this._paintInboxSwitch(true);
  }

  /** The inbox the GM just used moves to the top of Recent. */
  _rememberInbox(id) {
    try { localStorage.setItem(GM_RECENT_INBOXES, JSON.stringify(pushRecentInbox(JSON.parse(localStorage.getItem(GM_RECENT_INBOXES)) || [], id))); }
    catch { /* a convenience, nothing depends on it */ }
  }

  /**
   * GM: every inbox in the drawer. Built when the drawer opens, because it reads every journal and the viewer redraws on every click.
   * Search filters the rows in place. Enter opens the first one left.
   */
  _paintInboxSwitch(focus = false) {
    const box = this.element?.querySelector('[data-gm-switch]');
    if (!box) return;
    const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const roster = gmInboxRoster();
    const row = (r, recent = false) => `<div class="ncm-viewer__drawer-char${r.id === this.actorId ? ' ncm-viewer__drawer-char--active' : ''}" data-action="switch-character" data-actor-id="${esc(r.id)}" data-sw-q="${esc(r.search)}"${recent ? ' data-sw-recent' : ''} role="button" tabindex="0">
      <div class="ncm-viewer__drawer-char-avatar" style="border-color:${getAvatarColor(r.name, null, this._customRoles)}">${r.img ? `<img src="${esc(r.img)}" alt="">` : esc(getInitials(r.name))}</div>
      <div class="ncm-viewer__drawer-char-info"><span class="ncm-viewer__drawer-char-name">${esc(r.name)}</span><span class="ncm-viewer__drawer-char-email">${esc(r.email || r.sub || 'no address')}${r.aliases.length ? ` · +${r.aliases.length} alias${r.aliases.length === 1 ? '' : 'es'}` : ''}</span></div>
      ${r.unread ? `<span class="ncm-viewer__gmswitch-unread">${r.unread}</span>` : ''}${r.id === this.actorId ? '<i class="fas fa-check ncm-viewer__drawer-char-check"></i>' : ''}</div>`;
    let recent = [];
    try { recent = JSON.parse(localStorage.getItem(GM_RECENT_INBOXES)) || []; } catch { /* none yet */ }
    const recentRows = recent.map((id) => roster.find((r) => r.id === id)).filter(Boolean);
    const group = (label, rows, flag = '') => (rows.length ? `<div class="ncm-viewer__gmswitch-head"${flag}>${esc(label)} <span>${rows.length}</span></div>${rows.map((r) => row(r, !!flag)).join('')}` : '');
    box.innerHTML = `<label class="ncm-viewer__gmswitch-search"><i class="fas fa-magnifying-glass"></i><input type="text" data-gm-switch-q placeholder="Name, address or alias" aria-label="Find an inbox"></label>
      <div class="ncm-viewer__gmswitch-list ncm-scrollbar">${group('Recent', recentRows, ' data-sw-recent')}${ROSTER_GROUPS.map(([k, label]) => group(label, roster.filter((r) => r.kind === k))).join('')}<div class="ncm-viewer__gmswitch-none" hidden>Nobody by that name.</div></div>`;
    const input = box.querySelector('[data-gm-switch-q]');
    const list = box.querySelector('.ncm-viewer__gmswitch-list');
    const filter = () => {
      const q = input.value.trim().toLowerCase();
      let any = false;
      list.querySelectorAll('[data-sw-q]').forEach((el) => { const show = q ? !el.hasAttribute('data-sw-recent') && el.dataset.swQ.includes(q) : true; el.style.display = show ? '' : 'none'; any ||= show; });
      // A group whose rows are all hidden loses its heading too.
      list.querySelectorAll('.ncm-viewer__gmswitch-head').forEach((h) => { let n = h.nextElementSibling, shown = false; while (n && !n.classList.contains('ncm-viewer__gmswitch-head') && n.hasAttribute('data-sw-q')) { shown ||= n.style.display !== 'none'; n = n.nextElementSibling; } h.style.display = shown ? '' : 'none'; });
      list.querySelector('.ncm-viewer__gmswitch-none').hidden = any;
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      [...list.querySelectorAll('[data-sw-q]')].find((el) => el.style.display !== 'none')?.click();
    });
    if (focus) input.focus({ preventScroll: true });
  }

  _closeIdentityDrawer() {
    const viewer = this.element?.querySelector('.ncm-viewer');
    if (!viewer) return;
    viewer.classList.remove('ncm-viewer--drawer-open');
  }

  /** The drawer's Sending as rows: only for a player with more than one address. */
  _sendAsChoices() {
    if (game.user.isGM) return [];
    const actor = game.actors.get(this.actorId);
    const choices = game.nightcity?.masterContactService?.senderChoicesFor?.(actor) || [];
    if (choices.length < 2) return [];
    const picked = pickSenderChoice(choices, actor.getFlag(MODULE_ID, SEND_AS_FLAG));
    return choices.map(c => ({
      ...c,
      initials: getInitials(c.name),
      pickId: c.isMain ? '' : c.id,
      isActive: c === picked,
    }));
  }

  /** Make an address this character's default for new mail. Blank = the main address. */
  async _setSendIdentity(contactId) {
    const actor = game.actors.get(this.actorId);
    if (!actor?.isOwner) return;
    if (contactId) await actor.setFlag(MODULE_ID, SEND_AS_FLAG, contactId);
    else await actor.unsetFlag(MODULE_ID, SEND_AS_FLAG);
    // DOM only: a re-render would close the drawer.
    let email = '';
    for (const row of this.element?.querySelectorAll('.ncm-viewer__drawer-sendas [data-action="set-send-identity"]') ?? []) {
      const on = (row.dataset.contactId || '') === contactId;
      row.classList.toggle('ncm-viewer__drawer-char--active', on);
      if (on) email = row.dataset.email || '';
    }
    if (email) ncmNotify.info(`NCM | New messages now go out from ${email}`);
  }

  // ═══════════════════════════════════════════════════════════
  //  Search
  // ═══════════════════════════════════════════════════════════

  _toggleSearch() {
    this.searchActive = !this.searchActive;
    this.render();

    // Focus the input after render
    if (this.searchActive) {
      requestAnimationFrame(() => {
        const input = this.element?.querySelector('.ncm-viewer__search-input');
        input?.focus();
      });
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Filtering
  // ═══════════════════════════════════════════════════════════

  _applyFilters(messages) {
    let result = [...messages];

    // Category filter
    switch (this.currentFilter) {
      case 'inbox':
        result = result.filter(m => !m.status.deleted && !m.status.spam && !m.status.sent && !m.metadata?.recovered);
        break;
      case 'unread':
        result = result.filter(m => !m.status.read && !m.status.deleted && !m.status.spam && !m.status.sent && !m.metadata?.recovered);
        break;
      case 'recovered':
        result = result.filter(m => m.metadata?.recovered && !m.status.deleted);
        break;
      case 'sent':
        result = result.filter(m => m.status.sent && !m.status.deleted);
        break;
      case 'saved':
        result = result.filter(m => m.status.saved && !m.status.deleted);
        break;
      case 'spam':
        result = result.filter(m => m.status.spam && !m.status.deleted);
        break;
      case 'trash':
        result = result.filter(m => m.status.deleted);
        break;
      case 'conversations':
      case 'scheduled':
      case 'shards':
      case 'calls':
      case 'drafts':
        // These tabs have their own content — return empty message list
        result = [];
        break;
    }

    // Network filter
    if (this.networkFilter) {
      result = result.filter(m => m.network === this.networkFilter);
    }

    // Search filter
    if (this.searchTerm) {
      const term = this.searchTerm.toLowerCase();
      result = result.filter(m =>
        m.subject?.toLowerCase().includes(term) ||
        m.body?.toLowerCase().includes(term) ||
        m.from?.toLowerCase().includes(term) ||
        m.to?.toLowerCase().includes(term)
      );
    }

    // Date range filter
    if (this._dateRangeFrom) {
      const fromMs = new Date(this._dateRangeFrom).getTime();
      result = result.filter(m => m.timestamp && new Date(m.timestamp).getTime() >= fromMs);
    }
    if (this._dateRangeTo) {
      const toMs = new Date(this._dateRangeTo).getTime() + 86400000;
      result = result.filter(m => m.timestamp && new Date(m.timestamp).getTime() < toMs);
    }

    // Filter tags
    if (this._filterTags?.length) {
      for (const tag of this._filterTags) {
        if (tag.startsWith('net:')) {
          const netId = tag.substring(4);
          result = result.filter(m => m.network === netId);
        } else if (tag === 'status:encrypted') {
          result = result.filter(m => m.status?.encrypted);
        } else if (tag === 'status:has-attachments') {
          result = result.filter(m => m.attachments?.length > 0);
        } else if (tag === 'status:has-eddies') {
          result = result.filter(m => m.eddies > 0);
        }
      }
    }

    return result;
  }

  _setFilter(filter) {
    this.currentFilter = filter;
    this.currentPage = 1;
    this.selectedMessageId = null;
    this.selectedConversationId = null;
    this.bulkSelected.clear();
    this.selectMode = false;
    this._bulkAnchor = null;
    this._trashNote = null;
    // Changing folder clears the MAIL/FILES solo — otherwise you'd land in a
    // folder with no files while filtered to FILES and see an empty list with
    // no chips to undo it (the chips only render on a MIXED folder).
    this._envFilter = 'all';
    this.render(true);
    this.soundService?.play?.('click');
  }

  /**
   * MAIL / FILES solo (#37) — real app STATE, not a display-only class toggle.
   * The viewer re-renders on every click (opening a message, marking read…), so
   * a purely visual filter reset itself the instant you clicked an item — which
   * is exactly what it did. Clicking the active chip returns to ALL.
   */
  _setEnvFilter(f) {
    const next = (f === 'mail' || f === 'file') ? f : 'all';
    this._envFilter = (this._envFilter === next && next !== 'all') ? 'all' : next;
    this.render(true);
    this.soundService?.play?.('click');
  }

  _setSort(sortKey) {
    this.currentSort = sortKey;
    this.currentPage = 1;
    this._savePreferences();
    this.render();
    this.soundService?.play?.('click');
  }

  /**
   * Handle network selection from the selector dropdown.
   * If the network requires auth and the player isn't authenticated,
   * shows the NetworkAuthDialog first. On success, switches.
   * @param {string} networkId
   */
  async _onSelectNetwork(networkId) {
    const block = this.networkService?.getSceneBlocks?.()?.[networkId];
    if (block) {
      const net = this.networkService.getNetwork(networkId);
      ncmNotify.warn(`${net?.name || 'That network'} is ${block.state === 'jammed' ? 'jammed' : 'down'} here — its node on this scene is ${block.state === 'jammed' ? 'jammed' : block.state === 'damaged' ? 'damaged' : 'switched off'}.`);
      return;
    }
    if (!networkId) return;
    this._closeNetworkSelector();

    const networkService = this.networkService;
    if (!networkService) return;

    const network = networkService.getNetwork?.(networkId);
    if (!network) return;

    // Check if auth is required
    const requiresAuth = network.security?.requiresAuth ?? false;
    const isAuthenticated = networkService.isAuthenticated?.(networkId) ?? false;
    const isGM = game.user?.isGM ?? false;

    if (requiresAuth && !isAuthenticated && !isGM) {
      // Show auth dialog
      const result = await NetworkAuthDialog.show(networkId);
      if (!result.success) return; // Cancelled or failed
    }

    // Switch to the network
    const switchResult = await networkService.switchNetwork?.(networkId);
    if (switchResult?.success === false) {
      ncmNotify.warn(`NCM | Could not switch to ${network.name}: ${switchResult.reason || 'unknown error'}`);
    }

  }


  /**
   * Build a short label for the active date range.
   * @returns {string} e.g. "Mar 1 – Mar 15" or ""
   */
  _buildDateRangeLabel() {
    if (!this._dateRangeFrom && !this._dateRangeTo) return '';
    const fmt = (d) => {
      if (!d) return '…';
      const dt = new Date(d);
      return `${dt.toLocaleString('en', { month: 'short', timeZone: 'UTC' })} ${dt.getUTCDate()}`;
    };
    return `${fmt(this._dateRangeFrom)} – ${fmt(this._dateRangeTo)}`;
  }

  /**
   * Build enriched tag pill data from _filterTags for the refinement bar.
   * Each tag becomes { tag, label, icon, type } for the template.
   * @returns {Array<{tag: string, label: string, icon: string, type: string}>}
   */
  _buildActiveFilterTags() {
    if (!this._filterTags?.length) return [];
    return this._filterTags.map(tag => {
      if (tag.startsWith('net:')) {
        const netId = tag.substring(4);
        const net = this.networkService?.getNetwork?.(netId);
        return {
          tag,
          label: net?.name || netId,
          icon: net?.theme?.icon || 'fa-wifi',
          type: 'net',
        };
      } else if (tag === 'status:encrypted') {
        return { tag, label: 'Encrypted', icon: 'fa-lock', type: 'status' };
      } else if (tag === 'status:has-attachments') {
        return { tag, label: 'Attachments', icon: 'fa-paperclip', type: 'status' };
      } else if (tag === 'status:has-eddies') {
        return { tag, label: 'Eddies', icon: 'fa-coins', type: 'custom' };
      }
      return { tag, label: tag, icon: 'fa-tag', type: 'custom' };
    });
  }

  /**
   * Remove a single filter tag and re-render.
   * @param {string} tag — The filter tag to remove (e.g. "net:DARKNET")
   */
  _removeFilterTag(tag) {
    if (!this._filterTags?.length) return;
    this._filterTags = this._filterTags.filter(t => t !== tag);
    this.currentPage = 1;
    this.render(true);
  }

  /**
   * Clear the date range filter.
   */
  _clearDateRange() {
    this._dateRangeFrom = null;
    this._dateRangeTo = null;
    this.currentPage = 1;
    this.render(true);
  }

  // ═══════════════════════════════════════════════════════════
  //  Sorting
  // ═══════════════════════════════════════════════════════════

  /** Keep a conversation's row honest without redrawing the window. */
  _patchConvRow(id) {
    const list = this.element?.querySelector('.ncm-viewer__msg-list');
    const svc = game.nightcity?.conversationService;
    const rows = svc?.rowsFor(this.actorId) || [];
    const row = rows.find((r) => r.id === id);
    const unreadN = rows.filter((r) => r.unread > 0).length;
    const pill = this.element?.querySelector('.ncm-pill[data-filter="conversations"] .ncm-pill__badge');
    if (pill) { pill.textContent = unreadN; pill.hidden = !unreadN; }
    const el = list?.querySelector(`[data-conversation-id="${CSS.escape(id)}"]`);
    if (!row || !el) { if (row && this.currentPage === 1 && ['inbox', 'unread', 'conversations'].includes(this.currentFilter)) { this._convPane?.snapshot(); this._debouncedRender(); } return; }
    el.classList.toggle('ncm-viewer__msg--unread', row.unread > 0);
    const prev = el.querySelector('.ncm-viewer__msg-preview'); if (prev) prev.textContent = row.preview;
    const count = el.querySelector('.ncm-conv__count');
    if (row.unread > 0) { if (count) count.textContent = row.unread; else el.querySelector('.ncm-viewer__msg-sender')?.insertAdjacentHTML('afterend', `<span class="ncm-conv__count">${row.unread}</span>`); } else count?.remove();
    const when = el.querySelector('[data-conv-time]'); if (when) when.textContent = computeRelativeTime(row.lastAt).relativeTime;
    if (this.currentSort === 'newest' && this.currentPage === 1 && list.firstElementChild !== el) list.prepend(el);
  }

  _convHue(name) { const h = ['#19f3f7', '#ff5fa2', '#5ad1ff', '#b4e05a', '#ffb347', '#c9a0ff', '#7fd8be', '#f7a1c4']; let n = 0; for (const c of String(name)) n = (n * 31 + c.charCodeAt(0)) >>> 0; return h[n % h.length]; }

  /** Remember what a redraw would lose from the chat. */
  async _preRender(context, options) {
    await super._preRender?.(context, options);
    this._convPane?.snapshot();
  }

  _applySorting(messages) {
    const sorted = [...messages];

    switch (this.currentSort) {
      case 'newest':
        sorted.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        break;
      case 'oldest':
        sorted.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        break;
      case 'unread':
        sorted.sort((a, b) => {
          if (a.status.read === b.status.read) return new Date(b.timestamp) - new Date(a.timestamp);
          return a.status.read ? 1 : -1;
        });
        break;
      case 'sender':
        sorted.sort((a, b) => (a.from || '').localeCompare(b.from || ''));
        break;
      case 'priority':
        sorted.sort((a, b) => {
          const pa = PRIORITY_ORDER[a.priority] ?? 2;
          const pb = PRIORITY_ORDER[b.priority] ?? 2;
          if (pa !== pb) return pa - pb;
          return new Date(b.timestamp) - new Date(a.timestamp);
        });
        break;
    }

    return sorted;
  }

  // ═══════════════════════════════════════════════════════════
  //  Keyboard Shortcuts
  // ═══════════════════════════════════════════════════════════

  /**
   * Global keyboard shortcut handler.
   * Matches the footer hints:
   *   With message selected: R=Reply, F=Forward, S=Save, Del=Trash, ↑↓=Navigate
   *   Always: /=Search, N=New, ↑↓=Navigate, Enter=Select, Esc=Deselect
   *
   * Skips when focus is inside an input, textarea, or contenteditable element
   * so typing in search, quick-reply, or bypass fields works normally.
   */
  _onKeydown(event) {
    // Guard: skip if app isn't rendered or visible
    if (!this.element) return;

    // Guard: skip if typing inside an input field
    const tag = event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || event.target.isContentEditable) return;

    // Guard: skip if the active element is inside a different Foundry application
    const activeApp = event.target.closest?.('.application, .app');
    if (activeApp && !this.element.contains(activeApp) && activeApp !== this.element) return;

    // Guard: skip if modifier keys held (allow browser/OS shortcuts)
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const key = event.key;
    const hasSelection = !!this.selectedMessageId;
    const tab = getPrimaryTab(this.currentFilter);
    const isMessages = tab === 'messages';
    const isShards = tab === 'shards';

    switch (key) {
      // ── Navigation (each tab's own; the arrows scroll normally where they do nothing) ──
      case 'ArrowUp':
      case 'ArrowDown': {
        const dir = key === 'ArrowUp' ? -1 : 1;
        if (isMessages) { event.preventDefault(); this._navigateMessages(dir); }
        else if (isShards) { event.preventDefault(); this._moveShardCursor(dir); }
        break;
      }
      case 'Enter':
        if (isMessages && !hasSelection) {
          event.preventDefault();
          // Select first message in list
          const firstId = this._lastPaginatedIds?.[0];
          if (firstId) this._selectMessage(firstId);
        } else if (isShards) {
          const rows = this.element.querySelectorAll('.ncm-viewer__shard-item');
          const row = rows[this._shardCursor] || (rows.length === 1 ? rows[0] : null);
          if (row) { event.preventDefault(); row.click(); }
        }
        break;

      // ── Actions requiring selected message ──
      case 'r':
      case 'R':
        if (hasSelection && isMessages) {
          event.preventDefault();
          this._replyToMessage(this.selectedMessageId);
        }
        break;
      case 'f':
      case 'F':
        if (hasSelection && isMessages) {
          event.preventDefault();
          this._forwardMessage(this.selectedMessageId);
        }
        break;
      case 's':
      case 'S':
        if (hasSelection && isMessages) {
          event.preventDefault();
          this._toggleSave(this.selectedMessageId);
        }
        break;
      case 'Delete':
      case 'Backspace':
        if (this.selectMode && this.bulkSelected.size && isMessages) {
          event.preventDefault();
          if (this.currentFilter === 'trash') this._bulkDeleteForever(); else this._bulkDelete();
        } else if (hasSelection && isMessages) {
          event.preventDefault();
          this._deleteMessage(this.selectedMessageId);
        }
        break;
      case 'Escape':
        if (this.selectMode) {
          event.preventDefault();
          this._toggleSelectMode(false);
        } else if (hasSelection) {
          event.preventDefault();
          this.selectedMessageId = null;
          this.render();
        }
        break;

      // ── Global shortcuts ──
      case '/':
        event.preventDefault();
        if (tab === 'calls') this.element.querySelector('[data-calls-num]')?.focus();   // Calls: / dials
        else this._focusSearch();
        break;
      case 'n':
      case 'N':
        event.preventDefault();
        game.nightcity?.composeMessage?.({ fromActorId: this.actorId });
        break;
    }
  }

  /**
   * Navigate the message list by offset (-1 = up, +1 = down).
   * Uses _lastPaginatedIds to find current position and move.
   * If no message is selected, selects the first (down) or last (up) in the page.
   */
  _navigateMessages(direction) {
    const ids = this._lastPaginatedIds;
    if (!ids?.length) return;

    let targetId;
    if (!this.selectedMessageId) {
      // No selection — pick first or last based on direction
      targetId = direction > 0 ? ids[0] : ids[ids.length - 1];
    } else {
      const currentIndex = ids.indexOf(this.selectedMessageId);
      if (currentIndex === -1) {
        targetId = ids[0];
      } else {
        const nextIndex = currentIndex + direction;
        if (nextIndex < 0 || nextIndex >= ids.length) return; // At boundary
        targetId = ids[nextIndex];
      }
    }

    if (targetId) {
      this._scrollToMessageId = targetId;
      this._selectMessage(targetId);
    }
  }

  /**
   * Focus the search input field.
   */
  _focusSearch() {
    const searchInput = this.element?.querySelector('.ncm-viewer__search-input');
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Pagination
  // ═══════════════════════════════════════════════════════════

  _applyPagination(messages) {
    const start = (this.currentPage - 1) * MESSAGES_PER_PAGE;
    return messages.slice(start, start + MESSAGES_PER_PAGE);
  }

  _setPage(page) {
    const maxPage = Math.max(1, Math.ceil((this._cachedMessages?.length || 0) / MESSAGES_PER_PAGE));
    this.currentPage = Math.max(1, Math.min(page, maxPage));
    this.render();
  }

  // ═══════════════════════════════════════════════════════════
  //  Message Selection
  // ═══════════════════════════════════════════════════════════

  async _selectMessage(messageId) {
    if (!messageId) return;
    // After-read self-destruct: leaving a previously-opened message erases it.
    this.selectedConversationId = null;
    const _prevId = this.selectedMessageId;
    if (_prevId && _prevId !== messageId) {
      await this._destroyAfterReadIfNeeded(_prevId);
    }
    // Opening any message (including a card inside a thread) returns to the single-message view.
    this._threadExpanded = false;
    this.selectedMessageId = messageId;
    this.render();

    // Mark as read
    this.messageService?.markAsRead?.(this.actorId, messageId);
    this.soundService?.play?.('click');

    // WP-6 — Trace: start countdown for traced network messages on first open
    if (!game.user?.isGM) {
      const msg = this._cachedMessages?.find(m => m.messageId === messageId);
      if (msg?.network && !msg.status?.sent && !msg.traceStarted && !msg.traceCompleted) {
        const network = this.networkService?.getNetwork?.(msg.network);
        if (network?.effects?.traced) {
          const traceWindow = network.traceWindow ?? 180000; // 3 minutes default
          const startedIso = this.timeService?.getCurrentTime?.() ?? new Date().toISOString();
          const traceExpiresAt = new Date(this._nowMs() + traceWindow).toISOString();
          await this.messageService?.updateMessageFlags?.(this.actorId, messageId, {
            traceStarted: startedIso,
            traceExpiresAt,
          });
          // Update local cache so re-render picks it up
          if (msg) {
            msg.traceStarted = startedIso;
            msg.traceExpiresAt = traceExpiresAt;
          }
          this.render();
        }
      }
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Bulk Selection
  // ═══════════════════════════════════════════════════════════



  /** What the template needs for Select mode, the bar and the moved-to-Trash strip. */
  _bulkContext(isMessagesTab, rows = []) {
    const selectable = isMessagesTab && SELECTABLE_FILTERS.has(this.currentFilter);
    if (!selectable && this.selectMode) { this.selectMode = false; this.bulkSelected.clear(); }
    const mail = rows.filter((m) => !m.isConversation);
    const all = (this._cachedMessages || []).filter((m) => !m.isConversation && m.messageId);
    // a ticked message that left the folder (deleted elsewhere, filtered out) is not counted
    for (const id of [...this.bulkSelected]) if (!all.some((m) => m.messageId === id)) this.bulkSelected.delete(id);
    return {
      selectable,
      selectMode: selectable && this.selectMode,
      showBulkActions: selectable && this.selectMode,
      bulkCount: this.bulkSelected.size,
      bulkTotal: all.length,
      allSelected: all.length > 0 && all.every((m) => this.bulkSelected.has(m.messageId)),
      bulkInTrash: this.currentFilter === 'trash',
      bulkInSpam: this.currentFilter === 'spam',
      bulkNone: this.bulkSelected.size === 0,
      trashNote: this._trashNote && this.currentFilter !== 'trash' ? { count: this._trashNote.count, one: this._trashNote.count === 1 } : null,
      _bulkRows: mail.length,
    };
  }

  /** Select mode on or off. Off clears the ticks. */
  _toggleSelectMode(on = !this.selectMode) {
    this.selectMode = !!on;
    this.bulkSelected.clear();
    this._bulkAnchor = null;
    if (this.selectMode) this.selectedMessageId = null;
    this.render();
  }

  /** Tick or untick a row; Shift ticks the range from the last one ticked (in list order). */
  _toggleBulk(messageId, { range = false } = {}) {
    if (!messageId) return;
    const order = (this._cachedMessages || []).filter((m) => !m.isConversation).map((m) => m.messageId);
    const a = range && this._bulkAnchor ? order.indexOf(this._bulkAnchor) : -1, b = order.indexOf(messageId);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (const id of order.slice(lo, hi + 1)) this.bulkSelected.add(id);
    } else if (this.bulkSelected.has(messageId)) this.bulkSelected.delete(messageId);
    else this.bulkSelected.add(messageId);
    this._bulkAnchor = messageId;
    this.render();
  }

  /** Tick every message in this folder (every page), or untick them all. */
  _bulkSelectAll() {
    const ids = (this._cachedMessages || []).filter((m) => !m.isConversation && m.messageId).map((m) => m.messageId);
    if (ids.length && ids.every((id) => this.bulkSelected.has(id))) this.bulkSelected.clear();
    else for (const id of ids) this.bulkSelected.add(id);
    this.render();
  }

  /** Run one service call per ticked message; render once at the end. @returns {Promise<string[]>} the ids it worked on */
  async _bulkEach(fn) {
    const ids = [...this.bulkSelected], done = [];
    this._animationActive = true;
    try {
      for (const id of ids) {
        const r = await fn(id);
        if (r?.success !== false && r?.ok !== false) done.push(id);
      }
    } finally { this._animationActive = false; }
    if (done.length < ids.length) ncmNotify.warn(`${ids.length - done.length} of ${ids.length} could not be changed.`);
    this.bulkSelected.clear();
    this._bulkAnchor = null;
    return done;
  }

  async _bulkMarkRead() {
    await this._bulkEach((id) => this.messageService?.markAsRead?.(this.actorId, id));
    this.render();
  }

  /** Move the ticked messages to Trash, and say where they went (with Open Trash and Undo). */
  async _bulkDelete() {
    if (!this.bulkSelected.size) return;
    const done = await this._bulkEach((id) => this.messageService?.deleteMessage?.(this.actorId, id));
    if (done.includes(this.selectedMessageId)) this.selectedMessageId = null;
    this._trashNote = done.length ? { ids: done, count: done.length } : null;
    this.render();
  }

  async _bulkMarkSpam() {
    await this._bulkEach((id) => this.messageService?.markSpam?.(this.actorId, id));
    this.render();
  }

  async _bulkNotSpam() {
    await this._bulkEach((id) => this.messageService?.unmarkSpam?.(this.actorId, id));
    this.render();
  }

  async _bulkRestore() {
    await this._bulkEach((id) => this.messageService?.restoreFromTrash?.(this.actorId, id));
    this.render();
  }

  /** Delete the ticked messages for good (Trash only), after a confirm that names how many. */
  async _bulkDeleteForever() {
    const n = this.bulkSelected.size;
    if (!n) return;
    const confirm = await playerConfirm({
      title: 'Delete forever',
      content: `<p><strong>${n} message${n === 1 ? '' : 's'}</strong> will be <strong>permanently deleted</strong>. This cannot be undone.</p>`,
    });
    if (!confirm) return;
    const done = await this._bulkEach((id) => this.messageService?.permanentDelete?.(this.actorId, id));
    if (done.includes(this.selectedMessageId)) this.selectedMessageId = null;
    this.render();
  }

  /** The strip's Undo: put back what the last delete moved to Trash. */
  async _undoTrash() {
    const ids = this._trashNote?.ids || [];
    this._trashNote = null;
    for (const id of ids) await this.messageService?.restoreFromTrash?.(this.actorId, id);
    this.render();
  }

  // ═══════════════════════════════════════════════════════════
  //  Message Actions
  // ═══════════════════════════════════════════════════════════

  _replyToMessage(messageId, { all = false } = {}) {
    const msg = this._getSelectedMessage();
    if (!msg) return;

    // Check if current network can route to the recipient
    const currentNet = this._getCurrentNetworkData();
    const netEffects = currentNet?.effects || {};
    if (netEffects.canRoute === false) {
      this._showReplyBlockedDialog(currentNet, msg);
      return;
    }

    game.nightcity?.composeMessage?.({
      mode: 'reply',
      fromActorId: this.actorId,
      originalMessage: msg,
      replyAll: all,
    });
  }

  _forwardMessage(messageId) {
    const msg = this._getSelectedMessage();
    if (!msg) return;

    // Check if current network can route
    const currentNet = this._getCurrentNetworkData();
    const netEffects = currentNet?.effects || {};
    if (netEffects.canRoute === false) {
      this._showReplyBlockedDialog(currentNet, msg);
      return;
    }

    game.nightcity?.composeMessage?.({
      mode: 'forward',
      fromActorId: this.actorId,
      originalMessage: msg,
    });
  }

  /**
   * Show a "Cannot Route Reply" dialog when the current network
   * doesn't allow outbound routing (e.g. GOVNET walled garden).
   * @param {object} network — Current network data
   * @param {object} msg — The message being replied to
   */
  _showReplyBlockedDialog(network, msg) {
    const netName = network?.name || 'Current Network';
    const netIcon = network?.theme?.icon || 'fa-shield-halved';
    const netColor = network?.theme?.color || '#ff6600';
    const recipient = msg?.from || 'unknown';

    playerDialog({
      title: 'Cannot Route Reply',
      content: `
        <div class="ncm-hd-body" style="padding:16px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
            <div style="width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(246,82,97,0.08);color:var(--ncm-primary,#F65261);font-size:11px;">
              <i class="fas fa-ban"></i>
            </div>
            <div style="font-family:'Orbitron',sans-serif;font-size:10px;letter-spacing:0.12em;color:var(--ncm-primary,#F65261);text-transform:uppercase;">Cannot Route Reply</div>
          </div>
          <div style="font-size:11px;color:var(--ncm-text-secondary,#8888a0);line-height:1.7;margin-bottom:14px;">
            <strong style="color:var(--ncm-text-primary,#e0e0e8);">${escapeHtml(netName)}</strong> does not allow outbound routing to external networks.
            Your reply to <strong style="color:var(--ncm-text-primary,#e0e0e8);">${recipient}</strong> cannot be delivered on this network.
          </div>
          <div style="display:flex;align-items:center;justify-content:center;gap:0;margin-bottom:14px;">
            <div style="display:flex;flex-direction:column;align-items:center;gap:4px;">
              <div style="width:36px;height:36px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:14px;color:var(--ncm-secondary,#19f3f7);border:1px solid rgba(25,243,247,0.2);background:rgba(25,243,247,0.06);"><i class="fas fa-user"></i></div>
              <span style="font-family:'Share Tech Mono',monospace;font-size:7px;color:var(--ncm-text-muted,#555570);text-transform:uppercase;">You</span>
            </div>
            <div style="display:flex;align-items:center;gap:3px;padding:0 8px;">
              <span style="width:20px;height:1px;background:rgba(25,243,247,0.2);"></span>
              <i class="fas fa-check" style="font-size:8px;color:rgba(25,243,247,0.4);"></i>
              <span style="width:20px;height:1px;background:rgba(25,243,247,0.2);"></span>
            </div>
            <div style="display:flex;flex-direction:column;align-items:center;gap:4px;">
              <div style="width:36px;height:36px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:14px;color:${netColor};border:1px solid ${netColor}33;background:${netColor}0F;"><i class="fas ${netIcon}"></i></div>
              <span style="font-family:'Share Tech Mono',monospace;font-size:7px;color:var(--ncm-text-muted,#555570);text-transform:uppercase;">${escapeHtml(netName)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:3px;padding:0 8px;">
              <span style="width:20px;height:0;border-top:1px dashed rgba(246,82,97,0.3);"></span>
              <i class="fas fa-xmark" style="font-size:10px;color:var(--ncm-primary,#F65261);"></i>
              <span style="width:20px;height:0;border-top:1px dashed rgba(246,82,97,0.3);"></span>
            </div>
            <div style="display:flex;flex-direction:column;align-items:center;gap:4px;">
              <div style="width:36px;height:36px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:14px;color:var(--ncm-text-muted,#555570);border:1px solid var(--ncm-border,#2a2a45);background:rgba(85,85,112,0.06);opacity:0.5;"><i class="fas fa-envelope"></i></div>
              <span style="font-family:'Share Tech Mono',monospace;font-size:7px;color:var(--ncm-text-muted,#555570);text-transform:uppercase;">Recipient</span>
            </div>
          </div>
          <div style="font-family:'Share Tech Mono',monospace;font-size:8px;color:var(--ncm-text-dim,#3a3a50);text-align:center;padding:8px 12px;border-top:1px solid var(--ncm-border,#2a2a45);background:rgba(10,10,15,0.3);margin:0 -16px -16px;border-radius:0 0 6px 6px;">
            <i class="fas fa-info-circle" style="margin-right:4px;"></i>
            Switch to CITINET or DARKNET to send external replies
          </div>
        </div>`,
      buttons: {
        switchNet: {
          icon: '<i class="fas fa-exchange-alt"></i>',
          label: 'Switch Network',
          callback: () => {
            // Open network selector
            const pill = this.element?.querySelector('.ncm-viewer__net-pill');
            if (pill) this._toggleNetworkSelector(pill);
          },
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
      },
      default: 'cancel',
    }, { classes: ['dialog', 'ncm-hack-dialog', 'ncm-hd-theme-cyan'], width: 380 }).render(true);
  }

  async _deleteMessage(messageId) {
    if (!messageId) return;
    const r = await this.messageService?.deleteMessage?.(this.actorId, messageId);
    if (this.selectedMessageId === messageId) this.selectedMessageId = null;
    // say where it went: the strip links to Trash (it lives under More) and can undo
    if (r?.success !== false) this._trashNote = { ids: [messageId], count: 1 };
    this.render();
  }

  async _toggleSave(messageId) {
    if (!messageId) return;
    await this.messageService?.toggleSaved?.(this.actorId, messageId);
    this.render();
  }

  /** Back to unread, and back to the list — leaving it open would read it again. */
  async _markUnread(messageId) {
    if (!messageId) return;
    const res = await this.messageService?.markAsUnread?.(this.actorId, messageId);
    if (res && res.success === false) { ncmNotify.warn(`NCM | ${res.error || 'Could not mark it unread.'}`); return; }
    this.selectedMessageId = null;
    this.render();
  }

  async _markSpam(messageId) {
    if (!messageId) return;
    await this.messageService?.markSpam?.(this.actorId, messageId);
    this.render();
  }

  async _restoreMessage(messageId) {
    if (!messageId) return;
    if (this.currentFilter === 'spam') {
      await this.messageService?.unmarkSpam?.(this.actorId, messageId);
    } else {
      await this.messageService?.restoreFromTrash?.(this.actorId, messageId);
    }
    this.render();
  }

  async _permanentDelete(messageId) {
    if (!messageId) return;
    const confirm = await playerConfirm({
      title: 'Permanently Delete',
      content: '<p>This message will be <strong>permanently deleted</strong>. This cannot be undone.</p>',
    });
    if (!confirm) return;
    await this.messageService?.permanentDelete?.(this.actorId, messageId);
    if (this.selectedMessageId === messageId) this.selectedMessageId = null;
    this.render();
  }

  async _restoreFromTrash(messageId) {
    if (!messageId) return;
    await this.messageService?.restoreFromTrash?.(this.actorId, messageId);
    this.render();
  }

  async _emptyTrash() {
    const confirm = await playerConfirm({
      title: 'Empty Trash',
      content: '<p>Permanently delete <strong>all messages in Trash</strong>? This cannot be undone.</p>',
    });
    if (!confirm) return;
    const result = await this.messageService?.emptyTrash?.(this.actorId);
    if (result?.count > 0) {
      ncmNotify.info(`${result.count} message(s) permanently deleted.`);
    }
    this.selectedMessageId = null;
    this.render();
  }

  async _emptySpam() {
    const confirm = await playerConfirm({
      title: 'Empty Spam',
      content: '<p>Permanently delete <strong>all spam messages</strong>? This cannot be undone.</p>',
    });
    if (!confirm) return;
    const result = await this.messageService?.emptySpam?.(this.actorId);
    if (result?.count > 0) {
      ncmNotify.info(`${result.count} spam message(s) permanently deleted.`);
    }
    this.selectedMessageId = null;
    this.render();
  }

  // ── Typed content (shared registry) — actions on recovered files ──
  // Mirrors TerminalViewerApp: the same claim/crack/siphon flows work on a
  // typed message wherever it lands (SiphonFlow persists by messageId, so
  // inbox pages resolve the same as shard/terminal pages).

  /** Raw cached message for a typed-content action button. @private */
  _typedContentRaw(target) {
    const id = target?.closest?.('[data-entry-id]')?.dataset.entryId || this.selectedMessageId;
    return this._cachedMessages?.find(m => m.messageId === id) || null;
  }

  async _claimTypedEddies(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'eddies') return;
    const actor = game.actors.get(this.actorId);
    if (!actor) { ncmNotify.warn('No character assigned.'); return; }
    const res = await runEddiesClaim({
      actor, raw: raw.contentData, messageId: raw.messageId,
      sourceLabel: raw.metadata?.recoveredFrom || 'recovered file', host: this.element,
    });
    if (res?.success) this.render();
  }

  async _crackTypedCred(target) {
    const raw = this._typedContentRaw(target);
    const idx = Number(target?.dataset?.credIndex);
    if (!raw || raw.contentType !== 'credentials' || Number.isNaN(idx)) return;
    const actor = game.actors.get(this.actorId);
    const ok = await runCrack({ actor, raw: raw.contentData, entryIndex: idx, messageId: raw.messageId, force: game.user.isGM && !actor, host: this.element });
    if (ok) this.render();
  }

  /** Locked sub-content — decrypt a gallery frame / declassify redactions (shared flow). */
  async _unlockTypedContent(target) {
    const raw = this._typedContentRaw(target);
    const kind = target?.dataset?.unlockKind;
    if (!raw || !kind) return;
    const actor = game.actors.get(this.actorId);
    const ok = await runContentUnlock({
      actor, raw: raw.contentData, kind, index: Number(target?.dataset?.index ?? -1),
      messageId: raw.messageId, force: game.user.isGM && (!actor || target?.dataset?.unlockForce === '1'), host: this.element,
    });
    if (ok) this.render();
  }

  /** Schematic — GM per-point lock toggle from the legend (no roll). */
  async _toggleTypedSchemLock(target) {
    const raw = this._typedContentRaw(target);
    if (!raw) return;
    const ok = await toggleSchematicLock({ raw: raw.contentData, index: Number(target?.dataset?.index ?? -1), messageId: raw.messageId });
    if (ok) this.render();
  }

  /** Camera feed — LOOP / CUT / RESTORE / TAKE CONTROL (shared flow). */
  async _camTypedAction(target) {
    const raw = this._typedContentRaw(target);
    const act = target?.dataset?.camAct;
    if (!raw || !act) return;
    const actor = game.actors.get(this.actorId);
    const ok = await runCamAction({
      actor, raw: raw.contentData, act,
      index: Number(target?.dataset?.index ?? -1), messageId: raw.messageId, host: this.element,
    });
    // TAKE CONTROL swaps the open monitor's stage in place; the persisted acts
    // close the lightbox before re-rendering (its document listeners clean up).
    if (ok && act !== 'control') { closeGalleryLightbox(this.element); this.render(); }
  }

  /** GM — jump to a linked scene (calendar events, schematic pins, feed cams). */
  _goToTypedScene(target) {
    const sceneId = target?.closest?.('[data-scene-id]')?.dataset.sceneId;
    const scene = sceneId ? game.scenes?.get(sceneId) : null;
    if (!scene) { ncmNotify.warn('NCM | Scene not found.'); return; }
    scene.view();
    ncmNotify.info(`NCM | Viewing scene: ${scene.name}`);
  }

  async _siphonTypedFunds(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'banking') return;
    const actor = game.actors.get(this.actorId);
    if (!actor) { ncmNotify.warn('No character assigned.'); return; }
    await runSiphon({ actor, raw: raw.contentData, messageId: raw.messageId, host: this.element });
    this.render();
  }

  async _deployTypedMalware(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'malware') return;
    const actor = game.actors.get(this.actorId);
    const res = await runMalwareDeploy({ actor, raw: raw.contentData, messageId: raw.messageId, sourceLabel: 'your Agent', host: this.element });
    if (res) this.render();
  }

  async _executeTypedPayload(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'payload') return;
    const actor = game.actors.get(this.actorId);
    const res = await runPayloadExecute({ actor, raw: raw.contentData, messageId: raw.messageId, sourceLabel: 'your Agent', host: this.element, force: isGM() && !actor });
    if (res) this.render();
  }

  async _killTypedPayload(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'payload') return;
    const res = await runPayloadKill({ actor: game.actors.get(this.actorId), raw: raw.contentData, messageId: raw.messageId, host: this.element });
    if (res) this.render();
  }

  async _sniffTypedPayload(target) {
    const raw = this._typedContentRaw(target);
    if (!raw || raw.contentType !== 'payload') return;
    const actor = game.actors.get(this.actorId);
    const ok = await runPayloadSniff({ actor, raw: raw.contentData, messageId: raw.messageId, force: isGM(), host: this.element });
    if (ok) this.render();
  }

  // ── Feature 1: Eddies Claim ──

  async _claimEddies(messageId, amount) {
    if (!messageId || !amount || amount <= 0) return;

    // Re-entrancy guard — a rapid double-click fires before the flag write +
    // re-render hide the button, which would credit the wealth ledger twice.
    this._claimingEddies ??= new Set();
    if (this._claimingEddies.has(messageId)) return;

    // Resolve the specific message the button belongs to (may differ from the
    // opened message in the thread transcript), falling back to the selected one.
    const msg = this._cachedMessages?.find(m => m.messageId === messageId)
      || this._getSelectedMessage();

    // Prevent claiming on your own sent messages
    if (msg?.status?.sent) {
      ncmNotify.warn('Cannot claim eddies from your own sent message.');
      return;
    }

    // Prevent re-claiming already-claimed eddies (stale button / double-fire)
    if (msg?.status?.eddiesClaimed) {
      ncmNotify.warn('These eddies have already been claimed.');
      return;
    }

    const actor = game.actors.get(this.actorId);
    if (!actor) {
      ncmNotify.warn('No character assigned.');
      return;
    }

    this._claimingEddies.add(messageId);

    // Show loading state
    const claimEl = this.element?.querySelector(`.ncm-viewer__eddies[data-message-id="${messageId}"]`);
    const progress = claimEl?.querySelector('[data-id="eddies-progress"]');
    if (claimEl) claimEl.classList.add('ncm-viewer__eddies--loading');

    // Animate progress bar
    if (progress) {
      progress.style.width = '30%';
      await new Promise(r => setTimeout(r, 300));
      progress.style.width = '70%';
      await new Promise(r => setTimeout(r, 400));
      progress.style.width = '100%';
      await new Promise(r => setTimeout(r, 300));
    }

    // Credit to actor's wealth (CPR system — deepClone + array transaction format)
    try {
      if (actor.isOwner || game.user.isGM) {
        await adjustWealth(actor, amount, `NCM: Received ${amount.toLocaleString()} eb via message`);
      }

      // Mark as claimed on message flags
      await this.messageService?.updateMessageFlags?.(this.actorId, messageId, {
        status: { eddiesClaimed: true, eddiesClaimedAt: formatCyberDate(this.timeService?.getCurrentTime?.() || new Date().toISOString()) },
      });

      ncmNotify.info(`${amount.toLocaleString()} eb claimed successfully.`);
      this.soundService?.play?.('receive');
    } catch (error) {
      console.error('NCM | Eddies claim failed:', error);
      ncmNotify.error('Failed to claim eddies.');
    } finally {
      this._claimingEddies.delete(messageId);
    }

    this.render();
  }

  // ── Feature 2: Encrypted Block Decrypt ──

  async _decryptBlock(blockKey) {
    if (!blockKey) return;

    if (!this._decryptedBlocks) this._decryptedBlocks = new Set();

    // Add to local set for immediate UI feedback
    this._decryptedBlocks.add(blockKey);

    // Persist to message flags so it survives re-render and app close
    // blockKey format: "messageId-blockIdx"
    const dashIdx = blockKey.lastIndexOf('-');
    const messageId = dashIdx > 0 ? blockKey.substring(0, dashIdx) : null;
    if (messageId && this.actorId) {
      try {
        const msg = this._cachedMessages?.find(m => m.messageId === messageId);
        const existing = msg?.decryptedBlocks || [];
        if (!existing.includes(blockKey)) {
          await this.messageService?.updateMessageFlags(
            this.actorId, messageId,
            { decryptedBlocks: [...existing, blockKey] }
          );
        }
      } catch (err) {
        console.warn('NCM | Failed to persist decrypted block state:', err);
      }
    }

    this.soundService?.play?.('hack-success');
    ncmNotify.info('NCM | Block decrypted.');
    this.render();
  }

  // ── Feature 6: Cancel Scheduled Message ──

  async _cancelScheduled(scheduleId) {
    if (!scheduleId) return;
    const confirm = await playerConfirm({
      title: 'Cancel Scheduled Message',
      content: '<p>Cancel this scheduled message? It will not be delivered.</p>',
    });
    if (!confirm) return;

    const result = await game.nightcity?.schedulingService?.cancelScheduled?.(scheduleId);
    if (result?.success) {
      ncmNotify.info(result.refunded ? `Scheduled message cancelled. ${result.refunded.toLocaleString()} eb refunded.` : 'Scheduled message cancelled.');
    } else {
      ncmNotify.error(`Failed to cancel: ${result?.error || 'Unknown error'}`);
    }
    this.render();
  }

  async _editScheduled(scheduleId) {
    if (!scheduleId) return;
    const entry = game.nightcity?.schedulingService?.getScheduled?.(scheduleId);
    if (!entry) {
      ncmNotify.warn('Scheduled message not found.');
      return;
    }

    // Sent as a terminal account: check it can still send BEFORE anything is cancelled.
    let viaTerminal = null;
    if (entry.messageData?.terminalSend) {
      viaTerminal = game.nightcity?.terminalService?.reopenScheduledSend?.(entry.messageData) || { ok: false, reason: 'the terminal system is unavailable' };
      if (!viaTerminal.ok) {
        ncmNotify.warn(`NCM | This message can't be edited: ${viaTerminal.reason}. It stays scheduled; you can still cancel it.`);
        return;
      }
    }

    // Warn user — cancelling is permanent, they need to re-schedule after editing
    const confirm = await playerConfirm({
      title: 'Edit Scheduled Message',
      content: `<p>This will <strong>cancel the scheduled delivery</strong> and open the message in the composer for editing.</p>
        <p>Press Schedule again to put it back. Any eddies on it are returned now and charged again when you do.</p>`,
    });
    if (!confirm) return;

    // Cancel the pending scheduled message (refunds what it holds; Schedule charges it again)
    const cancelled = await game.nightcity?.schedulingService?.cancelScheduled?.(scheduleId);
    if (!cancelled?.success) {
      ncmNotify.error(`Failed to cancel: ${cancelled?.error || 'Unknown error'}`);
      return;
    }

    // Open composer pre-filled with the message data
    const msgData = entry.messageData || {};
    const scheduled = scheduledComposerState(entry, { isGM: game.user.isGM });
    if (scheduled.eddiesNotRestored > 0) {
      ncmNotify.warn(`NCM | This message's ${scheduled.eddiesNotRestored.toLocaleString()} eb could not be restored: it has no record of being paid. Ask your GM if it was.`, { permanent: true });
    }
    game.nightcity?.composeMessage?.({
      fromActorId: msgData.fromActorId || this.actorId,
      fromContactId: msgData.fromContactId || null,
      recipients: msgData.anonReply ? [] : scheduledRecipients(msgData),
      scheduled,
      ...(viaTerminal ? { terminalSend: viaTerminal.terminalSend, addressBook: viaTerminal.addressBook } : {}),
      groupId: msgData.groupId || null,
      subject: msgData.subject || '',
      body: msgData.body || '',
      priority: msgData.priority || 'normal',
    });

    this.render();
  }

  // ── Feature 7: Open Data Shard ──

  _openShard(itemId, itemUuid = '') {
    if (!itemId && !itemUuid) return;
    const item = this._resolveAttachedShard({ itemId, itemUuid });
    if (item) {
      const actor = game.actors.get(this.actorId);
      game.nightcity?.openDataShard?.(item, { actor });
    } else {
      ncmNotify.warn(MessageViewerApp.SHARD_GONE_MSG);
    }
  }

  /** The one message for a shard attachment whose item no longer exists anywhere. */
  static get SHARD_GONE_MSG() { return `That ${T('one', 'lower')} no longer exists where it was sent from — ask your GM.`; }

  /**
   * The Save button on a mailed shard (DataShardService.saveStatus decides). null = no button: the inbox is not a
   * character's, the shard is already theirs, it was wiped, or the GM switched saving off for players.
   * @param {Item|null} item
   * @returns {{state: string, label: string, icon: string, tip: string, disabled?: boolean}|null}
   */
  _shardSaveButton(item) {
    const actor = game.actors?.get(this.actorId);
    const svc = game.nightcity?.dataShardService;
    if (!item || !actor?.isOwner || typeof svc?.saveStatus !== 'function') return null;
    const st = svc.saveStatus(item, actor);
    switch (st.code) {
      case 'ok': return { state: 'ready', label: 'Save', icon: 'fas fa-download', tip: `Save a copy of this ${T('one', 'lower')} to ${actor.name}'s inventory` };
      case 'saved': return { state: 'done', label: 'Saved', icon: 'fas fa-check', tip: `A copy is in ${actor.name}'s inventory`, disabled: true };
      case 'once': return { state: 'done', label: 'Saved', icon: 'fas fa-check', tip: saveRefusal('once'), disabled: true };
      default: return null;
    }
  }

  /** Save a copy of a mailed shard to this inbox's character (the GM writes it; a player asks the GM). */
  async _saveShard(itemId, itemUuid, messageId, btn) {
    const item = this._resolveAttachedShard({ itemId, itemUuid });
    if (!item) { ncmNotify.warn(MessageViewerApp.SHARD_GONE_MSG); return; }
    const actor = game.actors?.get(this.actorId);
    if (btn) btn.disabled = true;
    const r = await game.nightcity?.dataShardService?.saveToInventory?.(item, actor, { messageId: messageId || null });
    if (r?.success) ncmNotify.info(`${item.name} saved to ${actor?.name}'s inventory.`);
    else {
      ncmNotify.warn(r?.error || saveRefusal(r?.code));
      if (btn) btn.disabled = false;
    }
    this.render();
  }

  /**
   * Resolve a shard attachment to the live Item, wherever it lives.
   *
   * An attachment carries `itemUuid` (since 2026-10-24) and `itemId`. The id of
   * an item inside an actor's inventory only means something inside THAT actor
   * — the GM's Attach picker offers shards from every actor's gear, and a shard
   * sent from a character's inventory used to die here as "not found" because
   * the viewer looked only in the world collection and the RECIPIENT's own
   * inventory (tester, 2026-10-24). Order: the uuid → the world collection →
   * the viewing actor → every actor (the legacy fallback for attachments that
   * predate `itemUuid`, same scan `openDataShard` runs for a string id).
   * @param {{itemId?: string, itemUuid?: string}|string} att
   * @returns {Item|null}
   */
  _resolveAttachedShard(att) {
    if (!att) return null;
    const uuid = typeof att === 'string' ? '' : (att.itemUuid || '');
    const id = typeof att === 'string' ? att : (att.itemId || '');
    let item = null;
    if (uuid) {
      try { item = fromUuidSync(uuid); } catch { item = null; }
    }
    if (!item && id) {
      item = game.items?.get(id) || game.actors?.get(this.actorId)?.items?.get(id) || null;
      if (!item) {
        for (const a of game.actors ?? []) {
          const hit = a.items?.get(id);
          if (hit) { item = hit; break; }
        }
      }
    }
    return item || null;
  }

  /**
   * Filter shard items by category — pure DOM manipulation, no re-render.
   * @param {string} filter — 'all' | 'received' | 'inventory' | 'encrypted'
   * @param {HTMLElement} pillEl — The clicked pill element
   */
  /**
   * The Chips list as shown: the pill (all | received | inventory | encrypted) and the search (name or who sent it).
   * Pure, static, so the sims drive it.
   */
  static filterShardItems(items = [], filter = 'all', q = '') {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((s) => {
      if (filter === 'received' && !s.isReceived) return false;
      if (filter === 'inventory' && s.isReceived) return false;
      if (filter === 'encrypted' && !s.isEncrypted) return false;
      const hay = `${s.name || ''} ${s.fromName || ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  /** Move the Chips keyboard cursor (↑ / ↓) and show it, without a re-render. */
  _moveShardCursor(dir) {
    const rows = [...(this.element?.querySelectorAll('.ncm-viewer__shard-item') || [])];
    if (!rows.length) return;
    const at = this._shardCursor < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, this._shardCursor + dir));
    this._shardCursor = at;
    this._paintShardCursor();
  }

  _paintShardCursor() {
    const rows = [...(this.element?.querySelectorAll('.ncm-viewer__shard-item') || [])];
    rows.forEach((r, i) => r.classList.toggle('is-cursor', i === this._shardCursor));
    rows[this._shardCursor]?.scrollIntoView?.({ block: 'nearest' });
  }

  _filterShards(filter, pillEl) {
    this._shardFilter = ['all', 'received', 'inventory', 'encrypted'].includes(filter) ? filter : 'all';
    this._shardCursor = -1;
    this.render();
  }

  // ── Drafts ──

  /** Drafts are a LIST per character (utils/drafts.js) — open ONE by id, on purpose. */
  _openDraft(actorId, draftId) {
    if (!actorId || !draftId) return;
    const actor = game.actors.get(actorId);
    if (!actor) return;
    const { map } = readDrafts(actor, MODULE_ID);
    if (!map[draftId]) {
      ncmNotify.warn('That draft is gone.');
      this.render();
      return;
    }
    game.nightcity?.composeMessage?.({ fromActorId: actorId, draftId });
  }

  async _deleteDraft(actorId, draftId) {
    if (!actorId || !draftId) return;
    const actor = game.actors.get(actorId);
    if (!actor) return;
    await actor.setFlag(MODULE_ID, DRAFTS_FLAG, { [`-=${draftId}`]: null }).catch(() => {});
    ncmNotify.info('Draft deleted.');
    this.render();
  }

  /**
   * GM: copy the open message onto a terminal account (the reverse door of the
   * terminal config's "Import from inbox"). One picker over every account on
   * every terminal, grouped by terminal; the copy follows the mirror rules.
   */
  async _copyToTerminal() {
    if (!game.user?.isGM) return;
    const msg = this._getSelectedMessage();
    const svc = game.nightcity?.terminalService;
    if (!msg || !svc) return;
    const targets = new Map();
    const entries = [];
    for (const item of svc.collectTerminals?.() || []) {
      const term = svc.getConfig(item).terminalName || item.name;
      for (const acct of svc.getConfig(item).accounts || []) {
        const id = `${item.uuid}|${acct.id}`;
        targets.set(id, { item, acct });
        entries.push({
          id, name: acct.displayName || acct.username || acct.id,
          img: acct.portrait || item.img || 'icons/svg/terminal.svg',
          sub: `${term}${acct.username ? ` · ${acct.username}` : ''}`, group: term,
        });
      }
    }
    if (!entries.length) return ncmNotify.warn('There are no terminal accounts to copy to.');
    const pick = await showNamePicker({
      title: 'Copy to Terminal',
      hint: `Copy "${msg.subject || '(no subject)'}" onto which account? Sent mail lands in the account's Sent folder; money is not copied.`,
      entries, placeholder: 'search accounts or terminals…',
    });
    const t = pick?.id ? targets.get(pick.id) : null;
    if (!t) return;
    const res = await svc.copyMessagesToAccount(t.item, t.acct.id, [msg]);
    if (!res.success) return ncmNotify.error(res.error || 'Copy failed.');
    const who = t.acct.displayName || t.acct.username;
    ncmNotify.info(res.copied ? `Copied to ${who}.` : `${who} already has this message.`);
  }

  async _shareToChat(messageId) {
    const msg = this._getSelectedMessage();
    if (!msg) return;
    await this.messageService?.shareToChat?.(msg, this.actorId);
  }

  /**
   * Quick-add the sender of the selected message as a contact.
   * Creates a new contact entry using the sender's email and display name.
   */
  async _addContactFromMessage(displayNameOverride = '') {
    const msg = this._getSelectedMessage();
    if (!msg?.from || !this.actorId) return;

    const existing = this._findSenderContact(msg);
    if (existing && !existing.email) return this._addEmailToContact(existing, msg);
    if (existing) {
      ncmNotify.info(`NCM | ${msg.from} is already in your contacts.`);
      return;
    }

    // Name + portrait follow the same precedence as the viewer's sender line
    // (master directory → stored name → actor), so what the player sees on the
    // message is what lands in their contact list.
    const ids = { contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from, storedName: msg.fromName };
    const displayName = displayNameOverride || resolveDisplayName(ids);
    // Masked anonymous mail never reaches here (the Add button is hidden), so
    // this can't leak a real sender.
    const { entry: masterContact, email: contactEmail, isAlias } = this._senderToAdd(msg);
    if (contactEmail !== msg.from && this._findContact(contactEmail)) {
      ncmNotify.info(`NCM | ${contactEmail} is already in your contacts.`);
      return;
    }

    try {
      const repo = this.contactRepository;
      if (!repo?.addContact) {
        ncmNotify.warn('NCM | Contact system unavailable.');
        return;
      }
      // Signature is (ownerActorId, contactData) — the contact's OWN linked
      // actor rides in contactData.actorId so PortraitService can resolve it.
      const result = await repo.addContact(this.actorId, {
        name: displayName,
        email: contactEmail,
        network: msg.network || 'CITINET',
        // An alias carries no link to its character, the same as one the GM shares (MasterContactService.pushToPlayer).
        actorId: isAlias ? null : (msg.fromActorId || masterContact?.actorId || null),
        masterContactId: masterContact?.id || null,
        portrait: resolveDisplayPortrait(ids),
        trust: 'neutral',
        notes: `Added from message: "${msg.subject || '(no subject)'}"`,
      });
      if (result?.success) {
        ncmNotify.info(`NCM | Added "${displayName}" (${contactEmail}) to contacts.`);
        this.soundService?.play?.('receive');
        await this._refreshContactCache();
        this.render(true);
      } else {
        ncmNotify.warn(`NCM | ${result?.error || 'Could not add contact.'}`);
      }
    } catch (error) {
      console.error('NCM | Failed to add contact:', error);
      ncmNotify.error('NCM | Failed to add contact.');
    }
  }

  /**
   * Add on mail from someone saved from a call (a number, no email): put the address on that contact instead of
   * making a second one (tester 2026-11-08). Keeps the player's name for them; fills only what is missing.
   * @param {Object} contact @param {Object} msg
   */
  async _addEmailToContact(contact, msg) {
    const { entry, email, isAlias } = this._senderToAdd(msg);
    if (email !== msg.from && this._findContact(email)) {
      ncmNotify.info(`NCM | ${email} is already in your contacts.`);
      return;
    }
    const ids = { contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from, storedName: msg.fromName };
    const updates = { email, network: msg.network || contact.network || 'CITINET' };
    // passed every time: an email change re-verifies, and would otherwise drop the link the call Save kept
    const link = contact.masterContactId || entry?.id;
    if (link) updates.masterContactId = link;
    if (!contact.actorId && !isAlias && (msg.fromActorId || entry?.actorId)) updates.actorId = msg.fromActorId || entry.actorId;
    if (!contact.portrait && !contact.customImg) { const img = resolveDisplayPortrait(ids); if (img) updates.portrait = img; }
    try {
      const result = await this.contactRepository?.updateContact?.(this.actorId, contact.id, updates);
      if (result && !result.success) { ncmNotify.warn(`NCM | ${result.error || 'Could not update the contact.'}`); return; }
      ncmNotify.info(`NCM | Added ${email} to ${contact.name || 'your contact'}.`);
      this.soundService?.play?.('receive');
      await this._refreshContactCache();
      this.render(true);
    } catch (error) {
      log.error('Failed to add the email to a contact:', error);
      ncmNotify.error('NCM | Could not update the contact.');
    }
  }

  /** @returns {Promise<boolean>} did it go out */
  async _sendQuickReply(replyText) {
    if (!replyText || !this.selectedMessageId) return false;
    const msg = this._getSelectedMessage();
    if (!msg) return false;

    // Verify we have a reply target (actor or contact)
    if (!msg.fromActorId && !msg.fromContactId && !msg.from) {
      ncmNotify.warn('Cannot reply — no sender identity to reply to.');
      return false;
    }

    try {
      const result = await this.messageService?.sendQuickReply?.(msg, this.actorId, replyText);
      if (result?.success) {
        this.soundService?.play?.('send');
        ncmNotify.info(`Reply sent: "${replyText}"`);
        setTimeout(() => this.render(), 300);
        return true;
      }
      this.soundService?.play?.('error');
      ncmNotify.warn(`Reply failed: ${result?.error || 'Unknown error'}`);
    } catch (error) {
      console.error('NCM | Quick reply failed:', error);
      ncmNotify.error('Failed to send reply.');
    }
    return false;
  }

  async _sendCustomReply() {
    const box = () => this.element?.querySelector('.ncm-viewer__quick-reply-input');
    const input = box(), text = input?.value?.trim();
    if (!text) return;
    // Emptied first: sending redraws the window, which would carry the sent text over (and a second Enter would send it
    // twice). A reply that did not go out comes back, if the same message is still open and nothing new was typed.
    const of = this._replyShown;
    input.value = '';
    if (await this._sendQuickReply(text)) return;
    const now = box();
    if (now && this._replyShown === of && !now.value) now.value = text;
  }

  /**
   * Trace an anonymous sender — a skill check that, on success, unmasks them.
   * The reveal is GM-mediated (the recipient's copy holds no real identity): the
   * GM resolves the true sender from the sent copy and patches this page, which
   * syncs back and resolves the mask to the real identity.
   * @param {string} messageId
   */
  async _traceAnonSender(messageId) {
    const msg = this._getSelectedMessage();
    if (!msg || msg.messageId !== messageId) return;
    const anon = msg.anonymous;
    if (!anon?.enabled || anon.traced || !anon.traceable) return;

    // GM tracing the player's scrubbed copy — just force the reveal, no roll.
    if (game.user.isGM) {
      const r = await this.messageService?.revealAnonSender?.(messageId, this.actorId);
      if (r?.success) {
        this.soundService?.play?.('shard-decrypt');
        ncmNotify.info('Anonymous sender revealed.');
        setTimeout(() => this.render(), 200);
      } else {
        ncmNotify.warn(`Reveal failed: ${r?.error || 'sender could not be resolved'}`);
      }
      return;
    }

    const actor = game.actors?.get(this.actorId);
    if (!actor) { ncmNotify.warn('NCM | No character assigned.'); return; }

    const dv = Number(anon.traceDV) || 9;
    let traceSkill = 'interface';
    traceSkill = getSetting('anonTraceSkill', 'Interface') || 'interface';

    const skillSvc = game.nightcity?.skillService;
    const skills = skillSvc?.getAvailableSkills(actor, [traceSkill]) || [];
    const availableLuck = skillSvc?.getAvailableLuck(actor) ?? 0;

    const dialogResult = await this._showMessageSkillDialog({
      title: 'Trace Anonymous Sender',
      icon: 'fas fa-satellite-dish',
      color: '#19f3f7',
      subtitle: `Triangulating the relay — DV ${dv}`,
      skills,
      dc: dv,
      availableLuck,
      actorName: actor.name,
      executeLabel: 'Run Trace',
      executeIcon: 'fas fa-satellite-dish',
    });
    if (!dialogResult) return; // Cancelled

    this.soundService?.play?.('trace-fire');

    const rollResult = await skillSvc?.performCheck?.(actor, dialogResult.skill, {
      dc: dv,
      luckSpend: dialogResult.luck ?? 0,
      showChat: true,
      context: 'Tracing an anonymous sender',
      flavor: `Trace // DV ${dv}`,
      // This handler plays the reveal/miss sound itself, so the reveal only spins.
      reveal: { host: this.element, title: 'Triangulating the relay', ctx: 'Trace anonymous sender', ok: 'Sender traced', no: 'Trace lost', verdictSound: false },
    });

    const byPayload = {
      messageId,
      inboxActorId: this.actorId,
      byActorName: actor.name,
      byUserId: game.user.id,
    };

    if (rollResult?.success) {
      this.soundService?.play?.('shard-decrypt');
      ncmNotify.info('Trace successful — unmasking sender...');
      game.nightcity?.socketManager?.emit(SOCKET_OPS.ANON_TRACE_REQUEST, { ...byPayload, success: true });
      // The GM patches this page; DocumentSync re-renders with the real identity.
    } else {
      this.soundService?.play?.('hack-fail');
      ncmNotify.warn('Trace failed — the signal scrambled before you could lock on.');
      game.nightcity?.socketManager?.emit(SOCKET_OPS.ANON_TRACE_REQUEST, { ...byPayload, success: false });
    }
  }

  /**
   * Attempt to decrypt an ICE-protected message with a unique cipher-matrix animation.
   * Different from the shard hacking terminal — this is a visual decryption grid
   * with character reveals and a rotating cipher ring.
   * @param {string} messageId
   */
  async _decryptMessage(messageId) {
    if (!messageId) return;
    const html = this.element;
    if (!html) return;

    const msg = this._cachedMessages?.find(m => m.messageId === messageId)
      || (await this._getEnrichedMessage(messageId));
    const encryption = msg?.encryption || {};
    const iceName = encryption.type || 'ICE';
    const dc = encryption.dc ?? 15;

    // ── Skill + Luck Dialog ──
    const actor = game.actors?.get(this.actorId);
    if (!actor) { ncmNotify.warn('NCM | No character assigned.'); return; }

    const skillSvc = game.nightcity?.skillService;
    const allowedSkills = encryption.bypassSkills || ['Interface', 'Electronics/Security Tech'];
    const skills = skillSvc?.getAvailableSkills(actor, allowedSkills) || [];
    const availableLuck = skillSvc?.getAvailableLuck(actor) ?? 0;

    // Resolve ICE info for danger zone display
    const isLethalICE = this.iceService?.isLethalICE(encryption) ?? false;
    const iceInfo = isLethalICE ? this.iceService?.resolveICE(encryption) : null;

    const dialogResult = await this._showMessageSkillDialog({
      title: isLethalICE ? `${iceInfo?.name || 'BLACK ICE'} Decryption` : 'Message Decryption',
      icon: isLethalICE ? 'fas fa-skull-crossbones' : 'fas fa-key',
      color: isLethalICE ? '#ff0033' : '#F0C55B',
      subtitle: `Decrypting ${iceName} encryption — DV ${dc}`,
      skills,
      dc,
      availableLuck,
      actorName: actor.name,
      executeLabel: isLethalICE ? 'Risk Breach' : 'Decrypt',
      executeIcon: isLethalICE ? 'fas fa-skull-crossbones' : 'fas fa-lock-open',
      isBlackICE: isLethalICE,
      iceInfo,
      encryptionType: encryption.type,
    });
    if (!dialogResult) return; // Cancelled

    const chosenSkill = dialogResult.skill;
    const chosenLuck = dialogResult.luck;

    // Find the encrypted overlay container (re-query — DOM may have re-rendered during dialog)
    const overlay = this.element?.querySelector('.ncm-viewer__encrypted');
    if (!overlay) {
      // No cipher grid on screen: the shared Roll Reveal is the climax.
      const result = await this.messageService?.attemptDecrypt?.(messageId, this.actorId, {
        skillName: chosenSkill, luckSpend: chosenLuck,
        reveal: { host: this.element, title: 'Breaking the message cipher', ctx: `Message decrypt · ${encryption.type || 'ICE'}`, ok: 'Cipher broken', no: 'Cipher holds' },
      });
      if (result?.success) this.render();
      return;
    }

    // Suppress event-driven re-renders during cipher matrix animation
    this._animationActive = true;

    // ── Build the hex character grid (8x6 = 48 cells) ──
    const GLYPHS = '0123456789ABCDEF░▒▓█╬╠╣╦╩';
    const COLS = 8, ROWS = 6;
    let gridCells = '';
    for (let i = 0; i < ROWS * COLS; i++) {
      const ch = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      gridCells += `<span class="ncm-decrypt__cell" data-idx="${i}">${ch}</span>`;
    }

    // ── Inject Decryption Matrix UI ──
    overlay.innerHTML = `
      <div class="ncm-decrypt">
        <div class="ncm-decrypt__header">
          <div class="ncm-decrypt__header-dot"></div>
          <span class="ncm-decrypt__header-title">Decryption Matrix</span>
          <span class="ncm-decrypt__header-ice">${iceName} // DV ${dc}</span>
        </div>
        <div class="ncm-decrypt__body">
          <div class="ncm-decrypt__grid-panel">
            <div class="ncm-decrypt__grid" data-grid>${gridCells}</div>
            <div class="ncm-decrypt__grid-info">
              <span class="ncm-decrypt__grid-pct" data-pct>0%</span>
              <span class="ncm-decrypt__grid-status" data-status>ENCRYPTED</span>
            </div>
          </div>
          <div class="ncm-decrypt__key-panel">
            <div class="ncm-decrypt__ring" data-ring>
              <div class="ncm-decrypt__ring-outer"></div>
              <div class="ncm-decrypt__ring-inner"></div>
              <div class="ncm-decrypt__ring-core">
                <i class="fas fa-key"></i>
              </div>
            </div>
            <div class="ncm-decrypt__key-label" data-key-label>Analyzing cipher...</div>
            <div class="ncm-decrypt__key-log" data-key-log></div>
          </div>
        </div>
        <div class="ncm-decrypt__bar">
          <div class="ncm-decrypt__bar-fill" data-bar-fill></div>
          <span class="ncm-decrypt__bar-label" data-bar-label>Initializing...</span>
        </div>
        <div class="ncm-decrypt__result" data-result style="display:none;"></div>
      </div>
    `;

    // ── Refs ──
    const _timers = [];
    const delay = (fn, ms) => new Promise(r => { _timers.push(setTimeout(() => { fn(); r(); }, ms)); });
    const cells = overlay.querySelectorAll('.ncm-decrypt__cell');
    const pctEl = overlay.querySelector('[data-pct]');
    const statusEl = overlay.querySelector('[data-status]');
    const barFill = overlay.querySelector('[data-bar-fill]');
    const barLabel = overlay.querySelector('[data-bar-label]');
    const keyLabel = overlay.querySelector('[data-key-label]');
    const keyLog = overlay.querySelector('[data-key-log]');
    const ring = overlay.querySelector('[data-ring]');
    const resultEl = overlay.querySelector('[data-result]');

    const setBar = (pct, label) => {
      if (barFill) barFill.style.width = `${pct}%`;
      if (barLabel) barLabel.textContent = label;
    };
    const addKeyLog = (text) => {
      const s = document.createElement('div');
      s.className = 'ncm-decrypt__key-log-line';
      s.textContent = text;
      keyLog.appendChild(s);
      keyLog.scrollTop = keyLog.scrollHeight;
    };

    // Scramble animation — cells cycle random chars
    let scrambleInterval = setInterval(() => {
      cells.forEach(c => {
        if (!c.classList.contains('ncm-decrypt__cell--solved')) {
          c.textContent = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
        }
      });
    }, 100);

    // Solve cells progressively
    const solveCount = (count) => {
      const unsolved = [...cells].filter(c => !c.classList.contains('ncm-decrypt__cell--solved'));
      const toSolve = unsolved.slice(0, count);
      toSolve.forEach(c => {
        c.classList.add('ncm-decrypt__cell--solved');
        c.textContent = '0123456789ABCDEF'[Math.floor(Math.random() * 16)];
      });
      const total = [...cells].filter(c => c.classList.contains('ncm-decrypt__cell--solved')).length;
      const pct = Math.round((total / cells.length) * 100);
      if (pctEl) pctEl.textContent = `${pct}%`;
    };

    // ── Phase 1: Cipher analysis ──
    setBar(8, 'Analyzing cipher structure...');
    addKeyLog(`Target: ${iceName}`);
    await delay(() => { addKeyLog('Cipher type: polyalphabetic'); setBar(15, 'Mapping key space...'); }, 500);
    await delay(() => { solveCount(4); addKeyLog('Key length: estimated 256-bit'); setBar(25, 'Probing key rotations...'); }, 500);

    // ── Phase 2: Key rotation ──
    if (ring) ring.classList.add('ncm-decrypt__ring--spinning');
    await delay(() => { keyLabel.textContent = 'Rotating cipher keys...'; addKeyLog('Rotation 1: partial match'); solveCount(5); setBar(35, 'Matching patterns...'); }, 500);
    await delay(() => { addKeyLog('Rotation 2: frequency analysis'); solveCount(6); setBar(45, 'Frequency analysis...'); }, 400);
    await delay(() => { addKeyLog('Rotation 3: key candidate found'); solveCount(5); setBar(55, 'Testing candidate key...'); }, 400);

    // ── Phase 3: Brute force ──
    await delay(() => { keyLabel.textContent = 'Injecting key sequence...'; addKeyLog('Brute force: 2^18 combinations'); solveCount(6); setBar(65, 'Injecting key...'); }, 500);
    await delay(() => { addKeyLog('Collision detected — escalating'); solveCount(4); setBar(75, 'Escalating...'); }, 400);
    await delay(() => { setBar(85, 'Rolling dice...'); keyLabel.textContent = 'Final key injection...'; }, 300);

    // ── Phase 4: Skill check ──
    await delay(() => { addKeyLog(`Rolling ${chosenSkill}...`); setBar(90, 'Rolling...'); }, 400);

    const result = await this.messageService?.attemptDecrypt?.(messageId, this.actorId, {
      skillName: chosenSkill,
      luckSpend: chosenLuck,
      deferChat: true,   // posted when the result card lands, below
    });
    const success = !!result?.success;
    const roll = result?.roll || {};
    const total = roll.total ?? '?';

    // ── Phase 5: Result ──
    clearInterval(scrambleInterval);

    if (success) {
      // Solve all remaining cells rapidly
      if (ring) ring.classList.add('ncm-decrypt__ring--cracked');
      setBar(100, 'DECRYPTED');
      if (statusEl) { statusEl.textContent = 'DECRYPTED'; statusEl.style.color = '#00ff41'; }

      // Rapid cascade solve
      const unsolved = [...cells].filter(c => !c.classList.contains('ncm-decrypt__cell--solved'));
      for (let i = 0; i < unsolved.length; i++) {
        await delay(() => {
          unsolved[i].classList.add('ncm-decrypt__cell--solved');
          unsolved[i].textContent = '0123456789ABCDEF'[Math.floor(Math.random() * 16)];
          const solved = [...cells].filter(c => c.classList.contains('ncm-decrypt__cell--solved')).length;
          if (pctEl) pctEl.textContent = `${Math.round((solved / cells.length) * 100)}%`;
        }, 30);
      }

      this.soundService?.play?.('hack-success');
      addKeyLog('██ KEY ACCEPTED ██');

      await delay(() => {
        resultEl.style.display = 'flex';
        resultEl.innerHTML = `
          <div class="ncm-decrypt__result-card ncm-decrypt__result-card--success">
            <i class="fas fa-lock-open ncm-decrypt__result-icon"></i>
            <div class="ncm-decrypt__result-title">Message Decrypted</div>
            <div class="ncm-decrypt__result-sub">${iceName} cipher broken. Content unlocked.</div>
            <div class="ncm-decrypt__result-roll">
              <span style="color:#00ff41;font-family:var(--ncm-font-title);font-size:22px;font-weight:700;">${total}</span>
              <span style="font-family:var(--ncm-font-mono);font-size:9px;color:var(--ncm-text-dim);">vs</span>
              <span style="color:var(--ncm-accent);font-family:var(--ncm-font-title);font-size:22px;font-weight:700;">${dc}</span>
            </div>
            <div class="ncm-decrypt__result-continue">Click to read message...</div>
          </div>`;
      }, 400);
    } else {
      // Cells glitch red and reset
      if (ring) ring.classList.add('ncm-decrypt__ring--rejected');
      setBar(100, 'KEY REJECTED');
      if (statusEl) { statusEl.textContent = 'KEY REJECTED'; statusEl.style.color = '#ff0033'; }

      cells.forEach(c => {
        c.classList.remove('ncm-decrypt__cell--solved');
        c.classList.add('ncm-decrypt__cell--failed');
      });
      // Re-scramble
      scrambleInterval = setInterval(() => {
        cells.forEach(c => { c.textContent = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]; });
      }, 80);

      this.soundService?.play?.('hack-fail');
      addKeyLog('██ KEY REJECTED ██');

      // BLACK ICE damage on failure
      const iceDmg = result?.iceDamage;
      if (iceDmg?.damage > 0) {
        addKeyLog(`⚡ ${iceDmg.iceInfo?.name || 'BLACK ICE'} RETALIATION — ${iceDmg.damage} HP`);
        // Screen shake + red flash
        this._playBlackICEHit(iceDmg.damage);
      }

      await delay(() => {
        clearInterval(scrambleInterval);
        resultEl.style.display = 'flex';
        const dmgHtml = iceDmg?.damage > 0
          ? `<div style="margin-top:8px;padding:6px 10px;border-radius:4px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);text-align:center;">
              ${iceDmg.iceInfo?.img ? `<img src="${iceDmg.iceInfo.img}" style="width:24px;height:24px;border-radius:2px;border:1px solid rgba(239,68,68,0.3);vertical-align:middle;margin-right:6px;" />` : ''}
              <span style="font-family:var(--ncm-font-title);font-size:11px;color:var(--ncm-danger);letter-spacing:0.1em;">⚡ ${iceDmg.iceInfo?.name || 'BLACK ICE'}</span>
              <span style="font-family:var(--ncm-font-title);font-size:18px;color:var(--ncm-danger);font-weight:700;margin-left:6px;">-${iceDmg.damage} HP</span>
            </div>` : '';
        resultEl.innerHTML = `
          <div class="ncm-decrypt__result-card ncm-decrypt__result-card--fail">
            <i class="fas fa-shield-halved ncm-decrypt__result-icon"></i>
            <div class="ncm-decrypt__result-title">${iceDmg?.damage > 0 ? 'ICE Retaliation' : 'Decryption Failed'}</div>
            <div class="ncm-decrypt__result-sub">${iceName} cipher held. Key rejected.</div>
            <div class="ncm-decrypt__result-roll">
              <span style="color:var(--ncm-danger);font-family:var(--ncm-font-title);font-size:22px;font-weight:700;">${total}</span>
              <span style="font-family:var(--ncm-font-mono);font-size:9px;color:var(--ncm-text-dim);">vs</span>
              <span style="color:var(--ncm-accent);font-family:var(--ncm-font-title);font-size:22px;font-weight:700;">${dc}</span>
            </div>
            ${dmgHtml}
            <div class="ncm-decrypt__result-continue">Click to continue...</div>
          </div>`;
      }, iceDmg?.damage > 0 ? 1200 : 800);
    }
    // The result card is on screen — now the chat card.
    await result?.roll?.postChat?.();

    await new Promise(resolve => {
      const dismiss = () => { resultEl?.removeEventListener('click', dismiss); resolve(); };
      resultEl?.addEventListener('click', dismiss);
      _timers.push(setTimeout(dismiss, 8000));
    });
    _timers.forEach(t => clearTimeout(t));
    clearInterval(scrambleInterval);
    this._animationActive = false;
    this.render();
  }


  // ═══════════════════════════════════════════════════════════
  //  Network Access Bypass Handlers
  // ═══════════════════════════════════════════════════════════




  async _gmForceReveal(messageId) {
    if (!game.user?.isGM) return;
    await this.messageAccessService?.gmForceReveal(messageId, this.actorId);
    ncmNotify.info('NCM | Message force-revealed.');
    this.render();
  }

  /**
   * WP-5: Attempt to reconstruct a signal-degraded message via skill check.
   */
  /**
   * Signal reconstruction with animated frequency-analysis sequence.
   * Injects a waveform/signal UI into the signal-reconstruct block,
   * performs the skill check, then shows repair/fail animation.
   * @param {string} messageId
   */
  async _reconstructSignal(messageId) {
    if (!messageId) return;
    const html = this.element;

    const msg = this._cachedMessages?.find(m => m.messageId === messageId);
    if (!msg?.signalDegradation || msg.signalDegradation.reconstructed) return;

    const actor = game.actors?.get(this.actorId);
    if (!actor) {
      ncmNotify.warn('NCM | No character assigned.');
      return;
    }

    const dc = msg.signalDegradation.reconstructDC ?? 15;
    const defaultSkill = msg.signalDegradation.reconstructSkill ?? 'Electronics/Security Tech';
    const corruptPct = msg.signalDegradation.corruptionPercent ?? 30;
    const origSignal = msg.signalDegradation.originalSignal ?? 12;

    const skillSvc = game.nightcity?.skillService;
    if (!skillSvc) {
      ncmNotify.warn('NCM | Skill system not available.');
      return;
    }

    // ── Skill + Luck Dialog ──
    const allowedSkills = msg.signalDegradation.allowedSkills
      || ['Electronics/Security Tech', 'Basic Tech', 'Cybertech'];
    const skills = skillSvc.getAvailableSkills(actor, allowedSkills) || [];
    const availableLuck = skillSvc.getAvailableLuck(actor) ?? 0;

    const dialogResult = await this._showMessageSkillDialog({
      title: 'Signal Reconstruction',
      icon: 'fas fa-signal',
      color: '#FBBF24',
      subtitle: `Reconstructing ${corruptPct}% corrupted signal — DV ${dc}`,
      skills,
      dc,
      availableLuck,
      actorName: actor.name,
      executeLabel: 'Reconstruct',
      executeIcon: 'fas fa-wrench',
    });
    if (!dialogResult) return; // Cancelled

    const chosenSkill = dialogResult.skill;
    const chosenLuck = dialogResult.luck;

    // Find the reconstruct block (re-query — DOM may have re-rendered during dialog)
    const reconBlock = this.element?.querySelector('.ncm-viewer__signal-reconstruct');
    const bodyEl = this.element?.querySelector('.ncm-viewer__detail-body');
    if (!bodyEl) return;

    // Suppress event-driven re-renders during signal animation
    this._animationActive = true;

    // Inject signal analysis overlay into the body
    const overlay = document.createElement('div');
    overlay.className = 'ncm-signal-seq';
    overlay.innerHTML = `
      <div class="ncm-signal-seq__header">
        <div class="ncm-signal-seq__dot"></div>
        <span class="ncm-signal-seq__title">Signal Analysis</span>
        <span class="ncm-signal-seq__meta">${chosenSkill} // DV ${dc}</span>
      </div>
      <div class="ncm-signal-seq__viz">
        <canvas class="ncm-signal-seq__canvas" data-canvas width="480" height="100"></canvas>
        <div class="ncm-signal-seq__freq-labels">
          <span>ORIG: ${origSignal}%</span>
          <span>CORRUPT: ${corruptPct}%</span>
          <span data-boost-label>BOOST: --</span>
        </div>
      </div>
      <div class="ncm-signal-seq__log" data-log></div>
      <div class="ncm-signal-seq__bar">
        <div class="ncm-signal-seq__bar-fill" data-bar-fill></div>
        <span class="ncm-signal-seq__bar-label" data-bar-label>Initializing...</span>
      </div>
      <div class="ncm-signal-seq__result" data-result style="display:none;"></div>
    `;

    // Hide original content, show animation
    const origDisplay = bodyEl.style.display;
    bodyEl.style.display = 'none';
    bodyEl.parentNode.insertBefore(overlay, bodyEl);

    // Animation helpers
    const _timers = [];
    const delay = (fn, ms) => new Promise(r => { _timers.push(setTimeout(() => { fn(); r(); }, ms)); });
    const canvas = overlay.querySelector('[data-canvas]');
    const ctx = canvas?.getContext('2d');
    const logEl = overlay.querySelector('[data-log]');
    const barFill = overlay.querySelector('[data-bar-fill]');
    const barLabel = overlay.querySelector('[data-bar-label]');
    const boostLabel = overlay.querySelector('[data-boost-label]');
    const resultEl = overlay.querySelector('[data-result]');

    const addLog = (cls, text) => {
      const div = document.createElement('div');
      div.className = `ncm-signal-seq__log-line ncm-signal-seq__log-line--${cls}`;
      div.innerHTML = text;
      logEl.appendChild(div);
      logEl.scrollTop = logEl.scrollHeight;
    };
    const setBar = (pct, label) => {
      if (barFill) barFill.style.width = `${pct}%`;
      if (barLabel) barLabel.textContent = label;
    };

    // Waveform drawing
    let wavePhase = 0;
    let noiseLevel = 0.8; // starts very noisy
    let signalBoost = origSignal;
    let waveRAF = null;
    const drawWave = () => {
      if (!ctx) return;
      const w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Grid lines
      ctx.strokeStyle = 'rgba(251,191,36,0.06)';
      ctx.lineWidth = 0.5;
      for (let y = 0; y < h; y += 20) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }

      // Corrupted signal (red, fading as we reconstruct)
      ctx.beginPath();
      ctx.strokeStyle = `rgba(239,68,68,${0.3 * noiseLevel})`;
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 2) {
        const noise = (Math.random() - 0.5) * 40 * noiseLevel;
        const y = h/2 + Math.sin((x + wavePhase) * 0.03) * 15 + noise;
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Clean signal (cyan, getting stronger)
      ctx.beginPath();
      ctx.strokeStyle = `rgba(0,212,230,${0.2 + (1 - noiseLevel) * 0.6})`;
      ctx.lineWidth = 1.5;
      for (let x = 0; x < w; x += 2) {
        const y = h/2 + Math.sin((x + wavePhase) * 0.03) * 15 * (1 - noiseLevel * 0.5);
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Center line
      ctx.strokeStyle = 'rgba(251,191,36,0.08)';
      ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(0, h/2); ctx.lineTo(w, h/2); ctx.stroke();

      wavePhase += 2;
      waveRAF = requestAnimationFrame(drawWave);
    };
    drawWave();

    // ── Phase 1: Init ──
    addLog('sys', `SIGNAL ANALYSIS v4.6 — Corruption: ${corruptPct}%`);
    await delay(() => { addLog('sys', `Original signal strength: ${origSignal}%`); setBar(10, 'Scanning frequencies...'); }, 300);

    // ── Phase 2: Frequency scan ──
    await delay(() => addLog('scan', 'Scanning carrier frequency... band locked'), 400);
    await delay(() => { addLog('scan', `Noise floor: ${(corruptPct * 0.7).toFixed(0)}dB — mapping interference pattern`); setBar(25, 'Mapping interference...'); }, 500);
    await delay(() => { noiseLevel = 0.6; signalBoost = 30; boostLabel.textContent = `BOOST: ${signalBoost}%`; }, 200);
    await delay(() => { addLog('scan', 'Interference pattern isolated. Applying inverse filter...'); setBar(40, 'Filtering noise...'); }, 500);

    // ── Phase 3: Filter & boost ──
    await delay(() => { noiseLevel = 0.4; signalBoost = 55; boostLabel.textContent = `BOOST: ${signalBoost}%`; addLog('boost', 'Signal amplification: +20dB'); }, 400);
    await delay(() => { setBar(55, 'Boosting signal...'); addLog('boost', 'Error correction: Reed-Solomon active'); }, 400);
    await delay(() => { noiseLevel = 0.25; signalBoost = 70; boostLabel.textContent = `BOOST: ${signalBoost}%`; setBar(70, 'Reconstructing packets...'); }, 400);

    // ── Phase 4: Skill check ──
    const luckStr = chosenLuck > 0 ? ` + ${chosenLuck} Luck` : '';
    await delay(() => { addLog('sys', ''); addLog('roll', `<i class="fas fa-dice" style="margin-right:4px;"></i> ${chosenSkill}${luckStr} check vs DV ${dc}...`); setBar(85, 'Rolling...'); }, 400);

    const result = await skillSvc.performCheck(actor, chosenSkill, {
      dc,
      luckSpend: chosenLuck,
      flavor: `Reconstructing signal-degraded message`,
      context: 'ncm-signal-reconstruct',
      deferChat: true,   // posted when the result card lands, below
    });

    const success = !!result?.success;
    const total = result?.total ?? '?';
    const dieRoll = result?.processedRoll ?? result?.rollValue ?? '?';

    await delay(() => {
      const color = success ? '#00ff41' : '#ff0033';
      addLog('roll', `Result: <span style="color:${color};font-size:13px;font-weight:700;">${total}</span> vs DV ${dc}`);
      setBar(100, success ? 'SIGNAL RESTORED' : 'RECONSTRUCTION FAILED');
    }, 400);

    // ── Phase 5: Result ──
    if (success) {
      await delay(() => {
        noiseLevel = 0.02;
        signalBoost = 98;
        boostLabel.textContent = 'BOOST: 98%';
        addLog('success', '██ SIGNAL RESTORED — Packets reconstructed ██');
      }, 500);
      this.soundService?.play?.('hack-success');

      await this.messageService?.updateMessageFlags?.(this.actorId, messageId, {
        signalDegradation: { ...msg.signalDegradation, reconstructed: true },
      });

      await delay(() => {
        resultEl.style.display = 'flex';
        resultEl.innerHTML = `
          <div class="ncm-signal-seq__result-card ncm-signal-seq__result-card--success">
            <i class="fas fa-signal ncm-signal-seq__result-icon"></i>
            <div class="ncm-signal-seq__result-title">Signal Restored</div>
            <div class="ncm-signal-seq__result-sub">Message packets reconstructed successfully.</div>
            <div class="ncm-signal-seq__result-roll">
              <span class="ncm-signal-seq__result-total" style="color:#00ff41;">${total}</span>
              <span class="ncm-signal-seq__result-vs">vs</span>
              <span class="ncm-signal-seq__result-dv">${dc}</span>
            </div>
            <div class="ncm-signal-seq__result-continue">Click to view restored message...</div>
          </div>`;
      }, 400);
    } else {
      await delay(() => {
        noiseLevel = 0.9;
        signalBoost = origSignal;
        boostLabel.textContent = `BOOST: ${origSignal}%`;
        addLog('fail', '██ RECONSTRUCTION FAILED — Signal too degraded ██');
      }, 500);
      this.soundService?.play?.('hack-fail');

      await delay(() => {
        resultEl.style.display = 'flex';
        resultEl.innerHTML = `
          <div class="ncm-signal-seq__result-card ncm-signal-seq__result-card--fail">
            <i class="fas fa-signal ncm-signal-seq__result-icon" style="opacity:0.4;"></i>
            <div class="ncm-signal-seq__result-title">Reconstruction Failed</div>
            <div class="ncm-signal-seq__result-sub">Unable to recover lost packets.</div>
            <div class="ncm-signal-seq__result-roll">
              <span class="ncm-signal-seq__result-total" style="color:var(--ncm-danger);">${total}</span>
              <span class="ncm-signal-seq__result-vs">vs</span>
              <span class="ncm-signal-seq__result-dv">${dc}</span>
            </div>
            <div class="ncm-signal-seq__result-continue">Click to continue...</div>
          </div>`;
      }, 400);
    }

    // The result card is on screen — now the chat card.
    await result?.postChat?.();

    // Wait for click to dismiss
    await new Promise(resolve => {
      const dismiss = () => { resultEl?.removeEventListener('click', dismiss); resolve(); };
      resultEl?.addEventListener('click', dismiss);
      _timers.push(setTimeout(dismiss, 8000));
    });

    // Cleanup
    _timers.forEach(t => clearTimeout(t));
    if (waveRAF) cancelAnimationFrame(waveRAF);
    overlay.remove();
    bodyEl.style.display = origDisplay;
    this._animationActive = false;
    this.render();
  }

  /**
   * Open the NetworkAuthDialog for a restricted network.
   * Called when player clicks "Connect to [Network]" in the restricted overlay.
   * On successful auth, the network auto-switches and the overlay dissolves on re-render.
   * @param {string} networkId — ID of the network to connect to
   */
  async _connectToRestrictedNetwork(networkId) {
    if (!networkId) return;

    const networkService = this.networkService;
    if (!networkService) {
      ncmNotify.warn('NCM | Network service not available.');
      return;
    }

    const network = networkService.getNetwork?.(networkId);
    if (!network) {
      ncmNotify.warn(`NCM | Network "${networkId}" not found.`);
      return;
    }

    // Use the static show() API — returns { success, method } via promise
    try {
      const { NetworkAuthDialog } = await import('../NetworkManagement/NetworkAuthDialog.js');
      const result = await NetworkAuthDialog.show(networkId);

      if (result?.success) {
        // Auth succeeded — switch to this network
        await networkService.switchNetwork?.(network.id);
        ncmNotify.info(`NCM | Connected to ${network.name}.`);
        // Play access granted transition, then re-render to show message
        await this._playAccessGrantedTransition(
          `Connected to ${network.name} — loading message content...`
        );
        this.render();
      }
      // If cancelled or failed, the dialog already handles notifications
    } catch (err) {
      console.error('NCM | Failed to open NetworkAuthDialog:', err);
      ncmNotify.error('NCM | Failed to open network authentication.');
    }
  }

  /**
   * GM: Reset lockout timer on a network-restricted message.
   * @param {string} messageId
   */
  async _gmResetLockout(messageId) {
    if (!game.user?.isGM) return;
    await this.messageAccessService?.resetLockout?.(messageId, this.actorId);
    ncmNotify.info('NCM | Lockout timer reset.');
    this.render();
  }

  /**
   * Quarantine a malware-infected message — disables its payload.
   * @param {string} messageId
   */
  async _quarantineMalware(messageId) {
    if (!messageId) return;
    await this.messageService?.updateMessageFlags?.(this.actorId, messageId, {
      status: { quarantined: true },
    });
    this.soundService?.play?.('hack-success');
    ncmNotify.info('NCM | Malware quarantined.');
    this.render();
  }

  /**
   * Analyze a malware-infected message — share details to chat for the GM.
   * @param {string} messageId
   */
  async _analyzeMalware(messageId) {
    if (!messageId) return;
    const msg = this._cachedMessages?.find(m => m.messageId === messageId);
    if (!msg) return;

    const actor = game.actors?.get(this.actorId);
    const content = await renderTemplate(
      `modules/${MODULE_ID}/templates/chat/malware-analysis.hbs`,
      {
        actorName: actor?.name || 'Unknown',
        source: msg.fromDisplay || msg.from || 'Unknown',
        subject: msg.subject || 'No subject',
        malwareType: msg.malware?.type ? String(msg.malware.type).charAt(0).toUpperCase() + String(msg.malware.type).slice(1).toLowerCase() : null,
        when: chatCardTime(),
        networkDisplay: game.nightcity?.networkService?.getCurrentNetworkName?.() || 'CITINET',
      }
    );

    await ChatMessage.create({
      content,
      speaker: ChatMessage.getSpeaker({ actor }),
      whisper: game.users.filter(u => u.isGM).map(u => u.id),
    });
    ncmNotify.info('NCM | Malware analysis sent to GM.');
  }

  _toggleThread() {
    // Swap the single-message detail pane in/out of the full conversation transcript.
    this._threadExpanded = !this._threadExpanded;
    this.soundService?.play?.('click');
    this.render();
  }

  // ═══════════════════════════════════════════════════════════
  //  Sprint 2B: Attachment Actions
  // ═══════════════════════════════════════════════════════════

  async _breachAttachment(messageId, attachmentIndex) {
    if (!messageId || attachmentIndex == null) return;
    game.nightcity?.messenger?.attemptBreachAttachment?.(
      messageId, parseInt(attachmentIndex), this.actorId
    );
  }

  async _gmForceBreachAttachment(messageId, attachmentIndex) {
    if (!messageId || attachmentIndex == null || !game.user.isGM) return;
    await this.messageService?.forceBreachAttachment?.(messageId, parseInt(attachmentIndex));
    this.render();
  }

  _openAttachment(messageId, attachmentIndex) {
    if (!messageId || attachmentIndex == null) return;
    const msg = this._getSelectedMessage();
    const att = msg?.attachments?.[parseInt(attachmentIndex)];
    if (!att) return;

    // Data shard — open in ItemInboxApp
    if (att.itemId || att.itemUuid) {
      const item = this._resolveAttachedShard(att);
      if (item) {
        const actor = game.actors.get(this.actorId);
        game.nightcity?.openDataShard?.(item, { actor });
      } else {
        ncmNotify.warn(MessageViewerApp.SHARD_GONE_MSG);
      }
      return;
    }

    // File attachment — use Foundry's viewers
    const fileUrl = att.path || att.url;
    if (!fileUrl) return;

    const ext = fileUrl.split('.').pop()?.toLowerCase();

    // Images — Foundry ImagePopout
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext)) {
      new (ImagePopoutClass())(fileUrl, { title: att.name || 'Attachment' }).render(true);
      return;
    }

    // PDFs — Foundry's built-in PDF viewer (v12+)
    if (ext === 'pdf') {
      const journalSheet = new JournalSheet(
        new JournalEntry({ name: att.name || 'PDF', pages: [] }),
        { editable: false }
      );
      // Fallback: open in Foundry frame
      const frame = new FrameViewer(fileUrl, { title: att.name || 'PDF' });
      frame.render(true);
      return;
    }

    // Everything else — open in a Foundry FrameViewer (stays in app)
    try {
      const frame = new FrameViewer(fileUrl, {
        title: att.name || 'Attachment',
      });
      frame.render(true);
    } catch {
      // FrameViewer not available in this Foundry version — fallback
      window.open(fileUrl, '_blank');
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Density
  // ═══════════════════════════════════════════════════════════

  _setDensity(density) {
    this.density = density || 'normal';
    this._savePreferences();
    this.render();
  }

  // ═══════════════════════════════════════════════════════════
  //  Dropdown Management
  // ═══════════════════════════════════════════════════════════

  /**
   * The Messages chip row's More ▾ (dev/mockups/inbox-cleanup-mock.html §2). Drafts · Scheduled · Recovered, then
   * Spam · Trash, with their counts (Recovered only once it holds something, as before). The folder you are in shows
   * as a chip beside the menu; `moreNew` = unread mail in Spam + Recovered (Drafts and Scheduled are your own).
   * @returns {{ folderMenu: object[], folderChip: object|null, moreNew: number }}
   */
  static folderChips(counts = {}, currentFilter = 'inbox', exfilName = 'Exfil') {
    const rows = [
      { key: 'drafts', icon: 'fa-file-pen', label: 'Drafts', count: counts.drafts || 0, out: true, tip: 'Mail you have not sent yet' },
      { key: 'scheduled', icon: 'fa-clock', label: 'Scheduled', count: counts.scheduled || 0, out: true, tip: 'Mail waiting to go out at a set time' },
      ...((counts.recovered || currentFilter === 'recovered') ? [{ key: 'recovered', icon: 'fa-download', label: exfilName, count: counts.recoveredUnread || counts.recovered || 0, hot: !!counts.recoveredUnread, tip: 'Everything pulled off a terminal' }] : []),
      { sep: true },
      { key: 'spam', icon: 'fa-ban', label: 'Spam', count: counts.spamUnread || counts.spam || 0, hot: !!counts.spamUnread },
      { key: 'trash', icon: 'fa-trash', label: 'Trash', count: counts.trash || 0 },
    ];
    const folderMenu = rows.map((r) => (r.sep ? r : { ...r, on: r.key === currentFilter }));
    const open = rows.find((r) => !r.sep && r.key === currentFilter) || null;
    const folderChip = open ? { key: open.key, icon: open.icon, label: open.label, out: !!open.out, count: open.key === 'spam' ? (counts.spam || 0) : open.key === 'recovered' ? (counts.recovered || 0) : open.count } : null;
    return { folderMenu, folderChip, moreNew: (counts.spamUnread || 0) + (counts.recoveredUnread || 0) };
  }

  /**
   * Open / close one of the header + folder menus (`[data-hmenu]`, direct children of .ncm-viewer). Each is placed
   * under its button from the two rects (the chip row clips, so a menu cannot live inside it). One open at a time;
   * a click outside, a pick inside, or Escape closes it.
   */
  _toggleHeaderMenu(trigger) {
    const root = this.element?.querySelector('.ncm-viewer');
    const key = trigger?.dataset?.menu;
    const menu = key ? root?.querySelector(`[data-hmenu="${key}"]`) : null;
    if (!root || !menu) return;
    const wasOpen = !menu.hidden;
    this._closeHeaderMenus();
    if (wasOpen) return;
    const r = trigger.getBoundingClientRect(), v = root.getBoundingClientRect();
    menu.hidden = false;
    menu.style.top = `${Math.round(r.bottom - v.top + 4)}px`;
    if (menu.dataset.align === 'right') { menu.style.right = `${Math.max(4, Math.round(v.right - r.right))}px`; menu.style.left = 'auto'; }
    else { menu.style.left = `${Math.max(4, Math.round(r.left - v.left))}px`; menu.style.right = 'auto'; }
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('is-open');
    this._hmenuTrigger = trigger;
    const onDown = (e) => { if (!menu.contains(e.target) && !trigger.contains(e.target)) this._closeHeaderMenus(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); this._closeHeaderMenus(); trigger.focus?.(); } };
    const onPick = (e) => { if (e.target.closest('.ncm-viewer__hmenu-item')) setTimeout(() => this._closeHeaderMenus(), 0); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    menu.addEventListener('click', onPick);
    this._hmenuOff = () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); menu.removeEventListener('click', onPick); };
    menu.querySelector('.ncm-viewer__hmenu-item:not([disabled])')?.focus?.({ preventScroll: true });
  }

  _closeHeaderMenus() {
    this._hmenuOff?.(); this._hmenuOff = null;
    this.element?.querySelectorAll('.ncm-viewer__hmenu').forEach((m) => { m.hidden = true; });
    if (this._hmenuTrigger) { this._hmenuTrigger.setAttribute('aria-expanded', 'false'); this._hmenuTrigger.classList.remove('is-open'); this._hmenuTrigger = null; }
  }

  /**
   * Toggle a dropdown menu.
   * Sprint 2A: Updated container selectors for new layout.
   *   .ncm-network-badge (was .ncm-network-selector)
   *   .ncm-tab-control   (was .ncm-sort-control)
   *   .ncm-network-filter-control (unchanged)
   */
  _toggleDropdown(selector, triggerEl) {
    const html = this.element;
    if (!html) return;

    // Close all other dropdowns first
    html.querySelectorAll('.ncm-net-selector-wrap, .ncm-sort-dropdown, .ncm-network-filter-dropdown')
      .forEach(d => {
        if (!d.matches(selector)) d.classList.add('ncm-hidden');
      });

    // Find the dropdown relative to the trigger — check v3.2 + legacy containers
    const container = triggerEl.closest(
      '.ncm-viewer__net-pill, .ncm-viewer__sort-btn, .ncm-viewer__refine-controls, ' +
      '.ncm-inbox-network, .ncm-tab-control, .ncm-sort-control, .ncm-network-filter-control'
    );
    const dropdown = container?.querySelector(selector);
    if (dropdown) {
      dropdown.classList.toggle('ncm-hidden');
    }
  }

  /**
   * Toggle the WP-5 network selector dropdown.
   * Closes all other dropdowns first.
   * @param {HTMLElement} triggerEl
   */
  _toggleNetworkSelector(triggerEl) {
    const html = this.element;
    if (!html) return;

    // Close other dropdowns
    html.querySelectorAll('.ncm-sort-dropdown, .ncm-network-filter-dropdown')
      .forEach(d => d.classList.add('ncm-hidden'));

    // Find the selector wrap — v3.2 + legacy
    const container = triggerEl.closest('.ncm-viewer__net-pill, .ncm-inbox-network');
    const selectorWrap = container?.querySelector('.ncm-net-selector-wrap');
    if (selectorWrap) {
      selectorWrap.classList.toggle('ncm-hidden');
    }
  }

  /**
   * Close the network selector dropdown.
   */
  _closeNetworkSelector() {
    const wrap = this.element?.querySelector('.ncm-net-selector-wrap');
    wrap?.classList.add('ncm-hidden');
  }

  // ═══════════════════════════════════════════════════════════
  //  Sidebar Resize
  // ═══════════════════════════════════════════════════════════

  /**
   * Toggle the message list panel collapsed/expanded.
   * Direct DOM manipulation for instant feedback — no re-render needed.
   */
  /**
   * MOTION (#38) — decide what animates on THIS render.
   *
   * The viewer re-renders on every click, so an entrance keyed to "a render
   * happened" would make the list twitch constantly. We compare a signature of
   * WHAT'S IN the list (deliberately excluding the selection) and only cascade
   * when it genuinely changed; the detail slides only when a DIFFERENT message
   * is opened, so re-rendering the same one (claiming eddies, decrypting,
   * marking read) doesn't re-flicker it.
   */
  _stampMotion(context) {
    const el = this.element;
    if (!el) return;
    const sig = [
      this.actorId, this.currentFilter, this.currentSort, this.currentPage,
      this._searchQuery || '', this._envFilter || 'all', this.primaryTab,
      (context?.messages || []).map(m => m.messageId).join(','),
    ].join('|');
    const list = el.querySelector('.ncm-viewer__msg-list');
    if (list && sig !== this._listSig) {
      list.classList.remove('is-fresh');
      void list.offsetWidth;                 // reflow → the animation re-runs
      list.classList.add('is-fresh');
    }
    this._listSig = sig;

    const detail = el.querySelector('.ncm-viewer__detail-panel');
    if (detail && this.selectedMessageId && this.selectedMessageId !== this._renderedMsgId) {
      detail.classList.remove('is-fresh');
      void detail.offsetWidth;
      detail.classList.add('is-fresh');
    }
    this._renderedMsgId = this.selectedMessageId;
  }

  _toggleListPanel() {
    this._listCollapsed = !this._listCollapsed;
    const split = this.element?.querySelector('.ncm-viewer__split');
    if (!split) return;

    if (this._listCollapsed) {
      split.classList.add('ncm-viewer__split--list-collapsed');
    } else {
      split.classList.remove('ncm-viewer__split--list-collapsed');
    }
  }

  _onDividerDrag(event) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = this.sidebarWidth;
    const html = this.element;
    const panel = html?.querySelector('.ncm-viewer__list-panel');

    const onMouseMove = (e) => {
      const delta = e.clientX - startX;
      const newWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, startWidth + delta));
      if (panel) panel.style.width = `${newWidth}px`;
      this.sidebarWidth = newWidth;
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      this._savePreferences();
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  // ═══════════════════════════════════════════════════════════
  //  EventBus Subscriptions
  // ═══════════════════════════════════════════════════════════

  _setupEventSubscriptions() {
    // ── Conversations: a line patches the chat and its row. Nothing else redraws, so typing and scrolling are safe. ──
    this.subscribe?.(EVENTS.CONVERSATION_LINE, ({ id, lines }) => { if (this._convPane?.id === id) this._convPane.onLines(lines); this._patchConvRow(id); });
    this.subscribe?.(EVENTS.CONVERSATION_READ, ({ id }) => this._patchConvRow(id));
    this.subscribe?.(EVENTS.CONVERSATION_PENDING, ({ id }) => { if (this._convPane?.id === id) this._convPane._paintPending(); });
    this.subscribe?.(EVENTS.CONVERSATION_UPDATED, () => { this._convPane?.snapshot(); this._debouncedRender(); });
    // ── Message events (real-time inbox updates via DocumentSyncBridge) — only this inbox's ──
    this.subscribe?.(EVENTS.MESSAGE_RECEIVED, (data) => this._onMailEvent(data));
    this.subscribe?.(EVENTS.MESSAGE_SENT, (data) => this._onMailEvent(data));
    this.subscribe?.(EVENTS.MESSAGE_READ, (data) => this._onMailEvent(data));
    // calls: a new log page / voicemail (the missed badge and the Calls tab), a number changing
    this.subscribe?.(EVENTS.CALL_LOGGED, () => this._debouncedRender());
    this.subscribe?.(EVENTS.LINE_UPDATED, () => this._debouncedRender());
    this.subscribe?.(EVENTS.MESSAGE_DELETED, (data) => this._onMailEvent(data));
    this.subscribe?.(EVENTS.MESSAGE_STATUS_CHANGED, (data) => this._onMailEvent(data));
    this.subscribe?.(EVENTS.INBOX_REFRESH, (data) => this._onMailEvent(data));
    this.subscribe?.(EVENTS.QUEUE_FLUSHED, () => this._debouncedRender());
    this.subscribe?.(EVENTS.SCHEDULE_UPDATED, () => this._debouncedRender());

    // ── Network events ──
    this.subscribe?.(EVENTS.NETWORK_CHANGED, (data) => {
      this._handleNetworkChange(data);
    });
    this.subscribe?.(EVENTS.NETWORK_CONNECTED, () => this._debouncedRender());
    this.subscribe?.(EVENTS.NETWORK_DISCONNECTED, () => this._debouncedRender());

    // ── UI / theme events ──
    this.subscribe?.(EVENTS.THEME_CHANGED, () => this._debouncedRender());
    this.subscribe?.(EVENTS.CONTACT_UPDATED, () => this._debouncedRender());
  }

  // ═══════════════════════════════════════════════════════════
  //  Data Loading & Enrichment
  // ═══════════════════════════════════════════════════════════

  /**
   * Message-source adapter (the Terminal Expansion seam).
   *
   * Decouples the viewer's message feed from a hard `this.actorId` inbox lookup
   * so a subclass — `TerminalViewerApp` — can source the same list/detail UI
   * from a terminal *account* instead. Everything downstream of the fetch
   * (filter → sort → paginate → enrich) is already source-agnostic, so the only
   * thing a fork must replace is *where the raw messages come from*.
   *
   * The adapter is a plain object implementing:
   *   - `fetchMessages(): Promise<object[]>` — the raw, pre-filter message list,
   *     using the standard message flag shape so `_enrichMessageDisplay` and the
   *     rest of the pipeline work unchanged.
   *
   * The default source is the viewing actor's inbox. Subclasses override
   * {@link _createMessageSource} to return a terminal-account source. The source
   * is built lazily (on first load) so a subclass constructor has finished
   * setting its own fields before the factory runs — `super()` runs first, so an
   * eager build in the constructor would read the fork's fields before they exist.
   *
   * @returns {{ fetchMessages: () => Promise<object[]> }}
   */
  _createMessageSource() {
    return {
      fetchMessages: async () => {
        if (!this.messageService || !this.actorId) return [];
        // Fetch ALL messages — the viewer handles filtering via _applyFilters.
        return await this.messageService.getMessages(this.actorId, {
          filter: 'all',
          includeDeleted: true,
        }) || [];
      },
    };
  }

  /**
   * Lazily-built message source for this viewer. @see _createMessageSource
   * @returns {{ fetchMessages: () => Promise<object[]> }}
   */
  get messageSource() {
    if (!this._source) this._source = this._createMessageSource();
    return this._source;
  }

  async _loadMessages() {
    try {
      return await this.messageSource.fetchMessages() || [];
    } catch (err) {
      console.error(`${MODULE_ID} | Failed to load messages:`, err);
      return [];
    }
  }

  _getSelectedMessage() {
    return this._cachedMessages?.find(m => m.messageId === this.selectedMessageId) || null;
  }

  /**
   * Build the full enriched message for the detail panel.
   * Sprint 2B: Now includes security strip data and classified attachments.
   */
  async _getEnrichedMessage(messageId, allMessages) {
    const msg = allMessages.find(m => m.messageId === messageId);
    if (!msg) return null;

    const displayData = this._enrichMessageDisplay(msg, this._getCurrentNetworkData()?.name);
    const contact = this._findSenderContact(msg);
    const attachments = msg.attachments || [];

    // Media attachments embed as inline players; everything else stays a
    // card/encrypted-attachment, so split them out before classifying.
    const mediaAttachments = attachments.filter(a => a?.isMedia);
    const nonMediaAttachments = attachments.filter(a => !a?.isMedia);
    const mediaEmbeds = this._buildMediaEmbeds(mediaAttachments);

    // §2.4 — Security verification strip (items array format)
    const security = getSecurityStripData(msg, contact);

    // §2.6/2.8 — Classify attachments into encrypted vs regular
    const classified = classifyAttachments(nonMediaAttachments);

    // ── Quick win: sender contact check for "Add to Contacts" button ──
    // A contact saved from a call has no email yet: Add stays, and fills it in on that contact.
    const senderIsContact = !!contact && !!contact.email;
    // Send-only system address (master-directory flag): players can never
    // add the sender or reply — the composer/service also hard-block it.
    // A FILE (#37) blocks the same affordances for the same reason: an
    // exfiltrated camera feed's "sender" is a NODE, not someone to write back to.
    const fileEnv = resolveEnvelope(msg);
    const senderSendOnly = fileEnv.isFile || (!game.user.isGM
      && !!game.nightcity?.masterContactService?.isSendOnly?.(msg.from));

    // ── Network/access restriction check via MessageAccessService ──
    const viewingActor = this.actorId ? game.actors?.get(this.actorId) : null;
    const accessState = this.messageAccessService?.checkAccess(msg, viewingActor)
      ?? { canRead: true, restricted: false };
    const isNetworkLocked = !accessState.canRead;
    const hasNetworkRestriction = !!accessState.restricted;
    const lockedNetworkName = accessState.requiredNetworkName
      || this.networkService?.getNetwork?.(msg.network)?.name
      || msg.network || '';

    // ── Enriched network data for redesigned restricted overlay ──
    // Build whenever the message HAS restrictions — not just when locked.
    // GMs see the content but get a "restricted" indicator.
    let restrictedNetworkData = null;
    if (hasNetworkRestriction && (accessState.requiredNetwork || msg.accessControl?.requiredNetwork)) {
      const netId = accessState.requiredNetwork || msg.accessControl?.requiredNetwork;
      const net = this.networkService?.getNetwork?.(netId);
      if (net) {
        const theme = net.theme || {};
        const sec = net.security || {};
        const color = theme.color || '#4488ff';
        const r = parseInt(color.slice(1,3), 16) || 68;
        const g = parseInt(color.slice(3,5), 16) || 136;
        const b = parseInt(color.slice(5,7), 16) || 255;
        // Build requirement chips from auth config
        const reqChips = [];
        if (sec.requiresAuth) {
          if (sec.password || sec.hasPassword) reqChips.push({ type: 'password', icon: 'fa-key', label: 'Password' });
          if (sec.skillCheck || sec.hasSkillBypass) reqChips.push({ type: 'skill', icon: 'fa-dice-d20', label: 'Skill Check' });
          if (sec.keyItem || sec.hasKeyItem) reqChips.push({ type: 'keyitem', icon: 'fa-id-badge', label: net.security.keyItemName || 'Key Item' });
        }
        // Determine AND vs OR logic
        const authLogic = sec.authLogic || 'OR';
        restrictedNetworkData = {
          networkId: net.id,
          name: net.name,
          type: net.type || 'Unknown',
          typeLabel: (net.type || 'Unknown').charAt(0) + (net.type || 'Unknown').slice(1).toLowerCase(),
          icon: theme.icon || 'fa-wifi',
          color,
          rgb: `${r},${g},${b}`,
          glow: `rgba(${r},${g},${b},0.04)`,
          securityLevel: (sec.level || 'NONE').toUpperCase(),
          securityTagClass: (sec.level || 'none').toLowerCase(),
          reqChips,
          authLogic,
          isLockedOut: accessState.lockedOut || false,
          lockoutUntil: accessState.lockoutUntil || null,
          remainingAttempts: accessState.maxAttempts ? (accessState.maxAttempts - (accessState.hackAttempts || 0)) : null,
          maxAttempts: accessState.maxAttempts || 3,
          hackAttempts: accessState.hackAttempts || 0,
          // Pre-computed pip array for template iteration
          attemptPips: Array.from({ length: accessState.maxAttempts || 3 }, (_, i) => ({
            state: i < (accessState.hackAttempts || 0) ? 'used' : 'available',
          })),
        };
      }
    }
    // Feature 1 — Eddies data (different display for sent vs received)
    let eddiesData = null;
    if (msg.eddies && msg.eddies > 0) {
      const isSent = !!msg.status?.sent;
      const claimed = msg.status?.eddiesClaimed || false;
      eddiesData = {
        amount: msg.eddies,
        formatted: `${msg.eddies.toLocaleString()} eb`,
        claimed: isSent ? true : claimed, // Sent copies always show as "completed"
        claimedAt: isSent ? 'Sent' : (msg.status?.eddiesClaimedAt || ''),
        isSentCopy: isSent,
      };
    }

    // Feature 3 — Build attachment card data for thumbnails (media excluded)
    const attachmentCards = this._buildAttachmentCards(nonMediaAttachments, msg.eddies);

    // Feature 4 — Self-destruct data (not on sent copies — sender doesn't need countdown)
    let selfDestructActive = false;
    let selfDestructDisplay = '';
    if (msg.selfDestruct && !msg.status?.sent) {
      if (msg.selfDestruct.mode === 'after_read' && msg.status?.read) {
        selfDestructActive = true;
        selfDestructDisplay = 'After close';
      } else if (msg.selfDestruct.expiresAt) {
        const remaining = new Date(msg.selfDestruct.expiresAt).getTime() - this._nowMs();
        if (remaining > 0) {
          selfDestructActive = true;
          const h = Math.floor(remaining / 3600000);
          const m2 = Math.floor((remaining % 3600000) / 60000);
          const s = Math.floor((remaining % 60000) / 1000);
          selfDestructDisplay = `${String(h).padStart(2,'0')}:${String(m2).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
        }
      }
    }

    // Feature 2 — Merge persisted decrypted blocks into local set, then transform body
    if (msg.decryptedBlocks?.length) {
      if (!this._decryptedBlocks) this._decryptedBlocks = new Set();
      msg.decryptedBlocks.forEach(key => this._decryptedBlocks.add(key));
    }
    let bodyRendered = this._renderMessageBody(msg.body, msg.messageId);
    { const ctx = game.nightcity?.callService?.enabled ? game.nightcity.callService.numberContext : null; if (ctx) bodyRendered = linkNumbers(bodyRendered, ctx); }

    // WP-5 — Signal degradation: corrupt body text if not reconstructed (GM sees clean)
    if (msg.signalDegradation && !msg.signalDegradation.reconstructed && !game.user?.isGM) {
      bodyRendered = this._applySignalCorruption(bodyRendered, msg.signalDegradation.corruptionLevel);
    }

    // WP-6 — Trace state for traced network messages
    let traceActive = false;
    let traceExpiresAt = msg.traceExpiresAt || null;
    const traceCompleted = msg.traceCompleted || false;
    if (msg.traceExpiresAt && !traceCompleted) {
      const remaining = new Date(msg.traceExpiresAt).getTime() - this._nowMs();
      if (remaining > 0) {
        traceActive = true;
      }
    }

    // WP-7 — Network body visual effect
    let networkBodyEffect = null;
    const resolvedNet = this.networkService?.getNetwork?.(msg.network);
    if (resolvedNet) {
      const netId = (resolvedNet.id || '').toLowerCase();
      if (netId === 'darknet') networkBodyEffect = 'darknet';
      else if (netId === 'govnet') networkBodyEffect = 'govnet';
      else if (netId === 'corpnet') networkBodyEffect = 'corpnet';
    }

    const threadInfo = this._getThreadInfo(msg, allMessages);
    const threadExpanded = !!threadInfo && this._threadExpanded;

    // Typed content (design doc §8c) — recovered/exfiltrated files keep their
    // contentType, so a spreadsheet downloaded off a terminal renders through
    // the SHARED content-body partial here too, identical to the source.
    // Mirrors TerminalViewerApp._detailContext.
    const contentType = msg.contentType || msg.metadata?.contentType || null;
    const isTypedContent = !!contentType && contentType !== 'message';
    let typedContent = null;
    if (isTypedContent) {
      typedContent = enrichContent({
        id: msg.messageId,
        contentType,
        contentData: msg.contentData || msg.metadata?.contentData || {},
        subject: msg.subject,
        from: msg.from,
        body: msg.body,
        timestamp: msg.timestamp,
        // See TerminalViewerApp — `interactive` = "wires the content actions",
        // which this viewer does (claimEddies/crackCred/contentUnlock/siphon/
        // deployMalware/executePayload/…). Only the composer preview is false.
      }, { isGM: !!game.user?.isGM, interactive: true });
    }

    return {
      ...msg,
      ...displayData,
      isTypedContent,
      content: typedContent,
      bodyRendered,
      threadInfo,
      threadExpanded,
      threadEntries: threadExpanded ? this._buildThreadEntries(msg, allMessages) : null,
      attachments,
      security,
      // Only an attachment with its OWN ICE block gets the breach panel. The
      // composer stamps `encrypted: true` on every attachment of an encrypted
      // MESSAGE, and this branch renders only after the message itself was
      // decrypted — so those used to show a second, locked copy of each shard
      // or file whose Breach button called an API that does not exist
      // (`attemptBreachAttachment` / `forceBreachAttachment`, never built),
      // beside the working card. No writer produces `ice` on an attachment
      // today, so the panel is dormant until one does.
      encryptedAttachments: classified.encrypted.filter(a => !!a.ice),
      regularAttachments: classified.regular,
      eddiesData,
      attachmentCards,
      hasAttachmentCards: attachmentCards.length > 0,
      mediaEmbeds,
      hasMedia: mediaEmbeds.length > 0,
      selfDestructActive,
      selfDestructDisplay,
      isSent: !!msg.status?.sent,
      senderIsContact,
      senderSendOnly,
      // ENVELOPE (#37) — a downloaded/captured FILE stays a file here; it never
      // became mail just because it landed in the Agent's Recovered folder. The
      // From/To pair is meaningless for it (a camera didn't "send" you anything
      // and you aren't its "recipient"), so the header answers where it came OFF
      // instead: the terminal + account it was pulled from, else its owner node.
      isFile: fileEnv.isFile,
      file: fileEnv.isFile ? fileEnv : null,
      fileSource: fileEnv.isFile
        ? (msg.metadata?.recoveredFrom || fileEnv.owner || msg.from || 'unknown source')
        : '',
      isNetworkLocked,
      hasNetworkRestriction,
      lockedNetworkName,
      accessState,
      restrictedNetworkData,
      networkBodyEffect,
      traceActive,
      traceExpiresAt,
      traceCompleted,
    };
  }

  /**
   * Enrich a page of messages for list display.
   * Sprint 2C: Now receives currentNetworkName for network badge logic.
   *
   * @param {Array} messages — Paginated message array
   * @param {string} [currentNetworkName] — Current active network name
   * @returns {Array} Enriched messages with display data
   */
  async _enrichMessages(messages, currentNetworkName) {
    // Note: _cachedMessages is set in _prepareContext before pagination, not here

    // Resolve viewing actor once for all access checks
    const viewingActor = this.actorId ? game.actors?.get(this.actorId) : null;
    const accessSvc = this.messageAccessService;

    return messages.map(msg => {
      // Network/access restriction check via MessageAccessService
      const accessState = accessSvc?.checkAccess(msg, viewingActor)
        ?? { canRead: true, restricted: false };
      const isNetworkLocked = !accessState.canRead;

      // Encrypted state for list item styling
      const isEncrypted = !!msg.status?.encrypted;
      const encryption = msg.encryption || {};
      let encryptionTag = '';
      if (isEncrypted) {
        const iceType = encryption.type || 'ICE';
        const isBlackIce = iceType === 'BLACK_ICE' || iceType === 'RED_ICE';
        encryptionTag = isBlackIce ? iceType.replace('_', ' ') : `${iceType} // DV ${encryption.dc ?? 15}`;
      }

      // Darknet origin for list item styling
      const msgNetNorm = (msg.network || '').toLowerCase();
      const isDarknet = msgNetNorm.includes('dark');

      // Trace state for list item
      const isTraced = !!(msg.traceExpiresAt || msg.traceCompleted);
      const traceAgency = msg.traceAgency || null;

      // Self-destruct for list item display
      let hasSelfDestruct = false;
      let selfDestructListDisplay = '';
      let selfDestructUrgent = false;
      if (msg.selfDestruct && !msg.status?.sent) {
        hasSelfDestruct = true;
        if (msg.selfDestruct.mode === 'after_read' && msg.status?.read) {
          selfDestructListDisplay = 'ON READ';
        } else if (msg.selfDestruct.expiresAt) {
          const remaining = new Date(msg.selfDestruct.expiresAt).getTime() - this._nowMs();
          if (remaining > 0) {
            const m = Math.floor(remaining / 60000);
            const s = Math.floor((remaining % 60000) / 1000);
            selfDestructListDisplay = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
            selfDestructUrgent = remaining <= 30000;
          } else {
            selfDestructListDisplay = '00:00';
            selfDestructUrgent = true;
          }
        }
      }

      return {
        ...msg,
        ...this._enrichMessageDisplay(msg, currentNetworkName),
        selected: msg.messageId === this.selectedMessageId,
        bulkSelected: this.bulkSelected.has(msg.messageId),
        picking: this.selectMode && SELECTABLE_FILTERS.has(this.currentFilter),
        isNetworkLocked,
        lockedNetworkName: accessState.requiredNetworkName
          || this.networkService?.getNetwork?.(msg.network)?.name
          || msg.network || '',
        // New list-item state fields
        isEncrypted,
        encryptionTag,
        isDarknet,
        isTraced,
        traceAgency,
        hasSelfDestruct,
        selfDestructListDisplay,
        selfDestructUrgent,
      };
    });
  }

  /**
   * Compute display fields for a single message.
   * Sprint 2C: Adds avatarColor, networkThemeClass, networkAccentColor,
   *   showNetworkBadge, networkBadgeLabel, networkBadgeVariant, threatBadge.
   *
   * @param {object} msg — Raw message data
   * @param {string} [currentNetworkName] — Active network for badge comparison
   * @returns {object} Display enrichment fields
   */
  _enrichMessageDisplay(msg, currentNetworkName) {
    // ── Sender display name ──
    // Priority: the player's OWN contact label → master directory (by contact
    // id / linked actor / email) → stored name → actor name → email handle.
    // The directory beats the raw actor name on purpose: the GM edits the
    // directory entry ("Rogue"), the actor keeps its bookkeeping label
    // ("Rogue-Fixer"), and players must see the edited name.
    const contact = this._findSenderContact(msg);
    const fromActor = msg.fromActorId ? game.actors?.get(msg.fromActorId) : null;
    const fromIds = { contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from, storedName: msg.fromName };
    let fromDisplay = contact?.name || resolveDisplayName(fromIds);
    // An ALIAS sender never falls back to its character's face — not via the
    // actor image, and not via a player contact that saved that face before
    // this was fixed (2026-10-27).
    const mcsvc = game.nightcity?.masterContactService;
    const senderMc = directoryEntryFor(fromIds);
    const senderIsAlias = !!(senderMc && mcsvc?.identityRoleOf?.(senderMc)?.isAlias);
    const ownSaved = (senderIsAlias && contact?.portrait && contact.portrait === fromActor?.img && !senderMc.portrait) ? null : contact?.portrait;
    let fromPortrait = ownSaved || resolveDisplayPortrait(fromIds) || (senderIsAlias ? null : fromActor?.img) || null;

    // ── Anonymous sender ──
    // Non-GM (and GM viewing the scrubbed recipient copy) see the masked alias +
    // a CSS mask avatar. The GM sees through only when the real identity is still
    // present on this copy (the GM-owned sent copy), flagged "SENT ANON".
    const anonView = msg.anonymous?.enabled ? resolveAnonSender(msg) : null;
    const isAnonMasked = !!(anonView && !anonView.reveal);
    const isAnonRevealed = !!(anonView && anonView.reveal);
    const anonStyle = anonView?.style || null;
    if (isAnonMasked) {
      fromDisplay = anonView.name;
      fromPortrait = null;
    }

    // ── Encrypted sender detection ──
    // If the sender's contact is ICE-protected in this actor's contact list,
    // redact identity. The real data stays in message flags and journals
    // for GM inspection via the admin panel or journal sidebar.
    const isSenderEncrypted = !!(contact?.encrypted);
    if (isSenderEncrypted) {
      fromDisplay = '████████';
      fromPortrait = null;
    }

    // ── Burned sender detection ──
    const burnCheck = game.nightcity?.emailService?.isBurnedEmail?.(msg.from) ?? { burned: false };
    const isBurnedSender = burnCheck.burned;
    if (isBurnedSender && !contact?.name) {
      fromDisplay = resolveDisplayName(fromIds);
    }

    const fromInitial = isSenderEncrypted ? '?' : (fromDisplay[0] || '?').toUpperCase();

    // ── Recipient display name ──
    // Priority: contact name → actor name → stored name → email handle fallback
    const toContact = this._findContact(msg.to);
    const toActor = msg.toActorId ? game.actors?.get(msg.toActorId) : null;
    let toDisplay = toContact?.name
      || resolveDisplayName({ contactId: msg.toContactId, actorId: msg.toActorId, email: msg.to, storedName: msg.toName });

    // Recovered/exfiltrated intel — keep the ORIGINAL recipient (e.g. v_arasaka),
    // never the downloader, in the "to" line.
    const isRecovered = !!msg.metadata?.recovered;
    const recoveredFrom = msg.metadata?.recoveredFrom || '';
    if (isRecovered && msg.metadata?.recoveredTo) {
      toDisplay = String(msg.metadata.recoveredTo).split('@')[0];
    }

    // ── Anonymous-reply sent copy — mask the recipient ──
    // The replier must never see who the anonymous party they answered really was.
    const anonRecipient = resolveAnonRecipient(msg);
    const isAnonToMasked = !!anonRecipient;
    if (isAnonToMasked) toDisplay = anonRecipient.name;

    // Reply gating: an anonymous message is replyable only if the GM allowed
    // it. A send-only system sender blocks replies the same way (the template
    // keys the reply/quick-reply hiding on this one flag; `senderSendOnly`
    // switches the No-Reply chip copy). Computed HERE (this function), not
    // borrowed from _getEnrichedMessage — referencing its local from this
    // scope was a ReferenceError that broke the whole viewer render.
    const senderSendOnly = (msg.envelope === 'file') || (!game.user.isGM
      && !!game.nightcity?.masterContactService?.isSendOnly?.(msg.from));
    const anonRepliesBlocked = (isAnonMasked && (msg.anonymous?.allowReplies === false))
      || senderSendOnly;

    // Trace-to-unmask: offer a trace when the sender is masked, the GM flagged it
    // traceable, and it hasn't been traced yet. `isAnonTraced` flags a revealed one.
    const isAnonTraced = !!(msg.anonymous?.enabled && msg.anonymous?.traced && msg.fromActorId);
    const canTraceAnon = isAnonMasked && !!msg.anonymous?.traceable && !msg.anonymous?.traced;
    // Call the sender back — only a number this character knows (its own contact, or the directory/line behind it);
    // never a masked sender, a system address, a file, or our own sent copy.
    const calls = game.nightcity?.callService;
    let callNumber = '';
    if (calls?.enabled && !isAnonMasked && !senderSendOnly && !msg.status?.sent) {
      if (game.user.isGM) callNumber = (msg.fromContactId && calls.numberOfContact(msg.fromContactId)) || (msg.fromActorId && calls.numberOf(msg.fromActorId)) || '';
      else callNumber = calls.numberForContact(this._findSenderContact(msg));
    }

    // ── Priority badge variant for tag-badge partial ──
    const priorityVariant = getPriorityBadgeVariant(msg.priority || 'normal');

    // ── Network label (resolved display name) ──
    const networkLabel = this.networkService?.getNetwork?.(msg.network)?.name || msg.network || '';

    // ── Formatted time using formatCyberDate helper ──
    let formattedTime = '';
    try {
      if (msg.timestamp) {
        formattedTime = formatCyberDate(msg.timestamp);
      }
    } catch {
      formattedTime = msg.timestamp || '';
    }

    // ── Body preview (for comfortable density) ──
    const bodyPreview = msg.body
      ? msg.body.replace(/<[^>]+>/g, '').substring(0, 120)
      : '';

    // ══════════════════════════════════════════════════════
    //  Sprint 2C — Visual personality enrichment
    // ══════════════════════════════════════════════════════

    // §2.9 — Color-coded avatar (role colors from GM Admin Panel)
    // Encrypted senders get neutral muted color to avoid identity leaks via color
    const avatarColor = isSenderEncrypted
      ? '#555570'
      : getAvatarColor(fromDisplay, contact, this._customRoles);

    // §2.10 — Network theme class
    const networkThemeClass = getNetworkThemeClass(msg.network);

    // §2.10 — Network accent color for avatar border
    const networkAccentColor = getNetworkAccentColor(msg.network);

    // §2.10 — Network tag badge (show only when message network differs from current)
    const msgNetworkNorm = (msg.network || '').toLowerCase().trim();
    const curNetworkNorm = (currentNetworkName || '').toLowerCase().trim();
    const showNetworkBadge = !!(msg.network && msgNetworkNorm !== curNetworkNorm && msgNetworkNorm !== 'citinet');
    // Resolve display name via NetworkService; fall back to raw network field
    const resolvedNetwork = this.networkService?.getNetwork?.(msg.network);
    const networkBadgeLabel = resolvedNetwork?.name || msg.network || '';
    // Derive badge variant suffix for color matching
    let networkBadgeVariant = 'default';
    if (msgNetworkNorm.includes('dark')) networkBadgeVariant = 'darknet';
    else if (msgNetworkNorm.includes('corp')) networkBadgeVariant = 'corpnet';

    // Network badge icon — use actual theme when available, fallback to type map
    const networkIconMap = {
      'darknet': 'fa-user-secret',
      'corpnet': 'fa-building',
      'citinet': 'fa-wifi',
    };
    const networkBadgeIcon = resolvedNetwork?.theme?.icon || networkIconMap[networkBadgeVariant] || 'fa-network-wired';
    const rawTheme = resolvedNetwork?.theme || {};
    const networkBadgeTheme = {
      ...rawTheme,
      color: rawTheme.color || networkAccentColor || null,
      icon: rawTheme.icon || networkIconMap[networkBadgeVariant] || 'fa-network-wired',
    };

    // Priority icon for detail panel tag-badge partial
    const priorityIconMap = {
      'critical': 'fas fa-triangle-exclamation',
      'urgent': 'fas fa-bolt',
    };
    const priorityIcon = priorityIconMap[(msg.priority || '').toLowerCase()] || '';

    // §2.7 — Threat badge for malware
    const threatBadge = getThreatBadgeData(msg);

    // ══════════════════════════════════════════════════════
    //  v3.2 — Stacked timestamp + network pip + stripe
    // ══════════════════════════════════════════════════════

    // Stacked timestamp: date on top, relative below
    let formattedDate = '';
    try {
      if (msg.timestamp) formattedDate = formatCyberDate(msg.timestamp, { dateOnly: true });
    } catch { formattedDate = ''; }
    const { relativeTime, isRecentMessage } = computeRelativeTime(msg.timestamp);

    // Network stripe color (all messages get the stripe)
    const themeColor = resolvedNetwork?.theme?.color || networkAccentColor || null;
    const netStripeColor = themeColor ? `${themeColor}40` : null; // 25% opacity hex suffix

    // Network pip (only for messages from a different network than current)
    const isDifferentNetwork = !!(msg.network && msgNetworkNorm !== curNetworkNorm);
    const netPipColor = isDifferentNetwork ? (themeColor || null) : null;
    const netPipIcon = isDifferentNetwork
      ? (resolvedNetwork?.theme?.icon || networkBadgeIcon || 'fa-network-wired')
      : null;
    const netPipLabel = isDifferentNetwork ? getNetPipLabel(networkBadgeLabel) : null;

    return {
      fromDisplay,
      fromInitial,
      fromPortrait,
      isBurnedSender,
      isSenderEncrypted,
      isAnonMasked,
      isAnonRevealed,
      anonStyle,
      isAnonToMasked,
      anonRepliesBlocked,
      callNumber,
      // Multi-recipient mail: everyone on it (address-keyed members), and
      // whether Reply All makes sense — 2+ others, not masked, not a system address.
      participantCount: Array.isArray(msg.participants) ? msg.participants.length : 0,
      participantNames: Array.isArray(msg.participants)
        ? msg.participants.map(p => p?.name || p?.email).filter(Boolean).join(', ') : '',
      canReplyAll: !anonRepliesBlocked && !isAnonMasked
        && (this.messageService?.replyAllRecipients?.(msg, this.actorId)?.length ?? 0) >= 2,
      senderSendOnly,
      // ENVELOPE (#37) — the LIST row must agree with the detail pane: a
      // recovered file reads as a file in both (type icon + filename + type ·
      // size + path), not as mail from a camera. Without this the Recovered
      // folder contradicted itself one click later.
      isFile: msg.envelope === 'file',
      file: msg.envelope === 'file' ? resolveEnvelope(msg) : null,
      isAnonTraced,
      canTraceAnon,
      toDisplay,
      isRecovered,
      recoveredFrom,
      priorityVariant,
      priorityIcon,
      networkLabel,
      formattedTime,
      bodyPreview,
      // Sprint 2C
      avatarColor,
      networkThemeClass,
      networkAccentColor,
      showNetworkBadge,
      networkBadgeLabel,
      networkBadgeVariant,
      networkBadgeIcon, 
      networkBadgeTheme,
      threatBadge,
      // v3.2 — Stacked time + network pip
      formattedDate,
      relativeTime,
      isRecentMessage,
      netStripeColor,
      netPipColor,
      netPipIcon,
      netPipLabel,
    };
  }

  _renderMessageBody(body, messageId) {
    if (!body) return '';

    // Render-time hygiene (2026-10-23): a body pasted from a journal / Word / a web
    // page carries the SOURCE's inline colours and backgrounds, which paint black text
    // and white blocks on a dark theme (and the recipient sees them too). Drop every
    // literal colour/font/background; keep structure, the module's own `var(--ncm-*)`
    // styles (timestamp/location/signature tags), `ncm-*` classes and `data-label`
    // (the ICE-encrypted block below depends on both). Mail already saved heals here.
    body = cleanHtml(body, { mode: 'mail' });

    // Feature 2 — Transform ncm-encrypted-text-block into interactive locked/decrypted blocks
    const decryptedBlocks = this._decryptedBlocks || new Set();
    let rendered = body.replace(
      /<div\s+class="ncm-encrypted-text-block"[^>]*data-label="([^"]*)"[^>]*>([\s\S]*?)<\/div>/gi,
      (match, label, content, offset) => {
        // Generate a block index from position for tracking
        const blockIdx = body.indexOf(match);
        const blockKey = `${messageId}-${blockIdx}`;
        const isDecrypted = decryptedBlocks.has(blockKey);

        if (isDecrypted) {
          return `<div class="ncm-encrypted-block ncm-encrypted-block--decrypted">
            <div class="ncm-encrypted-block__label"><i class="fas fa-unlock"></i> DECRYPTED</div>
            <div class="ncm-encrypted-block__content">${content}</div>
          </div>`;
        } else {
          return `<div class="ncm-encrypted-block ncm-encrypted-block--locked" data-block-key="${blockKey}">
            <div class="ncm-encrypted-block__label"><i class="fas fa-shield-halved"></i> ${label || 'ICE-ENCRYPTED BLOCK'}</div>
            <div class="ncm-encrypted-block__content">${content}</div>
            <div class="ncm-encrypted-block__overlay">
              <i class="fas fa-lock"></i>
              <span class="ncm-encrypted-block__overlay-text">Encrypted Content</span>
              <button class="ncm-encrypted-block__decrypt-btn" data-action="decrypt-block" data-block-key="${blockKey}">
                <i class="fas fa-terminal" style="margin-right:3px;"></i> Decrypt
              </button>
            </div>
          </div>`;
        }
      }
    );

    return rendered;
  }

  /**
   * WP-5: Apply signal corruption to rendered HTML body.
   * Replaces random characters with garbled unicode block characters.
   * Only corrupts text content, not HTML tags.
   * @param {string} html - Rendered HTML body
   * @param {string} level - 'moderate' or 'heavy'
   * @returns {string} Corrupted HTML
   */
  _applySignalCorruption(html, level) {
    const corruptChars = '█▓░▒╬╫╪┼┤├╡╞╟╢';
    const ratio = level === 'heavy' ? 0.4 : 0.2;

    // Use a seeded approach based on the string to keep corruption stable across renders
    let seedIdx = 0;
    return html.replace(/>[^<]+</g, (match) => {
      const text = match.slice(1, -1);
      const corrupted = text.split('').map(char => {
        if (char === ' ' || char === '\n' || char === '\r' || char === '\t') return char;
        seedIdx++;
        // Deterministic pseudo-random based on character position
        const hash = ((seedIdx * 2654435761) >>> 0) / 4294967296;
        if (hash < ratio) {
          const ci = Math.floor(((seedIdx * 48271) >>> 0) % corruptChars.length);
          return `<span class="ncm-corrupt-char">${corruptChars[ci]}</span>`;
        }
        return char;
      }).join('');
      return `>${corrupted}<`;
    });
  }

  /**
   * Build attachment card data for the thumbnail grid (Feature 3).
   */
  /**
   * Resolve media attachments into renderable inline-player descriptors.
   * @param {Array} mediaAttachments
   * @returns {Array<{name, isEmbed, isVideo, src}>}
   */
  _buildMediaEmbeds(mediaAttachments) {
    return (mediaAttachments || []).map(a => {
      const media = resolveMediaEmbed(a.mediaUrl, a.mediaType);
      if (media.kind === 'none') return null;
      return {
        name: a.name || '',
        isEmbed: media.kind === 'embed',
        isVideo: media.isVideo,
        src: media.src,
      };
    }).filter(Boolean);
  }

  _buildAttachmentCards(attachments, eddiesAmount) {
    const cards = [];

    for (let i = 0; i < attachments.length; i++) {
      const att = attachments[i];
      if (att.isEddies) continue; // Handled by eddies claim block

      const ext = (att.name || att.path || '').split('.').pop()?.toLowerCase() || '';
      const isImage = ['jpg','jpeg','png','gif','webp','svg'].includes(ext);
      const isShard = !!(att.itemId || att.itemUuid);

      cards.push({
        action: isShard ? 'open-shard' : 'open-attachment',
        itemId: att.itemId || '',
        itemUuid: att.itemUuid || '',
        name: att.name || 'Unknown',
        meta: isShard ? `${T('one', 'upper')}${att.size ? ` • ${att.size}` : ''}` : `${ext.toUpperCase() || 'FILE'}${att.size ? ` • ${att.size}` : ''}`,
        metaClass: isShard ? 'ncm-attach-card__meta--shard' : '',
        thumbClass: isShard ? 'ncm-attach-card__thumb--shard' : isImage ? 'ncm-attach-card__thumb--image' : '',
        thumbIcon: isShard ? 'fas fa-microchip' : isImage ? 'fas fa-image' : (att.icon || 'fas fa-file'),
        thumbSrc: isImage && att.path ? att.path : null,
        nameStyle: '',
        save: isShard ? this._shardSaveButton(this._resolveAttachedShard(att)) : null,
      });
    }

    // Add eddies as a card too (visual only — claim handled separately)
    if (eddiesAmount && eddiesAmount > 0) {
      cards.push({
        action: '',
        itemId: '',
        name: `${eddiesAmount.toLocaleString()} eb`,
        meta: 'EDDIES TRANSFER',
        metaClass: 'ncm-attach-card__meta--eddies',
        thumbClass: 'ncm-attach-card__thumb--eddies',
        thumbIcon: 'fas fa-coins',
        thumbSrc: null,
        nameStyle: 'color: var(--ncm-success, #00ff41);',
      });
    }

    return cards;
  }

  /** Resolver options shared by the badge count and the transcript. */
  _threadOpts() {
    let subjectThreading = true;
    subjectThreading = getSetting('subjectThreading', true) ?? true;
    // The viewer's own address + directory id too, so a group thread's
    // participants list never counts ME as a shared counterparty.
    const viewingKeys = selfKeys({
      actorId: this.actorId,
      email: this.contactRepository?.getActorEmail?.(this.actorId) || '',
      contactId: game.nightcity?.masterContactService?.getByActorId?.(this.actorId)?.id || '',
    });
    return { viewingActorId: this.actorId, subjectThreading, viewingKeys };
  }

  _getThreadInfo(msg, allMessages) {
    const thread = getThreadMessages(allMessages, msg.messageId, this._threadOpts())
      .filter(m => m.messageId !== msg.messageId);
    if (thread.length === 0) return null;
    return {
      count: thread.length,
      latest: thread.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0],
    };
  }

  /**
   * Build the full chronological transcript for a thread (Option C conversation view).
   * Each entry is independently display-enriched and access-checked so that
   * encrypted/network-restricted messages stay redacted within the thread,
   * exactly as they would in the single-message detail pane.
   */
  _buildThreadEntries(currentMsg, allMessages) {
    if (!currentMsg?.messageId) return [];
    const entries = getThreadMessages(allMessages, currentMsg.messageId, this._threadOpts());

    const viewingActor = this.actorId ? game.actors?.get(this.actorId) : null;
    const netName = this._getCurrentNetworkData()?.name;

    return entries.map((m) => {
      const disp = this._enrichMessageDisplay(m, netName);

      // Per-message access control — honour encryption + network locks per entry.
      const access = this.messageAccessService?.checkAccess(m, viewingActor)
        ?? { canRead: true, restricted: false };
      const locked = !access.canRead;

      let bodyRendered = '';
      if (!locked) {
        bodyRendered = this._renderMessageBody(m.body, m.messageId);
        if (m.signalDegradation && !m.signalDegradation.reconstructed && !game.user?.isGM) {
          bodyRendered = this._applySignalCorruption(bodyRendered, m.signalDegradation.corruptionLevel);
        }
      }

      const lockedNetworkName = access.requiredNetworkName
        || this.networkService?.getNetwork?.(m.network)?.name
        || m.network || 'a secured network';

      return {
        messageId: m.messageId,
        isCurrent: m.messageId === currentMsg.messageId,
        isSent: !!m.status?.sent,
        fromDisplay: disp.fromDisplay,
        fromInitial: disp.fromInitial,
        fromPortrait: disp.fromPortrait,
        isAnonMasked: disp.isAnonMasked,
        isAnonRevealed: disp.isAnonRevealed,
        anonStyle: disp.anonStyle,
        avatarColor: disp.avatarColor,
        formattedTime: disp.formattedTime,
        relativeTime: disp.relativeTime,
        subject: m.subject || '',
        locked,
        lockedNetworkName,
        bodyRendered,
        hasBody: !!(m.body && String(m.body).trim()),
      };
    });
  }

  /**
   * The Drafts tab: every draft in the viewed character's `composerDrafts`
   * list (newest first; a legacy single draft is lifted on read). The GM also
   * sees the drafts of other characters they wrote as, tagged with the name.
   */
  _buildDraftItems() {
    const now = Date.now();
    const nameOf = (aid) => game.actors.get(aid)?.name || null;
    const rowsFor = (a, prefix = '') => readDrafts(a, MODULE_ID).list.map(d => {
      const kind = draftKind(d);
      const ms = Date.parse(d.savedAt || '');
      return {
        draftId: d.id,
        actorId: a.id,
        recipientName: draftRecipientName(d, nameOf) || null,
        subject: `${prefix}${draftLabel(d)}`,
        kind,
        kindLabel: kind === 'reply' ? 'Reply' : kind === 'forward' ? 'Forward' : '',
        age: relativeAge(ms, now),
        savedAt: ms ? formatCyberDate(new Date(ms).toISOString()) : '',
      };
    });

    const items = [];
    const actor = game.actors.get(this.actorId);
    if (actor) items.push(...rowsFor(actor));

    if (game.user.isGM) {
      for (const a of game.actors) {
        if (a.id === this.actorId) continue;
        if (!a.getFlag(MODULE_ID, DRAFTS_FLAG) && !a.getFlag(MODULE_ID, 'composerDraft')) continue;
        items.push(...rowsFor(a, `[${a.name}] `));
      }
    }
    return items;
  }

  /**
   * Build combined shard items list for the Shards tab (Feature 7).
   * Includes actor inventory shards + shards received as message attachments.
   */
  _buildShardItems(allMessages) {
    const MODULE_ID_LOCAL = 'night-city-messenger';
    const items = [];
    const seenIds = new Set();

    // Actor inventory shards
    const actor = game.actors.get(this.actorId);
    if (actor) {
      for (const item of actor.items) {
        const config = item.getFlag(MODULE_ID_LOCAL, 'shardConfig') || item.getFlag(MODULE_ID_LOCAL, 'config');
        if (!config) continue;
        seenIds.add(item.id);
        const messages = game.nightcity?.dataShardService?.getShardMessages?.(item) || [];
        items.push({
          id: item.id,
          uuid: item.uuid,
          name: item.name,
          img: item.img,
          isReceived: false,
          isEncrypted: config.encrypted || false,
          fragmentCount: messages.length,
          fromName: null,
        });
      }
    }

    // Shards received as message attachments
    for (const msg of allMessages) {
      if (!msg.attachments) continue;
      for (const att of msg.attachments) {
        const key = att.itemUuid || att.itemId;
        if (!key || seenIds.has(key)) continue;
        seenIds.add(key);
        // Wherever the shard lives — world, this actor, the SENDER's inventory
        // (see _resolveAttachedShard; a bare id only resolved the first two).
        const item = this._resolveAttachedShard(att);
        if (item) seenIds.add(item.id);
        // The attachment carries the lock state AS SENT; the shard may have been
        // breached since (a player's hack on a world shard now lands via the GM),
        // so read the live item when it is still around.
        const liveCfg = item?.getFlag?.(MODULE_ID_LOCAL, 'config');
        const liveState = item?.getFlag?.(MODULE_ID_LOCAL, 'state');
        const isEncrypted = liveCfg ? (!!liveCfg.encrypted && !liveState?.decrypted) : (att.encrypted || false);
        items.push({
          id: att.itemId || item?.id || '',
          uuid: att.itemUuid || item?.uuid || '',
          name: att.name || item?.name || `Unknown ${T('short')}`,
          img: item?.img || null,
          isReceived: true,
          isEncrypted,
          fragmentCount: null,
          messageId: msg.messageId,
          save: this._shardSaveButton(item),
          // Directory name → stored name → actor label → address (the standing
          // precedence; it used to print the raw actor label).
          fromName: (msg.from || msg.fromActorId || msg.fromContactId)
            ? resolveDisplayName({ contactId: msg.fromContactId, actorId: msg.fromActorId, email: msg.from, storedName: msg.fromName }, msg.from || '')
            : null,
        });
      }
    }

    return items;
  }

  _computeCounts(messages) {
    const counts = {
      total: 0,
      unread: 0,
      sent: 0,
      saved: 0,
      spam: 0,
      trash: 0,
      recovered: 0,
      spamUnread: 0,       // More ▾ wears a badge for these: mail the player has not seen
      recoveredUnread: 0,
    };

    for (const m of messages) {
      if (m.status.deleted) {
        counts.trash++;
        continue;
      }
      if (m.metadata?.recovered) {
        counts.recovered++;
        if (!m.status.read) counts.recoveredUnread++;
        continue;
      }
      if (m.status.spam) {
        counts.spam++;
        if (!m.status.read) counts.spamUnread++;
        continue;
      }
      if (m.status.sent) {
        counts.sent++;
        continue;
      }
      counts.total++;
      if (!m.status.read) counts.unread++;
      if (m.status.saved) counts.saved++;
    }

    return counts;
  }

  /**
   * Build list of characters the current user owns for the identity drawer switcher.
   * @returns {Array<{actorId, name, portrait, initials, email, isActive, avatarColor}>}
   */
  _buildOwnedCharacters() {
    const characters = [];
    const currentUser = game.user;
    if (!currentUser) return characters;

    // Collect actors this user owns
    for (const actor of game.actors) {
      if (!isSelectableCharacter(actor)) continue;
      const isOwner = actor.isOwner && isPlayerCharacter(actor);
      const isGMAll = currentUser.isGM; // GM can see all
      if (!isOwner && !isGMAll) continue;
      // Skip actors without emails (non-messenger actors)
      const email = this.contactRepository?.getActorEmail?.(actor.id) || '';
      if (!email && !currentUser.isGM) continue;

      characters.push({
        actorId: actor.id,
        name: actor.name,
        portrait: actor.img || null,
        initials: getInitials(actor.name || 'Unknown'),
        email,
        isActive: actor.id === this.actorId,
        avatarColor: getAvatarColor(actor.name, null, this._customRoles),
      });
    }
    return characters;
  }

  /**
   * Build list of characters the current user owns for the identity drawer switcher.
   * @returns {Array<{actorId, name, portrait, initials, email, isActive, avatarColor}>}
   */
  _buildOwnedCharacters() {
    const chars = [];
    const seenIds = new Set();

    for (const user of game.users) {
      if (user.id !== game.user.id) continue;
      const actor = user.character;
      if (actor && !seenIds.has(actor.id)) {
        seenIds.add(actor.id);
        chars.push({
          actorId: actor.id,
          name: actor.name,
          portrait: actor.img || null,
          initials: getInitials(actor.name || 'Unknown'),
          email: this.contactRepository?.getActorEmail?.(actor.id) || '',
          isActive: actor.id === this.actorId,
          avatarColor: getAvatarColor(actor.name, null, this._customRoles),
        });
      }
    }

    // Also include any actors this user owns directly
    if (game.user.isGM) {
      // GMs see all player characters
      for (const user of game.users) {
        if ((user.isGM && !isAssistantGM(user)) || !user.character || isHiddenCharacter(user.character.id)) continue;
        const actor = user.character;
        if (!seenIds.has(actor.id)) {
          seenIds.add(actor.id);
          chars.push({
            actorId: actor.id,
            name: actor.name,
            portrait: actor.img || null,
            initials: getInitials(actor.name || 'Unknown'),
            email: this.contactRepository?.getActorEmail?.(actor.id) || '',
            isActive: actor.id === this.actorId,
            avatarColor: getAvatarColor(actor.name, null, this._customRoles),
          });
        }
      }
    }

    return chars;
  }

  // ═══════════════════════════════════════════════════════════
  //  Network Change Detection + Access Granted Transition
  // ═══════════════════════════════════════════════════════════

  /**
   * Handle NETWORK_CHANGED event — detect if viewing a restricted message
   * and show a "Connection Lost" overlay if the required network changed.
   * @param {object} [data] — Event data (may contain oldNetwork, newNetwork)
   */
  _handleNetworkChange(data) {
    // A signal level set on a scene moves nobody by itself (a switch it causes is its own event): only the bars change.
    if (data?.type === 'signal') { if (data.isCurrentScene) this._debouncedRender(); return; }
    const selectedMsg = this._getSelectedMessage();
    const newNet = this._getCurrentNetworkData();
    const oldNet = this._previousNetwork || data?.oldNetwork || newNet;
    this._previousNetwork = newNet;

    // No message selected — just re-render
    if (!selectedMsg) {
      this._debouncedRender();
      return;
    }

    // Check if the selected message is network-restricted via access service
    const viewingActor = this.actorId ? game.actors?.get(this.actorId) : null;
    const accessState = this.messageAccessService?.checkAccess(selectedMsg, viewingActor)
      ?? { canRead: true, restricted: false };

    // If message isn't restricted, just re-render
    if (!accessState.restricted) {
      this._debouncedRender();
      return;
    }

    // If we were on the required network and now we're not, show overlay
    const requiredNet = accessState.requiredNetwork || selectedMsg.network;
    if (oldNet?.id !== newNet?.id && oldNet?.id === requiredNet) {
      this._showNetworkChangedOverlay(oldNet, newNet, selectedMsg);
    } else if (!accessState.canRead) {
      // We're not on the right network at all — show overlay
      const requiredNetData = this.networkService?.getNetwork?.(requiredNet) || { name: requiredNet, id: requiredNet };
      this._showNetworkChangedOverlay(requiredNetData, newNet, selectedMsg);
    } else {
      this._debouncedRender();
    }
  }

  /**
   * Show the "Connection Lost" overlay in the detail panel.
   * @param {object} oldNet — Previous network data
   * @param {object} newNet — New current network data
   * @param {object} msg — The restricted message being viewed
   */
  _showNetworkChangedOverlay(oldNet, newNet, msg) {
    const html = this.element;
    const detailPanel = html?.querySelector('.ncm-viewer__detail-panel');
    if (!detailPanel) { this._debouncedRender(); return; }

    const oldName = oldNet?.name || 'Unknown';
    const oldIcon = oldNet?.theme?.icon || 'fa-wifi';
    const newName = newNet?.name || 'Unknown';
    const newIcon = newNet?.theme?.icon || 'fa-wifi';

    // Remove any existing overlay
    detailPanel.querySelector('.ncm-net-changed')?.remove();

    const overlay = document.createElement('div');
    overlay.className = 'ncm-net-changed';
    overlay.innerHTML = `
      <div class="ncm-net-changed__bg"></div>
      <div class="ncm-net-changed__grain"></div>
      <div class="ncm-net-changed__flash"></div>
      <div class="ncm-net-changed__center">
        <i class="fas fa-link-slash ncm-net-changed__icon"></i>
        <div class="ncm-net-changed__title">Connection Lost</div>
        <div class="ncm-net-changed__sub">
          Network changed. Your connection to <strong>${oldName}</strong> was interrupted.<br>
          Re-authenticate or return to the inbox.
        </div>
        <div class="ncm-net-changed__nets">
          <div class="ncm-net-changed__pill ncm-net-changed__pill--old">
            <i class="fas ${oldIcon}"></i> ${oldName.toUpperCase()}
          </div>
          <i class="fas fa-arrow-right ncm-net-changed__arrow"></i>
          <div class="ncm-net-changed__pill ncm-net-changed__pill--new">
            <i class="fas ${newIcon}"></i> ${newName.toUpperCase()}
          </div>
        </div>
        <div class="ncm-net-changed__actions">
          <button class="ncm-btn ncm-btn--secondary" data-action="reconnect-network"
                  data-network-id="${oldNet?.id || ''}">
            <i class="fas fa-plug-circle-bolt"></i> Reconnect to ${oldName}
          </button>
          <button class="ncm-btn ncm-btn--ghost" data-action="dismiss-net-changed">
            <i class="fas fa-arrow-left"></i> Back to Inbox
          </button>
        </div>
      </div>
    `;

    detailPanel.style.position = 'relative';
    detailPanel.appendChild(overlay);
    this.soundService?.play?.('disconnect');

    // Trigger animation
    requestAnimationFrame(() => overlay.classList.add('ncm-net-changed--active'));
  }

  /**
   * Play the Access Granted transition overlay.
   * Used after successful network auth, bypass, or lockout expiry.
   * Green scanline, lock icon, loading bar — then auto-dismiss and re-render.
   * @param {string} [sub] — Optional subtitle text
   * @returns {Promise<void>}
   */
  async _playAccessGrantedTransition(sub) {
    const html = this.element;
    const detailPanel = html?.querySelector('.ncm-viewer__detail-panel');
    if (!detailPanel) return;

    const overlay = document.createElement('div');
    overlay.className = 'ncm-access-granted';
    overlay.innerHTML = `
      <div class="ncm-access-granted__bg"></div>
      <div class="ncm-access-granted__glow"></div>
      <div class="ncm-access-granted__scan"></div>
      <div class="ncm-access-granted__center">
        <div class="ncm-access-granted__ring">
          <i class="fas fa-lock-open ncm-access-granted__icon"></i>
        </div>
        <div class="ncm-access-granted__title">Access Granted</div>
        <div class="ncm-access-granted__sub">${sub || 'Authentication verified — loading message content...'}</div>
        <div class="ncm-access-granted__load">
          <div class="ncm-access-granted__load-bar"></div>
        </div>
      </div>
    `;

    detailPanel.style.position = 'relative';
    detailPanel.appendChild(overlay);
    this.soundService?.play?.('login-success');

    requestAnimationFrame(() => overlay.classList.add('ncm-access-granted--active'));

    // Auto-dismiss — fast, don't stack delay on top of previous animations
    await new Promise(r => setTimeout(r, 1200));
    overlay.style.transition = 'opacity 0.3s';
    overlay.style.opacity = '0';
    await new Promise(r => setTimeout(r, 300));
    overlay.remove();
  }

  // ═══════════════════════════════════════════════════════════
  //  Message Reveal Transitions
  //  Played between animation result dismiss and re-render.
  //  Injected into .ncm-viewer__detail-panel, then render()
  //  naturally replaces it with the message content.
  // ═══════════════════════════════════════════════════════════

  /**
   * Play BLACK ICE hit effect — screen shake, red flash, floating damage number.
   * Used when a decrypt attempt triggers BLACK ICE retaliation.
   * @param {number} damage — Damage dealt
   */
  _playBlackICEHit(damage) {
    const el = this.element;
    if (!el) return;

    // Screen shake
    el.classList.add('ncm-black-ice-hit');

    // Floating damage number
    const dmgEl = document.createElement('div');
    dmgEl.className = 'ncm-viewer__damage-float';
    dmgEl.textContent = `-${damage}`;
    const detailPanel = el.querySelector('.ncm-viewer__detail-panel') || el;
    detailPanel.style.position = 'relative';
    detailPanel.appendChild(dmgEl);

    this.soundService?.play?.('black-ice');

    setTimeout(() => {
      el.classList.remove('ncm-black-ice-hit');
      dmgEl.remove();
    }, 1000);
  }

  /**
   * Play a success reveal transition in the detail panel.
   * Two variants:
   *   'decrypt' — Green scanline sweep, lock shatters, hex rain dissolves
   *   'signal'  — Cyan frequency lock, waveform resolves, static clears
   *
   * @param {'decrypt'|'signal'} type — Transition variant
   * @param {object} [opts] — Display data
   * @param {string} [opts.title] — Override title text
   * @param {string} [opts.sub] — Override subtitle
   * @returns {Promise<void>} — Resolves when animation completes
   */
  async _playMessageRevealTransition(type, opts = {}) {
    const html = this.element;
    const detailPanel = html?.querySelector('.ncm-viewer__detail-panel');
    if (!detailPanel) return;

    const isDecrypt = type === 'decrypt';
    const color = isDecrypt ? '#00ff41' : '#00D4E6';
    const rgb = isDecrypt ? '0,255,65' : '0,212,230';
    const icon = isDecrypt ? 'fa-lock-open' : 'fa-signal';
    const title = opts.title || (isDecrypt ? 'ACCESS GRANTED' : 'SIGNAL LOCKED');
    const sub = opts.sub || (isDecrypt ? 'Decryption complete — loading message...' : 'Signal restored — loading clean transmission...');

    const overlay = document.createElement('div');
    overlay.className = 'ncm-reveal';
    overlay.setAttribute('data-variant', type);
    overlay.innerHTML = `
      <div class="ncm-reveal__bg" style="--reveal-rgb:${rgb};--reveal-color:${color};"></div>
      <div class="ncm-reveal__scanline" style="--reveal-color:${color};"></div>
      ${isDecrypt ? `
        <div class="ncm-reveal__hex-rain">
          ${Array.from({length: 40}, () => `<span class="ncm-reveal__hex-char" style="left:${Math.random()*100}%;animation-delay:${Math.random()*0.8}s;animation-duration:${0.8+Math.random()*0.6}s;">${'0123456789ABCDEF'[Math.floor(Math.random()*16)]}</span>`).join('')}
        </div>
      ` : `
        <div class="ncm-reveal__static-clear"></div>
      `}
      <div class="ncm-reveal__center">
        <div class="ncm-reveal__icon-ring" style="--reveal-color:${color};--reveal-rgb:${rgb};">
          <i class="fas ${icon} ncm-reveal__icon"></i>
        </div>
        <div class="ncm-reveal__title" style="color:${color};">${title}</div>
        <div class="ncm-reveal__sub">${sub}</div>
        <div class="ncm-reveal__loading">
          <div class="ncm-reveal__loading-bar" style="--reveal-color:${color};"></div>
        </div>
      </div>
    `;

    // Inject overlay into detail panel
    detailPanel.style.position = 'relative';
    detailPanel.appendChild(overlay);

    // Force reflow then trigger animations
    overlay.offsetHeight; // eslint-disable-line no-unused-expressions
    overlay.classList.add('ncm-reveal--active');

    // Wait for transition duration
    await new Promise(r => setTimeout(r, 1400));

    // Fade out
    overlay.classList.add('ncm-reveal--exit');
    await new Promise(r => setTimeout(r, 300));

    overlay.remove();
  }

  // ═══════════════════════════════════════════════════════════
  //  Skill + Luck Selection Dialog
  //  Reusable for decryption and signal reconstruction.
  //  Same visual pattern as shard _showHackDialog but adapted
  //  for message operations (no BLACK ICE danger zone).
  // ═══════════════════════════════════════════════════════════

  /**
   * Show a themed skill/luck selection dialog before a message operation.
   * @param {object} opts
   * @param {string} opts.title       — Dialog title
   * @param {string} opts.icon        — FontAwesome icon class
   * @param {string} opts.color       — Accent color hex
   * @param {string} [opts.subtitle]  — Description line
   * @param {Array}  opts.skills      — Skill objects from SkillService.getAvailableSkills()
   * @param {number} opts.dc          — Difficulty value
   * @param {number} opts.availableLuck — Actor's current luck points
   * @param {string} opts.actorName   — Actor display name
   * @param {string} [opts.executeLabel] — Button label (default 'Execute')
   * @param {string} [opts.executeIcon]  — Button icon (default 'fas fa-bolt')
   * @returns {Promise<{skill:string, luck:number, total:number}|null>} — null if cancelled
   */
  async _showMessageSkillDialog(opts) {
    let selectedSkill = null;
    let selectedTotal = 0;
    let luckSpend = 0;
    let cancelled = true;

    const calcOdds = (total, luck, dc) => d10Odds(total + luck, dc).pct;

    // Skill list
    const skillRows = (opts.skills || []).map(s => {
      return `<button type="button" class="ncm-hd-skill-btn" data-skill="${s.name}" data-total="${s.total}" data-stat="${s.stat}">
        <div class="ncm-hd-skill-check"><i class="fas fa-check"></i></div>
        <span class="ncm-hd-skill-name">${s.name}</span>
        <span class="ncm-hd-skill-detail">${s.stat} ${s.total} + 1d10</span>
        <span class="ncm-hd-skill-total">${s.total}</span>
      </button>`;
    }).join('');

    const skillListHTML = skillRows
      ? `<div class="ncm-hd-section-label"><i class="fas fa-crosshairs"></i> SELECT SKILL</div>
         <div class="ncm-hd-skill-list">${skillRows}</div>`
      : '';

    // Luck gauge
    const maxLuck = opts.availableLuck || 0;
    let luckHTML = '';
    if (maxLuck > 0) {
      const segs = Array.from({ length: maxLuck }, (_, i) =>
        `<div class="ncm-hd-luck-seg" data-seg="${i}"></div>`
      ).join('');
      luckHTML = `
        <div class="ncm-hd-section-label"><i class="fas fa-clover"></i> LUCK BOOST <span class="ncm-hd-luck-avail">Available: ${maxLuck}</span></div>
        <div class="ncm-hd-luck-row">
          <button type="button" class="ncm-hd-luck-adj" data-adj="-1">&minus;</button>
          <div class="ncm-hd-luck-gauge">${segs}</div>
          <button type="button" class="ncm-hd-luck-adj" data-adj="+1">+</button>
          <span class="ncm-hd-luck-val ncm-hd-luck-val--zero">0</span>
        </div>`;
    } else {
      luckHTML = `<div class="ncm-hd-section-label" style="opacity:0.4;"><i class="fas fa-clover"></i> NO LUCK AVAILABLE</div>`;
    }

    // Odds gauge
    const oddsHTML = `
      <div class="ncm-hd-odds">
        <div class="ncm-hd-odds-header">
          <span class="ncm-hd-odds-label">Success Probability</span>
          <span class="ncm-hd-odds-pct" data-odds-pct>—</span>
        </div>
        <div class="ncm-hd-odds-track">
          <div class="ncm-hd-odds-fill" data-odds-fill style="width:0%;"></div>
        </div>
      </div>
      <div class="ncm-hd-breakdown" data-breakdown>Select a skill...</div>`;

    // BLACK ICE danger zone
    const isBlackICE = opts.isBlackICE || false;
    const ice = opts.iceInfo;
    let dangerHTML = '';
    if (isBlackICE && ice) {
      const iceImgHTML = ice.img
        ? `<img src="${ice.img}" alt="${ice.name}" class="ncm-hd-danger-portrait" />`
        : `<div class="ncm-hd-danger-icon"><i class="fas fa-radiation"></i></div>`;
      const iceClassHTML = ice.class ? `<span class="ncm-hd-danger-class">${ice.class}</span>` : '';
      const formulaLabel = ice.formula || (opts.encryptionType === 'RED_ICE' ? '5d6' : '3d6');
      dangerHTML = `
      <div class="ncm-hd-danger">
        ${iceImgHTML}
        <div class="ncm-hd-danger-text">
          <div class="ncm-hd-danger-label">${ice.name} — Lethal Countermeasures ${iceClassHTML}</div>
          <div class="ncm-hd-danger-sub">Failure deals <strong>${formulaLabel}</strong> damage directly.</div>
        </div>
      </div>`;
    }

    const content = `
      <div class="ncm-hd-body">
        <div class="ncm-hd-header">
          <div class="ncm-hd-icon" style="color:${opts.color || 'var(--ncm-secondary)'};">
            <i class="${opts.icon || 'fas fa-bolt'}"></i>
          </div>
          ${opts.subtitle ? `<div class="ncm-hd-subtitle">${opts.subtitle}</div>` : ''}
        </div>
        ${dangerHTML}
        ${skillListHTML}
        ${luckHTML}
        ${oddsHTML}
      </div>`;

    const themeClass = isBlackICE ? 'ncm-hd-theme-black'
      : opts.color === '#f7c948' || opts.color === 'var(--ncm-accent)' || opts.color === '#F0C55B'
        ? 'ncm-hd-theme-gold'
      : opts.color === '#FBBF24' ? 'ncm-hd-theme-gold'
      : 'ncm-hd-theme-cyan';

    await new Promise(resolve => {
      const d = playerDialog({
        title: opts.title || 'Skill Check',
        content,
        buttons: {
          execute: {
            icon: `<i class="${opts.executeIcon || 'fas fa-bolt'}"></i>`,
            label: opts.executeLabel || 'Execute',
            callback: () => { cancelled = false; },
          },
          cancel: {
            icon: '<i class="fas fa-times"></i>',
            label: 'Abort',
            callback: () => {},
          },
        },
        default: 'cancel',
        close: () => resolve(),
        render: html => {
          const jq = html.closest ? html : $(html);
          const body = jq.find('.ncm-hd-body').length ? jq : jq.parent();

          const updateAll = () => {
            const odds = selectedSkill ? calcOdds(selectedTotal, luckSpend, opts.dc) : 0;
            const cls = odds >= 60 ? 'high' : odds >= 30 ? 'mid' : 'low';
            body.find('[data-odds-pct]').text(selectedSkill ? odds + '%' : '—')
              .removeClass('high mid low').addClass(cls);
            body.find('[data-odds-fill]').css('width', (selectedSkill ? odds : 0) + '%')
              .removeClass('high mid low').addClass(cls);

            const bd = body.find('[data-breakdown]');
            if (!selectedSkill) {
              bd.html('Select a skill...');
            } else {
              let p = `<span class="ncm-hd-val">${selectedTotal}</span> <span class="ncm-hd-op">+</span> <span class="ncm-hd-die">1d10</span>`;
              if (luckSpend > 0) p += ` <span class="ncm-hd-op">+</span> <span class="ncm-hd-luck-color">${luckSpend} LUCK</span>`;
              p += ` <span class="ncm-hd-op" style="margin:0 4px;">vs</span> <span class="ncm-hd-vs">DV ${opts.dc}</span>`;
              bd.html(p);
            }

            const execBtn = body.closest('.dialog').find('button[data-button="execute"]');
            execBtn.prop('disabled', !selectedSkill).toggleClass('ncm-hd-btn--disabled', !selectedSkill);
          };

          // Skill selection
          body.find('.ncm-hd-skill-btn').on('click', function () {
            selectedSkill = this.dataset.skill;
            selectedTotal = parseInt(this.dataset.total) || 0;
            body.find('.ncm-hd-skill-btn').removeClass('ncm-hd-skill-btn--selected');
            $(this).addClass('ncm-hd-skill-btn--selected');
            updateAll();
          });

          // Luck adjustment
          body.find('.ncm-hd-luck-adj').on('click', function () {
            luckSpend = Math.max(0, Math.min(maxLuck, luckSpend + parseInt(this.dataset.adj)));
            body.find('.ncm-hd-luck-val').text(luckSpend)
              .toggleClass('ncm-hd-luck-val--zero', luckSpend === 0);
            body.find('.ncm-hd-luck-seg').each(function (i) {
              $(this).toggleClass('ncm-hd-luck-seg--filled', i < luckSpend);
            });
            updateAll();
          });

          // Disable execute until skill selected
          body.closest('.dialog').find('button[data-button="execute"]')
            .prop('disabled', true).addClass('ncm-hd-btn--disabled');
        },
      }, { classes: ['dialog', 'ncm-hack-dialog', themeClass], width: 360 });
      d.render(true);
    });

    if (cancelled || !selectedSkill) return null;
    return { skill: selectedSkill, luck: luckSpend, total: selectedTotal };
  }

  async close(options) {
    this._hmenuOff?.(); this._hmenuOff = null;
    // After-read self-destruct: closing the viewer erases the open message.
    if (this.selectedMessageId) {
      await this._destroyAfterReadIfNeeded(this.selectedMessageId);
    }
    if (this._destructTimer) clearInterval(this._destructTimer);
    if (this._destructFillTimer) clearInterval(this._destructFillTimer);
    if (this._clockInterval) clearInterval(this._clockInterval);
    if (this._lockoutTimer) clearInterval(this._lockoutTimer);
    if (this._traceTimer) clearInterval(this._traceTimer);
    // Ambient strip animations
    if (this._ambientIntervals) {
      this._ambientIntervals.forEach(id => clearInterval(id));
      this._ambientIntervals = [];
    }
    if (this._ambientRAF) cancelAnimationFrame(this._ambientRAF);
    // Remove global keyboard listener
    if (this._boundKeydown) {
      document.removeEventListener('keydown', this._boundKeydown);
      this._boundKeydown = null;
      this._keydownBound = false;
    }
    return super.close(options);
  }
}

// ═══════════════════════════════════════════════════════════
//  Click actions — data-action → handler (stage 2, step 12)
// ═══════════════════════════════════════════════════════════
// The viewer's one delegated click listener (_onDelegatedClick) looks the clicked element's data-action up here and
// calls the entry with `this` = the viewer and (target, messageId): the [data-action] element and the id of the
// message it sits in. Each body is the old switch case, moved verbatim (a `break` became `return`). A new button:
// add its entry here — dev/tools/sims/test-viewer-actions.mjs fails on a data-action in the viewer's templates with no
// entry. 'calls-*' actions go to callsTab.js before this table is consulted.
const VIEWER_ACTIONS = {
  // ── Navigation ──
  'select-message': async function (target, messageId) {
    if (this.selectMode && SELECTABLE_FILTERS.has(this.currentFilter)) { this._toggleBulk(messageId, { range: !!this._clickEvent?.shiftKey }); return; }
    this._selectMessage(messageId);
  },
  'open-conversation': async function (target, messageId) {
    this.selectedMessageId = null;
    this.selectedConversationId = target.dataset.conversationId;
    this.render();
  },
  'new-conversation': async function (target, messageId) {
    const gm = !!game.user?.isGM;
    const id = await startConversationDialog({ host: this.element.querySelector('.ncm-viewer') || this.element, actorId: this.actorId, gm });
    if (!id) return;
    if (gm) {
      // Follow who the GM joined as, into their inbox.
      const svc = game.nightcity.conversationService;
      const conv = svc.get(id);
      const starter = conv?.members.find((m) => m.key === conv.starterKey);
      const owner = starter ? svc.inboxOwnerOf(starter) : null;
      if (!owner) { game.nightcity.openAdminTab?.('messages', { select: `conv:${id}` }); return; }
      this.actorId = owner;
      this.currentPage = 1;
    }
    this.selectedMessageId = null;
    this.selectedConversationId = id;
    this.render();
  },
  'mobile-back': async function (target, messageId) {
    // Single-column (narrow) mode — return from the open message to the list.
    this.selectedConversationId = null;
    this.selectedMessageId = null;
    this._threadExpanded = false;
    this.render();
  },
  'set-filter': async function (target, messageId) {
    this._setFilter(target.dataset.filter);
  },
  'set-env-filter': async function (target, messageId) {
    this._setEnvFilter(target.dataset.f);
  },
  'set-sort': async function (target, messageId) {
    this._setSort(target.dataset.sort);
  },
  'toggle-hmenu': async function (target, messageId) {
    this._toggleHeaderMenu(target);
  },
  'toggle-sort-dropdown': async function (target, messageId) {
    this._toggleDropdown('.ncm-sort-dropdown', target);
  },
  'toggleNetworkSelector': async function (target, messageId) {
    this._toggleNetworkSelector(target);
  },
  'selectNetwork': async function (target, messageId) {
    this._onSelectNetwork(target.dataset.networkId);
  },
  'prev-page': async function (target, messageId) {
    this._setPage(this.currentPage - 1);
  },
  'next-page': async function (target, messageId) {
    this._setPage(this.currentPage + 1);
  },
  // ── Message Actions ──
  'reply-message': async function (target, messageId) {
    this._replyToMessage(messageId);
  },
  'dial-number': async function (target, messageId) {
    const st = callsState(this);
    st.view = 'main'; st.dial = target.dataset.number || '';
    this.currentFilter = 'calls';
    return this.render();
  },
  'call-sender': async function (target, messageId) {
    if (target.dataset.number) game.nightcity?.placeCall?.(target.dataset.number, { actorId: this.actorId });
  },
  'reply-all-message': async function (target, messageId) {
    this._replyToMessage(messageId, { all: true });
  },
  'forward-message': async function (target, messageId) {
    this._forwardMessage(messageId);
  },
  'delete-message': async function (target, messageId) {
    this._deleteMessage(messageId);
  },
  'save-message': async function (target, messageId) {
    this._toggleSave(messageId);
  },
  'mark-unread': async function (target, messageId) {
    this._markUnread(messageId);
  },
  'mark-spam': async function (target, messageId) {
    this._markSpam(messageId);
  },
  'copy-to-terminal': async function (target, messageId) {
    this._copyToTerminal();
  },
  'share-to-chat': async function (target, messageId) {
    this._shareToChat(messageId);
  },
  'empty-trash': async function (target, messageId) {
    this._emptyTrash();
  },
  'empty-spam': async function (target, messageId) {
    this._emptySpam();
  },
  'permanent-delete': async function (target, messageId) {
    this._permanentDelete(messageId);
  },
  'restore-message': async function (target, messageId) {
    this._restoreMessage(messageId);
  },
  // ── Quick Reply ──
  'send-reply': async function (target, messageId) {
    this._sendCustomReply();
  },
  'trace-anon': async function (target, messageId) {
    this._traceAnonSender(target.dataset.messageId || this.selectedMessageId);
  },
  // ── Typed content (shared registry — recovered files) ──
  'credToggleSecret': async function (target, messageId) {
    toggleSecretReveal(target);
  },
  'syslogFilter': async function (target, messageId) {
    applySyslogFilter(target);
  },
  'galleryView': async function (target, messageId) {
    openGalleryImage(target, { host: this.element });
  },
  'claimEddies': async function (target, messageId) {
    this._claimTypedEddies(target);
  },
  'crackCred': async function (target, messageId) {
    this._crackTypedCred(target);
  },
  'contentUnlock': async function (target, messageId) {
    this._unlockTypedContent(target);
  },
  'camAction': async function (target, messageId) {
    this._camTypedAction(target);
  },
  'goToScene': async function (target, messageId) {
    this._goToTypedScene(target);
  },
  'schemLockToggle': async function (target, messageId) {
    this._toggleTypedSchemLock(target);
  },
  'deployMalware': async function (target, messageId) {
    this._deployTypedMalware(target);
  },
  'executePayload': async function (target, messageId) {
    this._executeTypedPayload(target);
  },
  'payloadKill': async function (target, messageId) {
    this._killTypedPayload(target);
  },
  'payloadSniff': async function (target, messageId) {
    this._sniffTypedPayload(target);
  },
  'siphonFunds': async function (target, messageId) {
    this._siphonTypedFunds(target);
  },
  // ── Compose ──
  'compose-new': async function (target, messageId) {
    game.nightcity?.composeMessage?.({ fromActorId: this.actorId });
  },
  // ── Encryption (original) ──
  // ── Network Access Bypass ──
  'gm-force-reveal': async function (target, messageId) {
    this._gmForceReveal(target.dataset.messageId);
  },
  // ── Network Restricted: Connect CTA → opens auth dialog ──
  'connect-network': async function (target, messageId) {
    this._connectToRestrictedNetwork(target.dataset.networkId);
  },
  // ── Network Changed: Reconnect to old network ──
  'reconnect-network': async function (target, messageId) {
    this._connectToRestrictedNetwork(target.dataset.networkId);
    // Remove the overlay
    target.closest('.ncm-net-changed')?.remove();
  },
  // ── Network Changed: Dismiss and go back to inbox ──
  'dismiss-net-changed': async function (target, messageId) {
    target.closest('.ncm-net-changed')?.remove();
    this.selectedMessageId = null;
    this.render();
  },
  // ── Encrypted: Attempt Decryption (redesigned CTA) ──
  'attempt-decrypt': async function (target, messageId) {
    this._decryptMessage(target.dataset.messageId);
  },
  // ── GM: Reset Lockout Timer ──
  'gm-reset-lockout': async function (target, messageId) {
    this._gmResetLockout(target.dataset.messageId);
  },
  // ── Malware Actions ──
  'quarantine-malware': async function (target, messageId) {
    this._quarantineMalware(target.dataset.messageId);
  },
  'analyze-malware': async function (target, messageId) {
    this._analyzeMalware(target.dataset.messageId);
  },
  // ── WP-5: Signal Reconstruction ──
  'reconstruct-signal': async function (target, messageId) {
    this._reconstructSignal(target.dataset.messageId);
  },
  // ── Feature 1: Eddies Claim ──
  'claim-eddies': async function (target, messageId) {
    this._claimEddies(target.dataset.messageId, parseInt(target.dataset.amount));
  },
  // ── Feature 2: Encrypted Block Decrypt ──
  'decrypt-block': async function (target, messageId) {
    this._decryptBlock(target.dataset.blockKey);
  },
  // ── Feature 6: Scheduled Messages ──
  'cancel-scheduled': async function (target, messageId) {
    this._cancelScheduled(target.dataset.scheduleId);
  },
  'edit-scheduled': async function (target, messageId) {
    this._editScheduled(target.dataset.scheduleId);
  },
  // ── Feature 7: Data Shards ──
  'open-shard': async function (target, messageId) {
    const host = target.closest('[data-item-id]');
    this._openShard(host?.dataset.itemId, host?.dataset.itemUuid);
  },
  'save-shard': async function (target, messageId) {
    const host = target.closest('[data-item-id]');
    await this._saveShard(host?.dataset.itemId, host?.dataset.itemUuid, messageId || host?.dataset.shardMessage, target);
  },
  'filter-shards': async function (target, messageId) {
    this._filterShards(target.dataset.shardFilter, target);
  },
  // ── Drafts ──
  'open-draft': async function (target, messageId) {
    const row = target.closest('[data-draft-id]');
    this._openDraft(row?.dataset.actorId, row?.dataset.draftId);
  },
  'delete-draft': async function (target, messageId) {
    const row = target.closest('[data-draft-id]');
    this._deleteDraft(row?.dataset.actorId, row?.dataset.draftId);
  },
  // ── Sprint 2B: Attachment Actions ──
  'breach-attachment': async function (target, messageId) {
    this._breachAttachment(messageId, target.dataset.attachmentIndex);
  },
  'gm-force-breach': async function (target, messageId) {
    this._gmForceBreachAttachment(messageId, target.dataset.attachmentIndex);
  },
  'open-attachment': async function (target, messageId) {
    this._openAttachment(messageId, target.dataset.attachmentIndex);
  },
  // ── Quick Wins: Add Contact from message ──
  // ── Bulk Actions ──
  'bulk-mark-read': async function (target, messageId) {
    this._bulkMarkRead();
  },
  'bulk-delete': async function (target, messageId) {
    this._bulkDelete();
  },
  'toggle-select': async function (target, messageId) {
    this._toggleSelectMode();
  },
  'bulk-select-all': async function (target, messageId) {
    this._bulkSelectAll();
  },
  'bulk-not-spam': async function (target, messageId) {
    this._bulkNotSpam();
  },
  'bulk-restore': async function (target, messageId) {
    this._bulkRestore();
  },
  'bulk-delete-forever': async function (target, messageId) {
    this._bulkDeleteForever();
  },
  'trash-undo': async function (target, messageId) {
    this._undoTrash();
  },
  'trash-note-close': async function (target, messageId) {
    this._trashNote = null;
    this.render();
  },
  'bulk-mark-spam': async function (target, messageId) {
    this._bulkMarkSpam();
  },
  // ── Layout ──
  'toggle-density-dropdown': async function (target, messageId) {
    this._toggleDropdown('.ncm-density-dropdown', target);
  },
  'set-density': async function (target, messageId) {
    this._setDensity(target.dataset.density);
  },
  // ── Settings / Preferences ──
  'open-settings': async function (target, messageId) {
    game.nightcity?.openThemeCustomizer?.();
  },
  // ── v3.2: Identity Drawer ──
  'toggle-identity-drawer': async function (target, messageId) {
    this._toggleIdentityDrawer();
  },
  'close-identity-drawer': async function (target, messageId) {
    this._closeIdentityDrawer();
  },
  're-login': async function (target, messageId) {
    game.nightcity?.reLogin?.();
  },
  'set-send-identity': async function (target, messageId) {
    await this._setSendIdentity(target.dataset.contactId || '');
  },
  'open-player-guide': async function (target, messageId) {
    openGuide('player');
  },
  // ── v3.2: Primary Tab Navigation ──
  'set-primary-tab': async function (target, messageId) {
    const tab = target.dataset.tab;
    const tabFilterMap = { messages: 'inbox', calls: 'calls', shards: 'shards' };
    const newFilter = tabFilterMap[tab] || 'inbox';

    // Determine slide direction based on tab order
    const TAB_ORDER = ['messages', 'calls', 'shards'];
    const oldTab = getPrimaryTab(this.currentFilter);
    const oldIndex = TAB_ORDER.indexOf(oldTab);
    const newIndex = TAB_ORDER.indexOf(tab);
    if (tab === oldTab) return; // Same tab, no-op

    const goingRight = newIndex > oldIndex;

    // Animate current pills out
    const track = this.element?.querySelector('.ncm-viewer__pills-track');
    if (track) {
      track.classList.add(goingRight ? 'ncm-viewer__pills-track--exit-left' : 'ncm-viewer__pills-track--exit-right');
      // After exit animation, render with new content and slide in
      this._pillsSlideFrom = goingRight ? 'right' : 'left';
      setTimeout(() => this._setFilter(newFilter), 200);
    } else {
      // No track element (e.g. scheduled/drafts tabs) — just switch immediately
      this._setFilter(newFilter);
    }
  },
  // ── v3.2: Header Actions ──
  'open-contacts': async function (target, messageId) {
    const contactActorId = this.actorId || game.user?.character?.id;
    if (!contactActorId) {
      ncmNotify.warn('NCM | No character assigned. Cannot open contacts.');
      return;
    }
    game.nightcity?.openContacts?.(contactActorId);
  },
  'open-encoder': async function (target, messageId) {
    // The Agent can be switched between characters, and the Encoder writes to
    // whoever it is handed — so it must be the character this Agent is open
    // as, never the remembered operator (which would encode as the last one).
    game.nightcity?.openEncoder?.({ actor: game.actors?.get(this.actorId) || null });
  },
  'open-admin': async function (target, messageId) {
    game.nightcity?.openAdmin?.();
  },
  'mark-all-read': async function (target, messageId) {
    if (!this.actorId) return;
    { const cs = game.nightcity?.conversationService; if (cs?.enabled) for (const c of cs.all()) { const me = cs.meIn(c, this.actorId); if (me) cs.markRead(c.id, me.key, c.lastSeq); } }
    const res = await this.messageService?.markAllAsRead?.(this.actorId);
    if (res?.success) {
      if (res.count > 0) {
        ncmNotify.info(`NCM | Marked ${res.count} message${res.count === 1 ? '' : 's'} as read.`);
      }
      game.nightcity?.notificationService?.refreshBadge?.();
      this.render(false);
    } else if (res?.error) {
      ncmNotify.warn(`NCM | Mark all as read failed: ${res.error}`);
    }
  },
  'toggle-list-panel': async function (target, messageId) {
    this._toggleListPanel();
  },
  // ── v3.2: Character Switcher ──
  'switch-character': async function (target, messageId) {
    const newActorId = target.closest('[data-actor-id]')?.dataset.actorId;
    if (newActorId && game.user.isGM) this._rememberInbox(newActorId);
    if (newActorId && newActorId !== this.actorId) {
      this.actorId = newActorId;
      this.selectedMessageId = null;
      this.selectedConversationId = null;
      this.currentPage = 1;
      this._closeIdentityDrawer();
      this.render(true);
    }
  },
  // ── v3.2: Email Save ──
  'change-identity': async function (target, messageId) {
    const actor = game.actors.get(this.actorId);
    if (!actor) return;
    const emailService = game.nightcity?.emailService;
    if (!emailService) return;

    // If actor has an email, warn about burn first
    const currentEmail = emailService.getEmail(actor);
    if (currentEmail) {
      const confirmed = await new Promise(resolve => {
        playerDialog({
          title: 'Edit NET Identity',
          content: `<div class="ncm-burn-dialog">
                <div class="ncm-burn-dialog__heading">Change Your Identity</div>
                <div class="ncm-burn-dialog__sub">Changing your email will permanently burn your current identity. All past messages from this address will show as [BURNED].</div>
                <div class="ncm-burn-dialog__warning">
                  <i class="fas fa-triangle-exclamation ncm-burn-dialog__warning-icon"></i>
                  <div class="ncm-burn-dialog__warning-text">Your current identity <strong>${escapeHtml(currentEmail)}</strong> will be permanently burned. This cannot be undone.</div>
                </div>
                ${this._sendAsChoices().length ? '<div class="ncm-burn-dialog__sub">Only want to send from one of your other addresses? Cancel, and pick it under Sending as.</div>' : ''}
                <div class="ncm-burn-dialog__current">
                  <div class="ncm-burn-dialog__current-label">Current Identity (will be burned)</div>
                  <div class="ncm-burn-dialog__current-email">${escapeHtml(currentEmail)}</div>
                </div>
                <div class="ncm-burn-dialog__consequences">
                  <div class="ncm-burn-dialog__consequence"><i class="fas fa-check ncm-burn-dialog__consequence-ok"></i> Existing messages preserved in all inboxes</div>
                  <div class="ncm-burn-dialog__consequence"><i class="fas fa-check ncm-burn-dialog__consequence-ok"></i> Old messages show sender as [BURNED]</div>
                  <div class="ncm-burn-dialog__consequence"><i class="fas fa-xmark ncm-burn-dialog__consequence-bad"></i> Cannot send or receive until re-registered</div>
                  <div class="ncm-burn-dialog__consequence ncm-burn-dialog__consequence--last"><i class="fas fa-xmark ncm-burn-dialog__consequence-bad"></i> Old handle may be claimed by another agent</div>
                </div>
              </div>`,
          buttons: {
            burn: {
              icon: '<i class="fas fa-fire"></i>',
              label: 'Burn & Re-register',
              callback: () => resolve(true),
            },
            cancel: {
              icon: '<i class="fas fa-times"></i>',
              label: 'Cancel',
              callback: () => resolve(false),
            },
          },
          default: 'cancel',
          close: () => resolve(false),
        }, {
          classes: ['ncm-app', 'ncm-burn-confirm'],
          width: 440,
        }).render(true);
      });
      if (!confirmed) return;

      // Burn current identity
      await emailService.burnEmail(actor, 'manual');
      ncmNotify.info(`NCM | Identity burned: ${currentEmail}`);
    }

    // Launch setup flow for re-registration
    const newEmail = await game.nightcity.openEmailSetup(actor);
    if (newEmail) {
      ncmNotify.info(`NCM | New identity registered: ${newEmail}`);
    }
    this.render();
  },
  // ── v3.2: Date Picker ──
  'open-date-picker': async function (target, messageId) {
    const { DateRangePicker } = await import('../components/DateRangePicker.js');
    DateRangePicker.open({
      from: this._dateRangeFrom || null,
      to: this._dateRangeTo || null,
      onApply: (from, to) => {
        this._dateRangeFrom = from;
        this._dateRangeTo = to;
        this.currentPage = 1;
        this.render();
      },
      onClear: () => {
        this._dateRangeFrom = null;
        this._dateRangeTo = null;
        this.currentPage = 1;
        this.render();
      },
    });
  },
  // ── v3.2: Filter Dropdown ──
  'toggle-filter-dropdown': async function (target, messageId) {
    // Toggle inline filter dropdown (same pattern as sort dropdown)
    const existing = this.element?.querySelector('.ncm-filter-dropdown');
    if (existing && !existing.classList.contains('ncm-hidden')) {
      existing.classList.add('ncm-hidden');
      return;
    }

    // Build dynamic content
    const networks = [...new Set(
      (await this._loadMessages()).map(m => m.network).filter(Boolean)
    )].sort();

    const container = target.closest('.ncm-viewer__filter-trigger');
    let dropdown = container?.querySelector('.ncm-filter-dropdown');
    if (!dropdown) {
      dropdown = document.createElement('div');
      dropdown.className = 'ncm-filter-dropdown ncm-hidden';
      container?.appendChild(dropdown);
    }

    // Network section
    const netItems = networks.map(n => {
      const net = this.networkService?.getNetwork?.(n);
      const name = net?.name || n;
      const color = net?.theme?.color || '#8888a0';
      const checked = this._filterTags?.includes(`net:${n}`) ? 'checked' : '';
      return `<label class="ncm-filter-dropdown__item" data-filter-tag="net:${n}">
            <span class="ncm-filter-dropdown__check ${checked ? 'ncm-filter-dropdown__check--on' : ''}" style="border-color: ${color}40; ${checked ? `background: ${color}20;` : ''}">
              ${checked ? `<i class="fas fa-check" style="color: ${color};"></i>` : ''}
            </span>
            <i class="fas ${net?.theme?.icon || 'fa-wifi'}" style="color: ${color}; font-size: 9px; width: 14px; text-align: center;"></i>
            <span class="ncm-filter-dropdown__label" style="color: ${color};">${name}</span>
          </label>`;
    }).join('');

    // Status section
    const statusItems = [
      { key: 'status:encrypted', label: 'Encrypted', icon: 'fa-lock', color: '#00D4E6' },
      { key: 'status:has-attachments', label: 'Attachments', icon: 'fa-paperclip', color: '#8888a0' },
      { key: 'status:has-eddies', label: 'Has Eddies', icon: 'fa-coins', color: '#F0C55B' },
    ].map(s => {
      const checked = this._filterTags?.includes(s.key) ? 'checked' : '';
      return `<label class="ncm-filter-dropdown__item" data-filter-tag="${s.key}">
            <span class="ncm-filter-dropdown__check ${checked ? 'ncm-filter-dropdown__check--on' : ''}" style="border-color: ${s.color}40; ${checked ? `background: ${s.color}20;` : ''}">
              ${checked ? `<i class="fas fa-check" style="color: ${s.color};"></i>` : ''}
            </span>
            <i class="fas ${s.icon}" style="color: ${s.color}80; font-size: 9px; width: 14px; text-align: center;"></i>
            <span class="ncm-filter-dropdown__label">${s.label}</span>
          </label>`;
    }).join('');

    dropdown.innerHTML = `
          <div class="ncm-filter-dropdown__section-title">Network</div>
          ${netItems || '<div class="ncm-filter-dropdown__empty">No networks</div>'}
          <div class="ncm-filter-dropdown__divider"></div>
          <div class="ncm-filter-dropdown__section-title">Status</div>
          ${statusItems}
          <div class="ncm-filter-dropdown__actions">
            <span class="ncm-filter-dropdown__btn ncm-filter-dropdown__btn--apply" data-action="apply-filters">
              <i class="fas fa-check"></i> Apply
            </span>
            <span class="ncm-filter-dropdown__btn ncm-filter-dropdown__btn--clear" data-action="clear-filters">
              <i class="fas fa-times"></i> Clear
            </span>
          </div>
        `;

    dropdown.classList.remove('ncm-hidden');

    // Toggle checkmarks on click
    dropdown.querySelectorAll('.ncm-filter-dropdown__item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const check = item.querySelector('.ncm-filter-dropdown__check');
        const tag = item.dataset.filterTag;
        const isOn = check.classList.toggle('ncm-filter-dropdown__check--on');
        const color = check.style.borderColor.replace(/40$/, '');
        if (isOn) {
          check.style.background = check.style.borderColor.replace(/40/, '20');
          check.innerHTML = `<i class="fas fa-check" style="color: ${item.querySelector('i').style.color};"></i>`;
        } else {
          check.style.background = '';
          check.innerHTML = '';
        }
      });
    });

    // Close on outside click (one-shot)
    const closeHandler = (e) => {
      if (!dropdown.contains(e.target) && !container.contains(e.target)) {
        dropdown.classList.add('ncm-hidden');
        document.removeEventListener('mousedown', closeHandler);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', closeHandler), 0);
  },
  'apply-filters': async function (target, messageId) {
    const dropdown = this.element?.querySelector('.ncm-filter-dropdown');
    if (!dropdown) return;
    this._filterTags = [];
    dropdown.querySelectorAll('.ncm-filter-dropdown__check--on').forEach(check => {
      const item = check.closest('[data-filter-tag]');
      if (item) this._filterTags.push(item.dataset.filterTag);
    });
    dropdown.classList.add('ncm-hidden');
    this.currentPage = 1;
    this.render(true);
  },
  'clear-filters': async function (target, messageId) {
    const dropdown = this.element?.querySelector('.ncm-filter-dropdown');
    if (dropdown) dropdown.classList.add('ncm-hidden');
    this._filterTags = [];
    this.currentPage = 1;
    this.render(true);
  },
  'remove-filter-tag': async function (target, messageId) {
    this._removeFilterTag(target.dataset.tag);
  },
  'clear-date-range': async function (target, messageId) {
    this._clearDateRange();
  },
  // ── v3.2: Add Contact from detail ──
  'add-sender-contact': async function (target, messageId) {
    await this._addContactFromMessage(target.dataset.name);
  },
  // ── v3.2: Collapsible detail grid ──
  'toggle-detail-grid': async function (target, messageId) {
    const grid = this.element?.querySelector('.ncm-viewer__detail-grid');
    const btn = this.element?.querySelector('.ncm-viewer__detail-expand');
    if (grid) {
      grid.classList.toggle('ncm-viewer__detail-grid--collapsed');
      if (btn) btn.classList.toggle('ncm-viewer__detail-expand--open');
    }
  },
  // ── Thread ──
  'toggle-thread': async function (target, messageId) {
    this._toggleThread();
  },
  // ── Window ──
};
Object.freeze(VIEWER_ACTIONS);


/** How often the weak-signal waveform redraws while it animates (audit PERF-08). */
export const WAVE_FRAME_MS = 80;

/** Does the weak-signal waveform animate? Not when the module's animation setting is off or the OS asks for less motion. Pure. */
export function waveAnimates(animationLevel, osReduced) {
  return animationLevel !== 'off' && !osReduced;
}
