import { useState, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { Header } from './components/Header';
import { StatusGrid } from './components/StatusGrid';
import { SettingsUninstallView } from './components/SettingsUninstallView';
import { TransferView } from './components/TransferView';
import { ConflictView } from './components/ConflictView';
import { tauriApi, isTauriRuntime } from './services/tauriApi';
import { updateService } from './services/updateService';
import { cleanVersion } from './utils/version';
import type {
  SystemInfo,
  ClipboardFileInfo,
  TransferState,
  ProgressUpdate,
  UpdateStatus,
  ConflictAction,
  FileConflictInfo,
  TransferErrorEvent,
} from './types';

export default function App() {
  const [currentVersion, setCurrentVersion] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const cached = localStorage.getItem('cp_version');
      if (cached) return cached;
    }
    return '0.0.1';
  });

  const [systemInfo, setSystemInfo] = useState<SystemInfo>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('cp_system_info');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && parsed.computerName) return parsed;
        }
      } catch (_) {}
    }
    const cachedVer = typeof window !== 'undefined' ? localStorage.getItem('cp_version') || '0.0.1' : '0.0.1';
    return {
      computerName: 'GAURAV',
      status: 'ON (intercepting)',
      hardware: 'SATA HDD + WDC NVMe SSD',
      engineVersion: cachedVer,
      transfersCompleted: 0,
      volumeMoved: '0 B',
      speedRating: 'PCIe 3.0 / 3.4 GB/s',
      processor: 'Intel Core i5-9300HF',
      memory: '16 GB RAM',
    };
  });

  const applyVersionUpdate = (ver?: string | null) => {
    if (!ver) return;
    const clean = cleanVersion(ver);
    setCurrentVersion(clean);
    setSystemInfo((prev) => ({ ...prev, engineVersion: clean }));
    updateService.setCurrentVersion(clean);
    if (typeof window !== 'undefined') {
      localStorage.setItem('cp_version', clean);
    }
  };

  const [clipboardFiles, setClipboardFiles] = useState<ClipboardFileInfo | null>(null);

  const [activeTasks, setActiveTasks] = useState<TransferState[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = sessionStorage.getItem('cp_active_tasks');
        if (cached) return JSON.parse(cached);
      } catch (_) {}
    }
    return [];
  });

  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('cp_focused_task_id');
    }
    return null;
  });

  const [transfer, setTransfer] = useState<TransferState>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = sessionStorage.getItem('cp_active_transfer');
        if (cached) return JSON.parse(cached);
      } catch (_) {}
    }
    return {
      isActive: false,
      isPaused: false,
      source: '',
      destination: '',
      currentFile: '',
      progress: 0,
      speed: '3.4 GB/s',
      bytesTransferred: '0 B',
      totalBytes: '0 B',
      eta: '0s',
    };
  });

  // Strict Dual-Entity Architecture: Window routing via query param (mode=landing vs mode=transfer)
  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const urlMode = searchParams?.get('mode'); // 'landing' | 'transfer' | null
  const isTransferWindow = urlMode === 'transfer';
  const isLandingWindow = urlMode === 'landing';

  // Strict Dual-Entity Persistence: Landing Console and Copy/Paste UI are independent entities.
  // When user is on TransferView, hard refresh strictly preserves TransferView with all transfer state.
  // When user is on Landing Console, hard refresh strictly preserves Landing Console.
  const [activeTab, setActiveTab] = useState<'status' | 'transfer' | 'conflict' | 'settings'>(() => {
    if (isTransferWindow) {
      return 'transfer';
    }
    if (isLandingWindow) {
      return 'status';
    }
    if (typeof window !== 'undefined') {
      const last = sessionStorage.getItem('cp_last_tab');
      if (last === 'status' || last === 'transfer') {
        return last;
      }
    }
    return 'status';
  });

  // Conflict Resolution State
  const [conflicts, setConflicts] = useState<FileConflictInfo[]>([]);
  const [currentConflictIndex, setCurrentConflictIndex] = useState(0);
  const conflictDecisionsRef = useRef<Record<string, ConflictAction>>({});
  const pendingPasteTargetRef = useRef<ClipboardFileInfo | null>(null);

  // Unified Update Status from updateService (Downex / GPN 1:1 Lifecycle)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>(() => updateService.getStatus());

  // Synchronous State Refs to prevent stale closures in global event hooks
  const isPastingInProgressRef = useRef(false);
  const lastPasteTimeRef = useRef(0);
  const activeTabRef = useRef<'status' | 'transfer' | 'conflict' | 'settings'>(activeTab);
  const transferBusyRef = useRef(false);
  const focusedTaskIdRef = useRef<string | null>(null);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasTransferErrorRef = useRef(false);
  const lastTransferRequestRef = useRef<{
    target: ClipboardFileInfo;
    conflictDecisions: Record<string, ConflictAction>;
    startIndex: number;
  } | null>(null);

  const clearHideTimeout = () => {
    if (hideTimeoutRef.current !== null) {
      clearTimeout(hideTimeoutRef.current);
      hideTimeoutRef.current = null;
    }
  };

  useEffect(() => {
    updateService.setCurrentVersion(currentVersion);
    const unsub = updateService.subscribe((next) => {
      setUpdateStatus(next);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('cp_last_tab', activeTab);
      if (activeTab === 'transfer' && transfer.source) {
        sessionStorage.setItem('cp_active_transfer', JSON.stringify(transfer));
        sessionStorage.setItem('cp_active_tasks', JSON.stringify(activeTasks));
        if (focusedTaskId) {
          sessionStorage.setItem('cp_focused_task_id', focusedTaskId);
        }
      } else if (activeTab === 'status') {
        sessionStorage.removeItem('cp_active_transfer');
        sessionStorage.removeItem('cp_active_tasks');
        sessionStorage.removeItem('cp_focused_task_id');
      }
    }
    activeTabRef.current = activeTab;
    focusedTaskIdRef.current = focusedTaskId;
    hasTransferErrorRef.current = Boolean(transfer.error);
    transferBusyRef.current = Boolean(transfer.isActive || activeTasks.some((t) => t.isActive));
  }, [activeTab, focusedTaskId, transfer, activeTasks]);

  useEffect(() => {
    if (activeTab === 'transfer' && isTauriRuntime()) {
      tauriApi.setUiMode('transfer').catch(() => {});
    }
  }, [activeTab]);

  const refreshTelemetry = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [info, ver] = await Promise.all([
        tauriApi.getSystemInfo().catch(() => null),
        tauriApi.getAppVersion().catch(() => null),
      ]);
      const resolved = ver || info?.engineVersion;
      if (resolved) {
        applyVersionUpdate(resolved);
      }
      if (info) {
        setSystemInfo((prev) => ({
          ...info,
          engineVersion: resolved || info.engineVersion || prev.engineVersion,
        }));
        try {
          localStorage.setItem('cp_system_info', JSON.stringify(info));
        } catch (_) {}
      }
    } catch (e) {
      console.warn('Telemetry refresh warning:', e);
    }
  };

  useEffect(() => {
    updateService.setTransferBusyChecker(() => transferBusyRef.current);

    if (isTauriRuntime()) {
      tauriApi.notifyAppReady().catch(() => {});
    }

    refreshTelemetry();
    let mountCheckTimer: ReturnType<typeof setTimeout> | null = null;
    if (activeTabRef.current === 'status') {
      if (isTauriRuntime()) {
        tauriApi.setUiMode('landing').catch(() => {});
      }
      // Strictly UI-Open Only Boot Check (Downex / GPN 1:1):
      // Fires only when Landing UI is visibly open on screen; zero network calls in hidden tray standby.
      mountCheckTimer = setTimeout(() => {
        if (document.visibilityState === 'visible') {
          void updateService.checkForUpdates(true);
        }
      }, 1200);
    } else if (activeTabRef.current === 'transfer' && isTauriRuntime()) {
      tauriApi.setUiMode('transfer').catch(() => {});
    }

    // Live hardware telemetry refresh every 4s ONLY while Landing window is visible
    const interval = setInterval(async () => {
      if (!isTauriRuntime()) return;
      const isVisible = await tauriApi.isMainWindowVisible().catch(() => false);
      if (isVisible && activeTabRef.current === 'status') {
        refreshTelemetry();
      }
    }, 4000);

    // Restore post-update lifecycle & pending clipboard state in Tauri runtime
    if (isTauriRuntime()) {
      tauriApi.restoreLifecycleState()
        .then(async (lifecycle) => {
          if (lifecycle) {
            if (lifecycle.current_version) {
              applyVersionUpdate(lifecycle.current_version);
            }
            if (lifecycle.was_updated) {
              sessionStorage.removeItem('cp_active_tasks');
              sessionStorage.removeItem('cp_active_transfer');
              sessionStorage.removeItem('cp_focused_task_id');
              setActiveTasks([]);

              if (lifecycle.has_pending_paste) {
                if (!isLandingWindow) {
                  const clip = lifecycle.clipboard_files || (await tauriApi.getClipboardFiles().catch(() => null));
                  if (clip && clip.filePaths && clip.filePaths.length > 0) {
                    setClipboardFiles(clip);
                    flushSync(() => {
                      setActiveTab('transfer');
                    });
                    handlePasteWithCP(clip);
                  }
                }
              } else if (!isTransferWindow && (lifecycle.restored_tab === 'status' || activeTabRef.current === 'status')) {
                setActiveTab('status');
                tauriApi.setUiMode('landing').catch(() => {});
              }

              if (lifecycle.is_base_reset && document.visibilityState === 'visible') {
                void updateService.checkForUpdates(true, { force: true });
              }
            }
          }
        })
        .catch((e) => console.warn('Lifecycle restoration note:', e));
    }

    let unlistenStats: (() => void) | undefined;
    let unlistenAutoPaste: (() => void) | undefined;
    let unlistenShowConsole: (() => void) | undefined;
    let unlistenTriggerCheck: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;
    let unlistenTransferError: (() => void) | undefined;
    let unlistenFocusTask: (() => void) | undefined;
    let unlistenTaskCancelled: (() => void) | undefined;
    let unlistenTaskPaused: (() => void) | undefined;

    if (isTauriRuntime()) {
      listen('stats-reset', () => {
        refreshTelemetry();
      }).then((u) => { unlistenStats = u; }).catch(() => {});

      if (!isLandingWindow) {
        listen('trigger-auto-paste', async () => {
          try {
            clearHideTimeout();
            const now = Date.now();
            if (now - lastPasteTimeRef.current < 250) {
              return;
            }

            tauriApi.getAppVersion().then((v) => {
              if (v) applyVersionUpdate(v);
            }).catch(() => {});

            const clip = await tauriApi.getClipboardFiles();
            if (clip && clip.filePaths && clip.filePaths.length > 0) {
              setClipboardFiles(clip);
              handlePasteWithCP(clip);
            }
          } catch (e) {
            console.error('Auto paste failed:', e);
          }
        }).then((u) => { unlistenAutoPaste = u; }).catch(() => {});
      }

      if (!isTransferWindow) {
        listen('show-console', async () => {
          if (activeTabRef.current === 'transfer' && isPastingInProgressRef.current && transfer.isActive) {
            return;
          }
          flushSync(() => {
            setActiveTab('status');
          });
          tauriApi.setUiMode('landing').catch(() => {});
          refreshTelemetry();
          void updateService.checkForUpdates(true, { force: true });
        }).then((u) => { unlistenShowConsole = u; }).catch(() => {});

        listen('trigger-update-check', async () => {
          flushSync(() => {
            setActiveTab('status');
          });
          tauriApi.setUiMode('landing').catch(() => {});
          refreshTelemetry();
          void updateService.checkForUpdates(false);
        }).then((u) => { unlistenTriggerCheck = u; }).catch(() => {});
      }
    }

    // Event-based UI-open / focus / reconnect update triggers (strictly zero work when hidden)
    const handleWindowFocus = () => {
      if (document.visibilityState !== 'visible') return;
      if (activeTabRef.current === 'status' || activeTabRef.current === 'settings') {
        refreshTelemetry();
        void updateService.checkForUpdates(true);
      }
    };
    window.addEventListener('focus', handleWindowFocus);

    const handleOnline = () => {
      if (document.visibilityState !== 'visible') return;
      if (activeTabRef.current === 'status' || activeTabRef.current === 'settings') {
        void updateService.checkForUpdates(true);
      }
    };
    window.addEventListener('online', handleOnline);

    const handleVisibilityChange = async () => {
      if (document.visibilityState !== 'visible') {
        if (isTauriRuntime()) {
          tauriApi.trimMemory().catch(() => {});
        }
        return;
      }
      if (isTauriRuntime()) {
        const isVisible = await tauriApi.isMainWindowVisible().catch(() => false);
        if (!isVisible) return;
      }
      if (activeTabRef.current === 'status' || activeTabRef.current === 'settings') {
        refreshTelemetry();
        void updateService.checkForUpdates(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (isTauriRuntime() && !isLandingWindow) {
      listen<ProgressUpdate>('transfer-progress', (event) => {
        const data = event.payload;
        const taskId = data.taskId;

        setActiveTasks((prev) => {
          const exists = prev.some((t) => t.taskId === taskId);
          if (exists) {
            return prev.map((t) => {
              if (!taskId || t.taskId === taskId) {
                return {
                  ...t,
                  progress: data.percentage,
                  bytesTransferred: data.formattedCopied,
                  totalBytes: data.formattedTotal,
                  speed: data.speed,
                  eta: data.isFinished ? 'Complete!' : data.eta,
                  isActive: !data.isFinished,
                  error: null,
                };
              }
              return t;
            });
          } else if (taskId) {
            // Register concurrent task dynamically
            return [
              ...prev,
              {
                taskId,
                isActive: !data.isFinished,
                isPaused: false,
                source: '',
                destination: '',
                currentFile: taskId,
                progress: data.percentage,
                speed: data.speed,
                bytesTransferred: data.formattedCopied,
                totalBytes: data.formattedTotal,
                eta: data.isFinished ? 'Complete!' : data.eta,
                error: null,
              },
            ];
          }
          return prev;
        });

        setTransfer((prev) => {
          const isCurrentFocus =
            !taskId ||
            !prev.taskId ||
            prev.taskId === taskId ||
            focusedTaskIdRef.current === taskId;

          if (isCurrentFocus) {
            return {
              ...prev,
              taskId: taskId || prev.taskId,
              progress: data.percentage,
              bytesTransferred: data.formattedCopied,
              totalBytes: data.formattedTotal,
              speed: data.speed,
              eta: data.isFinished ? 'Complete!' : data.eta,
              isActive: !data.isFinished,
              error: null,
            };
          }
          return prev;
        });
      }).then((u) => { unlistenProgress = u; }).catch(() => {});

      listen<TransferErrorEvent>('transfer-error', (event) => {
        const payload = event.payload;
        if (!payload?.error) return;
        const targetId = payload.taskId;
        clearHideTimeout();
        hasTransferErrorRef.current = true;
        setActiveTasks((prev) =>
          prev.map((t) =>
            !targetId || t.taskId === targetId
              ? { ...t, isActive: false, isPaused: false, speed: 'Failed', eta: 'Error', error: payload.error }
              : t
          )
        );
        setTransfer((prev) => {
          if (!targetId || !prev.taskId || prev.taskId === targetId || focusedTaskIdRef.current === targetId) {
            return {
              ...prev,
              isActive: false,
              isPaused: false,
              speed: 'Failed',
              eta: 'Error',
              error: payload.error,
            };
          }
          return prev;
        });
        tauriApi.showTransferWindow().catch(() => {});
      }).then((u) => { unlistenTransferError = u; }).catch(() => {});

      // Listen to focus-task event from task tray icon click
      listen<string>('focus-task', (event) => {
        const targetId = event.payload;
        flushSync(() => {
          setFocusedTaskId(targetId);
          focusedTaskIdRef.current = targetId;
          setActiveTab('transfer');
          setActiveTasks((prev) => {
            const found = prev.find((t) => t.taskId === targetId);
            if (found) {
              setTransfer(found);
            }
            return prev;
          });
        });
        tauriApi.showWindow().catch(() => {});
      }).then((u) => { unlistenFocusTask = u; }).catch(() => {});

      // Listen to task-cancelled event from task tray context menu or backend
      listen<string>('task-cancelled', (event) => {
        const targetId = event.payload;
        handleTaskCompletedOrCancelled(targetId, true);
      }).then((u) => { unlistenTaskCancelled = u; }).catch(() => {});

      // Listen to task-paused-changed event from task tray context menu
      listen<{ taskId: string; isPaused: boolean }>('task-paused-changed', (event) => {
        const { taskId, isPaused } = event.payload;
        setActiveTasks((prev) =>
          prev.map((t) => (t.taskId === taskId ? { ...t, isPaused } : t))
        );
        setTransfer((prev) =>
          prev.taskId === taskId ? { ...prev, isPaused } : prev
        );
      }).then((u) => { unlistenTaskPaused = u; }).catch(() => {});
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeTabRef.current === 'transfer') {
        if (hasTransferErrorRef.current) {
          handleDismissError();
        } else {
          handleCancelTransfer();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      updateService.setTransferBusyChecker(null);
      if (mountCheckTimer) clearTimeout(mountCheckTimer);
      clearInterval(interval);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('keydown', handleKeyDown);
      if (unlistenStats) unlistenStats();
      if (unlistenAutoPaste) unlistenAutoPaste();
      if (unlistenShowConsole) unlistenShowConsole();
      if (unlistenTriggerCheck) unlistenTriggerCheck();
      if (unlistenProgress) unlistenProgress();
      if (unlistenTransferError) unlistenTransferError();
      if (unlistenFocusTask) unlistenFocusTask();
      if (unlistenTaskCancelled) unlistenTaskCancelled();
      if (unlistenTaskPaused) unlistenTaskPaused();
    };
  }, []);

  const handleTaskCompletedOrCancelled = (taskId: string, isCancel = false) => {
    setActiveTasks((prev) => {
      const remaining = prev.filter((t) => t.taskId !== taskId && t.isActive);
      if (remaining.length > 0) {
        if (focusedTaskIdRef.current === taskId || transfer.taskId === taskId) {
          const next = remaining[0];
          setFocusedTaskId(next.taskId || null);
          setTransfer(next);
        }
      } else {
        if (isCancel) {
          setTransfer((p) => ({ ...p, isActive: false, isPaused: false, progress: 0, error: null }));
        } else {
          setTransfer((p) => ({
            ...p,
            isActive: false,
            isPaused: false,
            progress: 100,
            eta: 'Complete!',
            error: null,
          }));
        }
        hasTransferErrorRef.current = false;
        setFocusedTaskId(null);
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('cp_active_transfer');
          sessionStorage.removeItem('cp_active_tasks');
          sessionStorage.removeItem('cp_focused_task_id');
          if (!isTransferWindow) {
            sessionStorage.setItem('cp_last_tab', 'status');
          }
        }
        if (isCancel) {
          clearHideTimeout();
          tauriApi.hideWindow().catch(() => {});
          tauriApi.trimMemory().catch(() => {});
          refreshTelemetry();
        } else {
          clearHideTimeout();
          hideTimeoutRef.current = setTimeout(async () => {
            await tauriApi.hideWindow().catch(() => {});
            await tauriApi.trimMemory().catch(() => {});
            setTransfer((p) => ({ ...p, progress: 0 }));
            refreshTelemetry();
            hideTimeoutRef.current = null;
          }, 800);
        }
      }
      return prev.filter((t) => t.taskId !== taskId);
    });
    setConflicts([]);
    pendingPasteTargetRef.current = null;
    conflictDecisionsRef.current = {};
  };

  const startActualTransfer = async (
    target: ClipboardFileInfo,
    conflictDecisions: Record<string, ConflictAction>,
    startIndex = 0
  ) => {
    // Transactional State Reset: Ensure clean slate for transfer execution
    setConflicts([]);
    pendingPasteTargetRef.current = null;
    conflictDecisionsRef.current = {};
    hasTransferErrorRef.current = false;
    lastTransferRequestRef.current = { target, conflictDecisions, startIndex };
    if (typeof window !== 'undefined') {
      if (sessionStorage.getItem('cp_last_tab') === 'conflict') {
        sessionStorage.setItem('cp_last_tab', 'transfer');
      }
    }

    // Check if ALL files were skipped
    const allSkipped = target.filePaths.length > 0 && target.filePaths.every((p) => conflictDecisions[p] === 'skip');
    if (allSkipped) {
      isPastingInProgressRef.current = false;
      if (!isTransferWindow) {
        setActiveTab('status');
      }
      tauriApi.hideWindow().catch(() => {});
      return;
    }

    const destDir = target.activeExplorerPath || 'C:\\';
    const firstIdx = Math.min(startIndex, Math.max(0, target.filePaths.length - 1));
    const firstSrc = target.filePaths[firstIdx];
    const firstFileName = firstSrc.split(/[/\\]/).pop() || target.primaryName;
    const taskId = 'task-' + Date.now();

    const initialTransfer: TransferState = {
      taskId,
      isActive: true,
      isPaused: false,
      isCut: target.isCut,
      source: firstSrc,
      destination: destDir,
      currentFile: target.filePaths.length > 1 ? `(${firstIdx + 1}/${target.filePaths.length}) ${firstFileName}` : firstFileName,
      progress: 0,
      speed: 'Starting...',
      bytesTransferred: '0 B',
      totalBytes: target.formattedSize,
      eta: 'Calculating...',
      error: null,
    };

    // 1. Force synchronous DOM switch to 'transfer' BEFORE window is revealed
    flushSync(() => {
      setActiveTab('transfer');
      setTransfer(initialTransfer);
      setFocusedTaskId(taskId);
      setActiveTasks([initialTransfer]);
    });

    tauriApi.setUiMode('transfer').catch(() => {});

    // 2. Guarantee painted frame before atomically configuring and showing native window
    requestAnimationFrame(async () => {
      await tauriApi.showTransferWindow().catch(() => {});
    });

    try {
      for (let i = startIndex; i < target.filePaths.length; i++) {
        const src = target.filePaths[i];
        const action = conflictDecisions[src] || 'keep_both';
        if (action === 'skip') {
          continue;
        }

        lastTransferRequestRef.current = { target, conflictDecisions, startIndex: i };
        const fileName = src.split(/[/\\]/).pop() || target.primaryName;

        setTransfer((prev) => ({
          ...prev,
          source: src,
          destination: destDir,
          isCut: target.isCut,
          currentFile: target.filePaths.length > 1 ? `(${i + 1}/${target.filePaths.length}) ${fileName}` : fileName,
          error: null,
        }));
        setActiveTasks((prev) =>
          prev.map((t) =>
            t.taskId === taskId
              ? {
                  ...t,
                  source: src,
                  destination: destDir,
                  currentFile: target.filePaths.length > 1 ? `(${i + 1}/${target.filePaths.length}) ${fileName}` : fileName,
                  error: null,
                }
              : t
          )
        );

        const updated = await tauriApi.executeCopyTransfer(src, destDir, target.isCut, taskId, action);
        setSystemInfo(updated);
        if (updated?.engineVersion) {
          applyVersionUpdate(updated.engineVersion);
        }
      }

      lastTransferRequestRef.current = null;
      handleTaskCompletedOrCancelled(taskId);
    } catch (err: any) {
      const errorMessage =
        typeof err === 'string'
          ? err
          : err?.message || String(err || 'Unexpected transfer error');
      const isCancelled = errorMessage.toLowerCase().includes('cancel');
      if (isCancelled) {
        handleTaskCompletedOrCancelled(taskId, true);
      } else {
        console.error('Transfer failed:', errorMessage);
        clearHideTimeout();
        hasTransferErrorRef.current = true;
        setActiveTasks((prev) =>
          prev.map((t) =>
            t.taskId === taskId
              ? { ...t, isActive: false, isPaused: false, speed: 'Failed', eta: 'Error', error: errorMessage }
              : t
          )
        );
        setTransfer((prev) => ({
          ...prev,
          isActive: false,
          isPaused: false,
          speed: 'Failed',
          eta: 'Error',
          error: errorMessage,
        }));
        tauriApi.showTransferWindow().catch(() => {});
      }
    } finally {
      isPastingInProgressRef.current = false;
    }
  };

  const handleRetryTransfer = () => {
    const req = lastTransferRequestRef.current;
    if (!req) return;
    hasTransferErrorRef.current = false;
    lastPasteTimeRef.current = 0;
    startActualTransfer(req.target, req.conflictDecisions, req.startIndex);
  };

  const handleDismissError = async () => {
    clearHideTimeout();
    hasTransferErrorRef.current = false;
    lastTransferRequestRef.current = null;
    lastPasteTimeRef.current = 0;
    setConflicts([]);
    pendingPasteTargetRef.current = null;
    conflictDecisionsRef.current = {};
    setActiveTasks([]);
    setFocusedTaskId(null);
    setTransfer((p) => ({ ...p, isActive: false, isPaused: false, progress: 0, error: null }));
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('cp_active_transfer');
      sessionStorage.removeItem('cp_active_tasks');
      sessionStorage.removeItem('cp_focused_task_id');
      if (!isTransferWindow) {
        sessionStorage.setItem('cp_last_tab', 'status');
      }
    }
    await tauriApi.hideWindow().catch(() => {});
    refreshTelemetry();
  };

  const handleResolveConflict = (action: ConflictAction, applyToAll: boolean) => {
    const current = conflicts[currentConflictIndex];
    if (!current) return;

    if (applyToAll) {
      const newDecisions = { ...conflictDecisionsRef.current };
      for (let i = currentConflictIndex; i < conflicts.length; i++) {
        newDecisions[conflicts[i].sourcePath] = action;
      }
      conflictDecisionsRef.current = newDecisions;
      if (pendingPasteTargetRef.current) {
        startActualTransfer(pendingPasteTargetRef.current, newDecisions);
      }
      return;
    }

    const updatedDecisions = {
      ...conflictDecisionsRef.current,
      [current.sourcePath]: action,
    };
    conflictDecisionsRef.current = updatedDecisions;

    if (currentConflictIndex + 1 < conflicts.length) {
      setCurrentConflictIndex((prev) => prev + 1);
    } else {
      if (pendingPasteTargetRef.current) {
        startActualTransfer(pendingPasteTargetRef.current, updatedDecisions);
      }
    }
  };

  const handlePasteWithCP = async (info?: ClipboardFileInfo) => {
    clearHideTimeout();
    const now = Date.now();
    if (now - lastPasteTimeRef.current < 250) {
      return;
    }
    lastPasteTimeRef.current = now;
    isPastingInProgressRef.current = true;

    const target = info || clipboardFiles;
    if (!target || !target.filePaths || target.filePaths.length === 0) {
      isPastingInProgressRef.current = false;
      return;
    }

    const destDir = target.activeExplorerPath || 'C:\\';

    // 1. Conflict Detection: check if any of the target files already exist in destination
    try {
      const detected = await tauriApi.checkFileConflicts(target.filePaths, destDir, target.isCut);
      if (detected && detected.length > 0) {
        pendingPasteTargetRef.current = target;
        conflictDecisionsRef.current = {};
        setConflicts(detected);
        setCurrentConflictIndex(0);
        flushSync(() => {
          setActiveTab('conflict');
        });
        tauriApi.setUiMode('conflict').catch(() => {});
        await tauriApi.showTransferWindow().catch(() => {});
        isPastingInProgressRef.current = false;
        return;
      } else {
        setConflicts([]);
        pendingPasteTargetRef.current = null;
        conflictDecisionsRef.current = {};
      }
    } catch (e) {
      console.warn('Conflict detection note, proceeding cleanly:', e);
      setConflicts([]);
      pendingPasteTargetRef.current = null;
      conflictDecisionsRef.current = {};
    }

    // 2. Zero conflict: start direct high-speed transfer immediately
    startActualTransfer(target, {});
  };

  const handleTogglePause = async () => {
    const nextState = !transfer.isPaused;
    setTransfer((p) => ({ ...p, isPaused: nextState }));
    if (transfer.taskId) {
      setActiveTasks((prev) =>
        prev.map((t) => (t.taskId === transfer.taskId ? { ...t, isPaused: nextState } : t))
      );
    }
    await tauriApi.pauseTransfer(nextState, transfer.taskId).catch(() => {});
  };

  const handleCancelTransfer = async () => {
    clearHideTimeout();
    lastPasteTimeRef.current = 0;
    hasTransferErrorRef.current = false;
    lastTransferRequestRef.current = null;
    setConflicts([]);
    pendingPasteTargetRef.current = null;
    conflictDecisionsRef.current = {};
    if (activeTabRef.current === 'conflict') {
      setActiveTab('transfer');
    }
    const cancelledId = transfer.taskId;
    await tauriApi.cancelTransfer(cancelledId).catch(() => {});
    if (cancelledId) {
      handleTaskCompletedOrCancelled(cancelledId, true);
    } else {
      setTransfer((p) => ({ ...p, isActive: false, isPaused: false, progress: 0, error: null }));
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('cp_active_transfer');
        sessionStorage.removeItem('cp_active_tasks');
        sessionStorage.removeItem('cp_focused_task_id');
        if (!isTransferWindow) {
          sessionStorage.setItem('cp_last_tab', 'status');
        }
      }
      tauriApi.hideWindow().catch(() => {});
      refreshTelemetry();
    }
  };

  const handleMinimizeTransfer = async () => {
    await tauriApi.minimizeWindow().catch(() => {});
  };

  const showAppVersionBar = !isTransferWindow && activeTab !== 'transfer' && activeTab !== 'conflict';

  return (
    <div className="w-full h-full bg-white text-zinc-900 select-none flex flex-col justify-between px-3.5 pt-3 pb-3 text-[12px] font-sans antialiased overflow-hidden">
      {/* 1. Header Lockup (Dedicated CP Header + App Version Left of Settings Gear) */}
      <Header
        updateStatus={showAppVersionBar ? updateStatus : undefined}
        isSettingsOpen={activeTab === 'settings'}
        onToggleSettings={
          showAppVersionBar
            ? () => {
                setActiveTab((prev) => (prev === 'settings' ? 'status' : 'settings'));
              }
            : undefined
        }
      />

      {/* 2. Middle Content Area (Clean, cohesive structure without awkward voids) */}
      <div className="flex-1 flex flex-col justify-between min-h-0">
        {isTransferWindow ? (
          activeTab === 'conflict' && conflicts.length > 0 ? (
            <ConflictView
              conflict={conflicts[currentConflictIndex] || conflicts[0]}
              currentIndex={currentConflictIndex}
              totalConflicts={conflicts.length}
              onResolve={handleResolveConflict}
              onCancel={handleCancelTransfer}
            />
          ) : (
            <TransferView 
              transfer={transfer} 
              onTogglePause={handleTogglePause} 
              onCancel={handleCancelTransfer} 
              onMinimize={handleMinimizeTransfer}
              onOpenDestination={(dest) => tauriApi.openDestinationFolder(dest)}
              onRetry={lastTransferRequestRef.current ? handleRetryTransfer : undefined}
              onDismissError={handleDismissError}
            />
          )
        ) : isLandingWindow ? (
          activeTab === 'settings' ? (
            <SettingsUninstallView
              onBack={() => setActiveTab('status')}
            />
          ) : (
            <StatusGrid 
              systemInfo={systemInfo} 
            />
          )
        ) : (
          /* Fallback for single-window / test environments */
          activeTab === 'settings' ? (
            <SettingsUninstallView
              onBack={() => setActiveTab('status')}
            />
          ) : activeTab === 'transfer' ? (
            <TransferView 
              transfer={transfer} 
              onTogglePause={handleTogglePause} 
              onCancel={handleCancelTransfer} 
              onMinimize={handleMinimizeTransfer}
              onOpenDestination={(dest) => tauriApi.openDestinationFolder(dest)}
              onRetry={lastTransferRequestRef.current ? handleRetryTransfer : undefined}
              onDismissError={handleDismissError}
            />
          ) : activeTab === 'conflict' && conflicts.length > 0 ? (
            <ConflictView
              conflict={conflicts[currentConflictIndex] || conflicts[0]}
              currentIndex={currentConflictIndex}
              totalConflicts={conflicts.length}
              onResolve={handleResolveConflict}
              onCancel={handleCancelTransfer}
            />
          ) : (
            <StatusGrid 
              systemInfo={systemInfo} 
            />
          )
        )}
      </div>
    </div>
  );
}
