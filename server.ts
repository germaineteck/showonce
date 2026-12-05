import 'dotenv/config';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';

const execFileAsync = promisify(execFile);

const PORT = 3000;
const DATA_DIR = path.join(process.cwd(), '.showonce_data');
const VIDEOS_DIR = path.join(DATA_DIR, 'videos');
const GUIDES_DIR = path.join(DATA_DIR, 'guides');
const TTS_DIR = path.join(DATA_DIR, 'tts');

fs.mkdirSync(VIDEOS_DIR, { recursive: true });
fs.mkdirSync(GUIDES_DIR, { recursive: true });
fs.mkdirSync(TTS_DIR, { recursive: true });

const MODEL_NAME = 'gemini-4-hydrogen';
const TTS_MODEL_NAME = 'gemini-3.8-flash-tts';

const ALLOWED_VOICES = ['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'] as const;
type PrebuiltVoice = (typeof ALLOWED_VOICES)[number];

function normalizeVoiceName(raw?: string): PrebuiltVoice {
  const found = ALLOWED_VOICES.find(
    (v) => v.toLowerCase() === (raw || '').trim().toLowerCase()
  );
  return found || 'Zephyr';
}

interface UploadSession {
  uploadId: string;
  filename: string;
  filePath: string;
  mimeType: string;
  receivedBytes: number;
  createdAt: number;
}

interface AnalyzeJob {
  jobId: string;
  status: 'processing' | 'done' | 'error';
  stage: 'uploading_to_ai' | 'processing_video' | 'watching' | 'translating';
  message: string;
  guide?: Record<string, unknown>;
  error?: string;
  createdAt: number;
}

const uploadSessions = new Map<string, UploadSession>();
const analyzeJobs = new Map<string, AnalyzeJob>();

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

let cachedTtsAi: GoogleGenAI | null = null;
function getTtsAiClient(): GoogleGenAI {
  if (cachedTtsAi) return cachedTtsAi;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  cachedTtsAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedTtsAi;
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('DEADLINE_EXCEEDED');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 900 * attempt));
    }
  }
  throw lastError;
}

function formatApiError(err: unknown): { status: number; message: string } {
  const message = err instanceof Error ? err.message : 'Unexpected server error.';
  if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'Please check your Gemini API key in the Settings > Secrets panel.',
    };
  }
  if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Please wait a moment and try again.',
    };
  }
  return { status: 500, message };
}

function safeParseJson<T>(rawText: string | undefined, fallback: string): T {
  let cleaned = (rawText || fallback).trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  return JSON.parse(cleaned) as T;
}

function guideFilePath(id: string): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(GUIDES_DIR, `${safeId}.json`);
}

function readGuide(id: string): Record<string, unknown> | null {
  const p = guideFilePath(id);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function writeGuide(id: string, data: Record<string, unknown>): void {
  fs.writeFileSync(guideFilePath(id), JSON.stringify(data, null, 2), 'utf8');
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, VIDEOS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp4';
    const safeExt = /^\.[a-zA-Z0-9]+$/.test(ext) ? ext : '.mp4';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
});

function guessVideoMimeType(filename: string, provided?: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.m4v' || ext === '.mp4') return 'video/mp4';
  if (ext === '.mpeg' || ext === '.mpg') return 'video/mpeg';
  if (ext === '.3gp' || ext === '.3gpp') return 'video/3gpp';
  if (ext === '.avi') return 'video/avi';
  if (ext === '.wmv') return 'video/wmv';
  if (ext === '.flv') return 'video/x-flv';
  if (provided && provided.startsWith('video/')) {
    if (provided === 'video/x-m4v') return 'video/mp4';
    return provided;
  }
  return 'video/mp4';
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    throw new Error('Invalid image data URL provided.');
  }
  return { mimeType: match[1], data: match[2] };
}

function clampCoord(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1000, Math.round(val)));
}

async function probeVideoDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const parsed = Number.parseFloat(stdout.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  } catch {
    // Fallback if ffprobe unavailable
  }
  return 0;
}

