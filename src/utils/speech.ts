import type { VoiceProfile } from '../types';

const audioCache = new Map<string, string>();
let activeAudio: HTMLAudioElement | null = null;
let activeAbortController: AbortController | null = null;

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined';
}

export function stopSpeaking(): void {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.currentTime = 0;
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function speakWithBrowserFallback(
  text: string,
  bcp47: string,
  callbacks?: {
    onStart?: () => void;
    onEnd?: () => void;
  }
): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    callbacks?.onEnd?.();
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = bcp47;
  utterance.rate = 0.88;
  const voices = window.speechSynthesis.getVoices();
  const baseLang = bcp47.split('-')[0].toLowerCase();
  const exactVoice = voices.find(
    (v) => v.lang.toLowerCase() === bcp47.toLowerCase()
  );
  const familyVoice = voices.find((v) =>
    v.lang.toLowerCase().startsWith(baseLang)
  );
  if (exactVoice) utterance.voice = exactVoice;
  else if (familyVoice) utterance.voice = familyVoice;

  utterance.onstart = () => callbacks?.onStart?.();
  utterance.onend = () => callbacks?.onEnd?.();
  utterance.onerror = () => callbacks?.onEnd?.();
  window.speechSynthesis.speak(utterance);
}

export async function speakText(
  text: string,
  bcp47: string,
  languageName: string,
  callbacks?: {
    onLoading?: () => void;
    onStart?: () => void;
    onEnd?: () => void;
  },
  options?: {
    guideId?: string;
    voiceProfile?: VoiceProfile;
  }
): Promise<void> {
  const cleanText = text.trim();
  if (!cleanText) return;

  stopSpeaking();

  const voiceKey = options?.voiceProfile
    ? `${options.voiceProfile.voice_name}::${options.voiceProfile.voice_style_description}`
    : options?.guideId || 'default';
  const cacheKey = `${voiceKey}::${languageName}::${cleanText}`;
  let audioUrl = audioCache.get(cacheKey);

  if (!audioUrl) {
    callbacks?.onLoading?.();
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: cleanText,
          language: languageName,
          guideId: options?.guideId,
          voiceProfile: options?.voiceProfile,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`TTS failed with status ${res.status}`);
      }

      const blob = await res.blob();
      if (controller.signal.aborted) return;

      audioUrl = URL.createObjectURL(blob);
      audioCache.set(cacheKey, audioUrl);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.warn('Gemini TTS fallback to browser speech:', err);
      speakWithBrowserFallback(cleanText, bcp47, callbacks);
      return;
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  try {
    const audio = new Audio(audioUrl);
    activeAudio = audio;
    audio.onplay = () => callbacks?.onStart?.();
    audio.onended = () => {
      if (activeAudio === audio) activeAudio = null;
      callbacks?.onEnd?.();
    };
    audio.onerror = () => {
      if (activeAudio === audio) activeAudio = null;
      speakWithBrowserFallback(cleanText, bcp47, callbacks);
    };
    await audio.play();
  } catch {
    speakWithBrowserFallback(cleanText, bcp47, callbacks);
  }
}
