import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Film,
  HeartHandshake,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  LANGUAGE_META,
  TARGET_LANGUAGES,
  type BoundingBox,
  type GuideStep,
  type GuideSummary,
  type TapAlongGuide,
  type TargetLanguage,
} from '../types';
import { extractKeyframeFromVideo, getVideoDuration } from '../utils/videoFrame';

interface CreateGuideViewProps {
  onGuideCreated: (guide: TapAlongGuide) => void;
  onOpenExistingGuide: (guideId: string) => void;
  recentGuides: GuideSummary[];
  loadingGuideId: string | null;
}

type GenerationStage =
  | 'idle'
  | 'uploading'
  | 'watching'
  | 'translating'
  | 'finding_buttons';

const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB chunks stay well under proxy body limits

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (!res.ok) {
      throw new Error(
        `Server returned HTTP ${res.status}. Please try again.`
      );
    }
    throw new Error('Unexpected response from server. Please try again.');
  }
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Video ready';
  const totalSec = Math.round(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${seconds.toFixed(1)}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export const CreateGuideView: React.FC<CreateGuideViewProps> = ({
  onGuideCreated,
  onOpenExistingGuide,
  recentGuides,
  loadingGuideId,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [targetLanguage, setTargetLanguage] =
    useState<TargetLanguage>('Mandarin Chinese');
  const [creatorName, setCreatorName] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const [stage, setStage] = useState<GenerationStage>('idle');
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [bboxProgress, setBboxProgress] = useState<{
    current: number;
    total: number;
  }>({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [heroImageFailed, setHeroImageFailed] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleFileSelect = async (file: File | undefined) => {
    if (!file) return;
    setErrorMessage(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    const url = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(url);
    const dur = await getVideoDuration(file);
    setVideoDuration(dur);
  };

  const clearSelectedFile = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setVideoDuration(0);
    setErrorMessage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (
      file &&
      (file.type.startsWith('video/') ||
        /\.(mp4|webm|mov|m4v|avi|mkv)$/i.test(file.name))
    ) {
      void handleFileSelect(file);
    } else if (file) {
      setErrorMessage('Please select a video file (MP4, WebM, or MOV).');
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !previewUrl) {
      setErrorMessage('Please upload a video first.');
      return;
    }

    setErrorMessage(null);
    setStage('uploading');
    setUploadPercent(0);
    setStatusMessage('Preparing your video...');

    try {
      // 1. Chunked upload (supports unlimited video length without hitting proxy body limits)
      const initRes = await fetch('/api/uploads/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: selectedFile.name,
          mimeType: selectedFile.type,
        }),
      });
      const initData = await parseJsonResponse<{
        uploadId?: string;
        error?: string;
      }>(initRes);
      if (!initRes.ok || !initData.uploadId) {
        throw new Error(initData.error || 'Could not start video upload.');
      }

      const uploadId = initData.uploadId;
      const totalSize = selectedFile.size;
      const totalChunks = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE_BYTES));

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SIZE_BYTES;
        const end = Math.min(totalSize, start + CHUNK_SIZE_BYTES);
        const chunkBlob = selectedFile.slice(start, end);

        const chunkRes = await fetch(`/api/uploads/${uploadId}/chunk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunkBlob,
        });
        const chunkJson = await parseJsonResponse<{
          receivedBytes?: number;
          error?: string;
        }>(chunkRes);
        if (!chunkRes.ok) {
          throw new Error(
            chunkJson.error || 'Failed while uploading a video chunk.'
          );
        }

        const pct = Math.min(100, Math.round(((i + 1) / totalChunks) * 100));
        setUploadPercent(pct);
        setStatusMessage(`Uploading video... ${pct}%`);
      }

      // 2. Start async Gemini video analysis job
      setStage('watching');
      setStatusMessage('Watching your video and listening to narration...');

      const startJobRes = await fetch('/api/guides/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          targetLanguage,
          creatorName: creatorName.trim(),
          durationSec: videoDuration || 0,
        }),
      });

      const startJobData = await parseJsonResponse<{
        jobId?: string;
        error?: string;
      }>(startJobRes);

      if (!startJobRes.ok || !startJobData.jobId) {
        throw new Error(
          startJobData.error || 'Could not start analyzing your video.'
        );
      }

      // 3. Poll job status until complete (handles any video length without HTTP timeouts)
      let baseGuide: TapAlongGuide | null = null;
      while (!baseGuide) {
        await new Promise((r) => setTimeout(r, 1500));
        const jobRes = await fetch(`/api/guides/jobs/${startJobData.jobId}`);
        const jobData = await parseJsonResponse<{
          status?: 'processing' | 'done' | 'error';
          stage?: string;
          message?: string;
          guide?: TapAlongGuide;
          error?: string;
        }>(jobRes);

        if (!jobRes.ok) {
          throw new Error(jobData.error || 'Lost track of analysis job.');
        }

        if (jobData.status === 'error') {
          throw new Error(
            jobData.error || 'Could not analyze your video. Please try again.'
          );
        }

        if (jobData.stage === 'translating') {
          setStage('translating');
        } else {
          setStage('watching');
        }
        if (jobData.message) {
          setStatusMessage(jobData.message);
        }

        if (jobData.status === 'done' && jobData.guide) {
          baseGuide = jobData.guide;
        }
      }

      // 4. Step B: Capture keyframe for each step + detect 2D bounding box
      setStage('finding_buttons');
      setBboxProgress({ current: 0, total: baseGuide.steps.length });

      const hiddenVideo = hiddenVideoRef.current;
      let browserDecodeSupported = Boolean(hiddenVideo);
      if (hiddenVideo) {
        hiddenVideo.src = previewUrl;
        hiddenVideo.load();
      }

      const enrichedSteps: GuideStep[] = [];
      for (let i = 0; i < baseGuide.steps.length; i++) {
        const step = baseGuide.steps[i];
        setBboxProgress({ current: i + 1, total: baseGuide.steps.length });

        const midPoint = (step.start_sec + step.end_sec) / 2;
        const targetTime = Math.min(step.start_sec + 0.5, midPoint);

        let keyframeDataUrl: string | undefined;
        let bbox: BoundingBox | null = null;

        if (browserDecodeSupported && hiddenVideo) {
          try {
            keyframeDataUrl = await extractKeyframeFromVideo(
              hiddenVideo,
              targetTime
            );
          } catch {
            // Browser could not decode/seek this video codec (e.g. HEVC .mov) — use server ffmpeg fallback
            browserDecodeSupported = false;
          }
        }

        if (!keyframeDataUrl) {
          try {
            const kfRes = await fetch(`/api/guides/${baseGuide.id}/keyframe`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ targetSec: targetTime }),
            });
            if (kfRes.ok) {
              const kfJson = await parseJsonResponse<{
                keyframeDataUrl?: string;
              }>(kfRes);
              keyframeDataUrl = kfJson.keyframeDataUrl;
            }
          } catch {
            // Continue gracefully
          }
        }

        if (keyframeDataUrl) {
          try {
            const bboxRes = await fetch('/api/detect-bbox', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                keyframeDataUrl,
                targetButton: step.target_button,
                instructionEn: step.instruction_en,
              }),
            });

            if (bboxRes.ok) {
              const bboxJson = await parseJsonResponse<{
                found?: boolean;
                bbox?: BoundingBox | null;
              }>(bboxRes);
              if (bboxJson.found && bboxJson.bbox) {
                bbox = bboxJson.bbox;
              }
            }
          } catch {
            // Continue cleanly if one bbox check fails
          }
        }

        enrichedSteps.push({
          ...step,
          keyframeDataUrl,
          bbox,
        });
      }

      // Persist enriched keyframes + bounding boxes so Share link loads completely
      const updateRes = await fetch(`/api/guides/${baseGuide.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steps: enrichedSteps }),
      });

      const finalGuide: TapAlongGuide = updateRes.ok
        ? (await parseJsonResponse<{ guide: TapAlongGuide }>(updateRes)).guide
        : { ...baseGuide, steps: enrichedSteps };

      setStage('idle');
      onGuideCreated(finalGuide);
    } catch (err: unknown) {
      setStage('idle');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Something went wrong while building your guide.'
      );
    }
  };

  const isGenerating = stage !== 'idle';

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      {/* Hidden video element used strictly for Step B keyframe seeking */}
      <video
        ref={hiddenVideoRef}
        muted
        playsInline
        preload="auto"
        className="pointer-events-none fixed -left-[9999px] top-0 h-px w-px opacity-0"
        aria-hidden="true"
      />

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* Left Zone: Guide Builder Form */}
        <section className="rounded-3xl border border-[#E7E2D8] bg-white p-6 shadow-sm sm:p-8 lg:col-span-7">
          <div className="mb-7">
            <h1 className="text-balance text-3xl font-bold tracking-tight text-[#17212F] sm:text-4xl">
              Show it once. Let them tap along anytime.
            </h1>
            <p className="mt-3 text-base leading-relaxed text-[#4B5768] sm:text-lg">
              Upload any narrated walkthrough video — a quick 15-second clip or
              a full step-by-step demonstration. We turn it into calm,
              oversized cards in your loved one&apos;s language.
            </p>
          </div>

          {isGenerating ? (
            <div className="rounded-2xl border border-[#DCE6F7] bg-[#F5F8FE] p-6 sm:p-8">
              <div className="flex items-center gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#1D5FD6] text-white">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-[#17212F]">
                    {stage === 'uploading' &&
                      `Uploading your video (${uploadPercent}%)...`}
                    {stage === 'watching' && 'Watching your video...'}
                    {stage === 'translating' && 'Translating steps...'}
                    {stage === 'finding_buttons' && 'Finding exact buttons...'}
                  </h2>
                  <p className="mt-1 text-base text-[#4B5768]">
                    {stage === 'uploading' && statusMessage}
                    {stage === 'watching' &&
                      (statusMessage ||
                        'Listening to your narration and finding each action.')}
                    {stage === 'translating' &&
                      `Writing gentle, clear instructions in ${targetLanguage}.`}
                    {stage === 'finding_buttons' &&
                      `Pinpointing highlight boxes (${bboxProgress.current} of ${bboxProgress.total} steps).`}
                  </p>
                </div>
              </div>

              {stage === 'uploading' && (
                <div className="mt-5 h-2.5 w-full overflow-hidden rounded-full bg-[#DCE6F7]">
                  <div
                    className="h-full rounded-full bg-[#1D5FD6] transition-all duration-200"
                    style={{ width: `${uploadPercent}%` }}
                  />
                </div>
              )}

              <div className="mt-7 space-y-3">
                <StageRow
                  label={
                    stage === 'uploading'
                      ? `Uploading video (${uploadPercent}%)`
                      : 'Video uploaded'
                  }
                  state={stage === 'uploading' ? 'active' : 'done'}
                />
                <StageRow
                  label="Watching your video and listening to narration"
                  state={
                    stage === 'uploading'
                      ? 'pending'
                      : stage === 'watching'
                        ? 'active'
                        : 'done'
                  }
                />
                <StageRow
                  label={`Translating warm instructions into ${targetLanguage}`}
                  state={
                    stage === 'uploading' || stage === 'watching'
                      ? 'pending'
                      : stage === 'translating'
                        ? 'active'
                        : 'done'
                  }
                />
                <StageRow
                  label={
                    bboxProgress.total > 0
                      ? `Finding exact buttons (${bboxProgress.current}/${bboxProgress.total})`
                      : 'Finding exact buttons on each frame'
                  }
                  state={stage === 'finding_buttons' ? 'active' : 'pending'}
                />
              </div>
            </div>
          ) : (
            <form onSubmit={handleGenerate} className="space-y-7">
              {/* Video Dropzone */}
              <div>
                <label className="mb-2.5 block text-base font-semibold text-[#17212F]">
                  1. Upload your narrated video (any length)
                </label>

                {!selectedFile ? (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className={`flex min-h-[190px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30 ${
                      isDragging
                        ? 'border-[#1D5FD6] bg-[#EEF4FF]'
                        : 'border-[#D5CEC2] bg-[#FAF8F4] hover:border-[#1D5FD6] hover:bg-[#F5F8FE]'
                    }`}
                  >
                    <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D5FD6]">
                      <Upload className="h-6 w-6" />
                    </div>
                    <p className="text-lg font-semibold text-[#17212F]">
                      Drop a video here, or click to choose a file
                    </p>
                    <p className="mt-1.5 text-sm text-[#4B5768]">
                      MP4, WebM, or MOV · Any duration · Narrate slowly as you
                      tap each button
                    </p>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4]">
                    {previewUrl && (
                      <div className="bg-black">
                        <video
                          src={previewUrl}
                          controls
                          playsInline
                          className="mx-auto max-h-[280px] w-full object-contain"
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <Film className="h-5 w-5 shrink-0 text-[#1D5FD6]" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[#17212F]">
                            {selectedFile.name}
                          </p>
                          <p className="tabular-nums text-xs text-[#4B5768]">
                            {formatDuration(videoDuration)} ·{' '}
                            {(selectedFile.size / (1024 * 1024)).toFixed(1)} MB
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={clearSelectedFile}
                        className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#D5CEC2] bg-white px-4 py-2 text-sm font-medium text-[#17212F] transition-colors hover:bg-[#FAF8F4]"
                      >
                        <X className="h-4 w-4" />
                        Change video
                      </button>
                    </div>
                  </div>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/*"
                  onChange={(e) => void handleFileSelect(e.target.files?.[0])}
                  className="hidden"
                />
              </div>

              {/* Language Selector */}
              <div>
                <label className="mb-2.5 block text-base font-semibold text-[#17212F]">
                  2. Recipient&apos;s preferred language
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {TARGET_LANGUAGES.map((lang) => {
                    const meta = LANGUAGE_META[lang];
                    const active = targetLanguage === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => setTargetLanguage(lang)}
                        className={`flex min-h-[56px] items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30 ${
                          active
                            ? 'border-[#1D5FD6] bg-[#EEF4FF] text-[#17212F]'
                            : 'border-[#E7E2D8] bg-white text-[#17212F] hover:border-[#C7BFAF] hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <div>
                          <span className="block text-base font-semibold">
                            {meta.label}
                          </span>
                          <span className="block text-sm text-[#4B5768]">
                            {meta.nativeLabel}
                          </span>
                        </div>
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                            active
                              ? 'border-[#1D5FD6] bg-[#1D5FD6]'
                              : 'border-[#C7BFAF]'
                          }`}
                        >
                          {active && (
                            <span className="h-2 w-2 rounded-full bg-white" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Creator Name */}
              <div>
                <label
                  htmlFor="creator-name-input"
                  className="mb-2 block text-base font-semibold text-[#17212F]"
                >
                  3. Creator name{' '}
                  <span className="font-normal text-[#4B5768]">(optional)</span>
                </label>
                <input
                  id="creator-name-input"
                  type="text"
                  value={creatorName}
                  onChange={(e) => setCreatorName(e.target.value)}
                  placeholder="e.g., From your son"
                  maxLength={60}
                  className="min-h-[52px] w-full rounded-2xl border border-[#D5CEC2] bg-white px-4 py-3 text-base text-[#17212F] placeholder-[#7B8494] focus:border-[#1D5FD6] focus:outline-none focus:ring-4 focus:ring-[#1D5FD6]/20"
                />
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[#F5B9B1] bg-[#FFF1EE] px-4 py-3.5 text-base font-medium text-[#9F2D1E]"
                >
                  {errorMessage}
                </div>
              )}

              <button
                type="submit"
                disabled={!selectedFile}
                className="flex min-h-[58px] w-full items-center justify-center gap-2.5 whitespace-nowrap rounded-2xl bg-[#1D5FD6] px-6 py-4 text-lg font-semibold text-white shadow-sm transition-colors hover:bg-[#164EB5] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1D5FD6]/30 disabled:cursor-not-allowed disabled:bg-[#B8C4D9]"
              >
                <Sparkles className="h-5 w-5 shrink-0" />
                Generate Tap-Along Guide
                <ArrowRight className="h-5 w-5 shrink-0" />
              </button>
            </form>
          )}
        </section>

        {/* Right Zone: Visual Context & Saved Guides */}
        <aside className="space-y-6 lg:col-span-5">
          <div className="overflow-hidden rounded-3xl border border-[#E7E2D8] bg-white shadow-sm">
            <div className="aspect-video w-full overflow-hidden bg-[#EFECE5]">
              {!heroImageFailed ? (
                <img
                  src="/src/assets/images/showonce_warm_guide_1796441210495.jpg"
                  alt="Tablet displaying a calm morning reading guide next to a warm mug of tea and reading glasses"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImageFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#EEF4FF] p-6 text-center">
                  <HeartHandshake className="h-10 w-10 text-[#1D5FD6]" />
                  <span className="text-base font-semibold text-[#17212F]">
                    Calm, self-paced family help
                  </span>
                </div>
              )}
            </div>
            <div className="p-6">
              <h2 className="text-xl font-bold text-[#17212F]">
                Designed for unhurried confidence
              </h2>
              <ul className="mt-4 space-y-3 text-base text-[#4B5768]">
                <li className="flex items-start gap-3">
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#EEF4FF] text-sm font-bold text-[#1D5FD6] tabular-nums">
                    1
                  </span>
                  <span>
                    One calm step card at a time — loops only that exact moment
                    until they tap Next.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#FFF1EE] text-sm font-bold text-[#E65A46] tabular-nums">
                    2
                  </span>
                  <span>
                    A glowing box points right to the button to press, plus a
                    big Read Aloud voice button.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#FEF3C7] text-sm font-bold text-[#B45309] tabular-nums">
                    3
                  </span>
                  <span>
                    If they ever feel unsure, &ldquo;Stuck? Check My
                    Screen&rdquo; gently shows where they are.
                  </span>
                </li>
              </ul>
            </div>
          </div>

          {recentGuides.length > 0 && (
            <div className="rounded-3xl border border-[#E7E2D8] bg-white p-6 shadow-sm">
              <h2 className="text-lg font-bold text-[#17212F]">
                Recent Guides
              </h2>
              <div className="mt-4 divide-y divide-[#EFECE5]">
                {recentGuides.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    disabled={loadingGuideId === g.id}
                    onClick={() => onOpenExistingGuide(g.id)}
                    className="flex min-h-[56px] w-full items-center justify-between gap-3 py-3 text-left transition-colors hover:text-[#1D5FD6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D5FD6]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-base font-semibold text-[#17212F]">
                        {g.guide_title}
                      </p>
                      <p className="mt-0.5 text-sm text-[#4B5768]">
                        <span className="tabular-nums">
                          {g.steps_count} steps
                        </span>
                        <span aria-hidden="true"> · </span>
                        <span>{g.target_language}</span>
                        {g.creator_name && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{g.creator_name}</span>
                          </>
                        )}
                      </p>
                    </div>
                    {loadingGuideId === g.id ? (
                      <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#1D5FD6]" />
                    ) : (
                      <ArrowRight className="h-5 w-5 shrink-0 text-[#4B5768]" />
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

const StageRow: React.FC<{
  label: string;
  state: 'pending' | 'active' | 'done';
}> = ({ label, state }) => {
  return (
    <div
      className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${
        state === 'active'
          ? 'border-[#1D5FD6] bg-white text-[#17212F]'
          : state === 'done'
            ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
            : 'border-[#E7E2D8] bg-white/60 text-[#6B7280]'
      }`}
    >
      {state === 'done' && (
        <CheckCircle2 className="h-5 w-5 shrink-0 text-[#15803D]" />
      )}
      {state === 'active' && (
        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#1D5FD6]" />
      )}
      {state === 'pending' && (
        <span className="h-5 w-5 shrink-0 rounded-full border-2 border-[#D5CEC2]" />
      )}
      <span className="text-base font-medium">{label}</span>
    </div>
  );
};
