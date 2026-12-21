/** Prepare a short chat video for direct upload. Keeps a 4s phone clip sendable. */

import { playableVideoBlob } from "@/lib/playableVideo";

export const CHAT_VIDEO_MAX_SEC = 30;
/** Phone clips of a few seconds often exceed 20MB; keep the original audio when they fit. */
export const CHAT_VIDEO_MAX_BYTES = 50 * 1024 * 1024;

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

type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
};

/**
 * Shrink only when the browser can copy both picture and sound.
 * Canvas re-encoding drops the audio track, so that path is not used.
 */
async function tryCompress(file: File, durationSec: number): Promise<Blob | null> {
  const mime = recorderMime();
  const probe = document.createElement("video") as CapturableVideo;
  if (!mime || typeof probe.captureStream !== "function") return null;

  const url = URL.createObjectURL(file);
  const video = document.createElement("video") as CapturableVideo;
  video.playsInline = true;
  video.setAttribute("playsinline", "true");
  // volume 0 keeps the speaker quiet; muted would silence the captured track.
  video.muted = false;
  video.volume = 0;
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("unreadable"));
    });
    try {
      await video.play();
    } catch {
      return null;
    }
    const stream = video.captureStream?.();
    if (!stream || stream.getAudioTracks().length === 0) {
      stream?.getTracks().forEach((t) => t.stop());
      return null;
    }

    const recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 1_200_000,
      audioBitsPerSecond: 128_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start(200);
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const wait = () => {
        if (video.ended || performance.now() - started > (durationSec + 1.5) * 1000) {
          resolve();
          return;
        }
        window.setTimeout(wait, 120);
      };
      wait();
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

  const playable = await playableVideoBlob(blob);
  if (playable !== blob) {
    blob = playable;
    contentType = "video/mp4";
  }

  return {
    blob,
    contentType,
    durationSec: Math.min(CHAT_VIDEO_MAX_SEC, Math.max(1, Math.round(durationSec))),
    previewUrl: URL.createObjectURL(blob),
  };
}
