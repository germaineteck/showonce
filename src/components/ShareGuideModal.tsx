import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, Share2, X } from 'lucide-react';

interface ShareGuideModalProps {
  guideId: string;
  guideTitle: string;
  onClose: () => void;
}

export const ShareGuideModal: React.FC<ShareGuideModalProps> = ({
  guideId,
  guideTitle,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);

  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?guide=${encodeURIComponent(guideId)}`
      : `/?guide=${guideId}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback selection if clipboard API is restricted
      const input = document.getElementById(
        'share-guide-link-input'
      ) as HTMLInputElement | null;
      if (input) {
        input.select();
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#17212F]/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
    >
      <div className="w-full max-w-md rounded-3xl border border-[#E7E2D8] bg-white p-6 shadow-xl sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D5FD6]">
              <Share2 className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="share-modal-title"
                className="text-xl font-bold text-[#17212F]"
              >
                Share Guide
              </h2>
              <p className="text-sm text-[#4B5768]">{guideTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#E7E2D8] text-[#4B5768] transition-colors hover:bg-[#FAF8F4] hover:text-[#17212F]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-6 flex flex-col items-center rounded-2xl border border-[#EFECE5] bg-[#FAF8F4] p-6">
          <div className="rounded-2xl bg-white p-4 shadow-xs">
            <QRCodeSVG
              value={shareUrl}
              size={196}
              bgColor="#FFFFFF"
              fgColor="#17212F"
              level="M"
            />
          </div>
          <p className="mt-4 text-center text-sm font-medium text-[#4B5768]">
            Point a phone camera here to open this tap-along guide right away.
          </p>
        </div>

        <div className="mt-5">
          <label
            htmlFor="share-guide-link-input"
            className="mb-1.5 block text-sm font-semibold text-[#17212F]"
          >
            Or copy the guide link
          </label>
          <div className="flex items-stretch gap-2">
            <input
              id="share-guide-link-input"
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.target.select()}
              className="min-h-[48px] min-w-0 flex-1 rounded-xl border border-[#D5CEC2] bg-[#FAF8F4] px-3.5 text-sm text-[#17212F] focus:border-[#1D5FD6] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[48px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-[#1D5FD6] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#164EB5]"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4" />
                  Copied!
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  Copy Link
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
