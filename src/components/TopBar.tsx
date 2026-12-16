import { Volume2, VolumeX, Upload } from 'lucide-react';
import { BubbleButton } from './BubbleButton';
import { playPopSound } from '../utils/sound';

export type AppRoute = 'upload' | 'understand' | 'dashboard' | 'report';

interface TopBarProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  hasWorkspace: boolean;
  isBusyStage: boolean;
  muted: boolean;
  onToggleMute: () => void;
  onStartNewUpload: () => void;
}

export function TopBar({
  activeRoute,
  onNavigate,
  hasWorkspace,
  isBusyStage,
  muted,
  onToggleMute,
  onStartNewUpload,
}: TopBarProps) {
  const navItems: Array<{ id: AppRoute; label: string }> = [
    { id: 'upload', label: 'Upload & Extract' },
    { id: 'understand', label: 'Data Understanding' },
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'report', label: 'Formal Report' },
  ];

  return (
    <header className="no-print sticky top-0 z-40 border-b border-orange-200/70 bg-white/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-6 py-3.5">
        <button
          type="button"
          onClick={() => {
            playPopSound();
            onNavigate('upload');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded-md"
        >
          Insight<span className="text-[#065F46]">Forge</span>
          <span className="text-[#F97316]">.</span>
        </button>

        <nav
          aria-label="Workspace stages"
          className="flex items-center gap-4 md:gap-7 overflow-x-auto text-xs md:text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = activeRoute === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={isBusyStage}
                onClick={() => {
                  playPopSound();
                  onNavigate(item.id);
                }}
                title={
                  hasWorkspace || item.id === 'upload'
                    ? `Open ${item.label}`
                    : `Launch ${item.label} (loads sample or prompts upload)`
                }
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded-sm ${
                  isActive
                    ? 'text-[#065F46] font-semibold'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[15px] h-[2.5px] rounded-full bg-gradient-to-r from-[#065F46] to-[#F97316]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute UI sounds' : 'Mute UI sounds'}
            title={muted ? 'Unmute UI sounds' : 'Mute UI sounds'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-orange-200/80 bg-white/90 text-slate-700 hover:bg-orange-50 hover:text-slate-950 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>

          <BubbleButton variant="accent" size="md" onClick={onStartNewUpload}>
            <Upload className="h-4 w-4" />
            <span>Upload File</span>
          </BubbleButton>
        </div>
      </div>
    </header>
  );
}
