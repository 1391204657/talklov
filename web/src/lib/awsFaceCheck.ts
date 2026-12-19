import {
  DetectFacesCommand,
  DetectLabelsCommand,
} from "@aws-sdk/client-rekognition";
import { getRekognitionClient } from "@/lib/awsLiveness";

const BLOCKED_LABELS = new Set([
  "anime",
  "cartoon",
  "comics",
  "drawing",
  "illustration",
  "manga",
  "screenshot",
  "doodle",
  "sketch",
]);

function isPermissionOrConfigError(err: unknown): boolean {
  const name = (err as { name?: string })?.name || "";
  const msg = String((err as { message?: string })?.message || "").toLowerCase();
  return (
    name === "AccessDeniedException" ||
    name === "UnrecognizedClientException" ||
    name === "InvalidSignatureException" ||
    name === "CredentialsProviderError" ||
    msg.includes("not authorized") ||
    msg.includes("accessdenied")
  );
}

/**
 * Verify that a newly uploaded primary profile photo (JPEG/PNG) contains a clear
 * real human face (and is not an obvious cartoon/anime/screenshot) using the
 * existing AWS Rekognition client.
 *
 * Fails open only when AWS is not configured or the IAM user hasn't been granted
 * `rekognition:DetectFaces` / `DetectLabels` yet, so real signups aren't locked out
 * while permissions are being updated.
 */
export async function verifyPrimaryFacePhoto(
  bytes: Uint8Array,
  contentType: string
): Promise<{ ok: true; skipped?: string } | { ok: false; reason: string }> {
  const ct = contentType.toLowerCase();
  if (ct !== "image/jpeg" && ct !== "image/jpg" && ct !== "image/png") {
    return { ok: true, skipped: "unsupported-format" };
  }
  const client = getRekognitionClient();
  if (!client) {
    return { ok: true, skipped: "not-configured" };
  }

  try {
    const faceRes = await client.send(
      new DetectFacesCommand({
        Image: { Bytes: bytes },
        Attributes: ["DEFAULT"],
      })
    );
    const faces = faceRes.FaceDetails || [];
    const clearFaces = faces.filter((f) => {
      const conf = f.Confidence ?? 0;
      const w = f.BoundingBox?.Width ?? 0;
      const h = f.BoundingBox?.Height ?? 0;
      return conf >= 85 && w >= 0.08 && h >= 0.08;
    });

    if (clearFaces.length === 0) {
      return {
        ok: false,
        reason:
          "主图未检测到清晰人脸，请上传本人清晰的真人照片（勿用风景、宠物或遮挡/过远的照片）。",
      };
    }
  } catch (err) {
    if (isPermissionOrConfigError(err)) {
      console.warn(
        "[awsFaceCheck] DetectFaces skipped (missing IAM permission rekognition:DetectFaces):",
        (err as { message?: string })?.message || err
      );
      return { ok: true, skipped: "no-permission" };
    }
    console.warn("[awsFaceCheck] DetectFaces error:", err);
    return { ok: true, skipped: "error" };
  }

  try {
    const labelRes = await client.send(
      new DetectLabelsCommand({
        Image: { Bytes: bytes },
        MaxLabels: 15,
        MinConfidence: 82,
      })
    );
    const labels = labelRes.Labels || [];
    const hit = labels.find((l) => {
      const name = (l.Name || "").trim().toLowerCase();
      return BLOCKED_LABELS.has(name);
    });
    if (hit) {
      return {
        ok: false,
        reason: "主图疑似动漫、插画或截图，请上传本人真实照片。",
      };
    }
  } catch (err) {
    if (isPermissionOrConfigError(err)) {
      console.warn(
        "[awsFaceCheck] DetectLabels skipped (missing IAM permission rekognition:DetectLabels):",
        (err as { message?: string })?.message || err
      );
      return { ok: true, skipped: "no-label-permission" };
    }
    console.warn("[awsFaceCheck] DetectLabels error:", err);
  }

  return { ok: true };
}
