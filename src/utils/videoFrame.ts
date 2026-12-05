export async function getVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const cleanup = () => {
      URL.revokeObjectURL(url);
    };

    const timer = window.setTimeout(() => {
      cleanup();
      resolve(0);
    }, 5000);

    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        clearTimeout(timer);
        const dur = video.duration;
        cleanup();
        resolve(dur);
        return;
      }
      // Handle WebM MediaRecorder files whose initial duration is Infinity
      if (video.duration === Infinity) {
        video.ontimeupdate = () => {
          video.ontimeupdate = null;
          clearTimeout(timer);
          const dur =
            Number.isFinite(video.duration) && video.duration > 0
              ? video.duration
              : 0;
          cleanup();
          resolve(dur);
        };
        video.currentTime = 1e7;
        return;
      }
      clearTimeout(timer);
      cleanup();
      resolve(0);
    };

    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve(0);
    };

    video.src = url;
  });
}

export async function extractKeyframeFromVideo(
  video: HTMLVideoElement,
  targetSec: number
): Promise<string> {
  // Wait until at least HAVE_CURRENT_DATA (readyState >= 2) so canvas never draws a black frame
  if (video.readyState < 2) {
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('canplay', onLoaded);
        video.removeEventListener('error', onErr);
        clearTimeout(timer);
        resolve();
      };
      const onErr = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('canplay', onLoaded);
        video.removeEventListener('error', onErr);
        clearTimeout(timer);
        reject(new Error('Could not decode video frame in browser.'));
      };
      const timer = window.setTimeout(() => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('canplay', onLoaded);
        video.removeEventListener('error', onErr);
        if (video.readyState >= 2) {
          resolve();
        } else {
          reject(new Error('Timed out waiting for video frame data.'));
        }
      }, 6000);

      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('canplay', onLoaded);
      video.addEventListener('error', onErr);
    });
  }

  const duration =
    Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : Math.max(targetSec + 1, 30);
  const safeTime = Math.max(
    0.05,
    Math.min(targetSec, Math.max(0.1, duration - 0.1))
  );

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', onSeeked);
      clearTimeout(timer);
      requestAnimationFrame(() => resolve());
    };
    const onSeeked = () => finish();
    const timer = window.setTimeout(finish, 4000);

    video.addEventListener('seeked', onSeeked);
    video.currentTime = safeTime;
  });

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error('Video dimensions unavailable in browser.');
  }

  const maxWidth = 900;
  const scale = vw > maxWidth ? maxWidth / vw : 1;
  const cw = Math.max(1, Math.round(vw * scale));
  const ch = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas for keyframe capture.');
  }
  ctx.drawImage(video, 0, 0, cw, ch);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export async function compressImageFile(
  file: File,
  maxWidth = 1280
): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error('Could not read the selected photo.'));
      el.src = url;
    });

    const scale =
      img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not prepare photo for verification.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
