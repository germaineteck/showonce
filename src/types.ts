export type TargetLanguage =
  | 'Mandarin Chinese'
  | 'Malay'
  | 'Tamil'
  | 'Simple English';

export const TARGET_LANGUAGES: TargetLanguage[] = [
  'Mandarin Chinese',
  'Malay',
  'Tamil',
  'Simple English',
];

export const LANGUAGE_META: Record<
  TargetLanguage,
  {
    label: string;
    nativeLabel: string;
    shortLabel: string;
    bcp47: string;
    sampleGreeting: string;
  }
> = {
  'Mandarin Chinese': {
    label: 'Mandarin Chinese',
    nativeLabel: '中文',
    shortLabel: '中文',
    bcp47: 'zh-CN',
    sampleGreeting: '一步一步跟着做就好',
  },
  Malay: {
    label: 'Malay',
    nativeLabel: 'Bahasa Melayu',
    shortLabel: 'Melayu',
    bcp47: 'ms-MY',
    sampleGreeting: 'Ikut langkah demi langkah dengan tenang',
  },
  Tamil: {
    label: 'Tamil',
    nativeLabel: 'தமிழ்',
    shortLabel: 'தமிழ்',
    bcp47: 'ta-IN',
    sampleGreeting: 'ஒவ்வொரு படியாக மெதுவாக செய்யலாம்',
  },
  'Simple English': {
    label: 'Simple English',
    nativeLabel: 'Simple English',
    shortLabel: 'Simple EN',
    bcp47: 'en-US',
    sampleGreeting: 'Take your time, one tap at a time',
  },
};

export type BoundingBox = [number, number, number, number]; // [ymin, xmin, ymax, xmax] 0..1000

export interface GuideStep {
  step_number: number;
  start_sec: number;
  end_sec: number;
  target_button: string;
  instruction_en: string;
  instruction_translated: string;
  warning?: string;
  keyframeDataUrl?: string;
  bbox?: BoundingBox | null;
}

export interface VoiceProfile {
  voice_name: 'Zephyr' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';
  voice_style_description: string;
  summary_label?: string;
}

export interface TapAlongGuide {
  id: string;
  guide_title: string;
  closing_encouragement: string;
  closing_encouragement_translated?: string;
  target_language: TargetLanguage;
  creator_name?: string;
  video_url: string;
  video_duration_sec?: number;
  created_at: string;
  celebrations_count?: number;
  voice_profile?: VoiceProfile;
  steps: GuideStep[];
}

export interface GuideSummary {
  id: string;
  guide_title: string;
  creator_name?: string;
  target_language: TargetLanguage;
  steps_count: number;
  created_at: string;
}

export interface ScreenCheckResult {
  detected_step_number: number;
  is_on_track: boolean;
  encouragement_message: string;
  encouragement_message_en?: string;
  exact_next_action: string;
  exact_next_action_en?: string;
  highlight_bbox?: BoundingBox | null;
  highlight_label?: string;
  highlight_label_en?: string;
}
