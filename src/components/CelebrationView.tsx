import React, { useEffect, useRef, useState } from 'react';
import confetti from 'canvas-confetti';
import {
  Check,
  Copy,
  Heart,
  Languages,
  Loader2,
  Music,
  PartyPopper,
  Play,
  RotateCcw,
  Send,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { LANGUAGE_META, type TapAlongGuide } from '../types';
import { isSpeechSupported, speakText, stopSpeaking } from '../utils/speech';

interface CelebrationViewProps {
  guide: TapAlongGuide;
  onReplayGuide: () => void;
  onCreateAnother: () => void;
}

const CONFETTI_COLORS = ['#1D5FD6', '#E65A46', '#F59E0B', '#10B981', '#EC4899'];

export const CelebrationView: React.FC<CelebrationViewProps> = ({
  guide,
  onReplayGuide,
  onCreateAnother,
}) => {
  const [useTargetLanguage, setUseTargetLanguage] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isLoadingVoice, setIsLoadingVoice] = useState(false);
  const [isMusicMuted, setIsMusicMuted] = useState(false);
  const [isPlayingMusic, setIsPlayingMusic] = useState(false);
  const [showReplayVideo, setShowReplayVideo] = useState(false);
  const [sentNote, setSentNote] = useState(false);
  const [sendingNote, setSendingNote] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const confettiRafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const musicEndTimerRef = useRef<number | null>(null);
  const voiceStartTimerRef = useRef<number | null>(null);

  const targetMeta = LANGUAGE_META[guide.target_language] || {
    label: guide.target_language,
    nativeLabel: guide.target_language,
    shortLabel: guide.target_language,
    bcp47: 'en-US',
    sampleGreeting: '',
  };

  const activeMessage = useTargetLanguage
    ? guide.closing_encouragement_translated || guide.closing_encouragement
    : guide.closing_encouragement;
  const activeSpeechLang = useTargetLanguage ? targetMeta.bcp47 : 'en-US';
  const activeLanguageName = useTargetLanguage
    ? guide.target_language
    : 'English';

  const stopConfettiRain = () => {
    if (confettiRafRef.current !== null) {
      cancelAnimationFrame(confettiRafRef.current);
      confettiRafRef.current = null;
    }
  };

  const launchFullPageConfetti = (durationMs = 4200) => {
    if (
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    stopConfettiRain();

    // Opening celebratory bursts across left, center, and right of the screen
    void confetti({
      particleCount: 70,
      angle: 60,
      spread: 70,
      origin: { x: 0.08, y: 0.55 },
      colors: CONFETTI_COLORS,
    });
    void confetti({
      particleCount: 70,
      angle: 120,
      spread: 70,
      origin: { x: 0.92, y: 0.55 },
      colors: CONFETTI_COLORS,
    });
    void confetti({
      particleCount: 90,
      spread: 110,
      origin: { x: 0.5, y: 0.25 },
      colors: CONFETTI_COLORS,
    });

    // Continuous full-page falling confetti cascade across the whole width
    const endAt = performance.now() + durationMs;
    let lastDrop = 0;

    const frame = (now: number) => {
      if (now < endAt) {
        if (now - lastDrop >= 75) {
          lastDrop = now;
          void confetti({
            particleCount: 4,
            angle: 90,
            spread: 140,
            startVelocity: 14,
            gravity: 0.65,
            ticks: 260,
            drift: (Math.random() - 0.5) * 0.8,
            origin: { x: Math.random(), y: -0.04 },
            colors: CONFETTI_COLORS,
          });
        }
        confettiRafRef.current = requestAnimationFrame(frame);
      } else {
        confettiRafRef.current = null;
      }
    };

    confettiRafRef.current = requestAnimationFrame(frame);
  };

  const stopCelebrationMusic = () => {
    if (musicEndTimerRef.current !== null) {
      window.clearTimeout(musicEndTimerRef.current);
      musicEndTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      void ctx.close().catch(() => {});
    }
    setIsPlayingMusic(false);
  };

  const playCelebrationMusic = (forcePlay = false) => {
    if (typeof window === 'undefined' || (!forcePlay && isMusicMuted)) return;
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioContextClass) return;

    stopCelebrationMusic();

    try {
      const ctx = new AudioContextClass();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.16, ctx.currentTime);
      masterGain.connect(ctx.destination);

      // Gentle warm chime melody in C major -> F major -> G major -> warm C major resolution
      // Kept soft and melodic so the spoken congratulations remain crystal clear.
      const notes: Array<{
        freq: number;
        start: number;
        dur: number;
        vol: number;
        type: OscillatorType;
      }> = [
        // Soft warm chord pad foundation
        { freq: 261.63, start: 0.0, dur: 2.2, vol: 0.22, type: 'sine' },
        { freq: 329.63, start: 0.0, dur: 2.2, vol: 0.16, type: 'sine' },
        { freq: 392.0, start: 0.0, dur: 2.2, vol: 0.16, type: 'sine' },
        // Uplifting opening bell arpeggio
        { freq: 523.25, start: 0.02, dur: 0.55, vol: 0.42, type: 'triangle' },
        { freq: 659.25, start: 0.18, dur: 0.55, vol: 0.42, type: 'triangle' },
        { freq: 783.99, start: 0.34, dur: 0.65, vol: 0.45, type: 'triangle' },
        { freq: 1046.5, start: 0.52, dur: 1.1, vol: 0.48, type: 'sine' },
        // Second cheerful phrase (softened as voice begins)
        { freq: 349.23, start: 1.65, dur: 1.7, vol: 0.14, type: 'sine' },
        { freq: 440.0, start: 1.65, dur: 1.7, vol: 0.12, type: 'sine' },
        { freq: 880.0, start: 1.75, dur: 0.55, vol: 0.22, type: 'sine' },
        { freq: 987.77, start: 2.1, dur: 0.55, vol: 0.22, type: 'sine' },
        { freq: 1046.5, start: 2.45, dur: 1.8, vol: 0.26, type: 'sine' },
        // Warm resolving chord
        { freq: 261.63, start: 3.1, dur: 2.0, vol: 0.14, type: 'sine' },
        { freq: 392.0, start: 3.1, dur: 2.0, vol: 0.12, type: 'sine' },
        { freq: 523.25, start: 3.1, dur: 2.0, vol: 0.14, type: 'sine' },
      ];

      const now = ctx.currentTime;
      for (const n of notes) {
        const osc = ctx.createOscillator();
        const noteGain = ctx.createGain();
        osc.type = n.type;
        osc.frequency.setValueAtTime(n.freq, now + n.start);

        noteGain.gain.setValueAtTime(0.0001, now + n.start);
        noteGain.gain.exponentialRampToValueAtTime(
          n.vol,
          now + n.start + 0.035
        );
        noteGain.gain.exponentialRampToValueAtTime(
          0.0001,
          now + n.start + n.dur
        );

        osc.connect(noteGain);
        noteGain.connect(masterGain);

        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.05);
      }

      setIsPlayingMusic(true);
      musicEndTimerRef.current = window.setTimeout(() => {
        setIsPlayingMusic(false);
      }, 5200);
    } catch {
      setIsPlayingMusic(false);
    }
  };

  const speakCelebrationMessage = (message: string) => {
    if (!isSpeechSupported() || !message.trim()) return;
    void speakText(
      message,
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

  useEffect(() => {
    launchFullPageConfetti(4500);
    playCelebrationMusic();

    // Speak automatically shortly after the opening celebratory chime lands
    voiceStartTimerRef.current = window.setTimeout(() => {
      speakCelebrationMessage(activeMessage);
    }, 650);

    return () => {
      if (voiceStartTimerRef.current !== null) {
        window.clearTimeout(voiceStartTimerRef.current);
        voiceStartTimerRef.current = null;
      }
      stopConfettiRain();
      stopCelebrationMusic();
      stopSpeaking();
    };
  }, [guide.id]);

  const handleReadAloud = () => {
    if (isSpeaking || isLoadingVoice) {
      stopSpeaking();
      setIsSpeaking(false);
      setIsLoadingVoice(false);
      return;
    }
    speakCelebrationMessage(activeMessage);
  };

  const handleToggleMusic = () => {
    if (isMusicMuted || !isPlayingMusic) {
      setIsMusicMuted(false);
      playCelebrationMusic(true);
    } else {
      setIsMusicMuted(true);
      stopCelebrationMusic();
    }
  };

  const seekAndPlayLastThree = async (video: HTMLVideoElement) => {
    const fallbackDur = guide.video_duration_sec || 15;
    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : fallbackDur;
    const startAt = Math.max(0, duration - 3);
    video.muted = false;
    video.currentTime = startAt;
    try {
      await video.play();
    } catch {
      video.muted = true;
      await video.play();
    }
  };

  const handleReplayLastThreeSeconds = () => {
    stopSpeaking();
    setIsSpeaking(false);
    stopCelebrationMusic();
    if (!showReplayVideo) {
      setShowReplayVideo(true);
      return;
    }
    const video = videoRef.current;
    if (video && video.readyState >= 1) {
      void seekAndPlayLastThree(video);
    }
  };

  const handleSendIDidIt = async () => {
    setSendingNote(true);
    try {
      await fetch(`/api/guides/${guide.id}/celebrate`, {
        method: 'POST',
      });
      setSentNote(true);
      launchFullPageConfetti(3200);
      if (!isMusicMuted) {
        playCelebrationMusic();
      }
    } catch {
      setSentNote(true);
      launchFullPageConfetti(3200);
    } finally {
      setSendingNote(false);
    }
  };

  const handleCopyCelebrationText = async () => {
    const text = `I did it! I just finished "${guide.guide_title}" on ShowOnce. Thank you for making this guide!`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNote(true);
      window.setTimeout(() => setCopiedNote(false), 2500);
    } catch {
      setCopiedNote(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:py-12">
      <div className="rounded-3xl border border-[#E7E2D8] bg-white p-6 text-center shadow-sm sm:p-10">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl bg-[#FFF1EE] text-[#E65A46]">
          <PartyPopper className="h-10 w-10" />
        </div>

        <p className="mt-5 text-base font-semibold text-[#1D5FD6]">
          {guide.guide_title}
          {guide.creator_name ? ` · ${guide.creator_name}` : ''}
        </p>

        <h1 className="mt-2 text-balance text-3xl font-bold text-[#17212F] sm:text-5xl">
          You did it!
        </h1>

        <p className="mx-auto mt-5 max-w-xl text-2xl font-medium leading-relaxed text-[#17212F]">
          {activeMessage}
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {guide.target_language !== 'Simple English' && (
            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                setIsSpeaking(false);
                setUseTargetLanguage((v) => !v);
              }}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#D5CEC2] bg-[#FAF8F4] px-4 py-2.5 text-base font-semibold text-[#17212F] hover:bg-[#EFECE5]"
            >
              <Languages className="h-5 w-5 text-[#1D5FD6]" />
              {useTargetLanguage
                ? `${targetMeta.nativeLabel} · Switch to English`
                : `English · Switch to ${targetMeta.nativeLabel}`}
            </button>
          )}

          {isSpeechSupported() && (
            <button
              type="button"
              onClick={handleReadAloud}
              className={`inline-flex min-h-[48px] items-center gap-2 rounded-2xl border-2 px-5 py-2.5 text-base font-bold transition-colors ${
                isSpeaking || isLoadingVoice
                  ? 'border-[#1D5FD6] bg-[#1D5FD6] text-white'
                  : 'border-[#1D5FD6] bg-[#EEF4FF] text-[#164EB5] hover:bg-[#DCE8FF]'
              }`}
            >
              {isLoadingVoice ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Volume2 className="h-5 w-5" />
              )}
              {isLoadingVoice
                ? 'Preparing Voice...'
                : isSpeaking
                  ? 'Stop Reading'
                  : 'Read Aloud'}
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleMusic}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#D5CEC2] bg-white px-4 py-2.5 text-base font-semibold text-[#17212F] hover:bg-[#FAF8F4]"
          >
            {isMusicMuted ? (
              <>
                <VolumeX className="h-5 w-5 text-[#4B5768]" />
                Music Muted
              </>
            ) : (
              <>
                <Music className="h-5 w-5 text-[#E65A46]" />
                {isPlayingMusic ? 'Playing Music' : 'Replay Music'}
              </>
            )}
          </button>
        </div>

        {/* Replay last 3 seconds of creator's video */}
        <div className="mt-8 rounded-2xl border border-[#EFECE5] bg-[#FAF8F4] p-5">
          <button
            type="button"
            onClick={handleReplayLastThreeSeconds}
            className="inline-flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-2xl border-2 border-[#1D5FD6] bg-white px-5 py-3 text-lg font-bold text-[#1D5FD6] transition-colors hover:bg-[#EEF4FF] sm:w-auto"
          >
            <Play className="h-5 w-5" />
            Replay Last 3 Seconds of Voice
          </button>

          {showReplayVideo && (
            <div className="mt-4 overflow-hidden rounded-2xl bg-black">
              <video
                ref={videoRef}
                src={guide.video_url}
                controls
                playsInline
                onLoadedMetadata={(e) => {
                  void seekAndPlayLastThree(e.currentTarget);
                }}
                className="mx-auto max-h-[280px] w-full object-contain"
              />
            </div>
          )}
        </div>

        {/* Cheerful "Send 'I Did It!'" action */}
        <div className="mt-6 rounded-2xl border border-[#F5B9B1] bg-[#FFF1EE] p-6">
          {!sentNote ? (
            <button
              type="button"
              disabled={sendingNote}
              onClick={() => void handleSendIDidIt()}
              className="inline-flex min-h-[58px] w-full items-center justify-center gap-3 rounded-2xl bg-[#E65A46] px-6 py-4 text-xl font-bold text-white shadow-sm transition-colors hover:bg-[#C94836] sm:w-auto"
            >
              <Send className="h-6 w-6" />
              Send &ldquo;I Did It!&rdquo;
              {guide.creator_name ? ` (${guide.creator_name})` : ''}
            </button>
          ) : (
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2.5 text-xl font-bold text-[#9F2D1E]">
                <Heart className="h-6 w-6 fill-[#E65A46] text-[#E65A46]" />
                <span>
                  Sent! {guide.creator_name || 'Your family'} will be so proud of
                  you!
                </span>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => void handleCopyCelebrationText()}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#E65A46] bg-white px-5 py-2.5 text-base font-semibold text-[#B93826] hover:bg-[#FAF8F4]"
                >
                  {copiedNote ? (
                    <>
                      <Check className="h-5 w-5" />
                      Copied message for text or WhatsApp!
                    </>
                  ) : (
                    <>
                      <Copy className="h-5 w-5" />
                      Copy &ldquo;I Did It!&rdquo; text message
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-4 border-t border-[#EFECE5] pt-6">
          <button
            type="button"
            onClick={onReplayGuide}
            className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl border border-[#D5CEC2] bg-white px-5 py-3 text-base font-semibold text-[#17212F] hover:bg-[#FAF8F4]"
          >
            <RotateCcw className="h-5 w-5" />
            Review Steps Again
          </button>

          <button
            type="button"
            onClick={onCreateAnother}
            className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-[#17212F] px-5 py-3 text-base font-semibold text-white hover:bg-[#273549]"
          >
            Create Another Guide
          </button>
        </div>
      </div>
    </div>
  );
};
