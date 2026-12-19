/**
 * ToolsTab — System tools and danger-zone actions.
 * @file scripts/ui/AdminPanel/tabs/ToolsTab.js
 * @module night-city-messenger
 *
 * No tab-local state, no DOM wire-up, no context fragment —
 * tab-tools.hbs is a grid of action buttons that call these
 * handlers directly via AdminPanelApp's static delegators.
 */

import { ncmNotify, escapeHtml } from '../../../utils/notify.js';
import { isIn, titleFor } from '../../../utils/conversations.js';
import { MODULE_ID, SOCKET_OPS } from '../../../utils/constants.js';
import { refreshNcmWindows } from '../../../utils/forceRefresh.js';
import { log, formatCyberDate, getPlayerCharacters, hiddenCharacterIds, getSetting, isPlayerCharacter, isPersonActor, isAssistantGM, assistantCharacterMap, playerOwnersOf } from '../../../utils/helpers.js';
import { BaseTab } from '../BaseTab.js';
import { MessageRepository } from '../../../data/MessageRepository.js';
import { resolveMember, worldAdapter } from '../../../utils/participants.js';
import { planIdentityRepairs } from '../../../utils/identities.js';
import { adminDialog, adminConfirm, adminPrompt } from '../../../utils/adminTheme.js';
import { showNamePicker } from '../../../utils/namePicker.js';
import { gatherResetPlan, runFactoryReset } from '../../../core/FactoryReset.js';
import { htmlOf } from '../../../utils/compat.js';
import {
  NON_PERSON_ACTOR_TYPES, buildDirectoryRows, directoryToCsv, directoryToJson,
  parseDirectoryImport, planDirectoryImport, domainsToJson, parseDomainsImport,
} from '../../../utils/emailDirectory.js';

export class ToolsTab extends BaseTab {

  get key() { return 'tools'; }

  /** Admin-panel appearance presets (separate from the player theme). */
  static ADMIN_PRESETS = [
    { key: 'clean-dark',    label: 'Clean Dark',    desc: 'Calm slate dashboard' },
    { key: 'clean-light',   label: 'Clean Light',   desc: 'Bright, max legibility' },
    { key: 'high-contrast', label: 'High Contrast', desc: 'Accessibility-first' },
  ];

  /** Admin-panel text-size steps (percent) - see AdminPanelApp._applyAdminTextScale. */
  static ADMIN_TEXT_SCALES = [100, 115, 130, 150];

  prepareContext() {
    const theme = this.settingsManager?.getAdminTheme?.() || {};
    const current = theme.preset || 'clean-dark';
    const scale = Number(theme.textScale) || 100;
    return {
      adminThemePresets: ToolsTab.ADMIN_PRESETS.map(p => ({ ...p, active: p.key === current })),
      adminTextScales: ToolsTab.ADMIN_TEXT_SCALES.map(v => ({ value: v, label: `${v}%`, active: v === scale })),
      hiddenCharacterCount: hiddenCharacterIds().size,
      assistantCharacterCount: Object.keys(assistantCharacterMap()).filter((id) => game.actors?.get?.(id)).length,
    };
  }

  // ═══════════════════════════════════════════════════════════
  //  System Tools
  // ═══════════════════════════════════════════════════════════

  /** Switch the GM Admin Panel's own theme preset and re-render. */
  async onSetAdminTheme(event, target) {
    const preset = target?.dataset?.preset;
    if (!preset) return;
    await this.settingsManager?.setAdminTheme?.({ preset });
    log.info(`Admin: appearance set to "${preset}"`);
    this.render(true);
  }

  /** Set the Admin Panel's own text size (client setting) and re-render. */
  async onSetAdminTextScale(event, target) {
    const scale = Number(target?.dataset?.scale);
    if (!scale) return;
    await this.settingsManager?.setAdminTheme?.({ textScale: scale });
    log.info(`Admin: text size set to ${scale}%`);
    this.render(true);
  }

  onOpenThemeCustomizer(event, target) {
    game.nightcity?.openThemeCustomizer?.();
    log.info('Admin: Opening Theme Customizer');
  }

  async onForceRefreshAll(event, target) {
    // It sent a message nothing listened for (audit leftover). Now every client re-reads NCM's directory and redraws
    // its open NCM windows — no page reload, nothing typed is lost (dev 2026-11-05).
    game.nightcity?.socketManager?.emit?.(SOCKET_OPS.ADMIN_FORCE_REFRESH, { at: Date.now() });
    const n = refreshNcmWindows();
    ncmNotify.info(`NCM | Refreshed every client. ${n} NCM window${n === 1 ? '' : 's'} redrawn here.`);
  }

  onRefreshStats(event, target) {
    this.render(true);
  }

