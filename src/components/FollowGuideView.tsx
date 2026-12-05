import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  Languages,
  Loader2,
  Maximize2,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Share2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  LANGUAGE_META,
  type ScreenCheckResult,
  type TapAlongGuide,
} from '../types';
import { isSpeechSupported, speakText, stopSpeaking } from '../utils/speech';
import { compressImageFile } from '../utils/videoFrame';

interface FollowGuideViewProps {
  guide: TapAlongGuide;
  onComplete: () => void;
  onOpenShare: () => void;
  onEditGuide: () => void;
  onGoToCreate: () => void;
}

export const FollowGuideView: React.FC<FollowGuideViewProps> = ({
  guide,
  onComplete,
  onOpenShare,
  onEditGuide,
  onGoToCreate,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [useTargetLanguage, setUseTargetLanguage] = useState(true);
  const [viewMode, setViewMode] = useState<'video' | 'keyframe'>('video');
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isLoadingVoice, setIsLoadingVoice] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const [mediaSize, setMediaSize] = useState<{ w: number; h: number }>({
    w: 16,
    h: 9,
  });

  // "Stuck? Check My Screen" state (isolated per step)
  type StepScreenCheckState = {
    photoUrl: string | null;
    isChecking: boolean;
    result: ScreenCheckResult | null;
    error: string | null;
  };
  const [checkPanelOpen, setCheckPanelOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [screenChecksByStep, setScreenChecksByStep] = useState<
    Record<number, StepScreenCheckState>
  >({});
  const [isSpeakingCheck, setIsSpeakingCheck] = useState(false);
  const [isLoadingCheckVoice, setIsLoadingCheckVoice] = useState(false);
  const [photoFullScreenOpen, setPhotoFullScreenOpen] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const fileUploadInputRef = useRef<HTMLInputElement | null>(null);
  const autoSpokeFullScreenRef = useRef<boolean>(false);

  const steps = guide.steps || [];
  const step = steps[stepIndex] || steps[0];
  const currentStepKey = step?.step_number ?? stepIndex + 1;
  const currentStepCheck = screenChecksByStep[currentStepKey];
  const isCheckingScreen = Boolean(currentStepCheck?.isChecking);
  const checkedPhotoUrl = currentStepCheck?.photoUrl ?? null;
  const checkResult = currentStepCheck?.result ?? null;
  const checkError = currentStepCheck?.error ?? null;

  const totalSteps = steps.length;
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;

  const targetMeta = LANGUAGE_META[guide.target_language] || {
    label: guide.target_language,
    nativeLabel: guide.target_language,
    shortLabel: guide.target_language,
    bcp47: 'en-US',
    sampleGreeting: '',
  };

  const activeInstruction = useTargetLanguage
    ? step?.instruction_translated || step?.instruction_en
    : step?.instruction_en;

  const activeSpeechLang = useTargetLanguage ? targetMeta.bcp47 : 'en-US';
  const activeLanguageName = useTargetLanguage
    ? guide.target_language
    : 'English';

  const activeCheckEncouragement = checkResult
    ? useTargetLanguage
      ? checkResult.encouragement_message
      : checkResult.encouragement_message_en || checkResult.encouragement_message
    : '';
  const activeCheckNextAction = checkResult
    ? useTargetLanguage
      ? checkResult.exact_next_action
      : checkResult.exact_next_action_en || checkResult.exact_next_action
    : '';
  const activeCheckHighlightLabel = checkResult
    ? useTargetLanguage
      ? checkResult.highlight_label || 'Tap here'
      : checkResult.highlight_label_en ||
        checkResult.highlight_label ||
        'Tap here'
    : 'Tap here';

  const updateStepCheck = (
    stepKey: number,
    patch: Partial<StepScreenCheckState>
  ) => {
    setScreenChecksByStep((prev) => ({
      ...prev,
      [stepKey]: {
        photoUrl: prev[stepKey]?.photoUrl ?? null,
        isChecking: prev[stepKey]?.isChecking ?? false,
        result: prev[stepKey]?.result ?? null,
        error: prev[stepKey]?.error ?? null,
        ...patch,
      },
    }));
  };

  const stopCameraStream = () => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
    setCameraOpen(false);
  };

  // Reset step index if a new guide is loaded
  useEffect(() => {
    setStepIndex(0);
    setCheckPanelOpen(false);
    setPhotoFullScreenOpen(false);
    autoSpokeFullScreenRef.current = false;
    stopCameraStream();
    setScreenChecksByStep({});
    setVideoError(null);
    stopSpeaking();
    setIsSpeaking(false);
    setIsLoadingVoice(false);
    setIsSpeakingCheck(false);
    setIsLoadingCheckVoice(false);
  }, [guide.id]);

  // Stop speech when unmounting or switching step/language
  useEffect(() => {
    stopSpeaking();
    setIsSpeaking(false);
    setIsLoadingVoice(false);
    setIsSpeakingCheck(false);
    setIsLoadingCheckVoice(false);
  }, [stepIndex, useTargetLanguage]);

  // Close transient check panel & full screen when changing steps so each step opens fresh
  useEffect(() => {
    stopCameraStream();
    setCheckPanelOpen(false);
    setPhotoFullScreenOpen(false);
    autoSpokeFullScreenRef.current = false;
  }, [stepIndex]);

  useEffect(() => {
    return () => {
      stopSpeaking();
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Seek & loop video slice whenever step changes or returning to video mode
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !step) return;

    if (viewMode !== 'video') {
      video.pause();
      return;
    }

    const startPlayback = async () => {
      try {
        if (video.readyState >= 1) {
          video.currentTime = Math.max(0, step.start_sec);
        }
        if (isPlaying) {
          await video.play();
        }
      } catch {
        video.muted = true;
        setIsMuted(true);
        try {
          await video.play();
        } catch {
          setIsPlaying(false);
        }
      }
    };

    void startPlayback();
  }, [stepIndex, viewMode, step?.start_sec, guide.video_url]);

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !step || video.readyState < 2 || viewMode !== 'video') return;
    if (
      video.currentTime >= step.end_sec ||
      video.currentTime < Math.max(0, step.start_sec - 0.25)
    ) {
      video.currentTime = Math.max(0, step.start_sec);
    }
  };

  const togglePlayPause = async () => {
    const video = videoRef.current;
    if (!video || !step) return;
    if (video.paused) {
      if (
        video.currentTime < step.start_sec ||
        video.currentTime >= step.end_sec
      ) {
        video.currentTime = step.start_sec;
      }
      try {
        await video.play();
        setIsPlaying(true);
      } catch {
        video.muted = true;
        setIsMuted(true);
        await video.play();
        setIsPlaying(true);
      }
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const replaySlice = async () => {
    const video = videoRef.current;
    if (!video || !step) return;
    setViewMode('video');
    video.currentTime = Math.max(0, step.start_sec);
    try {
      await video.play();
      setIsPlaying(true);
    } catch {
      video.muted = true;
      setIsMuted(true);
      await video.play();
      setIsPlaying(true);
    }
  };

  const handleReadAloud = () => {
    if (!activeInstruction) return;
    if (isSpeaking || isLoadingVoice) {
      stopSpeaking();
      setIsSpeaking(false);
      setIsLoadingVoice(false);
      return;
    }
    setIsSpeakingCheck(false);
    setIsLoadingCheckVoice(false);
    const spokenText = step?.warning
      ? `${activeInstruction}. Watch out: ${step.warning}`
      : activeInstruction;
    void speakText(
      spokenText,
      activeSpeechLang,
      activeLanguageName,
      {
        onLoading: () => setIsLoadingVoice(true),
        onStart: () => {
          setIsLoadingVoice(false);
          setIsSpeaking(true);
        },
        onEnd: () => {
          setIsLoadingVoice(false);
          setIsSpeaking(false);
        },
      },
      {
        guideId: guide.id,
        voiceProfile: guide.voice_profile,
      }
    );
  };

  const startReadingCheckResult = (resultToRead: ScreenCheckResult) => {
    if (!isSpeechSupported()) return;
    setIsSpeaking(false);
    setIsLoadingVoice(false);
    const encText = useTargetLanguage
      ? resultToRead.encouragement_message
      : resultToRead.encouragement_message_en ||
        resultToRead.encouragement_message;
    const actionText = useTargetLanguage
      ? resultToRead.exact_next_action
      : resultToRead.exact_next_action_en || resultToRead.exact_next_action;
    void speakText(
      `${encText} ${actionText}`,
      activeSpeechLang,
      activeLanguageName,
      {
        onLoading: () => setIsLoadingCheckVoice(true),
        onStart: () => {
          setIsLoadingCheckVoice(false);
          setIsSpeakingCheck(true);
        },
        onEnd: () => {
          setIsLoadingCheckVoice(false);
          setIsSpeakingCheck(false);
        },
      },
      {
        guideId: guide.id,
        voiceProfile: guide.voice_profile,
      }
    );
  };

  const handleReadCheckAloud = () => {
    if (!checkResult) return;
    if (isSpeakingCheck || isLoadingCheckVoice) {
      stopSpeaking();
      setIsSpeakingCheck(false);
      setIsLoadingCheckVoice(false);
      return;
    }
    startReadingCheckResult(checkResult);
  };

  const openPhotoFullScreen = () => {
    setPhotoFullScreenOpen(true);
    if (checkResult && !autoSpokeFullScreenRef.current) {
      autoSpokeFullScreenRef.current = true;
      startReadingCheckResult(checkResult);
    }
  };

  const closePhotoFullScreen = () => {
    setPhotoFullScreenOpen(false);
    stopSpeaking();
    setIsSpeakingCheck(false);
    setIsLoadingCheckVoice(false);
  };

  useEffect(() => {
    if (
      photoFullScreenOpen &&
      checkResult &&
      !autoSpokeFullScreenRef.current
    ) {
      autoSpokeFullScreenRef.current = true;
      startReadingCheckResult(checkResult);
    }
  }, [photoFullScreenOpen, checkResult]);

  useEffect(() => {
    if (!photoFullScreenOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closePhotoFullScreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [photoFullScreenOpen]);

  const verifyCapturedDataUrl = async (imageDataUrl: string) => {
    if (!step) return;
    const stepKey = currentStepKey;
    setCheckPanelOpen(true);
    autoSpokeFullScreenRef.current = false;
    updateStepCheck(stepKey, {
      photoUrl: imageDataUrl,
      isChecking: true,
      result: null,
      error: null,
    });

    try {
      const res = await fetch('/api/check-screen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl,
          steps: guide.steps.map((s) => ({
            step_number: s.step_number,
            target_button: s.target_button,
            instruction_en: s.instruction_en,
            instruction_translated: s.instruction_translated,
          })),
          currentStepNumber: step.step_number,
          language: activeLanguageName,
          targetLanguage: guide.target_language,
        }),
      });

      const raw = await res.text();
      let data: { result?: ScreenCheckResult; error?: string } = {};
      try {
        data = JSON.parse(raw) as { result?: ScreenCheckResult; error?: string };
      } catch {
        throw new Error(`Server returned HTTP ${res.status}. Please try again.`);
      }

      if (!res.ok || !data.result) {
        throw new Error(
          data.error || 'Could not inspect the photo. Please try taking another.'
        );
      }

      updateStepCheck(stepKey, {
        isChecking: false,
        result: data.result,
        error: null,
      });
    } catch (err: unknown) {
      updateStepCheck(stepKey, {
        isChecking: false,
        error:
          err instanceof Error
            ? err.message
            : 'Could not inspect the photo right now.',
      });
    }
  };

  const handleOpenLiveCamera = async () => {
    updateStepCheck(currentStepKey, { error: null });
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      updateStepCheck(currentStepKey, {
        error:
          'Live camera is not available in this browser. Please use Upload Screenshot instead.',
      });
      return;
    }
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      cameraStreamRef.current = stream;
      setCameraOpen(true);
      window.setTimeout(() => {
        if (cameraVideoRef.current) {
          cameraVideoRef.current.srcObject = stream;
          void cameraVideoRef.current.play().catch(() => {});
        }
      }, 40);
    } catch {
      updateStepCheck(currentStepKey, {
        error:
          'Camera permission was blocked or no camera was found. You can use Upload Screenshot instead.',
      });
    }
  };

  const handleSnapLivePhoto = async () => {
    const camVideo = cameraVideoRef.current;
    if (!camVideo || camVideo.videoWidth === 0 || camVideo.videoHeight === 0) {
      updateStepCheck(currentStepKey, {
        error:
          'Camera is still warming up — please try tapping Snap Photo again.',
      });
      return;
    }
    const maxWidth = 1280;
    const scale =
      camVideo.videoWidth > maxWidth ? maxWidth / camVideo.videoWidth : 1;
    const w = Math.max(1, Math.round(camVideo.videoWidth * scale));
    const h = Math.max(1, Math.round(camVideo.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(camVideo, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopCameraStream();
    await verifyCapturedDataUrl(dataUrl);
  };

  const handleScreenPhotoSelected = async (file: File | undefined) => {
    if (!file || !step) return;
    stopCameraStream();
    try {
      const compressedDataUrl = await compressImageFile(file, 1280);
      await verifyCapturedDataUrl(compressedDataUrl);
    } catch (err: unknown) {
      updateStepCheck(currentStepKey, {
        error:
          err instanceof Error
            ? err.message
            : 'Could not read that screenshot file.',
      });
    } finally {
      if (fileUploadInputRef.current) fileUploadInputRef.current.value = '';
    }
  };

  const handleClearCurrentStepPhoto = () => {
    stopSpeaking();
    setIsSpeakingCheck(false);
    setIsLoadingCheckVoice(false);
    setPhotoFullScreenOpen(false);
    setScreenChecksByStep((prev) => {
      const next = { ...prev };
      delete next[currentStepKey];
      return next;
    });
  };

  const handlePrev = () => {
    if (isFirstStep) return;
    stopCameraStream();
    setCheckPanelOpen(false);
    setPhotoFullScreenOpen(false);
    setStepIndex((i) => Math.max(0, i - 1));
  };

  const handleNext = () => {
    stopCameraStream();
    setCheckPanelOpen(false);
    setPhotoFullScreenOpen(false);
    if (isLastStep) {
      stopSpeaking();
      onComplete();
    } else {
      setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
    }
  };

  if (!step) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 text-center">
        <p className="text-xl font-semibold text-[#17212F]">
          This guide doesn&apos;t have any steps yet.
        </p>
        <button
          type="button"
          onClick={onGoToCreate}
          className="mt-4 inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-[#1D5FD6] px-6 py-3 text-base font-semibold text-white"
        >
          Create a Guide
        </button>
      </div>
    );
  }

  const bbox = step.bbox;
  const hasBbox =
    Array.isArray(bbox) &&
    bbox.length === 4 &&
    bbox[2] > bbox[0] &&
    bbox[3] > bbox[1];

  const progressPct = Math.round(((stepIndex + 1) / totalSteps) * 100);

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {/* Top Guide Context & Progress Bar */}
      <div className="mb-6 rounded-3xl border border-[#E7E2D8] bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[#4B5768]">
              {guide.creator_name ? (
                <>
                  <span>{guide.creator_name}</span>
                  <span aria-hidden="true"> · </span>
                </>
              ) : null}
              <span className="tabular-nums font-semibold text-[#1D5FD6]">
                Step {stepIndex + 1} of {totalSteps}
              </span>
            </p>
            <h1 className="mt-1 truncate text-2xl font-bold text-[#17212F] sm:text-3xl">
              {guide.guide_title}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Language Toggle */}
            {guide.target_language !== 'Simple English' ? (
              <button
                type="button"
                onClick={() => setUseTargetLanguage((v) => !v)}
                className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl border-2 border-[#1D5FD6] bg-[#EEF4FF] px-4 py-2.5 text-base font-semibold text-[#17212F] transition-colors hover:bg-[#DCE8FF] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30"
              >
                <Languages className="h-5 w-5 shrink-0 text-[#1D5FD6]" />
                <span>
                  {useTargetLanguage
                    ? `${targetMeta.nativeLabel} · Switch to English`
                    : `English · Switch to ${targetMeta.nativeLabel}`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setUseTargetLanguage((v) => !v)}
                className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl border-2 border-[#1D5FD6] bg-[#EEF4FF] px-4 py-2.5 text-base font-semibold text-[#17212F] transition-colors hover:bg-[#DCE8FF]"
              >
                <Languages className="h-5 w-5 shrink-0 text-[#1D5FD6]" />
                <span>
                  {useTargetLanguage ? 'Simple English' : 'Original English'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onEditGuide}
              className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl border border-[#D5CEC2] bg-white px-4 py-2.5 text-base font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30"
            >
              <Pencil className="h-4 w-4 shrink-0 text-[#4B5768]" />
              Edit Steps
            </button>

            <button
              type="button"
              onClick={onOpenShare}
              className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl border border-[#D5CEC2] bg-white px-4 py-2.5 text-base font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30"
            >
              <Share2 className="h-5 w-5 shrink-0 text-[#1D5FD6]" />
              Share Guide
            </button>
          </div>
        </div>

        {/* Clear Top Progress Bar */}
        <div
          className="mt-4 h-3 w-full overflow-hidden rounded-full bg-[#EFECE5]"
          role="progressbar"
          aria-valuenow={stepIndex + 1}
          aria-valuemin={1}
          aria-valuemax={totalSteps}
        >
          <div
            className="h-full rounded-full bg-[#1D5FD6] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Single Step Card */}
      <article className="overflow-hidden rounded-3xl border border-[#E7E2D8] bg-white shadow-sm">
        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Left / Top: Video Slice + Bounding Box Overlay */}
          <div className="bg-[#111827] p-4 sm:p-6 lg:col-span-7">
            <div className="flex flex-col items-center justify-center">
              {/* Aspect-ratio locked stage so 0..1000 bbox aligns accurately */}
              <div
                className="relative mx-auto overflow-hidden rounded-2xl bg-black shadow-lg"
                style={{
                  aspectRatio: `${mediaSize.w} / ${mediaSize.h}`,
                  maxHeight: '440px',
                  maxWidth: '100%',
                  width: mediaSize.w >= mediaSize.h ? '100%' : 'auto',
                  height: mediaSize.w >= mediaSize.h ? 'auto' : '440px',
                }}
              >
                <video
                  ref={videoRef}
                  src={guide.video_url}
                  preload="auto"
                  playsInline
                  muted={isMuted}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    setVideoError(null);
                    if (v.videoWidth && v.videoHeight) {
                      setMediaSize({ w: v.videoWidth, h: v.videoHeight });
                    }
                    if (step) {
                      v.currentTime = Math.max(0, step.start_sec);
                    }
                    if (isPlaying && viewMode === 'video' && v.paused) {
                      void v.play().catch(() => {
                        v.muted = true;
                        setIsMuted(true);
                        void v.play().catch(() => setIsPlaying(false));
                      });
                    }
                  }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onError={() => {
                    setVideoError(
                      'The video clip could not be loaded. Tap Retry Video or view the still photo.'
                    );
                  }}
                  onTimeUpdate={handleTimeUpdate}
                  className={
                    viewMode === 'video' && !videoError
                      ? 'h-full w-full object-fill'
                      : 'hidden'
                  }
                />
                {viewMode === 'video' && videoError && (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-white">
                    <p className="text-base font-medium text-white/90">
                      {videoError}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoError(null);
                        const v = videoRef.current;
                        if (v) {
                          v.load();
                        }
                      }}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#1D5FD6] px-4 py-2 text-sm font-semibold text-white hover:bg-[#164EB5]"
                    >
                      <RotateCcw className="h-4 w-4" />
                      Retry Video
                    </button>
                  </div>
                )}
                {viewMode === 'keyframe' &&
                  (step.keyframeDataUrl ? (
                    <img
                      src={step.keyframeDataUrl}
                      alt={`Still frame showing ${step.target_button}`}
                      referrerPolicy="no-referrer"
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth && img.naturalHeight) {
                          setMediaSize({
                            w: img.naturalWidth,
                            h: img.naturalHeight,
                          });
                        }
                      }}
                      className="h-full w-full object-fill"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center p-6 text-center text-white/80">
                      Still photo unavailable for this step — switch back to
                      video clip.
                    </div>
                  ))}

                {/* Glowing 2D Bounding Box Overlay */}
                {hasBbox && bbox && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    aria-hidden="true"
                  >
                    <div
                      style={{
                        top: `${bbox[0] / 10}%`,
                        left: `${bbox[1] / 10}%`,
                        height: `${(bbox[2] - bbox[0]) / 10}%`,
                        width: `${(bbox[3] - bbox[1]) / 10}%`,
                      }}
                      className="absolute"
                    >
                      {/* Animated outer pulsing ring */}
                      <div className="animate-bbox-ring absolute -inset-1.5 rounded-xl border-4 border-[#FF8A75] shadow-[0_0_24px_rgba(230,90,70,0.85)]" />
                      {/* Solid high-contrast inner box */}
                      <div className="h-full w-full rounded-lg border-[3px] border-white bg-[#E65A46]/20 shadow-[0_0_0_2px_#E65A46]" />
                      {/* Label anchored cleanly above or below */}
                      <div
                        className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#E65A46] px-2.5 py-1 text-xs font-bold text-white shadow-md sm:text-sm ${
                          bbox[0] < 160 ? 'top-full mt-2' : 'bottom-full mb-2'
                        }`}
                      >
                        {step.target_button}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Video / Keyframe Media Controls */}
              <div className="mt-4 flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {viewMode === 'video' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void togglePlayPause()}
                        className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-xl bg-white/15 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/25"
                      >
                        {isPlaying ? (
                          <>
                            <Pause className="h-4 w-4" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="h-4 w-4" />
                            Play
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void replaySlice()}
                        className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-xl bg-white/15 px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/25"
                      >
                        <RotateCcw className="h-4 w-4" />
                        Replay
                      </button>

                      <button
                        type="button"
                        onClick={toggleMute}
                        className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-xl bg-white/15 px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/25"
                      >
                        {isMuted ? (
                          <>
                            <VolumeX className="h-4 w-4 text-[#FCA5A5]" />
                            Tap for Voice
                          </>
                        ) : (
                          <>
                            <Volume2 className="h-4 w-4" />
                            Voice On
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>

                {step.keyframeDataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      setViewMode((m) => (m === 'video' ? 'keyframe' : 'video'))
                    }
                    className="inline-flex min-h-[46px] items-center gap-2 whitespace-nowrap rounded-xl border border-white/25 bg-white/10 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/20"
                  >
                    {viewMode === 'video' ? (
                      <>
                        <ImageIcon className="h-4 w-4" />
                        View Still Photo
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4" />
                        Watch Looping Clip
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Right / Bottom: Senior-Friendly Instruction & Helpers */}
          <div className="flex flex-col justify-between p-6 sm:p-8 lg:col-span-5">
            <div className="space-y-5">
              <div>
                <p className="text-sm font-semibold text-[#E65A46]">
                  Look for: {step.target_button}
                </p>
                <p className="mt-2 text-2xl font-semibold leading-[1.4] text-[#17212F] sm:text-[26px]">
                  {activeInstruction}
                </p>
              </div>

              {step.warning && (
                <div
                  role="note"
                  className="rounded-2xl border-2 border-[#F59E0B] bg-[#FFFBEB] p-4"
                >
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-[#B45309]" />
                    <div>
                      <p className="text-sm font-bold text-[#92400E]">
                        Careful — what not to press
                      </p>
                      <p className="mt-1 text-base font-medium leading-relaxed text-[#78350F]">
                        {step.warning}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Big Read Aloud + Stuck? Check My Screen Actions */}
              <div className="space-y-3 pt-1">
                {isSpeechSupported() && (
                  <button
                    type="button"
                    onClick={handleReadAloud}
                    className={`flex min-h-[58px] w-full items-center justify-center gap-3 rounded-2xl border-2 px-5 py-3.5 text-lg font-bold transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30 ${
                      isSpeaking || isLoadingVoice
                        ? 'border-[#1D5FD6] bg-[#1D5FD6] text-white'
                        : 'border-[#1D5FD6] bg-[#EEF4FF] text-[#164EB5] hover:bg-[#DCE8FF]'
                    }`}
                  >
                    {isLoadingVoice ? (
                      <Loader2 className="h-6 w-6 shrink-0 animate-spin" />
                    ) : (
                      <Volume2 className="h-6 w-6 shrink-0" />
                    )}
                    {isLoadingVoice
                      ? 'Preparing Voice...'
                      : isSpeaking
                        ? 'Stop Reading'
                        : 'Read Aloud'}
                  </button>
                )}

                {guide.voice_profile?.summary_label && (
                  <p className="text-center text-xs font-medium text-[#4B5768]">
                    Creator-matched voice · {guide.voice_profile.summary_label}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setCheckPanelOpen((open) => !open)}
                  className="flex min-h-[58px] w-full items-center justify-center gap-3 rounded-2xl border-2 border-[#E65A46] bg-[#FFF1EE] px-5 py-3.5 text-lg font-bold text-[#B93826] transition-colors hover:bg-[#FFE3DE] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#E65A46]/30"
                >
                  <Camera className="h-6 w-6 shrink-0" />
                  Stuck? Check My Screen
                </button>
              </div>
            </div>

            {/* Step Navigation (Waits patiently until senior is ready) */}
            <div className="mt-8 grid grid-cols-2 gap-3 border-t border-[#EFECE5] pt-6">
              <button
                type="button"
                disabled={isFirstStep}
                onClick={handlePrev}
                className="flex min-h-[58px] items-center justify-center gap-2 rounded-2xl border-2 border-[#D5CEC2] bg-white px-4 py-3 text-lg font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ArrowLeft className="h-5 w-5 shrink-0" />
                Previous
              </button>

              <button
                type="button"
                onClick={handleNext}
                className="flex min-h-[58px] items-center justify-center gap-2 rounded-2xl bg-[#1D5FD6] px-4 py-3 text-lg font-bold text-white shadow-sm transition-colors hover:bg-[#164EB5] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30"
              >
                <span>{isLastStep ? 'Done — Finish!' : 'Done — Next Step'}</span>
                <ArrowRight className="h-5 w-5 shrink-0" />
              </button>
            </div>
          </div>
        </div>
      </article>

      {/* "Stuck? Check My Screen" Interactive Helper Panel */}
      {checkPanelOpen && (
        <section
          aria-live="polite"
          className="mt-6 rounded-3xl border-2 border-[#E7E2D8] bg-white p-6 shadow-sm sm:p-8"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FFF1EE] text-[#E65A46]">
                <Eye className="h-6 w-6" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-[#17212F] sm:text-2xl">
                  Let&apos;s look at your screen together
                </h2>
                <p className="text-base text-[#4B5768]">
                  Take a quick photo of your phone or appliance, and we&apos;ll
                  tell you the exact next button to press.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                stopCameraStream();
                setCheckPanelOpen(false);
              }}
              aria-label="Close screen checker"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#E7E2D8] text-[#4B5768] hover:bg-[#FAF8F4]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={isCheckingScreen}
              onClick={() => void handleOpenLiveCamera()}
              className="inline-flex min-h-[54px] items-center gap-2.5 rounded-2xl bg-[#E65A46] px-6 py-3 text-base font-bold text-white transition-colors hover:bg-[#C94836] disabled:opacity-60"
            >
              <Camera className="h-5 w-5" />
              Take a Photo
            </button>

            <button
              type="button"
              disabled={isCheckingScreen}
              onClick={() => fileUploadInputRef.current?.click()}
              className="inline-flex min-h-[54px] items-center gap-2.5 rounded-2xl border-2 border-[#D5CEC2] bg-white px-6 py-3 text-base font-semibold text-[#17212F] transition-colors hover:bg-[#FAF8F4] disabled:opacity-60"
            >
              <Upload className="h-5 w-5" />
              Upload Screenshot
            </button>

            <input
              ref={fileUploadInputRef}
              type="file"
              accept="image/*"
              onChange={(e) =>
                void handleScreenPhotoSelected(e.target.files?.[0])
              }
              className="hidden"
            />
          </div>

          {cameraOpen && (
            <div className="mt-5 overflow-hidden rounded-2xl border-2 border-[#E65A46] bg-black p-3">
              <video
                ref={cameraVideoRef}
                autoPlay
                playsInline
                muted
                className="mx-auto max-h-[340px] w-full rounded-xl object-contain"
              />
              <div className="mt-3 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleSnapLivePhoto()}
                  className="inline-flex min-h-[54px] items-center gap-2.5 rounded-2xl bg-[#E65A46] px-7 py-3 text-lg font-bold text-white shadow-sm hover:bg-[#C94836]"
                >
                  <Camera className="h-5 w-5" />
                  Snap Photo
                </button>
                <button
                  type="button"
                  onClick={stopCameraStream}
                  className="inline-flex min-h-[54px] items-center gap-2 rounded-2xl bg-white/15 px-5 py-3 text-base font-semibold text-white hover:bg-white/25"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {(checkedPhotoUrl || isCheckingScreen || checkResult || checkError) && (
            <div className="mt-6 grid grid-cols-1 items-start gap-6 border-t border-[#EFECE5] pt-6 md:grid-cols-12">
              {checkedPhotoUrl && (
                <div className="flex flex-col items-center rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4] p-2.5 md:col-span-5">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={openPhotoFullScreen}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openPhotoFullScreen();
                      }
                    }}
                    aria-label="Open screenshot full screen and hear guidance read aloud"
                    className="group relative inline-block max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]"
                  >
                    <img
                      src={checkedPhotoUrl}
                      alt="Your uploaded photo for step verification"
                      referrerPolicy="no-referrer"
                      className="block max-h-[400px] w-auto max-w-full"
                    />
                    {checkResult?.highlight_bbox && (
                      <div
                        className="pointer-events-none absolute inset-0"
                        aria-hidden="true"
                      >
                        <div
                          style={{
                            top: `${checkResult.highlight_bbox[0] / 10}%`,
                            left: `${checkResult.highlight_bbox[1] / 10}%`,
                            height: `${(checkResult.highlight_bbox[2] - checkResult.highlight_bbox[0]) / 10}%`,
                            width: `${(checkResult.highlight_bbox[3] - checkResult.highlight_bbox[1]) / 10}%`,
                          }}
                          className="absolute"
                        >
                          <div className="animate-bbox-ring absolute -inset-1.5 rounded-xl border-4 border-[#FF8A75] shadow-[0_0_24px_rgba(230,90,70,0.9)]" />
                          <div className="h-full w-full rounded-lg border-[3px] border-white bg-[#E65A46]/25 shadow-[0_0_0_2px_#E65A46]" />
                          <div
                            className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#E65A46] px-2.5 py-1 text-xs font-bold text-white shadow-md sm:text-sm ${
                              checkResult.highlight_bbox[0] < 180
                                ? 'top-full mt-2'
                                : 'bottom-full mb-2'
                            }`}
                          >
                            {activeCheckHighlightLabel}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="mt-2.5 flex w-full flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={openPhotoFullScreen}
                      className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#1D5FD6] bg-white px-4 py-2 text-sm font-bold text-[#164EB5] transition-colors hover:bg-[#EEF4FF]"
                    >
                      <Maximize2 className="h-4 w-4 shrink-0" />
                      Full Screen &amp; Read Aloud
                    </button>
                    <button
                      type="button"
                      onClick={handleClearCurrentStepPhoto}
                      aria-label="Clear photo for this step"
                      className="inline-flex min-h-[46px] items-center justify-center rounded-xl border border-[#D5CEC2] bg-white px-3.5 py-2 text-sm font-semibold text-[#4B5768] transition-colors hover:bg-[#FAF8F4] hover:text-[#17212F]"
                    >
                      Clear
                    </button>
                  </div>

                  {checkResult?.highlight_bbox && (
                    <p className="mt-1.5 text-center text-xs font-semibold text-[#B93826]">
                      Tap the photo or button above to enlarge &amp; hear advice
                    </p>
                  )}
                </div>
              )}

              <div
                className={
                  checkedPhotoUrl ? 'md:col-span-7' : 'md:col-span-12'
                }
              >
                {isCheckingScreen && (
                  <div className="flex items-center gap-3 rounded-2xl bg-[#EEF4FF] p-5 text-[#17212F]">
                    <Loader2 className="h-6 w-6 shrink-0 animate-spin text-[#1D5FD6]" />
                    <p className="text-lg font-semibold">
                      Checking your photo gently... one moment please.
                    </p>
                  </div>
                )}

                {checkError && (
                  <div className="rounded-2xl border border-[#F5B9B1] bg-[#FFF1EE] p-5 text-base font-medium text-[#9F2D1E]">
                    {checkError}
                  </div>
                )}

                {checkResult && (
                  <div className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-[#F5F8FE] p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 text-base font-bold text-[#1D5FD6]">
                        <CheckCircle2 className="h-5 w-5 shrink-0" />
                        <span>
                          {checkResult.detected_step_number > 0
                            ? `You are on Step ${checkResult.detected_step_number} of ${totalSteps}`
                            : 'Screen check complete'}
                        </span>
                      </div>

                      {isSpeechSupported() && (
                        <button
                          type="button"
                          onClick={handleReadCheckAloud}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#1D5FD6] bg-white px-4 py-2 text-sm font-semibold text-[#1D5FD6] hover:bg-[#EEF4FF]"
                        >
                          {isLoadingCheckVoice ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Volume2 className="h-4 w-4" />
                          )}
                          {isLoadingCheckVoice
                            ? 'Preparing...'
                            : isSpeakingCheck
                              ? 'Stop'
                              : 'Read This Aloud'}
                        </button>
                      )}
                    </div>

                    <p className="text-xl font-semibold leading-relaxed text-[#17212F]">
                      {activeCheckEncouragement}
                    </p>

                    <div className="rounded-xl border border-[#E7E2D8] bg-white p-4">
                      <p className="text-sm font-bold text-[#E65A46]">
                        Exact next thing to press:
                      </p>
                      <p className="mt-1 text-lg font-semibold text-[#17212F]">
                        {activeCheckNextAction}
                      </p>
                    </div>

                    {checkResult.detected_step_number >= 1 &&
                      checkResult.detected_step_number <= totalSteps &&
                      checkResult.detected_step_number !== step.step_number && (
                        <button
                          type="button"
                          onClick={() => {
                            setStepIndex(checkResult.detected_step_number - 1);
                            setCheckPanelOpen(false);
                          }}
                          className="inline-flex min-h-[50px] items-center gap-2 rounded-xl bg-[#1D5FD6] px-5 py-2.5 text-base font-semibold text-white hover:bg-[#164EB5]"
                        >
                          Jump to Step {checkResult.detected_step_number}
                          <ArrowRight className="h-5 w-5" />
                        </button>
                      )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Full-Screen Screenshot Modal with Auto Read Aloud + Written Instructions */}
      {photoFullScreenOpen && checkedPhotoUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Full screen photo with step recommendation"
          className="fixed inset-0 z-50 flex flex-col bg-[#0B121F]/95 text-white backdrop-blur-sm"
        >
          {/* Top Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 px-4 py-3 sm:px-6">
            <div>
              <p className="text-sm font-semibold text-[#93C5FD]">
                {checkResult && checkResult.detected_step_number > 0
                  ? `You are on Step ${checkResult.detected_step_number} of ${totalSteps}`
                  : 'Your Screen Check'}
              </p>
              <p className="text-base font-bold text-white sm:text-lg">
                {checkResult?.highlight_bbox
                  ? 'Follow the glowing box on your screen'
                  : 'Guidance for your photo'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {checkResult && isSpeechSupported() && (
                <button
                  type="button"
                  onClick={handleReadCheckAloud}
                  className={`inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl border-2 px-4 py-2 text-base font-bold transition-colors ${
                    isSpeakingCheck || isLoadingCheckVoice
                      ? 'border-[#1D5FD6] bg-[#1D5FD6] text-white'
                      : 'border-white/30 bg-white/10 text-white hover:bg-white/20'
                  }`}
                >
                  {isLoadingCheckVoice ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Volume2 className="h-5 w-5" />
                  )}
                  {isLoadingCheckVoice
                    ? 'Preparing Voice...'
                    : isSpeakingCheck
                      ? 'Stop Reading'
                      : 'Read Aloud'}
                </button>
              )}

              <button
                type="button"
                onClick={closePhotoFullScreen}
                className="inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-2xl bg-white px-5 py-2 text-base font-bold text-[#17212F] hover:bg-[#FAF8F4]"
              >
                <X className="h-5 w-5" />
                Close
              </button>
            </div>
          </div>

          {/* Enlarged Screenshot + Written Guidance Side-by-Side / Stacked */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-6 lg:grid-cols-12">
              {/* Photo Stage */}
              <div className="flex items-center justify-center lg:col-span-8">
                <div className="relative inline-block max-w-full overflow-hidden rounded-2xl bg-black shadow-2xl">
                  <img
                    src={checkedPhotoUrl}
                    alt="Full-screen view of your uploaded photo"
                    referrerPolicy="no-referrer"
                    className="block max-h-[62vh] w-auto max-w-full lg:max-h-[82vh]"
                  />
                  {checkResult?.highlight_bbox && (
                    <div
                      className="pointer-events-none absolute inset-0"
                      aria-hidden="true"
                    >
                      <div
                        style={{
                          top: `${checkResult.highlight_bbox[0] / 10}%`,
                          left: `${checkResult.highlight_bbox[1] / 10}%`,
                          height: `${(checkResult.highlight_bbox[2] - checkResult.highlight_bbox[0]) / 10}%`,
                          width: `${(checkResult.highlight_bbox[3] - checkResult.highlight_bbox[1]) / 10}%`,
                        }}
                        className="absolute"
                      >
                        <div className="animate-bbox-ring absolute -inset-2 rounded-xl border-4 border-[#FF8A75] shadow-[0_0_28px_rgba(230,90,70,0.95)]" />
                        <div className="h-full w-full rounded-lg border-[3px] border-white bg-[#E65A46]/25 shadow-[0_0_0_2px_#E65A46]" />
                        <div
                          className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#E65A46] px-3 py-1.5 text-sm font-bold text-white shadow-lg sm:text-base ${
                            checkResult.highlight_bbox[0] < 180
                              ? 'top-full mt-2.5'
                              : 'bottom-full mb-2.5'
                          }`}
                        >
                          {activeCheckHighlightLabel}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Written Instructions Card */}
              <div className="lg:col-span-4">
                {isCheckingScreen && (
                  <div className="flex items-center gap-3 rounded-3xl bg-white p-6 text-[#17212F] shadow-xl">
                    <Loader2 className="h-6 w-6 shrink-0 animate-spin text-[#1D5FD6]" />
                    <p className="text-lg font-semibold">
                      Checking your photo gently... one moment please.
                    </p>
                  </div>
                )}

                {checkError && (
                  <div className="rounded-3xl border border-[#F5B9B1] bg-[#FFF1EE] p-6 text-base font-medium text-[#9F2D1E] shadow-xl">
                    {checkError}
                  </div>
                )}

                {checkResult && (
                  <div className="space-y-4 rounded-3xl bg-white p-6 text-[#17212F] shadow-xl">
                    <div className="flex items-center gap-2.5 text-base font-bold text-[#1D5FD6]">
                      <CheckCircle2 className="h-5 w-5 shrink-0" />
                      <span>
                        {checkResult.detected_step_number > 0
                          ? `You are on Step ${checkResult.detected_step_number} of ${totalSteps}`
                          : 'Screen check complete'}
                      </span>
                    </div>

                    <p className="text-xl font-semibold leading-relaxed text-[#17212F]">
                      {activeCheckEncouragement}
                    </p>

                    <div className="rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4] p-4">
                      <p className="text-sm font-bold text-[#E65A46]">
                        Exact next thing to press:
                      </p>
                      <p className="mt-1 text-lg font-bold leading-snug text-[#17212F]">
                        {activeCheckNextAction}
                      </p>
                    </div>

                    {checkResult.detected_step_number >= 1 &&
                      checkResult.detected_step_number <= totalSteps &&
                      checkResult.detected_step_number !== step.step_number && (
                        <button
                          type="button"
                          onClick={() => {
                            setStepIndex(checkResult.detected_step_number - 1);
                            setCheckPanelOpen(false);
                            closePhotoFullScreen();
                          }}
                          className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#1D5FD6] px-5 py-3 text-base font-bold text-white hover:bg-[#164EB5]"
                        >
                          Jump to Step {checkResult.detected_step_number}
                          <ArrowRight className="h-5 w-5" />
                        </button>
                      )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