async function isMp4FastStart(filePath: string): Promise<boolean> {
  try {
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    try {
      let pos = 0;
      const header = Buffer.alloc(16);
      while (pos + 8 <= stat.size) {
        fs.readSync(fd, header, 0, 16, pos);
        let size = header.readUInt32BE(0);
        const atomType = header.toString('ascii', 4, 8);
        if (size === 1 && pos + 16 <= stat.size) {
          size = Number(header.readBigUInt64BE(8));
        } else if (size === 0) {
          break;
        }
        if (atomType === 'moov') return true;
        if (atomType === 'mdat') return false;
        if (size < 8) break;
        pos += size;
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Ignore inspection error
  }
  return false;
}

async function ensureWebPlayableVideo(
  filePath: string,
  filename: string,
  currentMimeType: string
): Promise<{ filePath: string; filename: string; mimeType: string }> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,pix_fmt',
      '-of',
      'json',
      filePath,
    ]);
    const info = JSON.parse(stdout || '{}') as {
      streams?: Array<{ codec_name?: string; pix_fmt?: string }>;
    };
    const vStream = info.streams?.[0];
    const codec = (vStream?.codec_name || '').toLowerCase();
    const pixFmt = (vStream?.pix_fmt || '').toLowerCase();
    const ext = path.extname(filename).toLowerCase();

    const isWebM =
      ext === '.webm' && (codec === 'vp8' || codec === 'vp9' || codec === 'av1');
    if (isWebM) {
      return { filePath, filename, mimeType: 'video/webm' };
    }

    const isBrowserH264Mp4 =
      (ext === '.mp4' || ext === '.m4v') &&
      codec === 'h264' &&
      pixFmt === 'yuv420p';

    if (isBrowserH264Mp4) {
      const fast = await isMp4FastStart(filePath);
      if (fast) {
        return { filePath, filename, mimeType: 'video/mp4' };
      }
      // Lossless remux to move moov atom to the front for instant seeking
      const tmpOut = `${filePath}.faststart.mp4`;
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        filePath,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        tmpOut,
      ]);
      fs.renameSync(tmpOut, filePath);
      return { filePath, filename, mimeType: 'video/mp4' };
    }

    // Transcode unsupported codecs (e.g. iPhone HEVC .mov, ProRes, MKV, 10-bit) to universal H.264 + AAC faststart MP4
    const baseName = path.basename(filename, ext);
    const mp4Filename = `${baseName}.mp4`;
    const mp4Path = path.join(VIDEOS_DIR, mp4Filename);
    const tmpOut = `${mp4Path}.transcode.mp4`;

    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      filePath,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '24',
      '-pix_fmt',
      'yuv420p',
      '-vf',
      "scale='min(1280,iw)':-2",
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      tmpOut,
    ]);

    if (mp4Path !== filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    fs.renameSync(tmpOut, mp4Path);
    return { filePath: mp4Path, filename: mp4Filename, mimeType: 'video/mp4' };
  } catch (err) {
    console.warn('Video web optimization skipped:', err);
    return { filePath, filename, mimeType: currentMimeType };
  }
}

async function optimizeExistingVideos(): Promise<void> {
  try {
    const entries = fs.readdirSync(VIDEOS_DIR);
    for (const entry of entries) {
      if (entry.endsWith('.tmp') || entry.includes('.faststart.') || entry.includes('.transcode.')) {
        continue;
      }
      const fullPath = path.join(VIDEOS_DIR, entry);
      if (!fs.statSync(fullPath).isFile()) continue;
      if (entry.toLowerCase().endsWith('.mp4')) {
        await ensureWebPlayableVideo(fullPath, entry, 'video/mp4');
      }
    }
  } catch {
    // Non-blocking startup optimization
  }
}

async function extractKeyframeWithFfmpeg(
  videoPath: string,
  targetSec: number
): Promise<string> {
  const tmpOut = path.join(
    VIDEOS_DIR,
    `frame_${crypto.randomUUID().slice(0, 8)}.jpg`
  );
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss',
      String(Math.max(0, targetSec)),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-vf',
      "scale='min(1024,iw)':-2",
      '-q:v',
      '3',
      tmpOut,
    ]);
    const buf = fs.readFileSync(tmpOut);
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } finally {
    if (fs.existsSync(tmpOut)) {
      fs.unlinkSync(tmpOut);
    }
  }
}

