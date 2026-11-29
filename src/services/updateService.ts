import { listen } from '@tauri-apps/api/event';
import type { ReleaseManifest, UpdateDownloadProgress, UpdateState, UpdateStatus } from '../types';
import { tauriApi, isTauriRuntime } from './tauriApi';
import { unpackOtaPayload } from './otaContainer';
import { APP_BASE_VERSION, cleanVersion, compareSemver } from '../utils/version';

export type UpdateStatusListener = (status: UpdateStatus) => void;

const AVAILABLE_HOLD_MS = 3000;
const AUTO_CHECK_COOLDOWN_MS = 15000;
const UP_TO_DATE_RESET_MS = 3500;
const ERROR_RESET_MS = 4200;
const ACTIVITY_IDLE_WINDOW_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CpUpdateService {
  private currentVersion = APP_BASE_VERSION;
  private status: UpdateStatus = {
    state: 'idle',
    currentVersion: APP_BASE_VERSION,
  };
  private listeners = new Set<UpdateStatusListener>();
  private stagedBinaryPath: string | null = null;
  private isChecking = false;
  private isApplying = false;
  private activeCheckPromise: Promise<ReleaseManifest | null> | null = null;
  private activeCheckIsManual = false;
  private activeCheckStartMs = 0;
  private lastSilentCheckMs = 0;
  private availableShownAtMs = 0;
  private availableVersionKey: string | null = null;
  private resetTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUserActivityMs = 0;
  private transferBusyChecker: (() => boolean) | null = null;
  private listenersBound = false;

  constructor() {
    this.setupUserActivityListeners();
    if (typeof window !== 'undefined') {
      (window as any).__CP_UPDATE_SERVICE__ = this;
    }
  }

  private setupUserActivityListeners() {
    if (typeof window === 'undefined' || this.listenersBound) return;
    this.listenersBound = true;

    const recordActivity = () => {
      this.lastUserActivityMs = Date.now();
    };

    window.addEventListener('keydown', recordActivity, { passive: true });
    window.addEventListener('mousedown', recordActivity, { passive: true });
    window.addEventListener('pointerdown', recordActivity, { passive: true });
    window.addEventListener('input', recordActivity, { passive: true });
  }

  public setTransferBusyChecker(checker: (() => boolean) | null) {
    this.transferBusyChecker = checker;
  }

  public isWindowVisible(): boolean {
    if (typeof document === 'undefined') return true;
    return document.visibilityState === 'visible';
  }

  public isTransferWindowContext(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('mode') === 'transfer';
    } catch {
      return false;
    }
  }

  public subscribe(listener: UpdateStatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getStatus(): UpdateStatus {
    return { ...this.status };
  }

  public setCurrentVersion(ver?: string | null) {
    const cleaned = cleanVersion(ver);
    this.currentVersion = cleaned;
    this.notify({ currentVersion: cleaned });
  }

  public notify(updates: Partial<UpdateStatus>) {
    const prevState = this.status.state;
    const prevTarget = this.status.targetVersion || null;
    this.status = {
      ...this.status,
      ...updates,
      currentVersion: updates.currentVersion ? cleanVersion(updates.currentVersion) : this.currentVersion,
    };

    const nextTarget = this.status.targetVersion || null;
    if (this.status.state === 'available') {
      if (prevState !== 'available' || prevTarget !== nextTarget || this.availableShownAtMs === 0) {
        this.availableShownAtMs = Date.now();
        this.availableVersionKey = nextTarget;
      }
    } else if (
      prevState === 'available' ||
      this.status.state === 'idle' ||
      this.status.state === 'up-to-date'
    ) {
      this.availableShownAtMs = 0;
      this.availableVersionKey = null;
    }

    for (const listener of this.listeners) {
      try {
        listener(this.getStatus());
      } catch (e) {
        console.warn('[CP Update] Listener error:', e);
      }
    }
  }

  private clearResetTimer() {
    if (this.resetTimer !== null) {
      clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
  }

  private scheduleIdleReset(delayMs = UP_TO_DATE_RESET_MS) {
    this.clearResetTimer();
    this.resetTimer = setTimeout(() => {
      this.resetTimer = null;
      if (this.status.state === 'up-to-date' || this.status.state === 'error') {
        this.notify({
          state: 'idle',
          isManualCheck: false,
          isSilentSync: false,
          errorMessage: undefined,
        });
      }
    }, delayMs);
  }

  private async isTransferOrUserBusy(): Promise<boolean> {
    if (this.transferBusyChecker?.()) {
      return true;
    }

    if (isTauriRuntime()) {
      try {
        const running = await tauriApi.isTransferRunning();
        if (running) return true;
      } catch {}
    }

    if (typeof document !== 'undefined') {
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.getAttribute('contenteditable') === 'true')
      ) {
        return true;
      }
    }

    if (this.lastUserActivityMs > 0 && Date.now() - this.lastUserActivityMs < ACTIVITY_IDLE_WINDOW_MS) {
      return true;
    }

    return false;
  }

  private async fetchManifestWeb(): Promise<ReleaseManifest | null> {
    const query = `target=windows-x86_64&arch=x86_64&current_version=${encodeURIComponent(
      this.currentVersion
    )}&_t=${Date.now()}`;
    const url = `/api/v1/releases/cp/latest?${query}`;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;

    try {
      const res = await fetch(url, {
        cache: 'no-store',
        signal: controller?.signal,
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        },
      });

      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw new Error(`Release check returned HTTP ${res.status}`);
      }

      const data = await res.json();
      if (!data || data.no_release || !data.version) {
        return null;
      }

      const manifest: ReleaseManifest = {
        ...data,
        url: data.url || data.platforms?.['windows-x86_64']?.url,
        signature: data.signature || data.platforms?.['windows-x86_64']?.signature,
        size: data.size || data.platforms?.['windows-x86_64']?.size,
      };
      return manifest;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  /**
   * Checks GPHost for updates strictly when UI is visibly open (or triggered manually).
   * When hidden in tray standby, returns null immediately with zero network traffic.
   */
  public async checkForUpdates(
    silent = true,
    options?: { force?: boolean }
  ): Promise<ReleaseManifest | null> {
    if (this.isApplying) {
      return null;
    }

    const isManualRequest = !silent;

    if (!isManualRequest) {
      if (this.isTransferWindowContext() || !this.isWindowVisible()) {
        return null;
      }

      if (isTauriRuntime()) {
        const visible = await tauriApi.isMainWindowVisible().catch(() => false);
        if (!visible) {
          return null;
        }
      }

      const now = Date.now();
      if (!options?.force && now - this.lastSilentCheckMs < AUTO_CHECK_COOLDOWN_MS) {
        return null;
      }
    }

    if (this.isChecking && this.activeCheckPromise) {
      if (isManualRequest && !this.activeCheckIsManual) {
        this.activeCheckIsManual = true;
        this.activeCheckStartMs = Date.now();
        this.clearResetTimer();
        this.notify({
          state: 'checking',
          isManualCheck: true,
          isSilentSync: false,
          errorMessage: undefined,
        });
      }
      return await this.activeCheckPromise;
    }

    this.clearResetTimer();
    this.isChecking = true;
    this.activeCheckIsManual = isManualRequest;
    this.activeCheckStartMs = Date.now();
    if (!isManualRequest) {
      this.lastSilentCheckMs = this.activeCheckStartMs;
    } else {
      this.lastUserActivityMs = 0;
    }

    if (isManualRequest) {
      this.notify({
        state: 'checking',
        isManualCheck: true,
        isSilentSync: false,
        errorMessage: undefined,
      });
    }

    const ensureVisualHold = async () => {
      if (this.activeCheckIsManual) {
        const elapsed = Date.now() - this.activeCheckStartMs;
        if (elapsed < 420) {
          await sleep(420 - elapsed);
        }
      }
    };

    const runCheck = async (): Promise<ReleaseManifest | null> => {
      try {
        if (isTauriRuntime()) {
          const liveVer = await tauriApi.getAppVersion().catch(() => this.currentVersion);
          if (liveVer) {
            this.currentVersion = cleanVersion(liveVer);
          }
        }

        const manifest = isTauriRuntime()
          ? await tauriApi.checkUpdate(this.currentVersion)
          : await this.fetchManifestWeb();

        const remoteVer = manifest?.version ? cleanVersion(manifest.version) : '';
        const hasNewer = Boolean(
          manifest &&
            remoteVer &&
            (Boolean(manifest.force)
              ? remoteVer !== this.currentVersion
              : compareSemver(remoteVer, this.currentVersion) > 0)
        );

        if (manifest && hasNewer) {
          await ensureVisualHold();
          this.notify({
            state: 'available',
            currentVersion: this.currentVersion,
            targetVersion: remoteVer,
            manifest,
            isManualCheck: this.activeCheckIsManual,
            isSilentSync: false,
            errorMessage: undefined,
          });
          void this.evaluateAndApplyUpdate();
          return manifest;
        }

        await ensureVisualHold();
        if (this.activeCheckIsManual) {
          this.notify({
            state: 'up-to-date',
            currentVersion: this.currentVersion,
            targetVersion: undefined,
            manifest: null,
            isManualCheck: true,
            isSilentSync: false,
            errorMessage: undefined,
          });
          this.scheduleIdleReset(UP_TO_DATE_RESET_MS);
        } else if (this.status.state === 'checking' || this.status.state === 'error' || this.status.state === 'up-to-date') {
          this.notify({
            state: 'idle',
            currentVersion: this.currentVersion,
            targetVersion: undefined,
            manifest: null,
            isManualCheck: false,
            isSilentSync: false,
            errorMessage: undefined,
          });
        }
        return null;
      } catch (err: any) {
        await ensureVisualHold();
        const message = err?.message || String(err || 'Failed to check for updates');
        if (this.activeCheckIsManual) {
          this.notify({
            state: 'error',
            currentVersion: this.currentVersion,
            targetVersion: undefined,
            manifest: null,
            isManualCheck: true,
            isSilentSync: false,
            errorMessage: message,
          });
          this.scheduleIdleReset(ERROR_RESET_MS);
        } else {
          this.notify({
            state: 'idle',
            currentVersion: this.currentVersion,
            targetVersion: undefined,
            manifest: null,
            isManualCheck: false,
            isSilentSync: false,
            errorMessage: undefined,
          });
        }
        return null;
      } finally {
        this.isChecking = false;
        this.activeCheckPromise = null;
        this.activeCheckIsManual = false;
      }
    };

    this.activeCheckPromise = runCheck();
    return await this.activeCheckPromise;
  }

  /**
   * Downex / GPN unified OTA pipeline:
   * 1. Holds UPDATE AVAILABLE for 3s so the badge is clearly visible.
   * 2. Downloads, verifies, and stages payload FIRST (progress bar + %).
   * 3. Checks active transfer & typing/idle guard -> holds in QUEUED until safe.
   * 4. Cycles PATCHING -> WORKING -> RESTARTING and triggers atomic NTFS swap.
   */
  public async evaluateAndApplyUpdate(): Promise<void> {
    if (this.isApplying) return;
    const manifest = this.status.manifest;
    const targetVersion = this.status.targetVersion ? cleanVersion(this.status.targetVersion) : '';
    if (!manifest || !targetVersion) return;
    if (!manifest.force && compareSemver(targetVersion, this.currentVersion) <= 0) return;

    this.isApplying = true;
    let unlistenProgress: (() => void) | null = null;

    try {
      // 1. Hold UPDATE AVAILABLE for full 3s window
      const shownAt =
        this.availableVersionKey === targetVersion && this.availableShownAtMs > 0
          ? this.availableShownAtMs
          : Date.now();
      const remainingHold = AVAILABLE_HOLD_MS - (Date.now() - shownAt);
      if (remainingHold > 0) {
        await sleep(remainingHold);
      }

      if (this.status.state === 'idle' || this.status.state === 'error') {
        return;
      }

      // 2. Check staged binary on disk first; otherwise download & verify BEFORE entering QUEUED
      let stagedPath = isTauriRuntime() ? await tauriApi.checkStagedUpdate(targetVersion) : null;
      const downloadUrl = manifest.platforms?.['windows-x86_64']?.url || manifest.url;

      if (!stagedPath) {
        if (!downloadUrl) {
          throw new Error('Release manifest does not include a download URL');
        }

        const totalHint = manifest.size || 0;
        this.notify({
          state: 'downloading',
          targetVersion,
          manifest,
          progress: {
            downloadedBytes: 0,
            totalBytes: totalHint,
            percentage: 1,
          },
          isManualCheck: false,
          isSilentSync: false,
        });

        if (isTauriRuntime()) {
          unlistenProgress = await listen<UpdateDownloadProgress>('update-download-progress', (event) => {
            const d = event.payload;
            if (!d) return;
            if (d.stage === 'verifying' || d.stage === 'staging' || d.stage === 'ready') {
              this.notify({
                state: 'verifying',
                targetVersion,
                manifest,
                progress: {
                  downloadedBytes: d.downloaded_bytes,
                  totalBytes: d.total_bytes || totalHint,
                  percentage: 100,
                },
              });
            } else {
              this.notify({
                state: 'downloading',
                targetVersion,
                manifest,
                progress: {
                  downloadedBytes: d.downloaded_bytes,
                  totalBytes: d.total_bytes || totalHint,
                  percentage: Math.max(1, Math.min(99, Math.round(d.percentage || 1))),
                },
              });
            }
          });

          stagedPath = await tauriApi.stageUpdateInBackground({
            ...manifest,
            url: downloadUrl,
          });
          if (!stagedPath) {
            throw new Error('Failed to stage verified update binary');
          }
        } else {
          // Browser / Playwright stream download + WebCrypto AES-256-GCM / PE MZ verification
          const res = await fetch(downloadUrl, { cache: 'no-store' });
          if (!res.ok) {
            throw new Error(`Binary download failed with HTTP ${res.status}`);
          }

          const contentLenHeader = Number(res.headers.get('content-length') || 0);
          const expectedTotal = contentLenHeader || totalHint || 600 * 1024;
          const chunks: Uint8Array[] = [];
          let downloaded = 0;

          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                chunks.push(value);
                downloaded += value.byteLength;
                const pct = Math.max(2, Math.min(99, Math.round((downloaded / expectedTotal) * 100)));
                this.notify({
                  state: 'downloading',
                  targetVersion,
                  manifest,
                  progress: {
                    downloadedBytes: downloaded,
                    totalBytes: expectedTotal,
                    percentage: pct,
                  },
                });
                await sleep(16);
              }
            }
          } else {
            const buf = new Uint8Array(await res.arrayBuffer());
            chunks.push(buf);
            downloaded = buf.byteLength;
            this.notify({
              state: 'downloading',
              targetVersion,
              manifest,
              progress: {
                downloadedBytes: downloaded,
                totalBytes: downloaded,
                percentage: 65,
              },
            });
            await sleep(160);
          }

          const combined = new Uint8Array(downloaded);
          let offset = 0;
          for (const chunk of chunks) {
            combined.set(chunk, offset);
            offset += chunk.byteLength;
          }

          this.notify({
            state: 'verifying',
            targetVersion,
            manifest,
            progress: {
              downloadedBytes: downloaded,
              totalBytes: downloaded,
              percentage: 100,
            },
          });

          await unpackOtaPayload(combined.buffer);
          stagedPath = `web/staged/cp-v${targetVersion}.staged.exe`;
        }
      }

      this.stagedBinaryPath = stagedPath;

      // Guarantee crisp VERIFYING hold
      this.notify({
        state: 'verifying',
        targetVersion,
        manifest,
        stagedPath,
        progress: {
          downloadedBytes: manifest.size || 0,
          totalBytes: manifest.size || 0,
          percentage: 100,
        },
      });
      await sleep(450);

      // 3. Transfer & User Activity Guard: hold in QUEUED until safe to restart
      while (await this.isTransferOrUserBusy()) {
        if (this.status.state !== 'queued') {
          this.notify({
            state: 'queued',
            targetVersion,
            manifest,
            stagedPath,
          });
        }
        await sleep(1500);
      }

      // 4. Seamless transition stages: PATCHING -> WORKING -> RESTARTING
      this.notify({ state: 'patching', targetVersion, manifest, stagedPath });
      await sleep(450);

      this.notify({ state: 'installing', targetVersion, manifest, stagedPath });
      await sleep(450);

      this.notify({ state: 'restarting', targetVersion, manifest, stagedPath });
      await sleep(350);

      if (isTauriRuntime() && this.stagedBinaryPath) {
        await tauriApi.applyInProcessUpdate(this.stagedBinaryPath, targetVersion, 'status', false);
      }
    } catch (err: any) {
      const msg = err?.message || String(err || 'Update failed');
      this.notify({
        state: 'error',
        targetVersion,
        manifest: null,
        errorMessage: msg,
        isManualCheck: true,
      });
      this.scheduleIdleReset(ERROR_RESET_MS);
    } finally {
      if (unlistenProgress) {
        try {
          unlistenProgress();
        } catch {}
      }
      this.isApplying = false;
    }
  }

  public setStateForTest(updates: Partial<UpdateStatus>) {
    this.notify(updates);
  }

  public resetForTest() {
    this.clearResetTimer();
    this.isChecking = false;
    this.isApplying = false;
    this.activeCheckPromise = null;
    this.activeCheckIsManual = false;
    this.lastSilentCheckMs = 0;
    this.lastUserActivityMs = 0;
    this.stagedBinaryPath = null;
    this.notify({
      state: 'idle' as UpdateState,
      currentVersion: this.currentVersion,
      targetVersion: undefined,
      manifest: null,
      progress: undefined,
      errorMessage: undefined,
      stagedPath: undefined,
      isManualCheck: false,
      isSilentSync: false,
    });
  }
}

export const updateService = new CpUpdateService();
