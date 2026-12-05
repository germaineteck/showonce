import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  Crosshair,
  Film,
  Image as ImageIcon,
  Languages,
  Loader2,
  Plus,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  LANGUAGE_META,
  type BoundingBox,
  type GuideStep,
  type TapAlongGuide,
} from '../types';

interface EditGuideViewProps {
  guide: TapAlongGuide;
  isNewGuide?: boolean;
  onCancelToFollow: () => void;
  onDraftChange: (updatedGuide: TapAlongGuide) => void;
  onGuideSaved: (updatedGuide: TapAlongGuide, openShareModal?: boolean) => void;
}

type DragMode =
  | { type: 'move'; startX: number; startY: number; origBbox: BoundingBox }
  | {
      type: 'resize';
      corner: 'nw' | 'ne' | 'sw' | 'se';
      startX: number;
      startY: number;
      origBbox: BoundingBox;
    }
  | { type: 'draw'; anchorX: number; anchorY: number };

function renumberSteps(steps: GuideStep[]): GuideStep[] {
  return steps.map((s, idx) => ({
    ...s,
    step_number: idx + 1,
  }));
}

function clampVal(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

export const EditGuideView: React.FC<EditGuideViewProps> = ({
  guide,
  isNewGuide = false,
  onCancelToFollow,
  onDraftChange,
  onGuideSaved,
}) => {
  const [guideTitle, setGuideTitle] = useState(guide.guide_title);
  const [creatorName, setCreatorName] = useState(guide.creator_name || '');
  const [closingEn, setClosingEn] = useState(guide.closing_encouragement);
  const [closingTranslated, setClosingTranslated] = useState(
    guide.closing_encouragement_translated || guide.closing_encouragement
  );
  const [steps, setSteps] = useState<GuideStep[]>(() =>
    renumberSteps(guide.steps || [])
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [stageTab, setStageTab] = useState<'frame' | 'video'>('frame');

  const [isSaving, setIsSaving] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<
    'idle' | 'saving' | 'saved'
  >('idle');
  const [isDetectingBox, setIsDetectingBox] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isCapturingFrame, setIsCapturingFrame] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragModeRef = useRef<DragMode | null>(null);
  const isDirtyRef = useRef<boolean>(false);
  const loadedGuideIdRef = useRef<string>(guide.id);

  const buildSanitizedGuide = (
    curTitle: string,
    curCreator: string,
    curClosingEn: string,
    curClosingTr: string,
    curSteps: GuideStep[]
  ): TapAlongGuide => {
    const sanitizedSteps = renumberSteps(curSteps).map((s) => {
      const start = Math.max(0, Number(s.start_sec) || 0);
      const end = Math.max(start + 0.5, Number(s.end_sec) || start + 2);
      return {
        ...s,
        start_sec: Number(start.toFixed(2)),
        end_sec: Number(end.toFixed(2)),
        target_button: s.target_button.trim() || 'Button',
        instruction_en:
          s.instruction_en.trim() || 'Tap the highlighted button.',
        instruction_translated:
          s.instruction_translated.trim() ||
          s.instruction_en.trim() ||
          'Tap the highlighted button.',
        warning: s.warning?.trim() ? s.warning.trim() : undefined,
      };
    });
    return {
      ...guide,
      guide_title: curTitle.trim() || guide.guide_title,
      creator_name: curCreator.trim() || undefined,
      closing_encouragement: curClosingEn.trim() || guide.closing_encouragement,
      closing_encouragement_translated:
        curClosingTr.trim() ||
        curClosingEn.trim() ||
        guide.closing_encouragement,
      steps: sanitizedSteps,
    };
  };

  const latestDraftRef = useRef<TapAlongGuide>(guide);

  useEffect(() => {
    if (loadedGuideIdRef.current !== guide.id) {
      loadedGuideIdRef.current = guide.id;
      isDirtyRef.current = false;
      setAutoSaveState('idle');
      setGuideTitle(guide.guide_title);
      setCreatorName(guide.creator_name || '');
      setClosingEn(guide.closing_encouragement);
      setClosingTranslated(
        guide.closing_encouragement_translated || guide.closing_encouragement
      );
      setSteps(renumberSteps(guide.steps || []));
      setActiveIndex(0);
      setStageTab('frame');
      setFeedbackBanner(null);
      setErrorBanner(null);
    }
  }, [guide.id]);

  // Keep latest draft synced to App.tsx and auto-save cleanly to disk
  const markDirtyAndSync = () => {
    isDirtyRef.current = true;
  };

  useEffect(() => {
    if (!isDirtyRef.current) return;
    const draft = buildSanitizedGuide(
      guideTitle,
      creatorName,
      closingEn,
      closingTranslated,
      steps
    );
    latestDraftRef.current = draft;
    onDraftChange(draft);
    setAutoSaveState('saving');

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(`/api/guides/${draft.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              guide_title: draft.guide_title,
              creator_name: draft.creator_name || '',
              closing_encouragement: draft.closing_encouragement,
              closing_encouragement_translated:
                draft.closing_encouragement_translated,
              steps: draft.steps,
            }),
          });
          if (res.ok) {
            isDirtyRef.current = false;
            setAutoSaveState('saved');
          }
        } catch {
          // Keep dirty flag so explicit save or unmount flush retries
        }
      })();
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [guideTitle, creatorName, closingEn, closingTranslated, steps]);

  // Flush any unsaved draft via keepalive PUT if user navigates away mid-debounce
  useEffect(() => {
    return () => {
      if (!isDirtyRef.current) return;
      const draft = latestDraftRef.current;
      isDirtyRef.current = false;
      void fetch(`/api/guides/${draft.id}`, {
        method: 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guide_title: draft.guide_title,
          creator_name: draft.creator_name || '',
          closing_encouragement: draft.closing_encouragement,
          closing_encouragement_translated:
            draft.closing_encouragement_translated,
          steps: draft.steps,
        }),
      }).catch(() => {});
    };
  }, []);

  const activeStep = steps[activeIndex] || steps[0];
  const targetMeta = LANGUAGE_META[guide.target_language] || {
    label: guide.target_language,
    nativeLabel: guide.target_language,
    shortLabel: guide.target_language,
    bcp47: 'en-US',
    sampleGreeting: '',
  };

  useEffect(() => {
    const v = videoRef.current;
    if (stageTab === 'video' && v && activeStep && v.readyState >= 1) {
      v.currentTime = Math.max(0, activeStep.start_sec);
    }
  }, [activeIndex, stageTab]);

  const updateActiveStep = (patch: Partial<GuideStep>) => {
    markDirtyAndSync();
    setSteps((prev) =>
      prev.map((item, idx) =>
        idx === activeIndex ? { ...item, ...patch } : item
      )
    );
  };

  const getNormalizedCoords = (
    clientX: number,
    clientY: number
  ): { x: number; y: number } | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = clampVal(((clientX - rect.left) / rect.width) * 1000, 0, 1000);
    const y = clampVal(((clientY - rect.top) / rect.height) * 1000, 0, 1000);
    return { x, y };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeStep || !activeStep.keyframeDataUrl) return;
    if ((e.target as HTMLElement).closest('[data-bbox-control="true"]')) {
      return;
    }
    e.preventDefault();
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragModeRef.current = { type: 'draw', anchorX: coords.x, anchorY: coords.y };
  };

  const handleBoxMovePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeStep?.bbox) return;
    e.stopPropagation();
    e.preventDefault();
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    dragModeRef.current = {
      type: 'move',
      startX: coords.x,
      startY: coords.y,
      origBbox: [...activeStep.bbox] as BoundingBox,
    };
  };

  const handleCornerPointerDown = (
    corner: 'nw' | 'ne' | 'sw' | 'se',
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!activeStep?.bbox) return;
    e.stopPropagation();
    e.preventDefault();
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    dragModeRef.current = {
      type: 'resize',
      corner,
      startX: coords.x,
      startY: coords.y,
      origBbox: [...activeStep.bbox] as BoundingBox,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const mode = dragModeRef.current;
    if (!mode) return;
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;

    const minSize = 36;

    if (mode.type === 'move') {
      const [oy1, ox1, oy2, ox2] = mode.origBbox;
      const boxH = oy2 - oy1;
      const boxW = ox2 - ox1;
      const dx = coords.x - mode.startX;
      const dy = coords.y - mode.startY;
      const nx1 = clampVal(ox1 + dx, 0, 1000 - boxW);
      const ny1 = clampVal(oy1 + dy, 0, 1000 - boxH);
      updateActiveStep({
        bbox: [ny1, nx1, ny1 + boxH, nx1 + boxW],
      });
      return;
    }

    if (mode.type === 'resize') {
      const [oy1, ox1, oy2, ox2] = mode.origBbox;
      let y1 = oy1;
      let x1 = ox1;
      let y2 = oy2;
      let x2 = ox2;

      if (mode.corner === 'nw' || mode.corner === 'ne') {
        y1 = clampVal(coords.y, 0, y2 - minSize);
      }
      if (mode.corner === 'sw' || mode.corner === 'se') {
        y2 = clampVal(coords.y, y1 + minSize, 1000);
      }
      if (mode.corner === 'nw' || mode.corner === 'sw') {
        x1 = clampVal(coords.x, 0, x2 - minSize);
      }
      if (mode.corner === 'ne' || mode.corner === 'se') {
        x2 = clampVal(coords.x, x1 + minSize, 1000);
      }

      updateActiveStep({ bbox: [y1, x1, y2, x2] });
      return;
    }

    if (mode.type === 'draw') {
      const y1 = Math.min(mode.anchorY, coords.y);
      const x1 = Math.min(mode.anchorX, coords.x);
      const y2 = Math.max(mode.anchorY, coords.y);
      const x2 = Math.max(mode.anchorX, coords.x);
      if (y2 - y1 >= 24 && x2 - x1 >= 24) {
        updateActiveStep({ bbox: [y1, x1, y2, x2] });
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragModeRef.current) {
      dragModeRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if already released
      }
    }
  };

  const handleMoveStep = (direction: -1 | 1) => {
    const targetIdx = activeIndex + direction;
    if (targetIdx < 0 || targetIdx >= steps.length) return;
    markDirtyAndSync();
    setSteps((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(activeIndex, 1);
      copy.splice(targetIdx, 0, moved);
      return renumberSteps(copy);
    });
    setActiveIndex(targetIdx);
  };

  const handleDeleteStep = () => {
    if (steps.length <= 1) return;
    markDirtyAndSync();
    setSteps((prev) => {
      const filtered = prev.filter((_, idx) => idx !== activeIndex);
      return renumberSteps(filtered);
    });
    setActiveIndex((prev) => Math.max(0, Math.min(prev, steps.length - 2)));
  };

  const handleAddStep = () => {
    if (!activeStep) return;
    markDirtyAndSync();
    const newStart = activeStep.end_sec;
    const newEnd =
      guide.video_duration_sec && guide.video_duration_sec > newStart + 1
        ? Math.min(guide.video_duration_sec, newStart + 3)
        : newStart + 3;
    const newStep: GuideStep = {
      step_number: activeIndex + 2,
      start_sec: Number(newStart.toFixed(2)),
      end_sec: Number(newEnd.toFixed(2)),
      target_button: 'Next Button',
      instruction_en: 'Tap the highlighted button.',
      instruction_translated:
        guide.target_language === 'Simple English'
          ? 'Tap the highlighted button.'
          : activeStep.instruction_translated,
      keyframeDataUrl: activeStep.keyframeDataUrl,
      bbox: activeStep.bbox ? [...activeStep.bbox] : [380, 350, 560, 650],
    };
    const insertIdx = activeIndex + 1;
    setSteps((prev) => {
      const copy = [...prev];
      copy.splice(insertIdx, 0, newStep);
      return renumberSteps(copy);
    });
    setActiveIndex(insertIdx);
    setFeedbackBanner(`Added Step ${insertIdx + 1}. Adjust the text and box as needed.`);
  };

  const handleRedetectBox = async () => {
    if (!activeStep?.keyframeDataUrl) {
      setErrorBanner('Capture a still frame first before running AI box detection.');
      return;
    }
    setErrorBanner(null);
    setFeedbackBanner(null);
    setIsDetectingBox(true);
    try {
      const res = await fetch('/api/detect-bbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keyframeDataUrl: activeStep.keyframeDataUrl,
          targetButton: activeStep.target_button,
          instructionEn: activeStep.instruction_en,
        }),
      });
      const data = (await res.json()) as {
        found?: boolean;
        bbox?: BoundingBox | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Could not detect box on this frame.');
      }
      if (data.found && data.bbox) {
        updateActiveStep({ bbox: data.bbox });
        setFeedbackBanner(
          `Found "${activeStep.target_button}" — you can still drag or resize the box.`
        );
      } else {
        setFeedbackBanner(
          'AI could not spot that button automatically. Drag anywhere on the image to draw the box yourself.'
        );
      }
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Box detection failed.'
      );
    } finally {
      setIsDetectingBox(false);
    }
  };

  const handleCaptureFrameFromVideo = async (customSec?: number) => {
    if (!activeStep) return;
    setErrorBanner(null);
    setFeedbackBanner(null);
    setIsCapturingFrame(true);
    const v = videoRef.current;
    const captureSec =
      typeof customSec === 'number'
        ? customSec
        : v && Number.isFinite(v.currentTime)
          ? v.currentTime
          : activeStep.start_sec + 0.5;

    try {
      let capturedUrl: string | undefined;
      if (v && v.videoWidth > 0 && v.videoHeight > 0 && stageTab === 'video') {
        try {
          const maxWidth = 1024;
          const scale = v.videoWidth > maxWidth ? maxWidth / v.videoWidth : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            capturedUrl = canvas.toDataURL('image/jpeg', 0.85);
          }
        } catch {
          capturedUrl = undefined;
        }
      }

      if (!capturedUrl) {
        const res = await fetch(`/api/guides/${guide.id}/keyframe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetSec: captureSec }),
        });
        const data = (await res.json()) as {
          keyframeDataUrl?: string;
          error?: string;
        };
        if (!res.ok || !data.keyframeDataUrl) {
          throw new Error(data.error || 'Could not capture video frame.');
        }
        capturedUrl = data.keyframeDataUrl;
      }

      updateActiveStep({ keyframeDataUrl: capturedUrl });
      setStageTab('frame');
      setFeedbackBanner(
        `Updated Step ${activeStep.step_number}'s still frame at ${captureSec.toFixed(1)}s.`
      );
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to capture frame.'
      );
    } finally {
      setIsCapturingFrame(false);
    }
  };

  const handleAutoTranslateStep = async () => {
    if (!activeStep || !activeStep.instruction_en.trim()) return;
    setErrorBanner(null);
    setIsTranslating(true);
    try {
      const res = await fetch('/api/translate-step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instructionEn: activeStep.instruction_en,
          targetLanguage: guide.target_language,
          targetButton: activeStep.target_button,
        }),
      });
      const data = (await res.json()) as {
        translated?: string;
        error?: string;
      };
      if (!res.ok || !data.translated) {
        throw new Error(data.error || 'Translation failed.');
      }
      updateActiveStep({ instruction_translated: data.translated });
      setFeedbackBanner(`Updated ${targetMeta.label} translation.`);
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Could not translate step.'
      );
    } finally {
      setIsTranslating(false);
    }
  };

  const handleSave = async (openShareModal: boolean) => {
    setErrorBanner(null);
    setFeedbackBanner(null);
    setIsSaving(true);
    try {
      const draft = buildSanitizedGuide(
        guideTitle,
        creatorName,
        closingEn,
        closingTranslated,
        steps
      );

      const res = await fetch(`/api/guides/${guide.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guide_title: draft.guide_title,
          creator_name: draft.creator_name || '',
          closing_encouragement: draft.closing_encouragement,
          closing_encouragement_translated:
            draft.closing_encouragement_translated,
          steps: draft.steps,
        }),
      });
      const data = (await res.json()) as {
        guide?: TapAlongGuide;
        error?: string;
      };
      if (!res.ok || !data.guide) {
        throw new Error(data.error || 'Could not save your changes.');
      }
      isDirtyRef.current = false;
      setAutoSaveState('saved');
      onGuideSaved(data.guide, openShareModal);
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Could not save guide changes.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  if (!activeStep) {
    return null;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {/* Top Review Header */}
      <div className="mb-6 rounded-3xl border border-[#E7E2D8] bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-[#1D5FD6]">
              {isNewGuide
                ? 'Guide Ready for Your Quick Check'
                : 'Creator Step & Box Editor'}
              {autoSaveState === 'saving' && (
                <span className="ml-2 font-medium text-[#4B5768]">
                  · Saving changes...
                </span>
              )}
              {autoSaveState === 'saved' && (
                <span className="ml-2 font-medium text-[#15803D]">
                  · All changes saved
                </span>
              )}
            </p>
            <h1 className="mt-1 text-balance text-2xl font-bold text-[#17212F] sm:text-3xl">
              Review &amp; fix steps before sharing
            </h1>
            <p className="mt-1.5 text-sm text-[#4B5768] sm:text-base">
              Drag the coral box to adjust where it points, grab any corner to
              resize it, or edit wording and timestamps. Changes save automatically.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isNewGuide && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSave(false)}
                className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-2xl border border-[#D5CEC2] bg-white px-4 py-2 text-sm font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] disabled:opacity-60"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to Guide
              </button>
            )}

            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSave(false)}
              className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-2xl border-2 border-[#1D5FD6] bg-[#EEF4FF] px-4 py-2 text-sm font-bold text-[#164EB5] transition-colors hover:bg-[#DCE8FF] disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              Save &amp; Preview
            </button>

            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSave(true)}
              className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-2xl bg-[#1D5FD6] px-5 py-2 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#164EB5] disabled:opacity-60"
            >
              <Share2 className="h-4 w-4" />
              Save &amp; Share Guide
            </button>
          </div>
        </div>

        {/* Guide-level Title & Creator Name */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[#EFECE5] pt-5 sm:grid-cols-12">
          <div className="sm:col-span-8">
            <label
              htmlFor="edit-guide-title"
              className="mb-1.5 block text-xs font-semibold text-[#4B5768]"
            >
              Guide title
            </label>
            <input
              id="edit-guide-title"
              type="text"
              value={guideTitle}
              onChange={(e) => {
                markDirtyAndSync();
                setGuideTitle(e.target.value);
              }}
              className="min-h-[44px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-base font-semibold text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label
              htmlFor="edit-creator-name"
              className="mb-1.5 block text-xs font-semibold text-[#4B5768]"
            >
              Creator signature
            </label>
            <input
              id="edit-creator-name"
              type="text"
              value={creatorName}
              placeholder="e.g., From your son"
              onChange={(e) => {
                markDirtyAndSync();
                setCreatorName(e.target.value);
              }}
              className="min-h-[44px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-base text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="mb-5 rounded-2xl border border-[#F5B9B1] bg-[#FFF1EE] px-5 py-3.5 text-base font-medium text-[#9F2D1E]"
        >
          {errorBanner}
        </div>
      )}

      {feedbackBanner && (
        <div
          role="status"
          className="mb-5 rounded-2xl border border-[#BFDBFE] bg-[#EFF6FF] px-5 py-3.5 text-base font-medium text-[#1E40AF]"
        >
          {feedbackBanner}
        </div>
      )}

      {/* Horizontal Step Rail */}
      <div className="mb-6 rounded-3xl border border-[#E7E2D8] bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-[#17212F]">
            Steps (<span className="tabular-nums">{steps.length}</span>)
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={activeIndex === 0}
              onClick={() => handleMoveStep(-1)}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#D5CEC2] bg-white px-3 py-1.5 text-xs font-semibold text-[#17212F] hover:bg-[#FAF8F4] disabled:opacity-40"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              Move Earlier
            </button>
            <button
              type="button"
              disabled={activeIndex >= steps.length - 1}
              onClick={() => handleMoveStep(1)}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#D5CEC2] bg-white px-3 py-1.5 text-xs font-semibold text-[#17212F] hover:bg-[#FAF8F4] disabled:opacity-40"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              Move Later
            </button>
            <button
              type="button"
              onClick={handleAddStep}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#1D5FD6] bg-[#EEF4FF] px-3 py-1.5 text-xs font-semibold text-[#164EB5] hover:bg-[#DCE8FF]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Step After
            </button>
            <button
              type="button"
              disabled={steps.length <= 1}
              onClick={handleDeleteStep}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5B9B1] bg-[#FFF1EE] px-3 py-1.5 text-xs font-semibold text-[#B93826] hover:bg-[#FFE3DE] disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove Step
            </button>
          </div>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {steps.map((s, idx) => {
            const active = idx === activeIndex;
            return (
              <button
                key={`${s.step_number}-${idx}`}
                type="button"
                onClick={() => setActiveIndex(idx)}
                className={`flex min-h-[46px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-sm font-semibold transition-colors ${
                  active
                    ? 'border-[#1D5FD6] bg-[#1D5FD6] text-white'
                    : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#17212F] hover:border-[#1D5FD6]'
                }`}
              >
                <span className="tabular-nums">{idx + 1}.</span>
                <span className="max-w-[160px] truncate">{s.target_button}</span>
                {!s.bbox && (
                  <span
                    className={`text-xs ${active ? 'text-white/80' : 'text-[#B45309]'}`}
                  >
                    (No box)
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Two-Column Editor */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Interactive Box Canvas & Video Frame Picker */}
        <section className="rounded-3xl border border-[#E7E2D8] bg-[#111827] p-4 shadow-sm sm:p-6 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-xl bg-white/10 p-1">
              <button
                type="button"
                onClick={() => setStageTab('frame')}
                className={`inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                  stageTab === 'frame'
                    ? 'bg-white text-[#17212F]'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                <ImageIcon className="h-4 w-4" />
                Drag Box on Still Frame
              </button>
              <button
                type="button"
                onClick={() => setStageTab('video')}
                className={`inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                  stageTab === 'video'
                    ? 'bg-white text-[#17212F]'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                <Film className="h-4 w-4" />
                Pick Frame from Video
              </button>
            </div>

            <span className="tabular-nums text-xs font-medium text-white/75">
              Step {activeIndex + 1} · {activeStep.start_sec.toFixed(1)}s –{' '}
              {activeStep.end_sec.toFixed(1)}s
            </span>
          </div>

          {stageTab === 'frame' ? (
            <div className="flex flex-col items-center">
              {activeStep.keyframeDataUrl ? (
                <div
                  ref={stageRef}
                  onPointerDown={handleStagePointerDown}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  className="relative inline-block max-w-full cursor-crosshair select-none touch-none overflow-hidden rounded-2xl bg-black shadow-lg"
                >
                  <img
                    src={activeStep.keyframeDataUrl}
                    alt={`Step ${activeIndex + 1} still frame`}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    className="pointer-events-none block max-h-[460px] w-auto max-w-full"
                  />

                  {activeStep.bbox && (
                    <div
                      data-bbox-control="true"
                      onPointerDown={handleBoxMovePointerDown}
                      style={{
                        top: `${activeStep.bbox[0] / 10}%`,
                        left: `${activeStep.bbox[1] / 10}%`,
                        height: `${(activeStep.bbox[2] - activeStep.bbox[0]) / 10}%`,
                        width: `${(activeStep.bbox[3] - activeStep.bbox[1]) / 10}%`,
                      }}
                      className="absolute cursor-move rounded-lg border-[3px] border-white bg-[#E65A46]/25 shadow-[0_0_0_3px_#E65A46]"
                    >
                      <div
                        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#E65A46] px-2.5 py-0.5 text-xs font-bold text-white shadow-md ${
                          activeStep.bbox[0] < 160
                            ? 'top-full mt-2'
                            : 'bottom-full mb-2'
                        }`}
                      >
                        {activeStep.target_button}
                      </div>

                      {/* 4 Corner Resize Handles with generous hit areas */}
                      {(
                        [
                          {
                            corner: 'nw',
                            posClass: '-top-3 -left-3 cursor-nwse-resize',
                          },
                          {
                            corner: 'ne',
                            posClass: '-top-3 -right-3 cursor-nesw-resize',
                          },
                          {
                            corner: 'sw',
                            posClass: '-bottom-3 -left-3 cursor-nesw-resize',
                          },
                          {
                            corner: 'se',
                            posClass: '-bottom-3 -right-3 cursor-nwse-resize',
                          },
                        ] as const
                      ).map(({ corner, posClass }) => (
                        <button
                          key={corner}
                          type="button"
                          data-bbox-control="true"
                          aria-label={`Resize ${corner} corner`}
                          onPointerDown={(e) =>
                            handleCornerPointerDown(corner, e)
                          }
                          className={`absolute flex h-7 w-7 items-center justify-center rounded-full ${posClass}`}
                        >
                          <span className="h-4 w-4 rounded-full border-2 border-[#E65A46] bg-white shadow-md" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex min-h-[280px] w-full flex-col items-center justify-center gap-3 rounded-2xl border border-white/15 bg-black/40 p-6 text-center text-white">
                  <p className="text-base font-medium text-white/85">
                    No still frame captured for this step yet.
                  </p>
                  <button
                    type="button"
                    disabled={isCapturingFrame}
                    onClick={() =>
                      void handleCaptureFrameFromVideo(activeStep.start_sec + 0.5)
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#1D5FD6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#164EB5]"
                  >
                    {isCapturingFrame ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Camera className="h-4 w-4" />
                    )}
                    Capture Frame from Video
                  </button>
                </div>
              )}

              <p className="mt-3 text-center text-xs text-white/75">
                Drag inside the box to move it, drag any white corner circle to
                resize, or drag anywhere else on the photo to draw a new box.
              </p>

              {/* Quick Box Controls */}
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={isDetectingBox || !activeStep.keyframeDataUrl}
                  onClick={() => void handleRedetectBox()}
                  className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl bg-[#1D5FD6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#164EB5] disabled:opacity-50"
                >
                  {isDetectingBox ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  Re-detect Box with AI
                </button>

                {!activeStep.bbox && activeStep.keyframeDataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({ bbox: [360, 340, 560, 660] })
                    }
                    className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl bg-white/15 px-4 py-2 text-sm font-semibold text-white hover:bg-white/25"
                  >
                    <Crosshair className="h-4 w-4" />
                    Add Starter Box
                  </button>
                )}

                {activeStep.bbox && (
                  <button
                    type="button"
                    onClick={() => updateActiveStep({ bbox: null })}
                    className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-sm font-semibold text-white hover:bg-white/20"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Remove Box
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div>
              <div className="overflow-hidden rounded-2xl bg-black">
                <video
                  ref={videoRef}
                  src={guide.video_url}
                  controls
                  playsInline
                  onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                  onLoadedMetadata={(e) => {
                    e.currentTarget.currentTime = Math.max(
                      0,
                      activeStep.start_sec
                    );
                  }}
                  className="mx-auto max-h-[420px] w-full object-contain"
                />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isCapturingFrame}
                  onClick={() => void handleCaptureFrameFromVideo()}
                  className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl bg-[#E65A46] px-4 py-2 text-sm font-bold text-white hover:bg-[#C94836] disabled:opacity-60"
                >
                  {isCapturingFrame ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Camera className="h-4 w-4" />
                  )}
                  Use Frame at {videoTime.toFixed(1)}s for Box
                </button>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        start_sec: Number(videoTime.toFixed(2)),
                      })
                    }
                    className="inline-flex min-h-[44px] items-center rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                  >
                    Set Clip Start ({videoTime.toFixed(1)}s)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        end_sec: Number(
                          Math.max(activeStep.start_sec + 0.8, videoTime).toFixed(
                            2
                          )
                        ),
                      })
                    }
                    className="inline-flex min-h-[44px] items-center rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                  >
                    Set Clip End ({videoTime.toFixed(1)}s)
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Right: Step Text, Translation, Warning & Clip Timing */}
        <section className="space-y-5 rounded-3xl border border-[#E7E2D8] bg-white p-6 shadow-sm lg:col-span-5">
          <div className="flex items-center justify-between border-b border-[#EFECE5] pb-3">
            <h2 className="text-xl font-bold text-[#17212F]">
              Step {activeIndex + 1} Details
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={activeIndex === 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                aria-label="Previous step"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-[#D5CEC2] text-[#17212F] hover:bg-[#FAF8F4] disabled:opacity-40"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={activeIndex >= steps.length - 1}
                onClick={() =>
                  setActiveIndex((i) => Math.min(steps.length - 1, i + 1))
                }
                aria-label="Next step"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-[#D5CEC2] text-[#17212F] hover:bg-[#FAF8F4] disabled:opacity-40"
              >
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="step-target-button"
              className="mb-1.5 block text-sm font-semibold text-[#17212F]"
            >
              Button or control label
            </label>
            <input
              id="step-target-button"
              type="text"
              value={activeStep.target_button}
              onChange={(e) =>
                updateActiveStep({ target_button: e.target.value })
              }
              className="min-h-[46px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-base font-semibold text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="step-instruction-en"
              className="mb-1.5 block text-sm font-semibold text-[#17212F]"
            >
              Instruction (English)
            </label>
            <textarea
              id="step-instruction-en"
              rows={3}
              value={activeStep.instruction_en}
              onChange={(e) =>
                updateActiveStep({ instruction_en: e.target.value })
              }
              className="w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2.5 text-base leading-relaxed text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor="step-instruction-translated"
                className="text-sm font-semibold text-[#17212F]"
              >
                Instruction ({targetMeta.label})
              </label>
              {guide.target_language !== 'Simple English' && (
                <button
                  type="button"
                  disabled={isTranslating}
                  onClick={() => void handleAutoTranslateStep()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#EEF4FF] px-3 py-1 text-xs font-semibold text-[#164EB5] hover:bg-[#DCE8FF] disabled:opacity-50"
                >
                  {isTranslating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Languages className="h-3.5 w-3.5" />
                  )}
                  Re-translate from English
                </button>
              )}
            </div>
            <textarea
              id="step-instruction-translated"
              rows={3}
              value={activeStep.instruction_translated}
              onChange={(e) =>
                updateActiveStep({ instruction_translated: e.target.value })
              }
              className="w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2.5 text-base leading-relaxed text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="step-warning"
              className="mb-1.5 block text-sm font-semibold text-[#17212F]"
            >
              Warning note{' '}
              <span className="font-normal text-[#4B5768]">
                (optional — what not to press)
              </span>
            </label>
            <input
              id="step-warning"
              type="text"
              value={activeStep.warning || ''}
              placeholder="Leave blank if no warning needed"
              onChange={(e) => updateActiveStep({ warning: e.target.value })}
              className="min-h-[44px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-sm text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>

          {/* Video Slice Timing */}
          <div className="border-t border-[#EFECE5] pt-4">
            <p className="mb-2.5 text-sm font-semibold text-[#17212F]">
              Video loop timing (seconds)
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="step-start-sec"
                  className="mb-1 block text-xs font-medium text-[#4B5768]"
                >
                  Start (sec)
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        start_sec: Number(
                          Math.max(0, activeStep.start_sec - 0.5).toFixed(2)
                        ),
                      })
                    }
                    className="min-h-[40px] rounded-lg border border-[#D5CEC2] px-2.5 text-xs font-bold text-[#17212F] hover:bg-[#FAF8F4]"
                  >
                    -0.5
                  </button>
                  <input
                    id="step-start-sec"
                    type="number"
                    step="0.5"
                    min="0"
                    value={activeStep.start_sec}
                    onChange={(e) =>
                      updateActiveStep({
                        start_sec: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="min-h-[40px] w-full rounded-lg border border-[#D5CEC2] bg-[#FAF8F4] px-2 text-center text-sm font-semibold tabular-nums text-[#17212F]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        start_sec: Number(
                          (activeStep.start_sec + 0.5).toFixed(2)
                        ),
                      })
                    }
                    className="min-h-[40px] rounded-lg border border-[#D5CEC2] px-2.5 text-xs font-bold text-[#17212F] hover:bg-[#FAF8F4]"
                  >
                    +0.5
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="step-end-sec"
                  className="mb-1 block text-xs font-medium text-[#4B5768]"
                >
                  End (sec)
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        end_sec: Number(
                          Math.max(
                            activeStep.start_sec + 0.8,
                            activeStep.end_sec - 0.5
                          ).toFixed(2)
                        ),
                      })
                    }
                    className="min-h-[40px] rounded-lg border border-[#D5CEC2] px-2.5 text-xs font-bold text-[#17212F] hover:bg-[#FAF8F4]"
                  >
                    -0.5
                  </button>
                  <input
                    id="step-end-sec"
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={activeStep.end_sec}
                    onChange={(e) =>
                      updateActiveStep({
                        end_sec: Math.max(
                          activeStep.start_sec + 0.5,
                          Number(e.target.value) || activeStep.start_sec + 2
                        ),
                      })
                    }
                    className="min-h-[40px] w-full rounded-lg border border-[#D5CEC2] bg-[#FAF8F4] px-2 text-center text-sm font-semibold tabular-nums text-[#17212F]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveStep({
                        end_sec: Number((activeStep.end_sec + 0.5).toFixed(2)),
                      })
                    }
                    className="min-h-[40px] rounded-lg border border-[#D5CEC2] px-2.5 text-xs font-bold text-[#17212F] hover:bg-[#FAF8F4]"
                  >
                    +0.5
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Closing Encouragement Editor */}
      <section className="mt-6 rounded-3xl border border-[#E7E2D8] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[#17212F]">
          Final celebration message
        </h2>
        <p className="mt-0.5 text-sm text-[#4B5768]">
          Shown on the last screen once your loved one finishes every step.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="edit-closing-en"
              className="mb-1.5 block text-sm font-semibold text-[#17212F]"
            >
              English message
            </label>
            <input
              id="edit-closing-en"
              type="text"
              value={closingEn}
              onChange={(e) => {
                markDirtyAndSync();
                setClosingEn(e.target.value);
              }}
              className="min-h-[44px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-base text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="edit-closing-translated"
              className="mb-1.5 block text-sm font-semibold text-[#17212F]"
            >
              {targetMeta.label} message
            </label>
            <input
              id="edit-closing-translated"
              type="text"
              value={closingTranslated}
              onChange={(e) => {
                markDirtyAndSync();
                setClosingTranslated(e.target.value);
              }}
              className="min-h-[44px] w-full rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 py-2 text-base text-[#17212F] focus:border-[#1D5FD6] focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </section>
    </div>
  );
};
