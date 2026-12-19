/**
 * XPIDER Shared AutoCruiser Pro Obstacle Escape Engine (RC60 · GMaps & BingMaps · MV3 CSP-Safe)
 *
 * Implements the exact 3-cycle obstacle-escape state machine for both GMaps Business Finder
 * and Bing Maps Business Finder:
 *   1. Detect K consecutive empty sectors (K = configured Empty-Sector Skip, clamped 2..5).
 *   2. Phase A: Perform K consecutive fast moves in the SAME horizontal direction -> search & check leads.
 *      - If leads found: reset consecutiveEmpty & failedCycles to 0, resume normal harvesting!
 *   3. Phase B (if still no leads): Advance to next scanline (1 SOUTH move + flip horizontal direction
 *      EAST <-> WEST), perform K consecutive fast moves in the flipped direction -> search & check leads.
 *      - If leads found: reset consecutiveEmpty & failedCycles to 0, resume normal harvesting!
 *   4. Cycle tracking: If still no leads, increment failedCycles (1 -> 2 -> 3).
 *      - Cycles 1 & 2: resume normal lead scanning from the landing position (if any lead is found,
 *        failedCycles resets to 0; otherwise K consecutive empty hits trigger the next cycle).
 *      - Cycle 3 failure (3 consecutive cycles without finding leads): show non-blocking
 *        "⚠️ 장애물 발견" popup modal + pause exploration (preserving all collected leads & settings)
 *        until operator clicks [▶ 탐색 재개] or [⏹ 탐색 종료].
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XpiderObstacleEscape = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  const DEFAULT_SKIP_THRESHOLD = 3;
  const MIN_SKIP_THRESHOLD = 2;
  const MAX_SKIP_THRESHOLD = 5;
  const SAME_DIR_ESCAPE_MOVES = DEFAULT_SKIP_THRESHOLD;
  const NEXT_LINE_ESCAPE_MOVES = DEFAULT_SKIP_THRESHOLD;
  const MAX_OBSTACLE_CYCLES = 3;
  const MODAL_ID = 'xpider-obstacle-modal';

  function clampSkipThreshold(k) {
    const n = Number(k);
    if (!Number.isFinite(n)) return DEFAULT_SKIP_THRESHOLD;
    return Math.max(MIN_SKIP_THRESHOLD, Math.min(MAX_SKIP_THRESHOLD, Math.round(n)));
  }

  function dirToLabel(dir) {
    return Number(dir) >= 0 ? 'EAST' : 'WEST';
  }

  function createObstacleEscapeController(options = {}) {
    const emptySkipThreshold = clampSkipThreshold(options.emptySkipThreshold);
    const rawSameDir = Number(options.sameDirMoves);
    const rawNextLine = Number(options.nextLineMoves);
    const sameDirMoves = (Number.isFinite(rawSameDir) && rawSameDir >= 1) ? Math.round(rawSameDir) : emptySkipThreshold;
    const nextLineMoves = (Number.isFinite(rawNextLine) && rawNextLine >= 1) ? Math.round(rawNextLine) : emptySkipThreshold;
    const maxCycles = Math.max(1, Number(options.maxCycles) || MAX_OBSTACLE_CYCLES);

    const state = {
      emptySkipThreshold,
      sameDirMoves,
      nextLineMoves,
      maxCycles,
      consecutiveEmpty: 0,
      failedCycles: 0,
      pausedForObstacle: false,
      inEscape: false,
      totalEscapesTriggered: 0,
      totalEscapesSucceeded: 0,
      lastEscapeOutcome: null
    };

    function getState() {
      return Object.assign({}, state);
    }

    function onLeadsFound() {
      state.consecutiveEmpty = 0;
      state.failedCycles = 0;
      state.pausedForObstacle = false;
      state.inEscape = false;
      return getState();
    }

    function onResumedFromObstacle() {
      state.consecutiveEmpty = 0;
      state.failedCycles = 0;
      state.pausedForObstacle = false;
      state.inEscape = false;
      return getState();
    }

    function onEmptyConfirmed() {
      state.consecutiveEmpty++;
      if (state.consecutiveEmpty < state.emptySkipThreshold) {
        return {
          action: 'CONTINUE_ROW',
          consecutiveEmpty: state.consecutiveEmpty,
          threshold: state.emptySkipThreshold,
          failedCycles: state.failedCycles,
          maxCycles: state.maxCycles,
          state: getState()
        };
      }
      state.consecutiveEmpty = 0;
      state.totalEscapesTriggered++;
      return {
        action: 'START_OBSTACLE_ESCAPE',
        cycleNumber: state.failedCycles + 1,
        maxCycles: state.maxCycles,
        sameDirMoves: state.sameDirMoves,
        nextLineMoves: state.nextLineMoves,
        threshold: state.emptySkipThreshold,
        state: getState()
      };
    }

    /**
     * Executes one full obstacle-escape cycle:
     *   Phase A: K consecutive moves in the same direction -> search & check leads
     *   Phase B: 1 SOUTH move + flip direction + K consecutive moves -> search & check leads
     *   Phase C: If still no leads -> failedCycles++; pause after 3 consecutive failed cycles.
     */
    async function executeEscapeCycle(hooks = {}) {
      const isActive = typeof hooks.isActive === 'function' ? hooks.isActive : () => true;
      const getDirection = typeof hooks.getDirection === 'function' ? hooks.getDirection : () => 1;
      const flipDirection = typeof hooks.flipDirection === 'function' ? hooks.flipDirection : () => -getDirection();
      const moveHorizontal = typeof hooks.moveHorizontal === 'function' ? hooks.moveHorizontal : async () => ({ moved: true });
      const moveSouth = typeof hooks.moveSouth === 'function' ? hooks.moveSouth : async () => ({ moved: true });
      const searchAndCheckLeads = typeof hooks.searchAndCheckLeads === 'function' ? hooks.searchAndCheckLeads : async () => ({ hasLeads: false, count: 0 });
      const onProgress = typeof hooks.onProgress === 'function' ? hooks.onProgress : () => {};
      const sleepFn = typeof hooks.sleep === 'function' ? hooks.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
      const stepDelayMs = Number.isFinite(Number(hooks.stepDelayMs)) ? Math.max(0, Number(hooks.stepDelayMs)) : 350;
      const southDelayMs = Number.isFinite(Number(hooks.southDelayMs)) ? Math.max(0, Number(hooks.southDelayMs)) : 450;

      const cycleNumber = state.failedCycles + 1;
      state.inEscape = true;

      try {
        // ── PHASE A: K consecutive moves in the SAME horizontal direction ──
        const startDir = Number(getDirection()) >= 0 ? 1 : -1;
        const startDirLabel = dirToLabel(startDir);
        let consecutiveMoveFail = 0;

        for (let i = 1; i <= state.sameDirMoves; i++) {
          if (!isActive()) {
            state.inEscape = false;
            return { outcome: 'STOPPED', phase: 'SAME_DIR_K', step: i, cycleNumber, state: getState() };
          }
          onProgress({
            phase: 'SAME_DIR_K',
            step: i,
            total: state.sameDirMoves,
            direction: startDirLabel,
            dirValue: startDir,
            cycleNumber,
            maxCycles: state.maxCycles,
            status: `🌊 빈구역 돌파 [사이클 ${cycleNumber}/${state.maxCycles}] 동일방향 ${i}/${state.sameDirMoves} (${startDirLabel})`
          });
          const mv = await moveHorizontal(startDir, { phase: 'SAME_DIR_K', step: i, total: state.sameDirMoves, cycleNumber });
          if (!isActive()) {
            state.inEscape = false;
            return { outcome: 'STOPPED', phase: 'SAME_DIR_K', step: i, cycleNumber, state: getState() };
          }
          if (mv && mv.moved === false) {
            consecutiveMoveFail++;
            if (consecutiveMoveFail >= 4) {
              state.inEscape = false;
              return { outcome: 'MOVE_FAILED', phase: 'SAME_DIR_K', step: i, cycleNumber, reason: mv.error || 'MAP_MOVE_FAILED', state: getState() };
            }
          } else {
            consecutiveMoveFail = 0;
          }
          if (stepDelayMs > 0 && i < state.sameDirMoves) {
            await sleepFn(stepDelayMs);
          }
        }

        if (!isActive()) {
          state.inEscape = false;
          return { outcome: 'STOPPED', phase: 'POST_SAME_DIR_K', cycleNumber, state: getState() };
        }

        onProgress({
          phase: 'CHECK_SAME_DIR_K',
          step: state.sameDirMoves,
          total: state.sameDirMoves,
          direction: startDirLabel,
          dirValue: startDir,
          cycleNumber,
          maxCycles: state.maxCycles,
          status: `🔍 동일방향 ${state.sameDirMoves}회 이동 완료 — 리드 탐색 확인 중 (사이클 ${cycleNumber}/${state.maxCycles})`
        });

        const check1 = await searchAndCheckLeads({ phase: 'POST_SAME_DIR_K', cycleNumber, direction: startDir });
        if (!isActive()) {
          state.inEscape = false;
          return { outcome: 'STOPPED', phase: 'POST_SAME_DIR_K', cycleNumber, state: getState() };
        }
        if (check1 && check1.blocked) {
          state.inEscape = false;
          return { outcome: 'BLOCKED', phase: 'POST_SAME_DIR_K', cycleNumber, reason: check1.reason || 'BLOCKED', state: getState() };
        }
        if (check1 && check1.hasLeads) {
          state.totalEscapesSucceeded++;
          state.lastEscapeOutcome = 'LEADS_FOUND_SAME_DIR';
          onLeadsFound();
          onProgress({
            phase: 'LEADS_FOUND_SAME_DIR',
            direction: startDirLabel,
            dirValue: startDir,
            cycleNumber,
            maxCycles: state.maxCycles,
            status: `✅ 동일방향 ${state.sameDirMoves}회 돌파 성공 — 리드 발견!`
          });
          return { outcome: 'LEADS_FOUND_SAME_DIR', cycleNumber, check: check1, state: getState() };
        }

        // ── PHASE B: Next Scanline (SOUTH + Flip Direction) + K consecutive moves ──
        const flippedRaw = flipDirection();
        const nextDir = Number(flippedRaw) >= 0 ? 1 : -1;
        const nextDirLabel = dirToLabel(nextDir);

        onProgress({
          phase: 'NEXT_LINE_SOUTH',
          step: 0,
          total: state.nextLineMoves,
          direction: nextDirLabel,
          dirValue: nextDir,
          cycleNumber,
          maxCycles: state.maxCycles,
          status: `⬇ 다음 탐색 라인 이동 (남쪽+${nextDirLabel} 방향반전 · 사이클 ${cycleNumber}/${state.maxCycles})`
        });

        await moveSouth(nextDir, { phase: 'NEXT_LINE_SOUTH', cycleNumber });
        if (!isActive()) {
          state.inEscape = false;
          return { outcome: 'STOPPED', phase: 'NEXT_LINE_SOUTH', cycleNumber, state: getState() };
        }
        if (southDelayMs > 0) {
          await sleepFn(southDelayMs);
        }

        consecutiveMoveFail = 0;
        for (let j = 1; j <= state.nextLineMoves; j++) {
          if (!isActive()) {
            state.inEscape = false;
            return { outcome: 'STOPPED', phase: 'NEXT_LINE_K', step: j, cycleNumber, state: getState() };
          }
          onProgress({
            phase: 'NEXT_LINE_K',
            step: j,
            total: state.nextLineMoves,
            direction: nextDirLabel,
            dirValue: nextDir,
            cycleNumber,
            maxCycles: state.maxCycles,
            status: `🌊 다음 라인 이동 [사이클 ${cycleNumber}/${state.maxCycles}] ${nextDirLabel} ${j}/${state.nextLineMoves}`
          });
          const mv2 = await moveHorizontal(nextDir, { phase: 'NEXT_LINE_K', step: j, total: state.nextLineMoves, cycleNumber });
          if (!isActive()) {
            state.inEscape = false;
            return { outcome: 'STOPPED', phase: 'NEXT_LINE_K', step: j, cycleNumber, state: getState() };
          }
          if (mv2 && mv2.moved === false) {
            consecutiveMoveFail++;
            if (consecutiveMoveFail >= 4) {
              state.inEscape = false;
              return { outcome: 'MOVE_FAILED', phase: 'NEXT_LINE_K', step: j, cycleNumber, reason: mv2.error || 'MAP_MOVE_FAILED', state: getState() };
            }
          } else {
            consecutiveMoveFail = 0;
          }
          if (stepDelayMs > 0 && j < state.nextLineMoves) {
            await sleepFn(stepDelayMs);
          }
        }

        if (!isActive()) {
          state.inEscape = false;
          return { outcome: 'STOPPED', phase: 'POST_NEXT_LINE_K', cycleNumber, state: getState() };
        }

        onProgress({
          phase: 'CHECK_NEXT_LINE_K',
          step: state.nextLineMoves,
          total: state.nextLineMoves,
          direction: nextDirLabel,
          dirValue: nextDir,
          cycleNumber,
          maxCycles: state.maxCycles,
          status: `🔍 다음 라인 ${state.nextLineMoves}회 이동 완료 — 리드 탐색 시작 (사이클 ${cycleNumber}/${state.maxCycles})`
        });

        const check2 = await searchAndCheckLeads({ phase: 'POST_NEXT_LINE_K', cycleNumber, direction: nextDir });
        if (!isActive()) {
          state.inEscape = false;
          return { outcome: 'STOPPED', phase: 'POST_NEXT_LINE_K', cycleNumber, state: getState() };
        }
        if (check2 && check2.blocked) {
          state.inEscape = false;
          return { outcome: 'BLOCKED', phase: 'POST_NEXT_LINE_K', cycleNumber, reason: check2.reason || 'BLOCKED', state: getState() };
        }
        if (check2 && check2.hasLeads) {
          state.totalEscapesSucceeded++;
          state.lastEscapeOutcome = 'LEADS_FOUND_NEXT_LINE';
          onLeadsFound();
          onProgress({
            phase: 'LEADS_FOUND_NEXT_LINE',
            direction: nextDirLabel,
            dirValue: nextDir,
            cycleNumber,
            maxCycles: state.maxCycles,
            status: `✅ 다음 라인 ${state.nextLineMoves}회 이동 후 리드 발견 — 수집 재개!`
          });
          return { outcome: 'LEADS_FOUND_NEXT_LINE', cycleNumber, check: check2, state: getState() };
        }

        // ── PHASE C: Cycle failed (0 leads found after both K-step same-dir & K-step next-line moves) ──
        state.failedCycles++;
        state.inEscape = false;

        if (state.failedCycles >= state.maxCycles) {
          state.pausedForObstacle = true;
          state.consecutiveEmpty = 0;
          state.lastEscapeOutcome = 'OBSTACLE_PAUSE_REQUIRED';
          return {
            outcome: 'OBSTACLE_PAUSE_REQUIRED',
            cycleNumber,
            failedCycles: state.failedCycles,
            maxCycles: state.maxCycles,
            direction: nextDirLabel,
            dirValue: nextDir,
            state: getState()
          };
        }

        // Landing spot had 0 leads -> counts as 1st confirmed empty view of next K-step detection
        state.consecutiveEmpty = state.emptySkipThreshold > 1 ? 1 : 0;
        state.lastEscapeOutcome = 'CYCLE_FAILED_CONTINUE_SCAN';
        onProgress({
          phase: 'CYCLE_FAILED_CONTINUE_SCAN',
          direction: nextDirLabel,
          dirValue: nextDir,
          cycleNumber,
          failedCycles: state.failedCycles,
          maxCycles: state.maxCycles,
          status: `⚠️ 사이클 ${state.failedCycles}/${state.maxCycles} 리드 미발견 — 현재 라인(${nextDirLabel}) 재탐색 계속`
        });
        return {
          outcome: 'CYCLE_FAILED_CONTINUE_SCAN',
          cycleNumber,
          failedCycles: state.failedCycles,
          maxCycles: state.maxCycles,
          consecutiveEmpty: state.consecutiveEmpty,
          direction: nextDirLabel,
          dirValue: nextDir,
          state: getState()
        };
      } catch (err) {
        state.inEscape = false;
        throw err;
      }
    }

    return {
      emptySkipThreshold,
      sameDirMoves,
      nextLineMoves,
      maxCycles,
      getState,
      onLeadsFound,
      onEmptyConfirmed,
      onResumedFromObstacle,
      executeEscapeCycle
    };
  }

  function dismissObstaclePopupModal(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || typeof d.getElementById !== 'function') return false;
    try {
      const existing = d.getElementById(MODAL_ID);
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
        return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * Renders a non-blocking, MV3 CSP-safe floating "⚠️ 장애물 발견" popup dialog on the map page.
   * Pointer-events are enabled ONLY on the dialog card (outer container has pointer-events: none)
   * so the user can freely drag the map to a new city while paused, then click [▶ 탐색 재개].
   */
  function showObstaclePopupModal(doc, opts = {}) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.body || typeof d.createElement !== 'function') return null;

    dismissObstaclePopupModal(d);

    const appName = String(opts.appName || 'XPIDER AutoCruiser Pro');
    const failedCycles = Number(opts.failedCycles) || MAX_OBSTACLE_CYCLES;
    const maxCycles = Number(opts.maxCycles) || MAX_OBSTACLE_CYCLES;
    const threshold = clampSkipThreshold(opts.emptySkipThreshold);
    const rawSameDir = Number(opts.sameDirMoves);
    const rawNextLine = Number(opts.nextLineMoves);
    const sameDirMoves = (Number.isFinite(rawSameDir) && rawSameDir >= 1) ? Math.round(rawSameDir) : threshold;
    const nextLineMoves = (Number.isFinite(rawNextLine) && rawNextLine >= 1) ? Math.round(rawNextLine) : threshold;
    const totalLeads = Math.max(0, Number(opts.totalLeads) || 0);
    const onResume = typeof opts.onResume === 'function' ? opts.onResume : () => {};
    const onStop = typeof opts.onStop === 'function' ? opts.onStop : () => {};

    const wrap = d.createElement('div');
    wrap.id = MODAL_ID;
    wrap.setAttribute('data-xpider-internal', '1');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', '장애물 발견');
    wrap.style.position = 'fixed';
    wrap.style.top = '0';
    wrap.style.left = '0';
    wrap.style.right = '0';
    wrap.style.bottom = '0';
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.justifyContent = 'center';
    wrap.style.zIndex = '2147483647';
    wrap.style.pointerEvents = 'none';
    wrap.style.fontFamily = "'Segoe UI', 'Malgun Gothic', system-ui, -apple-system, sans-serif";

    const card = d.createElement('div');
    card.setAttribute('data-xpider-internal', '1');
    card.style.pointerEvents = 'auto';
    card.style.width = 'min(420px, 90vw)';
    card.style.background = 'linear-gradient(160deg, #0f172a 0%, #1e293b 100%)';
    card.style.color = '#f8fafc';
    card.style.border = '2px solid #f59e0b';
    card.style.borderRadius = '14px';
    card.style.boxShadow = '0 22px 60px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(251, 191, 36, 0.25)';
    card.style.padding = '20px 22px';

    const header = d.createElement('div');
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.gap = '10px';
    header.style.marginBottom = '10px';

    const icon = d.createElement('span');
    icon.textContent = '⚠️';
    icon.style.fontSize = '24px';
    icon.style.lineHeight = '1';

    const titleWrap = d.createElement('div');
    const title = d.createElement('div');
    title.textContent = '장애물 발견 — 탐색 일시 정지';
    title.style.fontSize = '16px';
    title.style.fontWeight = '800';
    title.style.color = '#fde68a';

    const sub = d.createElement('div');
    sub.textContent = `${appName} · ${failedCycles}/${maxCycles} 연속 사이클 리드 미발견`;
    sub.style.fontSize = '11.5px';
    sub.style.color = '#94a3b8';
    sub.style.marginTop = '2px';

    titleWrap.appendChild(title);
    titleWrap.appendChild(sub);
    header.appendChild(icon);
    header.appendChild(titleWrap);

    const body = d.createElement('div');
    body.style.fontSize = '12.5px';
    body.style.lineHeight = '1.55';
    body.style.color = '#e2e8f0';
    body.style.background = 'rgba(15, 23, 42, 0.65)';
    body.style.border = '1px solid rgba(148, 163, 184, 0.22)';
    body.style.borderRadius = '9px';
    body.style.padding = '11px 13px';
    body.style.marginBottom = '14px';
    body.style.whiteSpace = 'pre-line';
    body.textContent =
      `바다·강·산 등 빈 구역(${threshold}회 연속) 감지 후\n` +
      `[동일방향 ${sameDirMoves}회 이동 → 남쪽+방향반전 ${nextLineMoves}회 이동] 회피 탐색을 총 ${failedCycles}회 연속 시도했으나 리드를 찾지 못했습니다.\n\n` +
      `• 현재까지 수집된 리드(${totalLeads}건)는 모두 안전하게 보존되어 있습니다.\n` +
      `• 이 팝업 바깥의 지도를 직접 드래그해 새 지역으로 이동한 뒤 [▶ 탐색 재개]를 누르세요.`;

    const btnRow = d.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = '10px';
    btnRow.style.justifyContent = 'flex-end';

    const stopBtn = d.createElement('button');
    stopBtn.id = 'xpider-obstacle-stop-btn';
    stopBtn.type = 'button';
    stopBtn.textContent = '⏹ 탐색 종료';
    stopBtn.style.padding = '9px 14px';
    stopBtn.style.borderRadius = '8px';
    stopBtn.style.border = '1px solid rgba(248, 113, 113, 0.55)';
    stopBtn.style.background = 'rgba(153, 27, 27, 0.45)';
    stopBtn.style.color = '#fecaca';
    stopBtn.style.fontSize = '12.5px';
    stopBtn.style.fontWeight = '700';
    stopBtn.style.cursor = 'pointer';

    const resumeBtn = d.createElement('button');
    resumeBtn.id = 'xpider-obstacle-resume-btn';
    resumeBtn.type = 'button';
    resumeBtn.textContent = '▶ 탐색 재개';
    resumeBtn.style.padding = '9px 16px';
    resumeBtn.style.borderRadius = '8px';
    resumeBtn.style.border = '1px solid rgba(52, 211, 153, 0.7)';
    resumeBtn.style.background = 'linear-gradient(135deg, #059669, #10b981)';
    resumeBtn.style.color = '#ffffff';
    resumeBtn.style.fontSize = '12.5px';
    resumeBtn.style.fontWeight = '800';
    resumeBtn.style.cursor = 'pointer';

    stopBtn.addEventListener('click', () => {
      dismissObstaclePopupModal(d);
      onStop();
    });
    resumeBtn.addEventListener('click', () => {
      dismissObstaclePopupModal(d);
      onResume();
    });

    btnRow.appendChild(stopBtn);
    btnRow.appendChild(resumeBtn);
    card.appendChild(header);
    card.appendChild(body);
    card.appendChild(btnRow);
    wrap.appendChild(card);
    d.body.appendChild(wrap);

    return wrap;
  }

  return {
    DEFAULT_SKIP_THRESHOLD,
    MIN_SKIP_THRESHOLD,
    MAX_SKIP_THRESHOLD,
    SAME_DIR_ESCAPE_MOVES,
    NEXT_LINE_ESCAPE_MOVES,
    MAX_OBSTACLE_CYCLES,
    MODAL_ID,
    clampSkipThreshold,
    dirToLabel,
    createObstacleEscapeController,
    showObstaclePopupModal,
    dismissObstaclePopupModal
  };
}));
