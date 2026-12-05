import { useCallback, useEffect, useState } from 'react';
import { Loader2, Share2 } from 'lucide-react';
import { CelebrationView } from './components/CelebrationView';
import { CreateGuideView } from './components/CreateGuideView';
import { EditGuideView } from './components/EditGuideView';
import { FollowGuideView } from './components/FollowGuideView';
import { ShareGuideModal } from './components/ShareGuideModal';
import type { GuideSummary, TapAlongGuide } from './types';

type AppScreen = 'create' | 'edit' | 'follow' | 'celebration';

export default function App() {
  const [screen, setScreen] = useState<AppScreen>('create');
  const [activeGuide, setActiveGuide] = useState<TapAlongGuide | null>(null);
  const [editingNewGuide, setEditingNewGuide] = useState<boolean>(false);
  const [recentGuides, setRecentGuides] = useState<GuideSummary[]>([]);
  const [loadingGuideId, setLoadingGuideId] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState<boolean>(false);

  const fetchRecentGuides = useCallback(async () => {
    try {
      const res = await fetch('/api/guides');
      if (res.ok) {
        const data = (await res.json()) as { guides?: GuideSummary[] };
        setRecentGuides(data.guides || []);
      }
    } catch {
      // Non-blocking
    }
  }, []);

  const loadGuideById = useCallback(async (id: string) => {
    setLoadingGuideId(id);
    setLoadError(null);
    try {
      const res = await fetch(`/api/guides/${encodeURIComponent(id)}`);
      const data = (await res.json()) as {
        guide?: TapAlongGuide;
        error?: string;
      };
      if (!res.ok || !data.guide) {
        throw new Error(data.error || 'Could not find that guide.');
      }
      setActiveGuide(data.guide);
      setEditingNewGuide(false);
      setScreen('follow');
      const url = new URL(window.location.href);
      url.searchParams.set('guide', data.guide.id);
      window.history.replaceState({}, '', url.toString());
    } catch (err: unknown) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to open guide.'
      );
      setScreen('create');
    } finally {
      setLoadingGuideId(null);
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRecentGuides();
    const params = new URLSearchParams(window.location.search);
    const sharedId = params.get('guide');
    if (sharedId) {
      setInitialLoading(true);
      void loadGuideById(sharedId);
    }
  }, [fetchRecentGuides, loadGuideById]);

  const handleGuideCreated = (guide: TapAlongGuide) => {
    setActiveGuide(guide);
    setEditingNewGuide(true);
    setScreen('edit');
    const url = new URL(window.location.href);
    url.searchParams.set('guide', guide.id);
    window.history.replaceState({}, '', url.toString());
    void fetchRecentGuides();
  };

  const handleGuideSaved = (
    updatedGuide: TapAlongGuide,
    openShareModal = false
  ) => {
    setActiveGuide(updatedGuide);
    setEditingNewGuide(false);
    setScreen('follow');
    if (openShareModal) {
      setShareOpen(true);
    }
    void fetchRecentGuides();
  };

  const handleSwitchMode = (mode: 'create' | 'follow') => {
    setLoadError(null);
    if (mode === 'create') {
      setScreen('create');
      return;
    }
    if (activeGuide) {
      setScreen('follow');
      return;
    }
    if (recentGuides.length > 0) {
      void loadGuideById(recentGuides[0].id);
    } else {
      setLoadError(
        'Upload a short video first to generate your first tap-along guide.'
      );
      setScreen('create');
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#17212F]">
      {/* Clean Top Bar with Mode Switcher */}
      <header className="sticky top-0 z-30 border-b border-[#E7E2D8] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => handleSwitchMode('create')}
            className="whitespace-nowrap text-left font-display text-2xl font-bold tracking-tight text-[#17212F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D5FD6]"
          >
            ShowOnce
          </button>

          {/* Segmented Top Switcher */}
          <nav
            aria-label="Workspace mode"
            className="flex items-center gap-1 rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4] p-1"
          >
            <button
              type="button"
              onClick={() => handleSwitchMode('create')}
              className={`min-h-[44px] whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold transition-colors sm:px-5 sm:text-base ${
                screen === 'create' || screen === 'edit'
                  ? 'bg-[#1D5FD6] text-white shadow-xs'
                  : 'text-[#4B5768] hover:text-[#17212F]'
              }`}
            >
              Create Guide
            </button>
            <button
              type="button"
              onClick={() => handleSwitchMode('follow')}
              className={`min-h-[44px] whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold transition-colors sm:px-5 sm:text-base ${
                screen === 'follow' || screen === 'celebration'
                  ? 'bg-[#1D5FD6] text-white shadow-xs'
                  : 'text-[#4B5768] hover:text-[#17212F]'
              }`}
            >
              Follow Guide
            </button>
          </nav>

          <div className="flex shrink-0 items-center">
            {activeGuide ? (
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl border border-[#D5CEC2] bg-white px-4 py-2 text-sm font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] sm:text-base"
              >
                <Share2 className="h-4 w-4 shrink-0 text-[#1D5FD6]" />
                <span className="hidden sm:inline">Share Guide</span>
                <span className="sm:hidden">Share</span>
              </button>
            ) : (
              <div className="hidden w-24 sm:block" aria-hidden="true" />
            )}
          </div>
        </div>
      </header>

      <main>
        {loadError && (
          <div className="mx-auto mt-6 max-w-4xl px-4 sm:px-6">
            <div
              role="alert"
              className="rounded-2xl border border-[#F5B9B1] bg-[#FFF1EE] px-5 py-4 text-base font-medium text-[#9F2D1E]"
            >
              {loadError}
            </div>
          </div>
        )}

        {initialLoading ? (
          <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-[#1D5FD6]" />
            <p className="text-xl font-semibold text-[#17212F]">
              Opening your tap-along guide...
            </p>
          </div>
        ) : screen === 'create' ? (
          <CreateGuideView
            onGuideCreated={handleGuideCreated}
            onOpenExistingGuide={(id) => void loadGuideById(id)}
            recentGuides={recentGuides}
            loadingGuideId={loadingGuideId}
          />
        ) : screen === 'edit' && activeGuide ? (
          <EditGuideView
            guide={activeGuide}
            isNewGuide={editingNewGuide}
            onCancelToFollow={() => {
              setEditingNewGuide(false);
              setScreen('follow');
            }}
            onDraftChange={(draft) => {
              setActiveGuide(draft);
            }}
            onGuideSaved={handleGuideSaved}
          />
        ) : screen === 'follow' && activeGuide ? (
          <FollowGuideView
            guide={activeGuide}
            onComplete={() => setScreen('celebration')}
            onOpenShare={() => setShareOpen(true)}
            onEditGuide={() => {
              setEditingNewGuide(false);
              setScreen('edit');
            }}
            onGoToCreate={() => setScreen('create')}
          />
        ) : screen === 'celebration' && activeGuide ? (
          <CelebrationView
            guide={activeGuide}
            onReplayGuide={() => setScreen('follow')}
            onCreateAnother={() => setScreen('create')}
          />
        ) : null}
      </main>

      {shareOpen && activeGuide && (
        <ShareGuideModal
          guideId={activeGuide.id}
          guideTitle={activeGuide.guide_title}
          onClose={() => setShareOpen(false)}
        />
      )}
    </div>
  );
}
