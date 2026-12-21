const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

type AudioSessionNavigator = Navigator & {
  audioSession?: { type: string };
};

function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * iPhone treats inline chat video as ambient sound, so the silent switch
 * mutes it. Claim a playback session on the tap that starts the video.
 */
export function enableAudiblePlayback() {
  if (typeof navigator === "undefined") return;
  const session = (navigator as AudioSessionNavigator).audioSession;
  if (session) session.type = "playback";
  if (!isIosDevice()) return;
  const wake = new Audio(SILENT_WAV);
  wake.play().catch(() => {});
}