  async onExportLogs(event, target) {
    try {
      const messages = [];
      for (const actor of game.actors) {
        const actorMsgs = await game.nightcity?.messageService?.getMessages(actor.id) ?? [];
        messages.push(...actorMsgs.map(m => ({ actor: actor.name, ...m })));
      }

      const blob = new Blob([JSON.stringify(messages, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ncm-messages-export-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);

      ncmNotify.info(`Exported ${messages.length} messages.`);
    } catch (error) {
      console.error(`${MODULE_ID} | Export failed:`, error);
      ncmNotify.error('Export failed. Check console.');
    }
  }

  async onHealthCheck(event, target) {
    const checks = [];
    checks.push(`MessageService: ${game.nightcity?.messageService ? '✓' : '✗'}`);
    checks.push(`NetworkService: ${game.nightcity?.networkService ? '✓' : '✗'}`);
    checks.push(`DataShardService: ${game.nightcity?.dataShardService ? '✓' : '✗'}`);
    checks.push(`MasterContactService: ${game.nightcity?.masterContactService ? '✓' : '✗'}`);
    checks.push(`SchedulingService: ${game.nightcity?.schedulingService ? '✓' : '✗'}`);
    checks.push(`ThemeService: ${game.nightcity?.themeService ? '✓' : '✗'}`);
    checks.push(`SoundService: ${game.nightcity?.soundService ? '✓' : '✗'}`);

    const allOk = checks.every(c => c.includes('✓'));

    await adminPrompt({
      title: 'NCM Health Check',
      content: `<div style="font-family: monospace; font-size: 12px; line-height: 1.6;">
        <p>${checks.join('<br>')}</p>
        <p style="margin-top: 8px; color: ${allOk ? '#00ff41' : '#ff0033'};">
          ${allOk ? '● ALL SYSTEMS NOMINAL' : '● SYSTEM DEGRADED — Check console'}
        </p>
      </div>`,
      callback: () => {},
    });
  }

  onOpenTimeSettings(event, target) {
    const ts = game.nightcity?.timeService;
    if (!ts) {
      ncmNotify.warn('NCM | TimeService not available.');
      return;
    }

    const info = ts.getProviderInfo();
    const currentTime = info.currentTime;
    const currentDate = currentTime ? new Date(currentTime) : new Date();
    let initFormat = '24H';
    try { initFormat = game.settings.get(MODULE_ID, 'timeFormat') === '12h' ? '12H' : '24H'; } catch { /* default */ }
    let initDateFmt = 'YMD';
    initDateFmt = getSetting('dateFormat', 'YMD') || 'YMD';
    const dateFmtLabels = { YMD: 'Y.M.D', DMY: 'D.M.Y', MDY: 'M.D.Y' };

    // Pre-fill date/time inputs
    const dateVal = `${currentDate.getUTCFullYear()}-${String(currentDate.getUTCMonth() + 1).padStart(2, '0')}-${String(currentDate.getUTCDate()).padStart(2, '0')}`;
    const timeVal = `${String(currentDate.getUTCHours()).padStart(2, '0')}:${String(currentDate.getUTCMinutes()).padStart(2, '0')}`;

    // Pre-fill disguised with a Night City date if not already set
    let disDateVal = '2045-03-18';
    let disTimeVal = '22:00';
    try {
      const existing = game.settings.get(MODULE_ID, 'disguisedBaseTime');
      if (existing) {
        const d = new Date(existing);
        disDateVal = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        disTimeVal = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
      }
    } catch { /* use defaults */ }

    // Status badges
    const scBadge = info.hasSimpleCalendar
      ? `<span style="color:#00ff41;">● ${escapeHtml(info.calendarLabel || 'Detected')}</span>`
      : '<span style="color:#555570;">○ Not found</span>';
    const stBadge = info.hasSmallTime
      ? '<span style="color:#00ff41;">● Detected</span>'
      : '<span style="color:#555570;">○ Not found</span>';

    // Shared styles
    const S = {
      panel: 'background:#1a1a2e; border:1px solid #2a2a45; border-radius:2px; padding:10px 14px; margin-bottom:10px;',
      label: 'font-family:Rajdhani,sans-serif; font-size:10px; font-weight:700; color:#8888a0; text-transform:uppercase; letter-spacing:0.06em; margin-bottom:4px;',
      value: 'font-family:Share Tech Mono,monospace; font-size:13px; color:#eeeef4;',
      monoSm: 'font-family:Share Tech Mono,monospace; font-size:10px; color:#8888a0;',
      row: 'display:flex; align-items:center; gap:10px; margin-bottom:6px;',
      input: 'background:#12121a; border:1px solid #2a2a45; color:#eeeef4; font-family:Share Tech Mono,monospace; font-size:12px; padding:5px 8px; border-radius:2px; outline:none;',
      select: 'background:#12121a; border:1px solid #2a2a45; color:#eeeef4; font-family:Rajdhani,sans-serif; font-size:13px; font-weight:600; padding:5px 8px; border-radius:2px; width:100%; outline:none;',
      btn: 'background:transparent; border:1px solid #2a2a45; color:#8888a0; font-family:Rajdhani,sans-serif; font-size:11px; font-weight:700; text-transform:uppercase; padding:5px 14px; border-radius:2px; cursor:pointer; transition:all 0.15s;',
      btnCyan: 'border-color:rgba(25,243,247,0.3); color:#19f3f7;',
      btnGold: 'border-color:rgba(247,201,72,0.3); color:#f7c948;',
      sep: 'height:1px; background:#2a2a45; margin:10px 0;',
      hint: 'font-family:Rajdhani,sans-serif; font-size:10px; font-weight:500; color:#6a6a88; margin-top:2px; line-height:1.4;',
    };

    const content = `
      <div style="font-family:Rajdhani,sans-serif; color:#eeeef4; min-width:380px;">

        <!-- Status Panel -->
        <div style="${S.panel}">
          <div style="${S.row}">
            <div style="flex:1;">
              <div style="${S.label}">Current Mode</div>
              <div style="${S.value}">${info.label}${info.isAuto ? ` <span style="color:#19f3f7;">→ ${info.effectiveLabel}</span>` : ''}</div>
            </div>
            <div style="flex:1;">
              <div style="display:flex; align-items:center; justify-content:space-between;">
                <div style="${S.label} margin-bottom:0;">Current Time</div>
                <div style="display:flex; gap:4px;">
                  <button id="ncm-tc-datefmt-toggle" style="${S.btn} font-size:9px !important; padding:2px 8px !important;"><i class="fas fa-calendar-days" style="font-size:7px;"></i> <span id="ncm-tc-datefmt-label">${dateFmtLabels[initDateFmt]}</span></button>
                  <button id="ncm-tc-12h-toggle" style="${S.btn} font-size:9px !important; padding:2px 8px !important;"><i class="fas fa-clock" style="font-size:7px;"></i> <span id="ncm-tc-12h-label">${initFormat}</span></button>
                </div>
              </div>
              <div style="${S.value}" id="ncm-tc-clock">—</div>
            </div>
          </div>
          <div style="${S.sep}"></div>
          <div style="${S.row} margin-bottom:0;">
            <div style="flex:1;">
              <div style="${S.monoSm}"><i class="fas fa-calendar" style="font-size:8px; margin-right:4px;"></i> Calendar: ${scBadge}</div>
            </div>
            <div style="flex:1;">
              <div style="${S.monoSm}"><i class="fas fa-clock" style="font-size:8px; margin-right:4px;"></i> SmallTime: ${stBadge}</div>
            </div>
          </div>
        </div>

        <!-- Mode Selector -->
        <div style="${S.panel}">
          <div style="${S.label}">Time Provider</div>
          <select id="ncm-tc-mode" style="${S.select}">
            <option value="auto" ${info.mode === 'auto' ? 'selected' : ''}>Auto-Detect (recommended)</option>
            <option value="simple-calendar" ${info.mode === 'simple-calendar' ? 'selected' : ''} ${!info.hasSimpleCalendar ? 'disabled' : ''}>Calendar module${info.hasSimpleCalendar ? ` (${info.calendarLabel})` : ' (not installed)'}</option>
            <option value="world-time" ${info.mode === 'world-time' ? 'selected' : ''}>Foundry World Time${info.hasSmallTime ? ' (SmallTime)' : ''}</option>
            <option value="real-time" ${info.mode === 'real-time' ? 'selected' : ''}>Real-World Time</option>
            <option value="manual" ${info.mode === 'manual' ? 'selected' : ''}>Manual (GM Set)</option>
            <option value="disguised" ${info.mode === 'disguised' ? 'selected' : ''}>Disguised Time</option>
          </select>
          <div style="${S.hint}" id="ncm-tc-hint">Select how NCM determines in-game time.</div>
        </div>

        <!-- Disguised Time Config -->
        <div id="ncm-tc-disguised" style="${S.panel} ${info.mode === 'disguised' ? '' : 'display:none;'}">
          <div style="${S.label}"><i class="fas fa-masks-theater" style="font-size:9px; margin-right:4px; color:#f7c948;"></i> Disguised Time — Set Fictional Date</div>
          <div style="${S.hint} margin-bottom:8px;">The clock ticks in real-time but displays your chosen date. Set your Night City date and hit "Anchor" — the clock starts ticking from there.</div>
          <div style="${S.row}">
            <input type="date" id="ncm-tc-dis-date" value="${disDateVal}" style="${S.input} flex:1;">
            <input type="time" id="ncm-tc-dis-time" value="${disTimeVal}" style="${S.input} width:100px;">
            <button id="ncm-tc-dis-set" style="${S.btn} ${S.btnGold}"><i class="fas fa-anchor" style="font-size:9px;"></i> Anchor</button>
          </div>
          <div id="ncm-tc-dis-preview" style="border:1px solid #2a2a45; border-radius:2px; overflow:hidden; margin-bottom:8px;">
            <div style="display:flex; gap:0;">
              <div style="flex:1; padding:8px 12px; background:#12121a;">
                <div style="font-family:Share Tech Mono,monospace; font-size:9px; color:#8888a0; text-transform:uppercase; letter-spacing:0.1em; margin-bottom:4px;"><i class="fas fa-globe" style="font-size:7px; margin-right:3px;"></i> Real World</div>
                <div id="ncm-tc-dis-real" style="font-family:Share Tech Mono,monospace; font-size:14px; color:#8888a0; line-height:1.2;">—</div>
              </div>
              <div style="width:1px; background:#2a2a45;"></div>
              <div style="flex:1; padding:8px 12px; background:rgba(247,201,72,0.02);">
                <div style="font-family:Share Tech Mono,monospace; font-size:9px; color:#f7c948; text-transform:uppercase; letter-spacing:0.1em; margin-bottom:4px;"><i class="fas fa-city" style="font-size:7px; margin-right:3px;"></i> Night City Time</div>
                <div id="ncm-tc-dis-fake" style="font-family:Share Tech Mono,monospace; font-size:14px; color:#f7c948; line-height:1.2;">—</div>
              </div>
            </div>
          </div>
          <div style="${S.row} margin-bottom:0;">
            <button id="ncm-tc-dis-reanchor" style="${S.btn}"><i class="fas fa-rotate" style="font-size:9px;"></i> Re-Anchor Now</button>
            <div style="${S.hint} flex:1; margin-top:0;">Freezes current displayed time and restarts the clock from there. Use after session breaks.</div>
          </div>
        </div>

        <!-- Manual Time Config -->
        <div id="ncm-tc-manual" style="${S.panel} ${info.mode === 'manual' ? '' : 'display:none;'}">
          <div style="${S.label}"><i class="fas fa-hand" style="font-size:9px; margin-right:4px; color:#19f3f7;"></i> Manual Time — GM Controls</div>
          <div style="${S.hint} margin-bottom:8px;">Time only changes when you change it. Set a specific date/time or advance by increments.</div>
          <div style="${S.row}">
            <input type="date" id="ncm-tc-man-date" value="${dateVal}" style="${S.input} flex:1;">
            <input type="time" id="ncm-tc-man-time" value="${timeVal}" style="${S.input} width:100px;">
            <button id="ncm-tc-man-set" style="${S.btn} ${S.btnCyan}"><i class="fas fa-clock" style="font-size:9px;"></i> Set</button>
          </div>
          <div style="${S.label} margin-top:6px;">Quick Advance</div>
          <div style="${S.row} margin-bottom:0; gap:6px; flex-wrap:wrap;">
            <button class="ncm-tc-advance" data-seconds="60" style="${S.btn}">+1 min</button>
            <button class="ncm-tc-advance" data-seconds="300" style="${S.btn}">+5 min</button>
            <button class="ncm-tc-advance" data-seconds="1800" style="${S.btn}">+30 min</button>
            <button class="ncm-tc-advance" data-seconds="3600" style="${S.btn}">+1 hr</button>
            <button class="ncm-tc-advance" data-seconds="21600" style="${S.btn}">+6 hr</button>
            <button class="ncm-tc-advance" data-seconds="86400" style="${S.btn}">+1 day</button>
          </div>
        </div>

      </div>`;

    const dialog = adminDialog({
      title: 'NCM Time Configuration',
      content,
      buttons: {
        apply: {
          icon: '<i class="fas fa-check"></i>',
          label: 'Apply Mode',
          callback: async (html) => {
            const mode = htmlOf(html).querySelector('#ncm-tc-mode')?.value;
            await ts.setMode(mode);
            this.render(true);
          },
        },
        close: {
          icon: '<i class="fas fa-times"></i>',
          label: 'Close',
        },
      },
      default: 'apply',
      render: (html) => {
        const modeSelect = html.find('#ncm-tc-mode');
        const disguisedPanel = html.find('#ncm-tc-disguised');
        const manualPanel = html.find('#ncm-tc-manual');
        const hintEl = html.find('#ncm-tc-hint');

        // ── Clock elements ──
        const clockEl = html.find('#ncm-tc-clock');
        const realClockEl = html.find('#ncm-tc-dis-real');
        const fakeClockEl = html.find('#ncm-tc-dis-fake');
        const toggleBtn = html.find('#ncm-tc-12h-toggle');
        const toggleLabel = html.find('#ncm-tc-12h-label');
        const dialogOpenedAt = Date.now();

        // Init toggle label from setting
        const _is12h = () => {
          try { return game.settings.get(MODULE_ID, 'timeFormat') === '12h'; } catch { return false; }
        };
        toggleLabel.text(_is12h() ? '12H' : '24H');

        // Shorthand: format with seconds using the global setting
        const _fmt = (isoStr) => formatCyberDate(isoStr, { seconds: true });

        // ── 12h/24h toggle — persists to setting, affects ALL clocks module-wide ──
        toggleBtn.on('click', async (e) => {
          e.preventDefault();
          const newFormat = _is12h() ? '24h' : '12h';
          await game.settings.set(MODULE_ID, 'timeFormat', newFormat);
          toggleLabel.text(newFormat === '12h' ? '12H' : '24H');
          updateAllClocks();
        });

        // ── Date format toggle — cycles YMD → DMY → MDY ──
        const dateFmtBtn = html.find('#ncm-tc-datefmt-toggle');
        const dateFmtLabel = html.find('#ncm-tc-datefmt-label');
        const _dateFmtLabels = { YMD: 'Y.M.D', DMY: 'D.M.Y', MDY: 'M.D.Y' };
        const _dateFmtCycle = { YMD: 'DMY', DMY: 'MDY', MDY: 'YMD' };

        dateFmtBtn.on('click', async (e) => {
          e.preventDefault();
          let current = 'YMD';
          current = getSetting('dateFormat', 'YMD') || 'YMD';
          const next = _dateFmtCycle[current] || 'YMD';
          await game.settings.set(MODULE_ID, 'dateFormat', next);
          dateFmtLabel.text(_dateFmtLabels[next]);
          updateAllClocks();
        });

        // ── Update all clocks ──
        const updateAllClocks = () => {
          // Main status clock
          clockEl.text(_fmt(ts.getCurrentTime()));

          // Disguised preview — only if visible
          if (disguisedPanel.is(':visible')) {
            realClockEl.text(_fmt(new Date().toISOString()));

            const date = htmlOf(html).querySelector('#ncm-tc-dis-date')?.value;
            const time = htmlOf(html).querySelector('#ncm-tc-dis-time')?.value;
            if (!date || !time) {
              fakeClockEl.text('Set date & time above');
              fakeClockEl.css('color', '#555570');
            } else {
              const baseMs = new Date(`${date}T${time}:00`).getTime();
              if (isNaN(baseMs)) {
                fakeClockEl.text('Invalid date');
                fakeClockEl.css('color', '#555570');
              } else {
                const elapsed = Date.now() - dialogOpenedAt;
                fakeClockEl.text(_fmt(new Date(baseMs + elapsed).toISOString()));
                fakeClockEl.css('color', '#f7c948');
              }
            }
          }
        };

        // Initial render + tick every second
        updateAllClocks();
        const clockInterval = setInterval(() => {
          if (!clockEl.closest('body').length) { clearInterval(clockInterval); return; }
          updateAllClocks();
        }, 1000);

        // Update preview when disguised inputs change
        html.find('#ncm-tc-dis-date, #ncm-tc-dis-time').on('change input', updateAllClocks);

        const hints = {
          'auto': 'Automatically picks the best available time source. Currently resolves to: ' + info.effectiveLabel,
          'simple-calendar': 'Uses your calendar module\'s date. Works with Simple Calendar (Foundry v12), Simple Calendar Reborn, or Seasons & Stars with its Simple Calendar bridge (Foundry v13).',
          'world-time': 'Uses Foundry\'s built-in world time. Compatible with SmallTime and other modules that control game.time.worldTime.',
          'real-time': 'Uses your real-world wall clock. Timestamps will reflect actual time.',
          'manual': 'Time only advances when you manually set or advance it. Full GM control.',
          'disguised': 'Real-time clock that displays a fictional date. Set "Night City, March 2045" and it ticks forward in sync with real time.',
        };

        // Mode switching
        modeSelect.on('change', () => {
          const m = modeSelect.val();
          disguisedPanel.toggle(m === 'disguised');
          manualPanel.toggle(m === 'manual');
          hintEl.text(hints[m] || '');
          updateAllClocks();
        });

        // Disguised: Anchor button
        html.find('#ncm-tc-dis-set').on('click', async () => {
          const date = htmlOf(html).querySelector('#ncm-tc-dis-date')?.value;
          const time = htmlOf(html).querySelector('#ncm-tc-dis-time')?.value;
          if (!date || !time) return;
          const iso = new Date(`${date}T${time}:00`).toISOString();
          await ts.setDisguisedTime(iso);
          modeSelect.val('disguised');
          disguisedPanel.show();
          manualPanel.hide();
          hintEl.text(hints['disguised']);
          ncmNotify.info(`NCM | Disguised time anchored to ${date} ${time}`);
        });

        // Disguised: Re-anchor button
        html.find('#ncm-tc-dis-reanchor').on('click', async () => {
          await ts.reanchorDisguisedTime();
          ncmNotify.info('NCM | Disguised time re-anchored to current displayed time.');
        });

        // Manual: Set button
        html.find('#ncm-tc-man-set').on('click', async () => {
          const date = htmlOf(html).querySelector('#ncm-tc-man-date')?.value;
          const time = htmlOf(html).querySelector('#ncm-tc-man-time')?.value;
          if (!date || !time) return;
          const iso = new Date(`${date}T${time}:00`).toISOString();
          await ts.setManualTime(iso);
          modeSelect.val('manual');
          manualPanel.show();
          disguisedPanel.hide();
          hintEl.text(hints['manual']);
          ncmNotify.info(`NCM | Manual time set to ${date} ${time}`);
        });

        // Manual: Quick advance buttons
        html.find('.ncm-tc-advance').on('click', async (e) => {
          const secs = parseInt(e.currentTarget.dataset.seconds, 10);
          if (!secs) return;
          // If not in manual mode, switch first
          if (ts._mode !== 'manual') {
            await ts.setManualTime(ts.getCurrentTime());
            modeSelect.val('manual');
            manualPanel.show();
            disguisedPanel.hide();
          }
          await ts.advanceManualTime(secs);
          // Update the date/time inputs to reflect new time
          const newTime = new Date(ts.getCurrentTime());
          html.find('#ncm-tc-man-date').val(`${newTime.getUTCFullYear()}-${String(newTime.getUTCMonth() + 1).padStart(2, '0')}-${String(newTime.getUTCDate()).padStart(2, '0')}`);
          html.find('#ncm-tc-man-time').val(`${String(newTime.getUTCHours()).padStart(2, '0')}:${String(newTime.getUTCMinutes()).padStart(2, '0')}`);
        });
      },
    }, {
      width: 460,
      height: 'auto',
      classes: ['ncm-time-config-dialog'],
    });

    dialog.render(true);
  }

  /** The Sound board: every NCM sound, where it plays, and the GM's own file for it (volume lives per player in Themes → Effects). */
  /**
   * Pick the characters an Assistant GM plays besides the one assigned to them
   * (Discord 2026-12-18). Foundry can't tell: an Assistant GM owns every actor, and
   * owns whatever they created. Ticked actors count as that user's player
   * characters everywhere (helpers.js playerOwnersOf / isPlayerCharacter).
   */
  async onManageAssistantCharacters() {
    const assistants = (game.users?.contents ?? [...(game.users ?? [])]).filter(isAssistantGM);
    if (!assistants.length) {
      ncmNotify.info('No user has the Assistant GM role. Set one in Configure Players first.');
      return;
    }
    const map = assistantCharacterMap();
    const countFor = (u) => Object.values(map).filter((id) => id === u.id).length + (u.character ? 1 : 0);
    let user = assistants[0];
    if (assistants.length > 1) {
      user = await showNamePicker({
        title: 'Assistant GM characters',
        hint: 'Whose characters?',
        entries: assistants.map((u) => ({ id: u.id, name: u.name, img: u.avatar || '', sub: `${countFor(u)} character${countFor(u) === 1 ? '' : 's'}` })),
        placeholder: 'Search users…',
      });
      if (!user) return;
      user = assistants.find((u) => u.id === user.id);
      if (!user) return;
    }
    // Every person actor no regular player owns and no Assistant GM has assigned.
    const assigned = new Map(assistants.filter((u) => u.character).map((u) => [u.character.id, u]));
    const typeLabel = (t) => (t === 'character' ? 'Characters' : `${String(t || 'other').charAt(0).toUpperCase()}${String(t || 'other').slice(1)}s`);
    const entries = (game.actors?.contents ?? [...(game.actors ?? [])])
      .filter((a) => isPersonActor(a) && !playerOwnersOf(a).some((u) => !u.isGM) && !assigned.has(a.id))
      .sort((a, b) => (a.type === 'character' ? 0 : 1) - (b.type === 'character' ? 0 : 1) || a.name.localeCompare(b.name))
      .map((a) => {
        const other = map[a.id] && map[a.id] !== user.id ? game.users?.get?.(map[a.id]) : null;
        return { id: a.id, name: a.name, img: a.img || '', group: typeLabel(a.type), sub: other ? `played by ${other.name} — ticking moves it to ${user.name}` : '' };
      });
    const own = user.character;
    const picks = await showNamePicker({
      title: `${user.name}'s characters`,
      hint: `${own ? `${own.name}, assigned to ${user.name} in User Configuration, always counts. ` : ''}Tick any other character ${user.name} plays: it counts as a player character in contacts, sharing, broadcasts, calls and trace alerts.`,
      entries,
      multi: true,
      preselected: entries.filter((e) => map[e.id] === user.id).map((e) => e.id),
      doneLabel: 'Save',
      placeholder: 'Search actors…',
      emptyText: 'No unowned actors in this world',
    });
    if (!picks) return;
    const next = {};
    for (const [actorId, userId] of Object.entries(map)) {
      if (userId === user.id || !game.actors?.get?.(actorId)) continue; // this user's list is rebuilt below; deleted actors drop out
      next[actorId] = userId;
    }
    for (const p of picks) next[p.id] = user.id;
    await game.settings.set(MODULE_ID, 'assistantCharacters', next);
    const n = picks.length;
    ncmNotify.info(`${user.name} plays ${n ? `${n} more character${n === 1 ? '' : 's'}` : 'no characters'}${own ? ` besides ${own.name}` : ''}.`);
    this.render(true);
  }

  /**
   * Pick the actors to leave out of every character list: the vehicles, drones and
   * spare bodies a player owns that aren't people. There's no actor type to detect
   * them by, so the GM names them. Their mail and contacts are untouched.
   */
  async onManageHiddenCharacters() {
    const current = hiddenCharacterIds();
    const entries = getPlayerCharacters({ includeHidden: true }).map((pc) => ({
      id: pc.actorId,
      name: pc.actorName,
      img: pc.actor?.img || '',
      sub: pc.assigned ? `${pc.playerName}'s assigned character` : `owned by ${pc.playerName}`,
      group: pc.playerName,
    }));
    const picks = await showNamePicker({
      title: 'Hidden characters',
      hint: "Ticked characters drop out of every character list: Who knows whom, Players, broadcasts, recipient pickers and the players' own character pickers. They keep their sheet, mail and contacts.",
      entries,
      multi: true,
      preselected: current,
      doneLabel: 'Save',
      placeholder: 'Search characters…',
      emptyText: 'No player-owned characters in this world yet',
    });
    if (!picks) return;
    // An actor that lost its player owner isn't in this list, and it stays hidden.
    const listed = new Set(entries.map((e) => e.id));
    const kept = [...current].filter((id) => !listed.has(id) && game.actors?.has?.(id));
    const next = [...kept, ...picks.map((p) => p.id)];
    await game.settings.set(MODULE_ID, 'hiddenCharacters', next);
    ncmNotify.info(next.length ? `${next.length} character${next.length === 1 ? '' : 's'} hidden from character lists.` : 'No characters hidden.');
    this.render(true);
  }

  async onOpenSoundSettings(event, target) {
    const { SoundBoardApp } = await import('../../Sounds/SoundBoardApp.js');
    SoundBoardApp.open();
  }

  /**
   * Open the email domain configuration dialog.
   * Simple flat list — GMs add whatever domains they want.
   */
  async onManageDomains(event, target) {
    const MODULE_ID_LOCAL = 'night-city-messenger';
    let domainList = [];
    try {
      const raw = game.settings.get(MODULE_ID_LOCAL, 'emailDomains');
      domainList = Array.isArray(raw) ? [...raw] : [];
    } catch { /* empty */ }

    const defaultDomain = game.settings.get(MODULE_ID_LOCAL, 'emailDefaultDomain') || 'nightcity.net';

    // Helper to build a single domain row
    const _buildRow = (domain = '') => `
      <div class="ncm-domain-row">
        <i class="fas fa-at ncm-domain-row__icon"></i>
        <div class="ncm-domain-row__field">
          <input type="text" class="ncm-domain-row__input" data-field="domain"
                 value="${domain}" placeholder="example.net" />
        </div>
        <button type="button" class="ncm-domain-row__clear" title="Remove domain">
          <i class="fas fa-xmark"></i>
        </button>
      </div>`;

    const rowsHTML = domainList.length
      ? domainList.map(d => _buildRow(d)).join('')
      : '';

    const dialogContent = `
      <div class="ncm-domain-dialog">
        <div class="ncm-domain-dialog__header">
          <div class="ncm-domain-dialog__title">Email Domains</div>
          <div class="ncm-domain-dialog__hint">Add domains players can pick during email setup.</div>
        </div>

        <div class="ncm-domain-dialog__default">
          <span class="ncm-domain-dialog__default-label">Default Domain</span>
          <div class="ncm-domain-dialog__default-field">
            <input type="text" class="ncm-domain-row__input" id="ncm-default-domain"
                   value="${defaultDomain}" placeholder="nightcity.net" />
          </div>
          <span class="ncm-domain-dialog__default-hint">fallback</span>
        </div>

        <div class="ncm-domain-dialog__divider"></div>

        <div class="ncm-domain-dialog__list-label">Additional Domains</div>
        <div class="ncm-domain-dialog__list" id="ncm-domain-list">
          ${rowsHTML}
        </div>

        <button type="button" class="ncm-domain-dialog__add" id="ncm-add-domain">
          <i class="fas fa-plus"></i> Add Domain
        </button>
        <div class="ncm-domain-dialog__tools">
          <button type="button" class="ncm-domain-dialog__tool" id="ncm-dom-export" title="Download this domain list as JSON">
            <i class="fas fa-file-export"></i> Export domains
          </button>
          <button type="button" class="ncm-domain-dialog__tool" id="ncm-dom-import" title="Load a domain list (JSON, or one domain per line) into this dialog — Save keeps it">
            <i class="fas fa-file-import"></i> Import domains
          </button>
        </div>

        <div class="ncm-domain-dialog__divider"></div>

        <div class="ncm-domain-dialog__list-label">Addresses</div>
        <div class="ncm-domain-dialog__hint ncm-domain-dialog__hint--block">
          Every registered character address and every master-contact address.
          Import a CSV or JSON of <code>name, email</code> to assign addresses in bulk —
          you see the whole plan before anything is written.
        </div>
        <div class="ncm-domain-dialog__tools">
          <button type="button" class="ncm-domain-dialog__tool" id="ncm-dir-export-csv" title="Download every address as CSV (edit it in a spreadsheet, import it back)">
            <i class="fas fa-file-csv"></i> Export CSV
          </button>
          <button type="button" class="ncm-domain-dialog__tool" id="ncm-dir-export-json" title="Download every address as JSON">
            <i class="fas fa-file-code"></i> Export JSON
          </button>
          <button type="button" class="ncm-domain-dialog__tool ncm-domain-dialog__tool--primary" id="ncm-dir-import" title="Assign addresses from a CSV / JSON file">
            <i class="fas fa-file-import"></i> Import addresses…
          </button>
        </div>

        <div class="ncm-domain-dialog__divider"></div>

        <div class="ncm-domain-dialog__footer">
          <label class="ncm-domain-dialog__custom-toggle">
            <input type="checkbox" id="ncm-allow-custom" ${(game.settings.get(MODULE_ID_LOCAL, 'emailAllowCustomDomains') ?? true) ? 'checked' : ''} />
            Allow players to type custom domains
          </label>
        </div>
      </div>
    `;

    const dialog = adminDialog({
      title: 'Email Domain Configuration',
      content: dialogContent,
      buttons: {
        save: {
          icon: '<i class="fas fa-save"></i>',
          label: 'Save',
          callback: async (html) => {
            const domains = [];
            html.find('.ncm-domain-row [data-field="domain"]').each((_, input) => {
              const v = input.value?.trim();
              if (v) domains.push(v);
            });

            const newDefault = htmlOf(html).querySelector('#ncm-default-domain')?.value?.trim() || 'nightcity.net';
            const allowCustom = !!htmlOf(html).querySelector('#ncm-allow-custom')?.checked;

            await game.settings.set(MODULE_ID_LOCAL, 'emailDomains', domains);
            await game.settings.set(MODULE_ID_LOCAL, 'emailDefaultDomain', newDefault);
            await game.settings.set(MODULE_ID_LOCAL, 'emailAllowCustomDomains', allowCustom);

            const total = domains.length + 1; // +1 for default
            ncmNotify.info(`NCM | Saved ${total} domain${total !== 1 ? 's' : ''}.`);
          },
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: 'Cancel',
        },
      },
      default: 'save',
      render: (html) => {
        const list = html.find('#ncm-domain-list')[0];

        // Add domain button
        html.find('#ncm-add-domain').on('click', () => {
          const temp = document.createElement('div');
          temp.innerHTML = _buildRow().trim();
          const row = temp.firstElementChild;
          list.appendChild(row);
          // Wire remove
          row.querySelector('.ncm-domain-row__clear')?.addEventListener('click', () => row.remove());
          // Focus the new input
          row.querySelector('.ncm-domain-row__input')?.focus();
        });

        // Wire existing remove buttons
        html.find('.ncm-domain-row__clear').on('click', function () {
          this.closest('.ncm-domain-row')?.remove();
        });

        // ── Domain list export / import (operates on THIS dialog's rows; Save persists) ──
        const readDialogDomains = () => ({
          defaultDomain: htmlOf(html).querySelector('#ncm-default-domain')?.value?.trim() || '',
          domains: html.find('.ncm-domain-row [data-field="domain"]').toArray().map(i => i.value?.trim()).filter(Boolean),
          allowCustom: !!htmlOf(html).querySelector('#ncm-allow-custom')?.checked,
        });
        html.find('#ncm-dom-export').on('click', () => {
          const cfg = readDialogDomains();
          this._downloadText(`ncm-email-domains-${new Date().toISOString().slice(0, 10)}.json`, domainsToJson(cfg), 'application/json');
          ncmNotify.info(`NCM | Exported ${cfg.domains.length + 1} domain${cfg.domains.length ? 's' : ''}.`);
        });
        html.find('#ncm-dom-import').on('click', async () => {
          const text = await this._pickTextFile('.json,.txt,.csv');
          if (text == null) return;
          const parsed = parseDomainsImport(text);
          if (parsed.error) return ncmNotify.error(`NCM | ${parsed.error}`);
          if (parsed.defaultDomain) html.find('#ncm-default-domain').val(parsed.defaultDomain);
          if (parsed.allowCustom != null) html.find('#ncm-allow-custom').prop('checked', parsed.allowCustom);
          const current = readDialogDomains().domains.map(d => d.toLowerCase());
          let added = 0;
          for (const d of parsed.domains) {
            if (current.includes(d) || d === (parsed.defaultDomain || readDialogDomains().defaultDomain).toLowerCase()) continue;
            const temp = document.createElement('div');
            temp.innerHTML = _buildRow(d).trim();
            const row = temp.firstElementChild;
            list.appendChild(row);
            row.querySelector('.ncm-domain-row__clear')?.addEventListener('click', () => row.remove());
            current.push(d);
            added++;
          }
          ncmNotify.info(`NCM | Loaded ${added} new domain${added !== 1 ? 's' : ''} — press Save to keep them.`);
        });

        // ── Address directory export / import ──
        html.find('#ncm-dir-export-csv').on('click', () => this._exportDirectory('csv'));
        html.find('#ncm-dir-export-json').on('click', () => this._exportDirectory('json'));
        html.find('#ncm-dir-import').on('click', () => this._importDirectory());
      },
    }, {
      classes: ['ncm-pick-dialog'],
      width: 480,
      height: 'auto',
    });

    dialog.render(true);
  }

  // ═══════════════════════════════════════════════════════════════
  //  Address directory — export / import (2026-10-24)
  //  The rules live in scripts/utils/emailDirectory.js (pure); this side
  //  builds the world adapter, shows the plan, and does the writes.
  // ═══════════════════════════════════════════════════════════════

  /** Every person-actor + every master contact, in the pure module's shape. */
  _directoryWorld() {
    const actors = (game.actors?.contents ?? [])
      .filter(a => a && !NON_PERSON_ACTOR_TYPES.has(a.type))
      .map(a => ({
        id: a.id,
        name: a.name,
        type: a.type,
        email: a.getFlag?.(MODULE_ID, 'email') || '',
        hasPlayerOwner: !!isPlayerCharacter(a),
      }));
    const contacts = (this.masterContactService?.getAll?.() ?? [])
      .map(c => ({ id: c.id, name: c.name, email: c.email || '', actorId: c.actorId || null }));
    return { actors, contacts };
  }

  _exportDirectory(format) {
    const rows = buildDirectoryRows(this._directoryWorld());
    if (!rows.length) return ncmNotify.warn('NCM | No addresses to export yet — nobody has an address.');
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') this._downloadText(`ncm-addresses-${stamp}.json`, directoryToJson(rows), 'application/json');
    else this._downloadText(`ncm-addresses-${stamp}.csv`, directoryToCsv(rows), 'text/csv');
    ncmNotify.info(`NCM | Exported ${rows.length} address${rows.length !== 1 ? 'es' : ''}.`);
  }

  async _importDirectory() {
    const text = await this._pickTextFile('.csv,.tsv,.txt,.json');
    if (text == null) return;
    const parsed = parseDirectoryImport(text);
    if (parsed.error) return ncmNotify.error(`NCM | ${parsed.error}`);
    if (!parsed.rows.length) return ncmNotify.warn('NCM | The file has no rows with a name or an address.');

    const { plan, summary } = planDirectoryImport(parsed.rows, this._directoryWorld());
    const writes = summary.updateActor + summary.updateContact + summary.createContact;

    const ACT = {
      'update-actor':   { label: 'Character',   cls: 'actor' },
      'update-contact': { label: 'Contact',     cls: 'contact' },
      'create-contact': { label: 'New contact', cls: 'create' },
      'skip':           { label: 'Skip',        cls: 'skip' },
    };
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const rowsHtml = plan.map(p => {
      const a = ACT[p.action];
      const notes = [];
      if (p.action === 'skip') notes.push(`<span class="ncm-dirimp__why">${esc(p.reason)}</span>`);
      else {
        if (p.previous) notes.push(`<span class="ncm-dirimp__prev">was ${esc(p.previous)}</span>`);
        if (p.also) notes.push(`<span class="ncm-dirimp__also">also ${p.also.contactId ? 'contact' : 'character'} ${esc(p.also.name)}</span>`);
      }
      for (const w of p.warnings) notes.push(`<span class="ncm-dirimp__warn"><i class="fas fa-triangle-exclamation"></i> ${esc(w)}</span>`);
      return `<tr class="ncm-dirimp__row ncm-dirimp__row--${a.cls}">
        <td class="ncm-dirimp__n">${p.line}</td>
        <td class="ncm-dirimp__name">${esc(p.targetName || p.name || '—')}</td>
        <td class="ncm-dirimp__mail">${esc(p.email || '—')}</td>
        <td><span class="ncm-dirimp__act ncm-dirimp__act--${a.cls}">${a.label}</span></td>
        <td class="ncm-dirimp__notes">${notes.join('')}</td>
      </tr>`;
    }).join('');

    const content = `
      <div class="ncm-dirimp">
        <div class="ncm-dirimp__sum">
          <span><b>${summary.updateActor}</b> character${summary.updateActor !== 1 ? 's' : ''}</span>
          <span><b>${summary.updateContact}</b> contact${summary.updateContact !== 1 ? 's' : ''}</span>
          <span><b>${summary.createContact}</b> new contact${summary.createContact !== 1 ? 's' : ''}</span>
          <span class="ncm-dirimp__sum-skip"><b>${summary.skip}</b> skipped</span>
          ${summary.warnings ? `<span class="ncm-dirimp__sum-warn"><i class="fas fa-triangle-exclamation"></i> <b>${summary.warnings}</b> warning${summary.warnings !== 1 ? 's' : ''}</span>` : ''}
        </div>
        <div class="ncm-dirimp__scroll">
          <table class="ncm-dirimp__table">
            <thead><tr><th>#</th><th>Who</th><th>Address</th><th>Action</th><th>Notes</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="ncm-dirimp__foot">
          ${writes ? 'Nothing is written until you press Apply. Mail already sent keeps the address it was stamped with.' : 'Nothing to write — every row was skipped (see Notes).'}
        </div>
      </div>`;

    const buttons = {
      cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
    };
    if (writes) {
      buttons.apply = {
        icon: '<i class="fas fa-check"></i>',
        label: `Apply ${writes} change${writes !== 1 ? 's' : ''}`,
        callback: () => this._applyDirectoryPlan(plan),
      };
    }
    adminDialog({
      title: `Import Addresses — ${parsed.format.toUpperCase()}, ${parsed.rows.length} row${parsed.rows.length !== 1 ? 's' : ''}`,
      content,
      buttons,
      default: writes ? 'apply' : 'cancel',
    }, { classes: ['ncm-pick-dialog', 'ncm-dirimp-dialog'], width: 640, height: 'auto' }).render(true);
  }

  /** Do the writes the plan promised. Characters through EmailService (the one writer, warns on a taken address); contacts through MasterContactService. */
  async _applyDirectoryPlan(plan) {
    const emailService = game.nightcity?.emailService;
    const mcs = this.masterContactService;
    const res = { actors: 0, contacts: 0, created: 0, failed: [] };
    const setActor = async (actorId, email) => {
      const a = game.actors.get(actorId);
      if (!a) throw new Error('character no longer exists');
      if (emailService?.forceSetEmail) await emailService.forceSetEmail(a, email);
      else await a.setFlag(MODULE_ID, 'email', email);
      res.actors++;
    };
    const setContact = async (contactId, email) => {
      const r = await mcs?.updateContact?.(contactId, { email });
      if (!r?.success) throw new Error(r?.error || 'contact update failed');
      res.contacts++;
    };
    for (const p of plan) {
      if (p.action === 'skip') continue;
      try {
        if (p.action === 'update-actor') {
          await setActor(p.targetId, p.email);
          if (p.also?.contactId) await setContact(p.also.contactId, p.email);
        } else if (p.action === 'update-contact') {
          await setContact(p.targetId, p.email);
          if (p.also?.actorId) await setActor(p.also.actorId, p.email);
        } else if (p.action === 'create-contact') {
          const r = await mcs?.addContact?.({ name: p.name, email: p.email, type: 'npc', notes: 'Created by the address import (Admin → Tools → Email Domains).' });
          if (!r?.success) throw new Error(r?.error || 'contact create failed');
          res.created++;
        }
      } catch (err) {
        res.failed.push(`${p.targetName || p.name || p.email}: ${err?.message || err}`);
        log.warn(`ToolsTab: address import row ${p.line} failed — ${err?.message || err}`);
      }
    }
    const parts = [];
    if (res.actors) parts.push(`${res.actors} character${res.actors !== 1 ? 's' : ''}`);
    if (res.contacts) parts.push(`${res.contacts} contact${res.contacts !== 1 ? 's' : ''}`);
    if (res.created) parts.push(`${res.created} new contact${res.created !== 1 ? 's' : ''}`);
    ncmNotify.info(`NCM | Addresses applied: ${parts.join(', ') || 'nothing'}.`);
    if (res.failed.length) ncmNotify.warn(`NCM | ${res.failed.length} row${res.failed.length !== 1 ? 's' : ''} failed — ${res.failed.join('; ')}`, { permanent: true });
    this.app?.render?.();
  }

  /** Blob download (the ContactsTab export pattern). */
  _downloadText(filename, text, mime = 'text/plain') {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Hidden file input → the file's text, or null when the picker was dismissed. */
  _pickTextFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.style.display = 'none';
      document.body.appendChild(input);
      let settled = false;
      const done = (v) => { if (settled) return; settled = true; input.remove(); resolve(v); };
      input.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return done(null);
        try { done(await file.text()); }
        catch (err) { ncmNotify.error(`NCM | Could not read the file: ${err?.message || err}`); done(null); }
      });
      // A dismissed picker fires no event; release the promise a beat after focus
      // returns (a chosen file's `change` lands well inside that beat and wins).
      window.addEventListener('focus', () => setTimeout(() => done(null), 1500), { once: true });
      input.click();
    });
  }

  /**
   * Reorganize NCM journals into subfolders with human-readable names.
   * Runs the migration tool from MessageRepository.
   */
  async onReorganizeJournals(event, target) {
    const confirmed = await adminConfirm({
      title: 'Reorganize Journals',
      content: `<p>This will:</p>
        <ul style="margin: 8px 0 8px 16px; font-size: 13px;">
          <li>Create subfolders: <b>Inboxes</b>, <b>NPC Mail</b>, <b>Data Shards</b>, <b>Deleted</b></li>
          <li>Rename journals to readable names (e.g. "V — Inbox")</li>
          <li>Rename message pages (e.g. "Rogue — Need your help | 03/15/2045")</li>
          <li>Move journals into correct subfolders</li>
        </ul>
        <p>This is safe to run multiple times and won't delete any data.</p>`,
    });
    if (!confirmed) return;

    const repo = game.nightcity?.messageRepository;
    if (!repo) return ncmNotify.error('NCM | MessageRepository not available.');

    const stats = await repo.migrateJournalOrganization();
    const total = stats.inboxes + stats.contacts + stats.shards;
    if (total > 0 || stats.pages > 0) {
      ncmNotify.info(
        `NCM | Done: ${stats.inboxes} inbox(es), ${stats.contacts} NPC mail, ${stats.shards} shard(s), ${stats.pages} page(s) renamed.`
      );
    } else {
      ncmNotify.info('NCM | Journals are already organized — nothing to do.');
    }
  }

  /**
   * Import / reinstall the NCM macro compendiums into world folders.
   *
   * This IS the explicit "reinstall": the compendium packs are canonical and
   * never auto-write to the world. Each click imports missing macros and
   * overwrites the body/name/img of macros this module created (flag
   * `managed: true`). Macros the GM authored or un-managed are never touched.
   */
  async onImportMacros(event, target) {
    const confirmed = await adminConfirm({
      title: 'Import / Reinstall NCM Macros',
      content: `<p>Import the Night City Messenger macro compendiums into your world:</p>
        <ul style="margin: 8px 0 8px 16px; font-size: 13px;">
          <li>Folders <b>NCM — Player Tools</b> and <b>NCM — GM Tools</b></li>
          <li>Missing macros are created; module-managed macros are reset to the shipped version</li>
          <li>Your own macros and any you've detached are <b>never</b> overwritten</li>
        </ul>
        <p>Player Tools are shared with players (Observer); GM Tools stay GM-only.</p>`,
    });
    if (!confirmed) return;

    const specs = [
      { pack: `${MODULE_ID}.ncm-macros-player`, folder: 'NCM — Player Tools' },
      { pack: `${MODULE_ID}.ncm-macros-gm`, folder: 'NCM — GM Tools' },
    ];

    let created = 0;
    let updated = 0;
    let skipped = 0;

    try {
      for (const spec of specs) {
        const pack = game.packs.get(spec.pack);
        if (!pack) {
          ncmNotify.warn(`NCM | Compendium "${spec.pack}" not found — is the module fully loaded?`);
          continue;
        }

        let folder = game.folders.find(f => f.type === 'Macro' && f.name === spec.folder);
        if (!folder) folder = await Folder.create({ name: spec.folder, type: 'Macro' });

        const sources = await pack.getDocuments();
        for (const src of sources) {
          const sourceId = src.getFlag(MODULE_ID, 'sourceId') ?? src.id;
          const existing = game.macros.find(m => m.getFlag(MODULE_ID, 'sourceId') === sourceId);

          const data = {
            name: src.name,
            type: 'script',
            img: src.img,
            scope: 'global',
            command: src.command,
            folder: folder.id,
            ownership: { default: src.ownership?.default ?? 0 },
            flags: { [MODULE_ID]: { managed: true, sourceId } },
          };

          if (!existing) {
            await Macro.create(data);
            created++;
          } else if (existing.getFlag(MODULE_ID, 'managed') === true) {
            await existing.update(data);
            updated++;
          } else {
            skipped++; // GM detached this one — leave it alone
          }
        }
      }

      log.info(`NCM macros: ${created} created, ${updated} reset, ${skipped} preserved`);
      ncmNotify.info(
        `NCM | Macros installed — ${created} new, ${updated} reset to shipped, ${skipped} preserved.`
      );
    } catch (error) {
      console.error(`${MODULE_ID} | Macro import failed:`, error);
      ncmNotify.error('NCM | Macro import failed. Check console.');
    }
  }

  // ═══════════════════════════════════════════════════════════
  //  Danger Zone
  // ═══════════════════════════════════════════════════════════

  async onPurgeMessages(event, target) {
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    // ── Gather purge targets: character/contact inboxes + data shards ──
    const inboxTargets = [];
    for (const journal of game.journal ?? []) {
      const info = MessageRepository.identifyInbox(journal);
      if (!info) continue;
      const count = journal.pages.filter(p => p.flags?.[MODULE_ID]?.messageId).length;
      if (count === 0) continue;
      const contact = info.isContact ? this.masterContactService?.getContact?.(info.ownerId) : null;
      const actor = info.isContact ? null : game.actors?.get(info.ownerId);
      const name = (info.isContact ? contact?.name : actor?.name) || journal.name || (info.isContact ? 'Contact' : 'Actor');
      inboxTargets.push({
        key: `inbox:${journal.id}`,
        group: info.isContact ? 'Contact Inboxes' : 'Character Inboxes',
        name,
        img: (info.isContact ? contact?.portrait : actor?.img) || 'icons/svg/mystery-man.svg',
        label: `${name} (${count})`,
        journalId: journal.id,
        count,
      });
    }

    const shardTargets = [];
    for (const shard of this._collectDataShards()) {
      const count = (this.dataShardService?.getShardMessages?.(shard) ?? []).length;
      if (count === 0) continue;
      shardTargets.push({
        key: `shard:${shard.uuid}`,
        group: 'Data Shards',
        name: shard.name,
        img: shard.img || 'icons/svg/item-bag.svg',
        label: `${shard.name} (${count})`,
        shardUuid: shard.uuid,
        count,
      });
    }

    // Conversations are their own journals, one per chat. Purging one deletes the whole chat, for everyone in it.
    const convSvc = game.nightcity?.conversationService;
    const convTargets = (convSvc?.all?.() || []).map((c) => ({
      key: `conv:${c.id}`,
      group: 'Conversations',
      name: titleFor(c),
      img: 'icons/svg/mystery-man.svg',
      label: `${titleFor(c)} (${c.lastSeq})`,
      convId: c.id,
      count: c.lastSeq,
    }));

    const all = [...inboxTargets, ...shardTargets, ...convTargets];
    if (all.length === 0) {
      ncmNotify.info('NCM | No messages to purge.');
      return;
    }

    // ── Pick the target in the shared searchable picker (one chip per group) ──
    // A grouped <select> listed every inbox and every shard in the world with no
    // search; the picker gives search, chips and portraits, and keeps the one
    // deliberate "everything" row at the top.
    const inboxTotal = inboxTargets.reduce((s, t) => s + t.count, 0);
    const entries = [
      ...(inboxTargets.length ? [{ id: 'all-inboxes', name: 'ALL inboxes — character + contact', group: 'Everything', img: 'icons/svg/hazard.svg', note: `${inboxTotal} msgs` }] : []),
      ...all.map((t) => ({ id: t.key, name: t.name, group: t.group, img: t.img, note: `${t.count} msg${t.count === 1 ? '' : 's'}` })),
    ];
    const pick = await showNamePicker({
      title: '⚠ Purge Messages',
      hint: 'Pick what to purge. The count is messages. This permanently deletes them — a confirm follows.',
      entries,
      placeholder: 'search inboxes or shards…',
      closeLabel: 'Cancel',
    });
    const selected = pick?.id || null;
    if (!selected) return;

    // Resolve the confirm label + count.
    let label, count;
    if (selected === 'all-inboxes') { label = 'ALL inboxes'; count = inboxTotal; }
    else { const t = all.find(x => x.key === selected); label = t?.label ?? 'target'; count = t?.count ?? 0; }

    const confirmed = await adminConfirm({
      title: '⚠ Confirm Purge',
      content: `<p>Permanently delete <strong>${count}</strong> message(s) from <strong>${esc(label)}</strong>?</p><p style="color:#ff0033;"><strong>This cannot be undone.</strong></p>`,
    });
    if (!confirmed) return;

    // ── Execute ──
    try {
      let deleted = 0;
      if (selected === 'all-inboxes') {
        for (const t of inboxTargets) deleted += await this._purgeInboxJournal(t.journalId);
      } else if (selected.startsWith('inbox:')) {
        deleted += await this._purgeInboxJournal(all.find(x => x.key === selected)?.journalId);
      } else if (selected.startsWith('shard:')) {
        deleted += await this._purgeShard(all.find(x => x.key === selected)?.shardUuid);
      } else if (selected.startsWith('conv:')) {
        const t = all.find(x => x.key === selected);
        const res = await convSvc?.destroy?.(t?.convId);
        if (res?.ok) deleted += t.count;
      }
      log.info(`Purged ${deleted} message(s) from ${label}`);
      ncmNotify.info(`NCM | Purged ${deleted} message(s) from ${label}.`);
      this.app?.render?.(false);
    } catch (error) {
      console.error(`${MODULE_ID} | Purge failed:`, error);
      ncmNotify.error('NCM | Purge failed. Check console.');
    }
  }

  /** Collect every data-shard Item (world + actor-owned). */
  _collectDataShards() {
    const shards = [];
    for (const item of game.items ?? []) {
      if (item.getFlag(MODULE_ID, 'isDataShard') === true) shards.push(item);
    }
    for (const actor of game.actors ?? []) {
      for (const item of actor.items ?? []) {
        if (item.getFlag(MODULE_ID, 'isDataShard') === true) shards.push(item);
      }
    }
    return shards;
  }

  /** Delete every message page in an inbox journal (keeps the empty inbox). */
  async _purgeInboxJournal(journalId) {
    const journal = journalId ? game.journal?.get(journalId) : null;
    if (!journal) return 0;
    const pageIds = journal.pages.filter(p => p.flags?.[MODULE_ID]?.messageId).map(p => p.id);
    if (pageIds.length === 0) return 0;
    await journal.deleteEmbeddedDocuments('JournalEntryPage', pageIds);
    return pageIds.length;
  }

  /** Delete every entry from a data shard (keeps the shard item). */
  async _purgeShard(shardUuid) {
    const shard = shardUuid ? await fromUuid(shardUuid) : null;
    if (!shard) return 0;
    const entries = this.dataShardService?.getShardMessages?.(shard) ?? [];
    let n = 0;
    for (const entry of entries) {
      const r = await this.dataShardService?.removeMessage?.(shard, entry.messageId);
      if (r?.success) n++;
    }
    return n;
  }

  // ═══════════════════════════════════════════════════════════
  //  Orphan Audit — find & clean NCM data whose owner is gone
  // ═══════════════════════════════════════════════════════════

  /**
   * Scan for orphans: inbox journals whose actor/master-contact no longer
   * exists, scene pins pointing at deleted terminal items, and heat entries
   * for deleted actors. Reports findings and offers a confirmed cleanup.
   */
  async onOrphanAudit(event, target) {
    const found = this._gatherOrphans();
    const total = found.inboxes.length + found.pins.length + found.heatActors.length + found.groupMembers.length + found.phoneOwners.length + found.conversations.length
      + found.identityLinks.patches.length;

    if (total === 0 && !found.emptyInboxes.length) {
      ncmNotify.info('NCM | Orphan audit clean — nothing to remove.');
      return;
    }

    const li = (s) => `<li>${s}</li>`;
    const lines = [];
    if (found.inboxes.length) {
      lines.push(`<p><strong>${found.inboxes.length}</strong> inbox journal(s) whose owner no longer exists:</p><ul>` +
        found.inboxes.map(o => li(`${escapeHtml(o.journal.name)} <em>(${o.isContact ? 'contact' : 'actor'} ${escapeHtml(o.ownerId)})</em>`)).join('') + '</ul>');
    }
    if (found.pins.length) {
      lines.push(`<p><strong>${found.pins.length}</strong> scene pin(s) pointing at deleted terminals:</p><ul>` +
        found.pins.map(p => li(`"${escapeHtml(p.note.label || p.note.text || 'unnamed pin')}" on ${escapeHtml(p.scene.name)}`)).join('') + '</ul>');
    }
    if (found.heatActors.length) {
      lines.push(`<p><strong>${found.heatActors.length}</strong> heat entr(ies) keyed to deleted actors.</p>`);
    }
    if (found.groupMembers.length) {
      lines.push(`<p><strong>${found.groupMembers.length}</strong> contact-group member(s) that resolve to nothing (no address, no living actor or directory entry):</p><ul>` +
        found.groupMembers.map(g => li(`${escapeHtml(g.memberName || '(unnamed)')} in <em>${escapeHtml(g.groupName)}</em> (${g.scope === 'master' ? 'GM group' : `${escapeHtml(g.actorName)}'s group`})`)).join('') + '</ul>');
    }

    if (found.phoneOwners.length) {
      lines.push(`<p><strong>${found.phoneOwners.length}</strong> phone line(s) whose owner no longer exists. Their numbers retire and are never given out again:</p><ul>` +
        found.phoneOwners.map(o => li(`${escapeHtml(o.number)} <em>(${escapeHtml(o.name || 'unnamed')})</em>`)).join('') + '</ul>');
    }

    if (found.conversations.length) {
      lines.push(`<p><strong>${found.conversations.length}</strong> conversation(s) where nobody left in them still exists:</p><ul>` +
        found.conversations.map(c => li(escapeHtml(titleFor(c)))).join('') + '</ul>');
    }

    if (found.identityLinks.stranded.length) {
      lines.push(`<p><strong>${found.identityLinks.stranded.length}</strong> alias(es) whose main identity was deleted. One of them becomes the main, so their mail has somewhere to go:</p><ul>` +
        found.identityLinks.stranded.map(c => li(escapeHtml(c.name || c.email || c.id))).join('') + '</ul>');
    }
    if (found.identityLinks.deadLinks.length) {
      lines.push(`<p><strong>${found.identityLinks.deadLinks.length}</strong> contact(s) linked to a character that was deleted. The link is cleared, so mail reaches the contact's own inbox:</p><ul>` +
        found.identityLinks.deadLinks.map(c => li(escapeHtml(c.name || c.email || c.id))).join('') + '</ul>');
    }

    // Empty inboxes: a separate, opt-in list — never removed unless the box is ticked.
    let emptyBlock = '';
    if (found.emptyInboxes.length) {
      const owner = (o) => { const a = o.isContact ? null : game.actors?.get(o.ownerId); return a ? (isPlayerCharacter(a) ? 'player character' : a.type) : 'contact'; };
      emptyBlock = `<hr><p><strong>${found.emptyInboxes.length}</strong> empty inbox journal(s) — no mail, no call logs. Most were made by an older version's unread badge. An inbox comes back by itself with its first mail.</p><ul>`
        + found.emptyInboxes.map((o) => li(`${escapeHtml(o.journal.name)} <em>(${escapeHtml(owner(o))})</em>`)).join('') + '</ul>'
        + '<label style="display:flex;gap:6px;align-items:center;text-transform:none;font-weight:400;cursor:pointer"><input type="checkbox" name="ncm-orphan-empty"> Delete these empty inboxes too</label>';
    }
    let doClean = false;
    let delEmpty = false;
    await new Promise((resolve) => {
      adminDialog({
        title: 'Orphan Audit',
        content: `<div style="max-height:320px;overflow-y:auto;overflow-x:hidden">${lines.join('')}${total ? '<p>Remove all of the above? Message pages inside a removed inbox are deleted with it.</p>' : ''}${emptyBlock}</div>`,
        buttons: {
          clean:  { icon: '<i class="fas fa-broom"></i>', label: 'Clean Up', callback: (html) => { doClean = true; const root = html?.[0] ?? html; delEmpty = !!root?.querySelector?.('[name="ncm-orphan-empty"]')?.checked; } },
          cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
        },
        default: 'cancel',
        close: () => resolve(),
      }).render(true);
    });
    if (!doClean) return;

    try {
      let removed = 0;
      for (const o of found.inboxes) { await o.journal.delete(); removed++; }
      if (delEmpty) {
        // still empty right now? (mail may have arrived while the dialog was open)
        for (const o of found.emptyInboxes) { if (!(o.journal.pages?.size ?? 0) && game.journal?.get(o.journal.id)) { await o.journal.delete(); removed++; } }
      }
      for (const p of found.pins)    { await p.note.delete();    removed++; }
      if (found.heatActors.length) {
        const map = foundry.utils.deepClone(game.settings.get(MODULE_ID, 'traceHeat') ?? {});
        for (const { objectId, actorId } of found.heatActors) {
          if (map[objectId]) {
            delete map[objectId][actorId];
            if (Object.keys(map[objectId]).length === 0) delete map[objectId];
            removed++;
          }
        }
        await game.settings.set(MODULE_ID, 'traceHeat', map);
      }
      if (found.groupMembers.length) {
        removed += await this._pruneGroupMembers(found.groupMembers);
      }
      const calls = game.nightcity?.callService;
      for (const owner of new Map(found.phoneOwners.map((o) => [o.contactId || o.actorId, o])).values()) {
        await calls?.retireOwner?.({ actorId: owner.contactId ? null : owner.actorId, contactId: owner.contactId || null, why: 'Owner gone' });
        removed++;
      }
      for (const c of found.conversations) {
        const res = await game.nightcity?.conversationService?.destroy?.(c.id);
        if (res?.ok) removed++;
      }
      if (found.identityLinks.patches.length) {
        const res = await this.masterContactService?.repairIdentityLinks?.({ apply: true });
        removed += res?.changed || 0;
      }
      log.info(`Orphan audit removed ${removed} orphaned record(s)`);
      ncmNotify.info(`NCM | Orphan audit removed ${removed} orphaned record(s).`);
      this.app?.render?.(false);
    } catch (error) {
      console.error(`${MODULE_ID} | Orphan cleanup failed:`, error);
      ncmNotify.error('NCM | Orphan cleanup failed. Check console.');
    }
  }

  /**
   * Factory Reset — Danger Zone. Shows a census of everything the reset will
   * touch, requires the GM to type RESET, then runs {@link runFactoryReset}
   * (which reloads every client). The "reset world settings" checkbox lets a
   * GM wipe the DATA but keep networks / the master directory / templates.
   */
  async onFactoryReset(event, target) {
    if (!game.user?.isGM) return;
    const plan = gatherResetPlan();
    const li = (s) => `<li>${s}</li>`;
    const rows = [
      li(`<b>${plan.journals}</b> NCM journal(s) — inboxes, NPC mail, shard &amp; terminal journals — and the <b>${plan.folders}</b>-folder "Night City Messenger" tree`),
      li(`<b>${plan.pins}</b> terminal scene pin(s)`),
      li(`<b>${plan.managedMacros}</b> module-installed macro(s) (your own macros are kept)`),
      ...plan.flagged.map(f => li(`<b>${f.count}</b> NCM flag block(s) on <code>${f.label}</code> — contacts, emails, shard/terminal conversions, scene networks…`)),
    ];
    const content = `
      <div style="max-height:360px; overflow-y:auto; overflow-x:hidden; display:flex; flex-direction:column; gap:8px;">
        <p style="margin:0; color:var(--ncm-danger); font-weight:700;">
          <i class="fas fa-triangle-exclamation"></i> This returns the world to "NCM was never installed". It cannot be undone — back up the world first.
        </p>
        <ul style="margin:0 0 0 16px; padding:0;">${rows.join('')}</ul>
        <label class="ncm-fr-opt" style="display:flex; align-items:center; gap:8px; text-transform:none; font-weight:400; cursor:pointer;">
          <input type="checkbox" name="resetSettings" checked>
          <span>Also reset <b>${plan.settings}</b> world setting(s) to defaults — networks, master contact directory, spam / entry / theme templates, security log &amp; heat, module preferences. Untick to wipe the data but keep your configuration.</span>
        </label>
        <p style="margin:0; font-size:11px; color:var(--ncm-text-secondary);">Compendium packs and each player's own client preferences (theme, sound) are never touched. Every client reloads when it finishes.</p>
        <label style="display:flex; flex-direction:column; gap:4px; text-transform:none; font-weight:400;">
          <span>Type <b>RESET</b> to enable the button:</span>
          <input type="text" name="confirmWord" autocomplete="off" spellcheck="false" style="font-family:var(--ncm-font-mono); letter-spacing:.1em;">
        </label>
      </div>`;

    let go = false;
    let resetSettings = true;
    await new Promise((resolve) => {
      const dlg = adminDialog({
        title: 'Factory Reset — Night City Messenger',
        content,
        buttons: {
          reset: {
            icon: '<i class="fas fa-bomb"></i>',
            label: 'Factory Reset',
            callback: (html) => {
              const word = (htmlOf(html).querySelector('[name="confirmWord"]')?.value || '').trim().toUpperCase();
              if (word !== 'RESET') { ncmNotify.warn('NCM | Type RESET to confirm.'); return; }
              resetSettings = !!htmlOf(html).querySelector('[name="resetSettings"]')?.checked;
              go = true;
            },
          },
          cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
        },
        default: 'cancel',
        render: (html) => {
          // The button starts disabled and only arms once the word is typed —
          // a click-through on a reset dialog must be impossible.
          const btn = html.find('button[data-button="reset"]');
          btn.prop('disabled', true);
          html.find('[name="confirmWord"]').on('input', (e) => {
            btn.prop('disabled', (e.currentTarget.value || '').trim().toUpperCase() !== 'RESET');
          });
        },
        close: () => resolve(),
      }, { width: 520, classes: ['ncm-time-config-dialog'] });
      dlg.render(true);
    });
    if (!go) return;

    try {
      ncmNotify.info('NCM | Factory reset running…');
      const r = await runFactoryReset({ resetSettings, reload: true });
      ncmNotify.info(
        `NCM | Factory reset done — ${r.journals} journal(s), ${r.pins} pin(s), ${r.macros} macro(s), `
        + `${r.stripped} flag block(s), ${r.settings} setting(s). Reloading.`,
        { permanent: true }
      );
    } catch (error) {
      console.error(`${MODULE_ID} | Factory reset failed:`, error);
      ncmNotify.error(`NCM | Factory reset failed: ${error?.message || error}. Check the console; the world may be partly reset.`, { permanent: true });
    }
  }

  /** Collect every orphaned inbox journal, stale terminal scene pin, and dead-actor heat entry. */
  _gatherOrphans() {
    const inboxes = [];
    // Inboxes with no pages at all, for an owner who still exists — mostly made by the old unread badge (audit
    // PERF-01) for every NPC, vehicle and Black ICE. Listed, deleted only if the GM ticks the box: an inbox comes
    // back by itself with the first mail.
    const emptyInboxes = [];
    for (const journal of game.journal ?? []) {
      const info = MessageRepository.identifyInbox(journal);
      if (!info) continue;
      const exists = info.isContact
        ? !!this.masterContactService?.getContact?.(info.ownerId)
        : !!game.actors?.get(info.ownerId);
      if (!exists) inboxes.push({ journal, ...info });
      else if (!(journal.pages?.size ?? journal.pages?.length ?? 0)) emptyInboxes.push({ journal, ...info });
    }

    const pins = [];
    for (const scene of game.scenes ?? []) {
      for (const note of scene.notes ?? []) {
        const itemId = note.getFlag?.(MODULE_ID, 'terminalItemId');
        if (itemId && !game.items?.get(itemId)) pins.push({ scene, note });
        // a payphone pin whose payphone was deleted
        const ppId = note.getFlag?.(MODULE_ID, 'accessPayphone');
        if (ppId && !game.nightcity?.payphoneService?.get?.(ppId)) pins.push({ scene, note });
      }
    }

    const heatActors = [];
    let heatMap = {};
    heatMap = getSetting('traceHeat', {}) ?? {};
    for (const [objectId, byActor] of Object.entries(heatMap)) {
      for (const actorId of Object.keys(byActor ?? {})) {
        if (!game.actors?.get(actorId)) heatActors.push({ objectId, actorId });
      }
    }

    // Contact-group members that resolve to nothing in this world — no
    // address to send to, and the id hints point at deleted documents. A
    // member with an address is NOT an orphan (a raw address is still sendable).
    const groupMembers = [];
    const groupSvc = game.nightcity?.contactGroupService;
    if (groupSvc) {
      const world = worldAdapter();
      const scan = (groups, scope, actorId, actorName) => {
        for (const g of groups) {
          for (const m of g.members || []) {
            const r = resolveMember(m, world);
            if (!r.resolvedBy && !m.email) groupMembers.push({ scope, actorId, actorName, groupId: g.id, groupName: g.name, memberKey: JSON.stringify(m), memberName: m.name });
          }
        }
      };
      scan(groupSvc.getMasterGroups(), 'master', null, 'GM');
      for (const actor of game.actors ?? []) {
        const list = groupSvc.getActorGroups(actor.id);
        if (list.length) scan(list, 'actor', actor.id, actor.name);
      }
    }

    // Phone lines whose owner is gone. Deleting one retires its numbers as it happens; this catches what was missed,
    // such as a character deleted while no GM was online. Shared lines and machines have no single owner.
    const phoneOwners = [];
    for (const l of Object.values(game.nightcity?.callService?.lines?.() || {})) {
      const o = l?.owner;
      if (!o || l.members || l.kind === 'terminal') continue;
      const gone = o.contactId ? !this.masterContactService?.getContact?.(o.contactId) : (o.actorId ? !game.actors?.get(o.actorId) : false);
      if (gone) phoneOwners.push({ number: l.number, name: o.name || '', contactId: o.contactId || null, actorId: o.actorId || null });
    }

    // A conversation whose remaining members all point at nothing can never be read again.
    const conversations = [];
    const convSvc = game.nightcity?.conversationService;
    for (const c of convSvc?.all?.() || []) {
      const stillThere = c.members.some((m) => isIn(m) && (m.contactId ? !!this.masterContactService?.getContact?.(m.contactId) : m.actorId ? !!game.actors?.get(m.actorId) : !!m.email));
      if (!stillThere) conversations.push(c);
    }

    // Directory links that point at nothing (audit DATA-16): aliases whose main identity was deleted, and entries
    // linked to a deleted character. Both are repaired, not removed — the contacts stay.
    let identityLinks = { stranded: [], deadLinks: [], patches: [] };
    try { identityLinks = this.masterContactService?.repairIdentityLinks ? planIdentityRepairs(this.masterContactService.getAll?.() || [], (id) => !!game.actors?.get(id)) : identityLinks; }
    catch { /* directory unavailable */ }

    return { inboxes, pins, heatActors, groupMembers, phoneOwners, conversations, emptyInboxes, identityLinks };
  }

  /**
   * Drop dead members from their groups; a group left empty is deleted.
   * @param {Array<{scope: string, actorId: string|null, groupId: string, memberKey: string}>} dead
   * @returns {Promise<number>} records removed
   */
  async _pruneGroupMembers(dead) {
    const groupSvc = game.nightcity?.contactGroupService;
    if (!groupSvc) return 0;
    let removed = 0;
    const byGroup = new Map();
    for (const d of dead) {
      const k = `${d.scope}:${d.actorId || ''}:${d.groupId}`;
      if (!byGroup.has(k)) byGroup.set(k, { ...d, keys: new Set() });
      byGroup.get(k).keys.add(d.memberKey);
    }
    for (const g of byGroup.values()) {
      const group = g.scope === 'master' ? groupSvc.getMasterGroup(g.groupId) : groupSvc.getActorGroup(g.actorId, g.groupId);
      if (!group) continue;
      const members = group.members.filter(m => !g.keys.has(JSON.stringify(m)));
      removed += group.members.length - members.length;
      if (members.length) {
        if (g.scope === 'master') await groupSvc.saveMasterGroup({ ...group, members });
        else await groupSvc.saveActorGroup(g.actorId, { ...group, members });
      } else if (g.scope === 'master') {
        await groupSvc.deleteMasterGroup(g.groupId);
      } else {
        await groupSvc.deleteActorGroup(g.actorId, g.groupId);
      }
    }
    return removed;
  }
}