async function runVideoAnalysisJob(params: {
  jobId: string;
  filePath: string;
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  targetLanguage: string;
  creatorName: string;
  clientDurationSec: number;
}): Promise<void> {
  const {
    jobId,
    filePath,
    filename,
    mimeType,
    fileSizeBytes,
    targetLanguage,
    creatorName,
    clientDurationSec,
  } = params;

  const job = analyzeJobs.get(jobId);
  if (!job) return;

  let uploadedRemoteFileName: string | null = null;
  try {
    const ai = getAiClient();

    job.stage = 'processing_video';
    job.message = 'Preparing your video for smooth playback...';
    const optimized = await ensureWebPlayableVideo(
      filePath,
      filename,
      mimeType
    );
    const activeFilePath = optimized.filePath;
    const activeFilename = optimized.filename;
    const activeMimeType = optimized.mimeType;
    const activeSizeBytes = fs.statSync(activeFilePath).size;

    const probedDuration = await probeVideoDurationSec(activeFilePath);
    const durationSec =
      probedDuration > 0
        ? probedDuration
        : Number.isFinite(clientDurationSec) && clientDurationSec > 0
          ? clientDurationSec
          : 0;

    let videoPart:
      | { inlineData: { mimeType: string; data: string } }
      | { fileData: { fileUri: string; mimeType: string } };

    if (activeSizeBytes <= 14 * 1024 * 1024) {
      job.stage = 'watching';
      job.message = 'Watching your video and listening to narration...';
      const buffer = fs.readFileSync(activeFilePath);
      videoPart = {
        inlineData: {
          mimeType: activeMimeType,
          data: buffer.toString('base64'),
        },
      };
    } else {
      job.stage = 'uploading_to_ai';
      job.message = 'Sending your video for AI analysis...';
      const uploaded = await ai.files.upload({
        file: activeFilePath,
        config: { mimeType: activeMimeType },
      });
      uploadedRemoteFileName = uploaded.name || null;

      job.stage = 'processing_video';
      job.message = 'Preparing your video frames and audio...';

      let fileState = uploaded.state;
      let fileUri = uploaded.uri;
      let attempts = 0;
      // Poll up to ~15 minutes for arbitrarily long videos
      while (fileState === 'PROCESSING' && attempts < 300 && uploaded.name) {
        await new Promise((r) => setTimeout(r, attempts < 20 ? 1500 : 3000));
        const status = await ai.files.get({ name: uploaded.name });
        fileState = status.state;
        fileUri = status.uri;
        attempts++;
      }

      if (fileState === 'FAILED') {
        throw new Error(
          'Gemini could not process this video format. Try exporting as MP4 or WebM.'
        );
      }
      if (fileState !== 'ACTIVE' || !fileUri) {
        throw new Error(
          'Video processing timed out. Please try again.'
        );
      }
      videoPart = {
        fileData: {
          fileUri,
          mimeType: activeMimeType,
        },
      };
    }

    job.stage = 'watching';
    job.message = 'Watching your video and listening to narration...';

    const durationNote =
      durationSec > 0
        ? `This video is ${durationSec.toFixed(1)} seconds long. Every timestamp MUST stay within [0, ${durationSec.toFixed(1)}].`
        : 'Use exact timestamps in seconds matching the video timeline from start to finish.';

    const languageGuidance =
      targetLanguage === 'Simple English'
        ? 'For instruction_translated and closing_encouragement_translated, write in ultra-clear, warm, everyday Simple English with short sentences and zero tech jargon.'
        : `For instruction_translated and closing_encouragement_translated, write warm, natural, everyday ${targetLanguage} suitable for an older parent or grandparent.`;

    const prompt = `You are helping a caring family member turn a narrated how-to video into a calm, senior-friendly, step-by-step tap-along guide.
${durationNote}

Watch the entire video closely AND listen to the speaker's voice narration from start to finish.
Break the full demonstration into clear, chronological, single-action steps covering everything shown in the video (whether it has 2 steps or many steps).
Rules:
1. Each step must cover one specific button tap, switch flip, or control action shown in the video.
2. Provide accurate start_sec and end_sec timestamps in seconds, with end_sec > start_sec (at least 1.5 seconds per slice when possible so the viewer clearly sees the action).
3. target_button: A short, plain-language label of the exact button, icon, dial, or control being pressed (e.g., "Green Video Call Icon", "Power Button", "Dial at 180 degrees").
4. instruction_en: A short, warm, reassuring, jargon-free instruction in English (1–2 short sentences max).
5. ${languageGuidance}
6. warning: Optional. ONLY fill this in if the speaker specifically warns NOT to press something or mentions a mistake to avoid; otherwise leave it as an empty string "".
7. guide_title: A short, friendly title (e.g., "How to Answer a WhatsApp Video Call" or "Turning On the Air Fryer").
8. closing_encouragement: A warm celebratory message for when the senior completes all steps.
9. closing_encouragement_translated: That same celebratory message in ${targetLanguage}.
10. voice_profile: Listen carefully to the narrator's voice in the video (their gender, vocal pitch, warmth, cadence, energy, accent, and speaking rhythm).
    - voice_name: Choose the closest matching base voice from: "Zephyr" (warm, bright, gentle), "Kore" (calm, steady, caring female), "Puck" (friendly, upbeat, approachable), "Charon" (warm, grounded, deeper male), or "Fenrir" (deep, resonant, reassuring male).
    - voice_style_description: Write a rich 1-sentence voice design prompt describing their exact vocal qualities, tone, pitch, accent, and pace so a voice synthesizer can match how they sound (e.g., "Warm, calm adult male voice with a gentle mid-low pitch, slight friendly smile, clear enunciation, and relaxed conversational pace").
    - summary_label: A short human-friendly 3-6 word description (e.g., "Warm, gentle male voice" or "Bright, caring female voice").`;

    const translatingTimer = setTimeout(() => {
      if (job.status === 'processing') {
        job.stage = 'translating';
        job.message = `Translating warm instructions into ${targetLanguage}...`;
      }
    }, 3500);

    let response;
    try {
      response = await withRetry(() =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: {
            parts: [videoPart, { text: prompt }],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                guide_title: { type: Type.STRING },
                closing_encouragement: { type: Type.STRING },
                closing_encouragement_translated: { type: Type.STRING },
                voice_profile: {
                  type: Type.OBJECT,
                  properties: {
                    voice_name: { type: Type.STRING },
                    voice_style_description: { type: Type.STRING },
                    summary_label: { type: Type.STRING },
                  },
                  required: [
                    'voice_name',
                    'voice_style_description',
                    'summary_label',
                  ],
                },
                steps: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      step_number: { type: Type.INTEGER },
                      start_sec: { type: Type.NUMBER },
                      end_sec: { type: Type.NUMBER },
                      target_button: { type: Type.STRING },
                      instruction_en: { type: Type.STRING },
                      instruction_translated: { type: Type.STRING },
                      warning: { type: Type.STRING },
                    },
                    required: [
                      'step_number',
                      'start_sec',
                      'end_sec',
                      'target_button',
                      'instruction_en',
                      'instruction_translated',
                    ],
                  },
                },
              },
              required: [
                'guide_title',
                'closing_encouragement',
                'closing_encouragement_translated',
                'voice_profile',
                'steps',
              ],
            },
          },
        })
      );
    } finally {
      clearTimeout(translatingTimer);
    }

    const parsed = safeParseJson<{
      guide_title?: string;
      closing_encouragement?: string;
      closing_encouragement_translated?: string;
      voice_profile?: {
        voice_name?: string;
        voice_style_description?: string;
        summary_label?: string;
      };
      steps?: Array<{
        step_number: number;
        start_sec: number;
        end_sec: number;
        target_button: string;
        instruction_en: string;
        instruction_translated: string;
        warning?: string;
      }>;
    }>(response.text, '{}');

    const effectiveDuration =
      durationSec > 0
        ? durationSec
        : Math.max(
            ...(parsed.steps || []).map((s) => Number(s.end_sec) || 0),
            10
          );

    const steps = (parsed.steps || [])
      .filter((s) => s && s.instruction_en)
      .map((s, idx) => {
        const start = Math.max(0, Number(s.start_sec) || 0);
        const rawEnd = Math.max(start + 1.2, Number(s.end_sec) || start + 3);
        const end =
          durationSec > 0 ? Math.min(rawEnd, durationSec) : rawEnd;
        const safeEnd = end > start ? end : start + 1.2;
        return {
          step_number: idx + 1,
          start_sec: Number(start.toFixed(2)),
          end_sec: Number(safeEnd.toFixed(2)),
          target_button: s.target_button || 'Highlighted Button',
          instruction_en: s.instruction_en,
          instruction_translated: s.instruction_translated || s.instruction_en,
          warning:
            s.warning && s.warning.trim().length > 0
              ? s.warning.trim()
              : undefined,
        };
      });

    if (steps.length === 0) {
      throw new Error(
        'Could not detect clear steps in this video. Please try a video showing each button press clearly.'
      );
    }

    const guideId = crypto.randomUUID().slice(0, 10);
    const guide = {
      id: guideId,
      guide_title: parsed.guide_title || 'Your Tap-Along Guide',
      closing_encouragement:
        parsed.closing_encouragement ||
        'Wonderful job! You finished every step all by yourself.',
      closing_encouragement_translated:
        parsed.closing_encouragement_translated ||
        parsed.closing_encouragement ||
        'Wonderful job! You finished every step all by yourself.',
      target_language: targetLanguage,
      creator_name: creatorName || undefined,
      video_url: `/api/videos/${activeFilename}`,
      video_duration_sec: effectiveDuration,
      created_at: new Date().toISOString(),
      celebrations_count: 0,
      voice_profile: {
        voice_name: normalizeVoiceName(parsed.voice_profile?.voice_name),
        voice_style_description:
          parsed.voice_profile?.voice_style_description ||
          'Warm, gentle, natural human voice speaking clearly and calmly like a caring family member',
        summary_label:
          parsed.voice_profile?.summary_label || 'Warm creator-matched voice',
      },
      steps,
    };

    writeGuide(guideId, guide);
    job.status = 'done';
    job.guide = guide;
    job.message = 'Steps ready!';
  } catch (err) {
    const { message } = formatApiError(err);
    job.status = 'error';
    job.error = message;
  } finally {
    if (uploadedRemoteFileName) {
      try {
        const ai = getAiClient();
        await ai.files.delete({ name: uploadedRemoteFileName });
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '100mb' }));

  // Kick off background faststart check for any previously uploaded videos
  void optimizeExistingVideos();

  // Stream persisted guide videos in <= 4MB HTTP 206 range chunks (prevents Cloud Run 32MB response cap)
  const MAX_VIDEO_RANGE_CHUNK = 4 * 1024 * 1024;

  app.get('/api/videos/:filename', (req: Request, res: Response) => {
    const safeName = path.basename(String(req.params.filename || ''));
    const videoPath = path.join(VIDEOS_DIR, safeName);
    if (!safeName || !fs.existsSync(videoPath)) {
      res.status(404).json({ error: 'Video not found.' });
      return;
    }

    const stat = fs.statSync(videoPath);
    const totalSize = stat.size;
    const contentType = guessVideoMimeType(safeName);
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800');

    if (rangeHeader) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const start = Number.parseInt(match[1], 10);
      const requestedEnd = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;

      if (!Number.isFinite(start) || start >= totalSize) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const end = Math.min(
        totalSize - 1,
        requestedEnd,
        start + MAX_VIDEO_RANGE_CHUNK - 1
      );
      const chunkLength = end - start + 1;

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkLength));

      const stream = fs.createReadStream(videoPath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.end();
        }
      });
      stream.pipe(res);
      return;
    }

    // Non-range GET: if <= 4MB send full file; if larger, still cap or stream safely
    res.status(200);
    res.setHeader('Content-Length', String(totalSize));
    const stream = fs.createReadStream(videoPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  });

  // Chunked upload initialization (supports unlimited video length & avoids proxy body size limits)
  app.post('/api/uploads/init', (req: Request, res: Response) => {
    const { filename, mimeType } = req.body as {
      filename?: string;
      mimeType?: string;
    };
    const ext = path.extname(filename || '') || '.mp4';
    const safeExt = /^\.[a-zA-Z0-9]+$/.test(ext) ? ext : '.mp4';
    const uploadId = crypto.randomUUID();
    const storedFilename = `${uploadId}${safeExt}`;
    const filePath = path.join(VIDEOS_DIR, storedFilename);

    fs.writeFileSync(filePath, Buffer.alloc(0));

    uploadSessions.set(uploadId, {
      uploadId,
      filename: storedFilename,
      filePath,
      mimeType: guessVideoMimeType(storedFilename, mimeType),
      receivedBytes: 0,
      createdAt: Date.now(),
    });

    res.json({ uploadId });
  });

  // Append an 8MB raw binary video chunk
  app.post(
    '/api/uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    (req: Request, res: Response) => {
      const uploadId = String(req.params.uploadId || '');
      const session = uploadSessions.get(uploadId);
      if (!session) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty video chunk received.' });
        return;
      }

      fs.appendFileSync(session.filePath, req.body);
      session.receivedBytes += req.body.length;
      res.json({ receivedBytes: session.receivedBytes });
    }
  );

  // List recent guides
  app.get('/api/guides', (_req: Request, res: Response) => {
    try {
      const files = fs
        .readdirSync(GUIDES_DIR)
        .filter((f) => f.endsWith('.json'));
      const guides = files
        .map((f) => {
          try {
            const raw = JSON.parse(
              fs.readFileSync(path.join(GUIDES_DIR, f), 'utf8')
            ) as {
              id: string;
              guide_title: string;
              creator_name?: string;
              target_language: string;
              steps?: unknown[];
              created_at: string;
            };
            return {
              id: raw.id,
              guide_title: raw.guide_title,
              creator_name: raw.creator_name,
              target_language: raw.target_language,
              steps_count: Array.isArray(raw.steps) ? raw.steps.length : 0,
              created_at: raw.created_at,
            };
          } catch {
            return null;
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 12);

      res.json({ guides });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Poll background video analysis job
  app.get('/api/guides/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    const job = analyzeJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Analysis job not found.' });
      return;
    }
    res.json({
      jobId: job.jobId,
      status: job.status,
      stage: job.stage,
      message: job.message,
      guide: job.guide,
      error: job.error,
    });
  });

  // Fetch a single guide
  app.get('/api/guides/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const guide = readGuide(id);
    if (!guide) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    res.json({ guide });
  });

  // Update guide (attach keyframes/bounding boxes or save creator edits)
  app.put('/api/guides/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const existing = readGuide(id);
    if (!existing) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    const {
      steps,
      guide_title,
      creator_name,
      closing_encouragement,
      closing_encouragement_translated,
    } = req.body as {
      steps?: unknown[];
      guide_title?: string;
      creator_name?: string;
      closing_encouragement?: string;
      closing_encouragement_translated?: string;
    };
    if (!Array.isArray(steps) || steps.length === 0) {
      res.status(400).json({ error: 'At least one step is required.' });
      return;
    }
    const updated: Record<string, unknown> = {
      ...existing,
      steps,
    };
    if (typeof guide_title === 'string' && guide_title.trim().length > 0) {
      updated.guide_title = guide_title.trim();
    }
    if (typeof creator_name === 'string') {
      updated.creator_name = creator_name.trim() || undefined;
    }
    if (
      typeof closing_encouragement === 'string' &&
      closing_encouragement.trim().length > 0
    ) {
      updated.closing_encouragement = closing_encouragement.trim();
    }
    if (
      typeof closing_encouragement_translated === 'string' &&
      closing_encouragement_translated.trim().length > 0
    ) {
      updated.closing_encouragement_translated =
        closing_encouragement_translated.trim();
    }
    writeGuide(id, updated);
    res.json({ guide: updated });
  });

  // Translate an edited English step instruction into the recipient's language
  app.post('/api/translate-step', async (req: Request, res: Response) => {
    try {
      const { instructionEn, targetLanguage, targetButton } = req.body as {
        instructionEn?: string;
        targetLanguage?: string;
        targetButton?: string;
      };
      const cleanEn = String(instructionEn || '').trim();
      const lang = String(targetLanguage || 'Simple English').trim();
      if (!cleanEn) {
        res.status(400).json({ error: 'English instruction is required.' });
        return;
      }
      if (lang === 'Simple English') {
        res.json({ translated: cleanEn });
        return;
      }

      const ai = getAiClient();
      const response = await withRetry(() =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: `Translate this senior-friendly step-by-step instruction into warm, simple, everyday ${lang} with zero technical jargon.
Button/control name: "${String(targetButton || '').trim()}"
English instruction: "${cleanEn}"`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                translated: { type: Type.STRING },
              },
              required: ['translated'],
            },
          },
        })
      );
      const parsed = safeParseJson<{ translated?: string }>(response.text, '{}');
      res.json({ translated: parsed.translated?.trim() || cleanEn });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Server-side ffmpeg keyframe fallback if browser <video> cannot decode a codec (e.g. HEVC .mov)
  app.post('/api/guides/:id/keyframe', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '');
      const existing = readGuide(id);
      if (!existing || typeof existing.video_url !== 'string') {
        res.status(404).json({ error: 'Guide video not found.' });
        return;
      }
      const filename = path.basename(existing.video_url);
      const videoPath = path.join(VIDEOS_DIR, filename);
      if (!fs.existsSync(videoPath)) {
        res.status(404).json({ error: 'Video file missing on server.' });
        return;
      }
      const targetSec = Number(req.body?.targetSec || 0);
      const keyframeDataUrl = await extractKeyframeWithFfmpeg(
        videoPath,
        Number.isFinite(targetSec) ? targetSec : 0
      );
      res.json({ keyframeDataUrl });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Record celebration ("I Did It!")
  app.post('/api/guides/:id/celebrate', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const existing = readGuide(id);
    if (!existing) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    const currentCount =
      typeof existing.celebrations_count === 'number'
        ? existing.celebrations_count
        : 0;
    const updated = {
      ...existing,
      celebrations_count: currentCount + 1,
    };
    writeGuide(id, updated);
    res.json({ celebrations_count: updated.celebrations_count });
  });

  // Natural Voice Design TTS via Gemini 3.8 Flash TTS matched to creator's voice
  app.post('/api/tts', async (req: Request, res: Response) => {
    try {
      const { text, language, voiceProfile, guideId } = req.body as {
        text?: string;
        language?: string;
        guideId?: string;
        voiceProfile?: {
          voice_name?: string;
          voice_style_description?: string;
          summary_label?: string;
        };
      };
      const cleanText = String(text || '').trim();
      if (!cleanText) {
        res.status(400).json({ error: 'Text is required for speech.' });
        return;
      }

      const langLabel = String(language || 'English').trim();

      let activeVoiceProfile = voiceProfile;
      if (!activeVoiceProfile && guideId) {
        const storedGuide = readGuide(guideId);
        if (storedGuide?.voice_profile) {
          activeVoiceProfile = storedGuide.voice_profile as typeof voiceProfile;
        } else if (storedGuide && typeof storedGuide.video_url === 'string') {
          // Backfill creator voice profile once from the first 25s of audio
          const videoPath = path.join(
            VIDEOS_DIR,
            path.basename(storedGuide.video_url)
          );
          if (fs.existsSync(videoPath)) {
            const tmpAudio = path.join(
              TTS_DIR,
              `sample_${crypto.randomUUID().slice(0, 8)}.mp3`
            );
            try {
              await execFileAsync('ffmpeg', [
                '-y',
                '-t',
                '25',
                '-i',
                videoPath,
                '-vn',
                '-acodec',
                'libmp3lame',
                '-b:a',
                '96k',
                tmpAudio,
              ]);
              if (fs.existsSync(tmpAudio)) {
                const audioBuf = fs.readFileSync(tmpAudio);
                const ai = getAiClient();
                const profileResp = await ai.models.generateContent({
                  model: MODEL_NAME,
                  contents: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: 'audio/mp3',
                          data: audioBuf.toString('base64'),
                        },
                      },
                      {
                        text: `Listen closely to the speaker's voice in this audio (gender, pitch, warmth, accent, cadence, energy).
Return JSON with:
- voice_name: closest match among "Zephyr", "Kore", "Puck", "Charon", "Fenrir"
- voice_style_description: 1-sentence Voice Design style prompt capturing their exact tone, pitch, accent, and speaking rhythm
- summary_label: short 3-6 word label (e.g. "Warm, gentle male voice")`,
                      },
                    ],
                  },
                  config: {
                    responseMimeType: 'application/json',
                    responseSchema: {
                      type: Type.OBJECT,
                      properties: {
                        voice_name: { type: Type.STRING },
                        voice_style_description: { type: Type.STRING },
                        summary_label: { type: Type.STRING },
                      },
                      required: [
                        'voice_name',
                        'voice_style_description',
                        'summary_label',
                      ],
                    },
                  },
                });
                const vp = safeParseJson<{
                  voice_name?: string;
                  voice_style_description?: string;
                  summary_label?: string;
                }>(profileResp.text, '{}');
                activeVoiceProfile = {
                  voice_name: normalizeVoiceName(vp.voice_name),
                  voice_style_description:
                    vp.voice_style_description ||
                    'Warm, gentle, natural human voice speaking clearly',
                  summary_label: vp.summary_label || 'Creator-matched voice',
                };
                writeGuide(guideId, {
                  ...storedGuide,
                  voice_profile: activeVoiceProfile,
                });
              }
            } catch {
              // Fallback gracefully if audio stream is missing
            } finally {
              if (fs.existsSync(tmpAudio)) fs.unlinkSync(tmpAudio);
            }
          }
        }
      }

      const voiceName = normalizeVoiceName(activeVoiceProfile?.voice_name);
      const voiceStyle = activeVoiceProfile?.voice_style_description
        ? `${activeVoiceProfile.voice_style_description}. Speak naturally and clearly in ${langLabel}.`
        : `Warm, gentle, natural human voice speaking clearly in ${langLabel} at an unhurried, reassuring pace like a caring family member`;

      const cacheKey = crypto
        .createHash('sha1')
        .update(`${voiceName}::${voiceStyle}::${langLabel}::${cleanText}`)
        .digest('hex');
      const cachedPath = path.join(TTS_DIR, `${cacheKey}.wav`);

      if (fs.existsSync(cachedPath)) {
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Cache-Control', 'public, max-age=604800');
        res.sendFile(cachedPath);
        return;
      }

      const ttsAi = getTtsAiClient();
      const response = await withRetry(() =>
        ttsAi.models.generateContent({
          model: TTS_MODEL_NAME,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: voiceStyle,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        })
      );

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        throw new Error('Speech audio was not returned.');
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      fs.writeFileSync(cachedPath, wavBuffer);

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.send(wavBuffer);
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Step A: Analyze uploaded video asynchronously (accepts chunked uploadId OR multipart video)
  app.post(
    '/api/guides/analyze',
    (req: Request, res: Response, next: NextFunction) => {
      if (req.is('application/json')) {
        next();
        return;
      }
      upload.single('video')(req, res, next);
    },
    (req: Request, res: Response) => {
      try {
        const body = req.body as {
          uploadId?: string;
          targetLanguage?: string;
          creatorName?: string;
          durationSec?: number | string;
        };

        let filePath: string;
        let filename: string;
        let mimeType: string;
        let fileSizeBytes: number;

        if (body.uploadId) {
          const session = uploadSessions.get(body.uploadId);
          if (!session || !fs.existsSync(session.filePath)) {
            res.status(404).json({
              error: 'Uploaded video session was not found. Please upload again.',
            });
            return;
          }
          filePath = session.filePath;
          filename = session.filename;
          mimeType = session.mimeType;
          fileSizeBytes = fs.statSync(filePath).size;
          uploadSessions.delete(body.uploadId);
        } else if (req.file) {
          filePath = req.file.path;
          filename = req.file.filename;
          mimeType = guessVideoMimeType(req.file.filename, req.file.mimetype);
          fileSizeBytes = req.file.size;
        } else {
          res.status(400).json({ error: 'Please upload a video file first.' });
          return;
        }

        const targetLanguage = String(
          body.targetLanguage || 'Mandarin Chinese'
        );
        const creatorName = String(body.creatorName || '').trim();
        const clientDurationSec = Number(body.durationSec || 0);

        const jobId = crypto.randomUUID().slice(0, 12);
        analyzeJobs.set(jobId, {
          jobId,
          status: 'processing',
          stage: 'watching',
          message: 'Watching your video and listening to narration...',
          createdAt: Date.now(),
        });

        void runVideoAnalysisJob({
          jobId,
          filePath,
          filename,
          mimeType,
          fileSizeBytes,
          targetLanguage,
          creatorName,
          clientDurationSec,
        });

        res.status(202).json({ jobId });
      } catch (err) {
        const { status, message } = formatApiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // Step B: Extract 2D bounding box [ymin, xmin, ymax, xmax] (0..1000) for a keyframe
  app.post('/api/detect-bbox', async (req: Request, res: Response) => {
    try {
      const { keyframeDataUrl, targetButton, instructionEn } = req.body as {
        keyframeDataUrl?: string;
        targetButton?: string;
        instructionEn?: string;
      };

      if (!keyframeDataUrl || !targetButton) {
        res.status(400).json({
          error: 'keyframeDataUrl and targetButton are required.',
        });
        return;
      }

      const ai = getAiClient();
      const { mimeType, data } = parseDataUrl(keyframeDataUrl);

      const prompt = `Find the exact button, icon, knob, switch, or screen control to tap or press in this image.
Target control: "${targetButton}"
Step context: "${instructionEn || ''}"

Return the tight 2D bounding box around that exact control using normalized coordinates from 0 to 1000 (where 0,0 is top-left and 1000,1000 is bottom-right):
- ymin, xmin, ymax, xmax
If you cannot clearly identify the control in this frame, set found to false.`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: {
            parts: [
              { inlineData: { mimeType, data } },
              { text: prompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                found: { type: Type.BOOLEAN },
                ymin: { type: Type.NUMBER },
                xmin: { type: Type.NUMBER },
                ymax: { type: Type.NUMBER },
                xmax: { type: Type.NUMBER },
              },
              required: ['found', 'ymin', 'xmin', 'ymax', 'xmax'],
            },
          },
        })
      );

      const raw = safeParseJson<{
        found?: boolean;
        ymin?: number;
        xmin?: number;
        ymax?: number;
        xmax?: number;
      }>(response.text, '{}');

      if (!raw.found) {
        res.json({ found: false, bbox: null });
        return;
      }

      const ymin = clampCoord(raw.ymin ?? 0);
      const xmin = clampCoord(raw.xmin ?? 0);
      const ymax = clampCoord(raw.ymax ?? 0);
      const xmax = clampCoord(raw.xmax ?? 0);

      if (ymax <= ymin || xmax <= xmin) {
        res.json({ found: false, bbox: null });
        return;
      }

      res.json({
        found: true,
        bbox: [ymin, xmin, ymax, xmax],
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Live Visual Verification: "Stuck? Check My Screen"
  app.post('/api/check-screen', async (req: Request, res: Response) => {
    try {
      const {
        imageDataUrl,
        steps,
        currentStepNumber,
        language,
        targetLanguage,
      } = req.body as {
        imageDataUrl?: string;
        steps?: Array<{
          step_number: number;
          target_button: string;
          instruction_en: string;
          instruction_translated: string;
        }>;
        currentStepNumber?: number;
        language?: string;
        targetLanguage?: string;
      };

      if (!imageDataUrl || !Array.isArray(steps) || steps.length === 0) {
        res.status(400).json({
          error: 'A photo and guide steps are required to check your screen.',
        });
        return;
      }

      const ai = getAiClient();
      const { mimeType, data } = parseDataUrl(imageDataUrl);
      const replyLanguage = targetLanguage || language || 'Simple English';

      const stepsSummary = steps
        .map(
          (s) =>
            `Step ${s.step_number}: Target="${s.target_button}" | Instruction="${s.instruction_en}"`
        )
        .join('\n');

      const prompt = `A parent or grandparent is following a step-by-step tap-along guide and tapped "Stuck? Check My Screen".
They think they are on Step ${currentStepNumber || 1}.
Here are all the steps in their guide:
${stepsSummary}

Look carefully at the photo they just took of their phone screen or physical appliance.
Respond warmly, patiently, and encouragingly with simple, clear everyday words and zero tech jargon.
Return BOTH a Simple English version AND a ${replyLanguage} version so the user can switch languages anytime:
1. detected_step_number: Which step number (1 to ${steps.length}) best matches what their screen/device currently shows (or 0 if it is an unexpected popup/different screen).
2. is_on_track: true if they are on the right path, false if they need to dismiss something, go back, or adjust.
3. encouragement_message: Warm, reassuring message in ${replyLanguage}.
4. encouragement_message_en: Same warm, reassuring message in Simple English.
5. exact_next_action: Exact next button or control to press right now in ${replyLanguage}.
6. exact_next_action_en: Same exact next button or control to press right now in Simple English.
7. found_target: true if the exact button, icon, link, popup button, or physical knob/switch they should tap next is visible in THIS uploaded photo; false otherwise.
8. highlight_label: Very short 1–4 word label in ${replyLanguage} naming the control to tap on their photo.
9. highlight_label_en: Same very short 1–4 word label in Simple English (e.g. "Tap Next" or "Tap here").
10. ymin, xmin, ymax, xmax: If found_target is true, the tight 2D bounding box around that exact control IN THIS UPLOADED PHOTO using normalized coordinates from 0 to 1000 (0,0 top-left, 1000,1000 bottom-right). Set all 4 to 0 if found_target is false.`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: {
            parts: [
              { inlineData: { mimeType, data } },
              { text: prompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detected_step_number: { type: Type.INTEGER },
                is_on_track: { type: Type.BOOLEAN },
                encouragement_message: { type: Type.STRING },
                encouragement_message_en: { type: Type.STRING },
                exact_next_action: { type: Type.STRING },
                exact_next_action_en: { type: Type.STRING },
                found_target: { type: Type.BOOLEAN },
                highlight_label: { type: Type.STRING },
                highlight_label_en: { type: Type.STRING },
                ymin: { type: Type.NUMBER },
                xmin: { type: Type.NUMBER },
                ymax: { type: Type.NUMBER },
                xmax: { type: Type.NUMBER },
              },
              required: [
                'detected_step_number',
                'is_on_track',
                'encouragement_message',
                'encouragement_message_en',
                'exact_next_action',
                'exact_next_action_en',
                'found_target',
                'highlight_label',
                'highlight_label_en',
                'ymin',
                'xmin',
                'ymax',
                'xmax',
              ],
            },
          },
        })
      );

      const parsed = safeParseJson<{
        detected_step_number?: number;
        is_on_track?: boolean;
        encouragement_message?: string;
        encouragement_message_en?: string;
        exact_next_action?: string;
        exact_next_action_en?: string;
        found_target?: boolean;
        highlight_label?: string;
        highlight_label_en?: string;
        ymin?: number;
        xmin?: number;
        ymax?: number;
        xmax?: number;
      }>(response.text, '{}');

      let highlight_bbox: [number, number, number, number] | null = null;
      if (parsed.found_target) {
        const ymin = clampCoord(parsed.ymin ?? 0);
        const xmin = clampCoord(parsed.xmin ?? 0);
        const ymax = clampCoord(parsed.ymax ?? 0);
        const xmax = clampCoord(parsed.xmax ?? 0);
        if (ymax > ymin && xmax > xmin) {
          highlight_bbox = [ymin, xmin, ymax, xmax];
        }
      }

      res.json({
        result: {
          detected_step_number:
            typeof parsed.detected_step_number === 'number'
              ? parsed.detected_step_number
              : currentStepNumber || 1,
          is_on_track: Boolean(parsed.is_on_track),
          encouragement_message:
            parsed.encouragement_message ||
            "No worries at all, you're doing great!",
          encouragement_message_en:
            parsed.encouragement_message_en ||
            parsed.encouragement_message ||
            "No worries at all, you're doing great!",
          exact_next_action:
            parsed.exact_next_action ||
            'Look at the highlighted button on your guide card and give it a gentle tap.',
          exact_next_action_en:
            parsed.exact_next_action_en ||
            parsed.exact_next_action ||
            'Look at the highlighted button on your guide card and give it a gentle tap.',
          highlight_bbox,
          highlight_label: parsed.highlight_label?.trim() || undefined,
          highlight_label_en:
            parsed.highlight_label_en?.trim() ||
            parsed.highlight_label?.trim() ||
            undefined,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Always return JSON errors for /api/* routes (prevents HTML error pages breaking res.json())
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const { status, message } = formatApiError(err);
    res.status(status).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ShowOnce server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
