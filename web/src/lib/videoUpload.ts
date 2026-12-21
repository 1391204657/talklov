/** Prepare a short chat video for direct upload. Keeps a 4s phone clip sendable. */

export const CHAT_VIDEO_MAX_SEC = 30;
export const CHAT_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
/** Re-encoding plays the clip in real time, so only shrink files that cannot upload. */

export type PreparedChatVideo = {
  blob: Blob;
  contentType: string;
  durationSec: number;
  previewUrl: string;
};

export function normalizeVideoType(file: { type?: string; name?: string }): string {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (
    raw === "video/mp4" ||
    raw === "video/webm" ||
    raw === "video/quicktime" ||
    raw === "video/3gpp" ||
    raw === "video/x-m4v"
  ) {
    return raw === "video/x-m4v" ? "video/mp4" : raw;
  }
  const name = file.name || "";
  if (/\.webm$/i.test(name)) return "video/webm";
  if (/\.mov$/i.test(name)) return "video/quicktime";
  if (/\.3gp$/i.test(name)) return "video/3gpp";
  return "video/mp4";
}

export function videoExt(contentType: string): string {
  if (contentType === "video/webm") return "webm";
  if (contentType === "video/quicktime") return "mov";
  if (contentType === "video/3gpp") return "3gp";
  return "mp4";
}

function loadVideo(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "true");
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("timeout"));
    }, 8000);
    const cleanup = () => {
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
    };
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        cleanup();
        resolve(video);
        return;
      }
      // iOS reports Infinity until the playhead is moved.
      video.currentTime = 1e101;
      video.onseeked = () => {
        cleanup();
        video.onseeked = null;
        resolve(video);
      };
    };
    video.onerror = () => {
      cleanup();
      reject(new Error("unreadable"));
    };
    video.src = src;
  });
}

async function readDuration(file: Blob): Promise<number> {
  const url = URL.createObjectURL(file);
  try {
    const video = await loadVideo(url);
    const duration = Number(video.duration);
    video.src = "";
    if (!Number.isFinite(duration) || duration <= 0) return 1;
    return duration;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function recorderMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/** Best-effort shrink. Returns null when the browser cannot re-encode. */
async function tryCompress(file: File, durationSec: number): Promise<Blob | null> {
  const mime = recorderMime();
  const canvas = document.createElement("canvas");
  if (
    !mime ||
    typeof canvas.captureStream !== "function" ||
    typeof HTMLCanvasElement === "undefined"
  ) {
    return null;
  }

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "true");
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("unreadable"));
    });
    const srcW = video.videoWidth || 640;
    const srcH = video.videoHeight || 360;
    const scale = Math.min(1, 720 / Math.max(srcW, srcH));
    canvas.width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((srcH * scale) / 2) * 2);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 900_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start(200);
    await video.play();
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const draw = () => {
        if (video.ended || performance.now() - started > (durationSec + 1.5) * 1000) {
          resolve();
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        requestAnimationFrame(draw);
      };
      draw();
    });
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    if (!chunks.length) return null;
    const type = mime.split(";")[0];
    return new Blob(chunks, { type });
  } catch {
    return null;
  } finally {
    video.pause();
    video.src = "";
    URL.revokeObjectURL(url);
  }
}

export async function prepareChatVideo(file: File): Promise<PreparedChatVideo> {
  const durationSec = await readDuration(file);
  if (durationSec > CHAT_VIDEO_MAX_SEC + 0.5) {
    throw new Error("too-long");
  }

  let blob: Blob = file;
  let contentType = normalizeVideoType(file);
  if (file.size > CHAT_VIDEO_MAX_BYTES) {
    const compressed = await tryCompress(file, durationSec);
    if (
      compressed &&
      compressed.size > 1024 &&
      compressed.size < file.size &&
      compressed.size <= CHAT_VIDEO_MAX_BYTES
    ) {
      blob = compressed;
      contentType = (compressed.type || "video/mp4").split(";")[0];
    }
  }
  if (blob.size > CHAT_VIDEO_MAX_BYTES) throw new Error("too-large");
  if (blob.size < 32) throw new Error("empty");

  return {
    blob,
    contentType,
    durationSec: Math.min(CHAT_VIDEO_MAX_SEC, Math.max(1, Math.round(durationSec))),
    previewUrl: URL.createObjectURL(blob),
  };
}
