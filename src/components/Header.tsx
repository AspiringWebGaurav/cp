import { Settings } from 'lucide-react';
import cpIcon from '../assets/cp-icon.png';
import { AppVersionBar } from './AppVersionBar';
import type { UpdateStatus } from '../types';

interface HeaderProps {
  updateStatus?: UpdateStatus;
  isSettingsOpen?: boolean;
  onToggleSettings?: () => void;
}

export function Header({
  updateStatus,
  isSettingsOpen = false,
  onToggleSettings,
}: HeaderProps) {
  return (
    <div className="flex items-center justify-between pb-2 mb-1.5 border-b border-zinc-200/75 px-0.5 select-none shrink-0">
      {/* Left Lockup: Brand & Identity */}
      <a
        href="https://cp.apps.gauravpatil.site"
        target="_blank"
        rel="noreferrer"
        title="CP by Gaurav Patil • cp.apps.gauravpatil.site"
        className="flex items-center gap-2.5 cursor-pointer group shrink-0"
      >
        <img
          src={cpIcon}
          alt="CP Logo"
          className="w-8 h-8 rounded-lg shadow-2xs ring-1 ring-zinc-900/5 shrink-0 object-contain transform-gpu transition-transform group-hover:scale-105 duration-200"
        />
        <div className="flex flex-col justify-center select-none text-left">
          <span className="font-extrabold text-[19px] tracking-tight text-zinc-900 leading-none group-hover:text-emerald-700 transition-colors">
            CP
          </span>
          <span className="text-[9px] font-bold text-emerald-600 tracking-[0.16em] uppercase leading-none mt-1">
            Copy. Paste. Faster.
          </span>
        </div>
      </a>

      {/* Right Lockup: Dedicated App Version (Left of Settings Gear) + Settings Gear */}
      {onToggleSettings || updateStatus ? (
        <div className="relative flex items-center gap-1.5 shrink-0">
          {updateStatus ? <AppVersionBar status={updateStatus} /> : null}

          {onToggleSettings ? (
            <button
              type="button"
              data-testid="header-settings-btn"
              onClick={onToggleSettings}
              title={isSettingsOpen ? 'Back to Dashboard' : 'Settings & Maintenance'}
              aria-label="Settings"
              className={`group relative p-1 rounded-md transition-colors duration-200 cursor-pointer focus:outline-none ${
                isSettingsOpen
                  ? 'bg-zinc-100 text-zinc-900'
                  : 'text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100/80'
              }`}
            >
              <Settings
                className={`w-3.5 h-3.5 transform-gpu transition-transform duration-300 ease-out ${
                  isSettingsOpen
                    ? 'rotate-90 text-zinc-900'
                    : 'rotate-0 text-zinc-400 group-hover:text-zinc-700'
                }`}
              />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
