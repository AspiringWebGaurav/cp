import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { UpdateStatus } from '../types';
import { cleanVersion } from '../utils/version';

interface AppVersionBarProps {
  status: UpdateStatus;
}

export const AppVersionBar: React.FC<AppVersionBarProps> = ({ status }) => {
  const version = cleanVersion(status.currentVersion);
  const isManual = Boolean(status.isManualCheck);
  const isChecking = status.state === 'checking' && isManual;

  const pct = Math.min(100, Math.max(1, Math.round(status.progress?.percentage || 0)));

  const otaStageText = (() => {
    if (status.isSilentSync) return '';
    switch (status.state) {
      case 'checking':
        return isManual ? 'CHECKING' : '';
      case 'available':
        return 'UPDATE AVAILABLE';
      case 'up-to-date':
        return isManual ? 'UP TO DATE' : '';
      case 'error':
        return isManual ? 'FAILED' : '';
      case 'downloading':
        return `${pct}%`;
      case 'verifying':
        return 'VERIFYING';
      case 'patching':
        return 'PATCHING';
      case 'installing':
      case 'ready':
        return 'WORKING';
      case 'restarting':
        return 'RESTARTING';
      case 'waiting_timer':
      case 'queued':
        return 'QUEUED';
      default:
        return '';
    }
  })();

  const otaStageTone = (() => {
    switch (status.state) {
      case 'checking':
        return 'text-zinc-600 font-semibold animate-pulse';
      case 'error':
        return 'text-rose-600 font-semibold';
      case 'available':
        return 'text-emerald-600 font-semibold animate-pulse';
      case 'downloading':
      case 'up-to-date':
        return 'text-emerald-600 font-semibold';
      case 'verifying':
        return 'text-indigo-600 font-semibold animate-pulse';
      case 'patching':
        return 'text-violet-600 font-semibold animate-pulse';
      case 'installing':
      case 'ready':
        return 'text-sky-600 font-semibold animate-pulse';
      case 'restarting':
        return 'text-purple-600 font-semibold animate-pulse';
      case 'waiting_timer':
      case 'queued':
        return 'text-amber-600 font-semibold';
      default:
        return 'text-zinc-500';
    }
  })();

  const activeDlPct =
    !status.isSilentSync && status.state === 'downloading'
      ? pct
      : !status.isSilentSync &&
          (status.state === 'verifying' ||
            status.state === 'patching' ||
            status.state === 'installing' ||
            status.state === 'ready' ||
            status.state === 'restarting')
        ? 100
        : 0;

  const [displayedStage, setDisplayedStage] = useState(otaStageText);
  const [displayedTone, setDisplayedTone] = useState(otaStageTone);
  const [stageVisible, setStageVisible] = useState(Boolean(otaStageText));
  const [dlBarWidth, setDlBarWidth] = useState(activeDlPct);
  const hideTimerRef = useRef<number | null>(null);
  const versionRowRef = useRef<HTMLDivElement>(null);
  const versionLabelRef = useRef<HTMLSpanElement>(null);
  const versionBadgeRef = useRef<HTMLSpanElement>(null);
  const versionStageRef = useRef<HTMLSpanElement>(null);
  const [layoutMetrics, setLayoutMetrics] = useState<{ width: number; slidePx: number }>({
    width: 124,
    slidePx: 74,
  });

  const isStageActive = Boolean(stageVisible && displayedStage);

  useLayoutEffect(() => {
    const HORIZONTAL_INSET = 6; // left-1.5 / right-1.5
    const IDLE_GAP = 6;
    const STAGE_GAP = 8;

    const measure = () => {
      const labelEl = versionLabelRef.current;
      const badgeEl = versionBadgeRef.current;
      const stageEl = versionStageRef.current;
      if (!labelEl || !badgeEl) return;

      const labelW = labelEl.offsetWidth;
      const badgeW = badgeEl.offsetWidth;
      const stageW = stageEl ? stageEl.offsetWidth : 0;

      const idleW = Math.ceil(HORIZONTAL_INSET * 2 + labelW + IDLE_GAP + badgeW);
      const activeNeededW =
        isStageActive && stageW > 0
          ? Math.ceil(HORIZONTAL_INSET * 2 + badgeW + STAGE_GAP + stageW)
          : idleW;

      const nextWidth = Math.max(idleW, activeNeededW);
      const nextSlidePx = Math.max(
        0,
        Math.round(nextWidth - HORIZONTAL_INSET * 2 - badgeW),
      );

      setLayoutMetrics((prev) =>
        prev.width === nextWidth && prev.slidePx === nextSlidePx
          ? prev
          : { width: nextWidth, slidePx: nextSlidePx },
      );
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    if (versionLabelRef.current) ro.observe(versionLabelRef.current);
    if (versionBadgeRef.current) ro.observe(versionBadgeRef.current);
    if (versionStageRef.current) ro.observe(versionStageRef.current);
    return () => ro.disconnect();
  }, [version, isStageActive, displayedStage]);

  useEffect(() => {
    setDlBarWidth(activeDlPct);
  }, [activeDlPct]);

  useEffect(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    if (otaStageText) {
      setDisplayedStage(otaStageText);
      setDisplayedTone(otaStageTone);
      setStageVisible(true);
      return;
    }

    setStageVisible(false);
    hideTimerRef.current = window.setTimeout(() => {
      setDisplayedStage('');
      hideTimerRef.current = null;
    }, 120);

    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [otaStageText, otaStageTone]);

  const rowWashClass = !otaStageText
    ? 'opacity-0'
    : status.state === 'error'
      ? 'opacity-100 bg-rose-500/[0.06]'
      : status.state === 'waiting_timer' || status.state === 'queued'
        ? 'opacity-100 bg-amber-500/[0.06]'
        : status.state === 'verifying'
          ? 'opacity-100 bg-indigo-500/[0.06]'
          : status.state === 'patching'
            ? 'opacity-100 bg-violet-500/[0.06]'
            : status.state === 'installing' || status.state === 'ready'
              ? 'opacity-100 bg-sky-500/[0.06]'
              : status.state === 'restarting'
                ? 'opacity-100 bg-purple-500/[0.06]'
                : status.state === 'checking'
                  ? 'opacity-100 bg-zinc-200/45'
                  : 'opacity-100 bg-emerald-500/[0.07]';

  const showShimmer = isChecking && stageVisible;
  const showDlBar =
    !status.isSilentSync &&
    (status.state === 'downloading' ||
      status.state === 'verifying' ||
      status.state === 'patching' ||
      status.state === 'ready' ||
      status.state === 'installing' ||
      status.state === 'restarting');

  return (
    <div
      data-testid="app-version-bar"
      className="flex items-center select-none gap-1.5"
    >
      {/* Passive, Unclickable APP VERSION Status Row (Compact Header Lockup) */}
      <div
        ref={versionRowRef}
        data-testid="cp-app-version"
        aria-label={`App version ${version}`}
        title={isChecking ? 'Checking for updates...' : `CP v${version}`}
        style={{
          width: `${layoutMetrics.width}px`,
          transition: isStageActive
            ? 'width 200ms cubic-bezier(0.22, 1, 0.36, 1) 0ms'
            : 'width 200ms cubic-bezier(0.22, 1, 0.36, 1) 110ms',
        }}
        className="group relative h-[24px] overflow-hidden px-1.5 flex items-center justify-between font-mono-tabular text-[10px] uppercase tracking-wider select-none text-zinc-500 cursor-default rounded"
      >
        {/* Dynamic Stage Background Wash */}
        <div
          aria-hidden="true"
          className={`absolute inset-x-0.5 inset-y-0.5 rounded pointer-events-none transition-opacity duration-300 ease-out will-change-opacity ${rowWashClass}`}
        />

        {/* Ambient Shimmer Sweep during CHECKING */}
        {showShimmer && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0.5 inset-y-0.5 pointer-events-none overflow-hidden rounded"
          >
            <div className="h-full w-2/3 animate-shimmer-sweep bg-gradient-to-r from-transparent via-zinc-900/[0.08] to-transparent" />
          </div>
        )}

        {/* Hairline Bottom Progress Bar with GPU Composited Transform */}
        <div
          aria-hidden="true"
          className={`ota-progress-track ${showDlBar ? 'opacity-100' : 'opacity-0'} bg-zinc-200/80`}
        >
          <div
            className={`ota-progress-fill ${
              status.state === 'downloading' ? 'ota-progress-active' : ''
            } bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-400`}
            style={{ transform: `scaleX(${Math.min(100, Math.max(0, dlBarWidth)) / 100})` }}
          />
        </div>

        {/* Left Slot: APP VERSION label glides left and fades when stage activates */}
        <span
          ref={versionLabelRef}
          data-testid="cp-app-version-label"
          className={`absolute left-1.5 inset-y-0 z-10 flex items-center whitespace-nowrap leading-none pointer-events-none transition-[opacity,transform] ${
            isStageActive
              ? 'opacity-0 -translate-x-2 duration-[120ms] ease-in delay-0'
              : 'opacity-100 translate-x-0 duration-[180ms] ease-out delay-[140ms]'
          }`}
        >
          APP VERSION
        </span>

        {/* Single vX.Y.Z Badge: smoothly slides left when stage activates */}
        <span
          ref={versionBadgeRef}
          data-testid="cp-version-badge"
          style={{
            transform: isStageActive
              ? `translate3d(${-layoutMetrics.slidePx}px, 0, 0)`
              : 'translate3d(0, 0, 0)',
            transition: isStageActive
              ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 0ms, color 180ms ease'
              : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 110ms, color 180ms ease',
          }}
          className={`absolute right-1.5 inset-y-0 z-10 flex items-center text-[10px] uppercase tracking-wider leading-none font-mono-tabular whitespace-nowrap will-change-transform ${
            isStageActive ? 'font-medium text-zinc-600' : 'font-medium text-zinc-700'
          }`}
        >
          v{version}
        </span>

        {/* Right Stage Slot: fades in AFTER vX.Y.Z moves left */}
        {displayedStage ? (
          <span
            ref={versionStageRef}
            data-testid="cp-version-stage"
            className={`absolute right-1.5 inset-y-0 z-10 inline-flex items-center text-[9.5px] uppercase font-mono-tabular tracking-wide leading-none whitespace-nowrap transition-[opacity,transform] ${displayedTone} ${
              isStageActive
                ? 'opacity-100 translate-x-0 duration-[140ms] ease-out delay-[120ms]'
                : 'opacity-0 translate-x-1.5 duration-[100ms] ease-in delay-0 pointer-events-none'
            }`}
          >
            <span className="inline-block font-semibold leading-none">{displayedStage}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
};
