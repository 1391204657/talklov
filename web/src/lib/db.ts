"use client";

import type {
  RealtimeChannel,
  SupabaseClient,
} from "@supabase/supabase-js";
import { getSupabaseBrowser } from "./supabase/client";
import { ChatMessage, Profile } from "./types";
import { parseChineseVariants } from "./profile";
import { isFounderFrozen } from "./entitlements";
import { proxiedMediaList, proxiedMediaUrl } from "./mediaProxy";
import { isMessageRecalled } from "./messageRecall";
import { birthYearFromAge, resolveProfileAge } from "./age";
// birthYearFromAge used when first writing age via direct upsert fallback

// ---- Row shapes as stored in Postgres (snake_case) ----
export interface DbProfile {
  id: string;
  handle: string | null;
  name: string;
  age: number | null;
  birth_year?: number | null;
  gender: "male" | "female" | "other" | null;
  country: string | null;
  city: string | null;
  native_lang: string | null;
  learning_lang: string | null;
  level: string | null;
  intents: string[];
  interests: string[];
  bio: string | null;
  avatar_url: string | null;
  photos: string[] | null;
  occupation: string | null;
  education: string | null;
  zodiac: string | null;
  chinese_variant: string | null;
  photo_privacy: "public" | "loggedIn" | "verified";
  tier: "light" | "verified";
  verified: boolean;
  online: boolean;
  phone_e164: string | null;
  plan?: string | null;
  plan_expires_at?: string | null;
  is_founder?: boolean | null;
  founder_slot?: number | null;
  founder_last_active_at?: string | null;
  boost_until?: string | null;
  stripe_customer_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface DbMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: "text" | "voice" | "image" | "video";
  content: string | null;
  audio_url: string | null;
  media_url?: string | null;
  duration_sec: number | null;
  translation: string | null;
  flagged: boolean;
  created_at: string;
  recalled_at?: string | null;
}

function timeLabel(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

// ---- Mappers DB -> UI ----
export function toProfile(r: DbProfile): Profile {
  const raw = r.photos?.length ? r.photos : r.avatar_url ? [r.avatar_url] : [];
  const photos = proxiedMediaList(raw.filter(Boolean) as string[]);
  return {
    id: r.id,
    name: r.name || "用户",
    age: resolveProfileAge(r.birth_year, r.age),
    gender: (r.gender === "female" ? "female" : "male") as Profile["gender"],
    country: (r.country === "CN" ? "CN" : "US") as Profile["country"],
    city: r.city ?? "",
    photo: photos[0] ?? proxiedMediaUrl(r.avatar_url) ?? "",
    photos,
    nativeLang: r.native_lang ?? "",
    learningLang: r.learning_lang ?? "",
    level: r.level ?? "",
    intents: (r.intents ?? []) as Profile["intents"],
    interests: r.interests ?? [],
    bio: r.bio ?? "",
    verified: r.verified,
    online: r.online,
    photoPrivacy: r.photo_privacy,
    chineseVariants: parseChineseVariants(r.chinese_variant),
    plan: (r.plan as Profile["plan"]) || "free",
    isFounder: Boolean(r.is_founder),
    founderSlot: r.founder_slot ?? null,
    founderFrozen:
      Boolean(r.is_founder) && isFounderFrozen(r.founder_last_active_at),
  };
}

export function toChatMessage(r: DbMessage, myId: string): ChatMessage {
  if (isMessageRecalled(r)) {
    return {
      id: r.id,
      fromMe: r.sender_id === myId,
      kind: "text",
      text: "",
      time: timeLabel(r.created_at),
      createdAt: r.created_at,
      recalled: true,
    };
  }

  const fallbackImageUrl =
    r.kind === "text" &&
    r.content === "[图片]" &&
    typeof r.audio_url === "string" &&
    /^https?:\/\//i.test(r.audio_url)
      ? r.audio_url
      : null;

  const fallbackVideoUrl =
    r.kind === "text" &&
    r.content === "[视频]" &&
    typeof (r.media_url || r.audio_url) === "string" &&
    /^https?:\/\//i.test(String(r.media_url || r.audio_url))
      ? String(r.media_url || r.audio_url)
      : null;

  if (r.kind === "video" || fallbackVideoUrl) {
    const rawMedia = r.media_url ?? fallbackVideoUrl ?? undefined;
    return {
      id: r.id,
      fromMe: r.sender_id === myId,
      kind: "video",
      text: r.content ?? "[视频]",
      mediaUrl: rawMedia ? proxiedMediaUrl(rawMedia) : undefined,
      durationSec: r.duration_sec ?? undefined,
      time: timeLabel(r.created_at),
      createdAt: r.created_at,
      flagged: r.flagged,
    };
  }

  if (r.kind === "image" || fallbackImageUrl) {
    const rawMedia = r.media_url ?? fallbackImageUrl ?? undefined;
    return {
      id: r.id,
      fromMe: r.sender_id === myId,
      kind: "image",
      text: r.content ?? "[图片]",
      mediaUrl: rawMedia ? proxiedMediaUrl(rawMedia) : undefined,
      time: timeLabel(r.created_at),
      createdAt: r.created_at,
      flagged: r.flagged,
    };
  }

  return {
    id: r.id,
    fromMe: r.sender_id === myId,
    kind: r.kind,
    text: r.content ?? (r.kind === "voice" ? "[语音消息]" : ""),
    translation: r.translation ?? undefined,
    audioUrl: r.audio_url ? proxiedMediaUrl(r.audio_url) : undefined,
    mediaUrl: r.media_url ? proxiedMediaUrl(r.media_url) : undefined,
    durationSec: r.duration_sec ?? undefined,
    time: timeLabel(r.created_at),
    createdAt: r.created_at,
    flagged: r.flagged,
  };
}

function must(): SupabaseClient {
  const sb = getSupabaseBrowser();
  if (!sb) throw new Error("Supabase is not configured");
  return sb;
}

// ---- Auth helpers ----
export async function getCurrentUserId(): Promise<string | null> {
  const sb = getSupabaseBrowser();
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data.user?.id ?? null;
}

// ---- Profiles ----
/**
 * Discover list: prefer same-origin API (Vercel → Supabase) for all regions —
 * one code path; avoids flaky direct browser→supabase on some mobile networks.
 */
export async function fetchProfiles(): Promise<Profile[]> {
  if (typeof window !== "undefined") {
    try {
      const res = await fetch("/api/discover/profiles", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        const json = (await res.json()) as { profiles?: Profile[] };
        if (Array.isArray(json.profiles)) return json.profiles;
      }
    } catch (e) {
      console.warn("[fetchProfiles] API", e);
    }
  }

  // Fallback: direct Supabase (local / if API unavailable)
  const { data, error } = await must().rpc("list_profiles_public");
  if (!error && data) {
    return (data as unknown as DbProfile[]).map(toProfile);
  }
  const { data: rows, error: e2 } = await must()
    .from("profiles")
    .select(
      "id,handle,name,age,birth_year,gender,country,city,native_lang,learning_lang,level,intents,interests,bio,avatar_url,photos,occupation,education,zodiac,chinese_variant,photo_privacy,tier,verified,online,plan,plan_expires_at,is_founder,founder_slot,founder_last_active_at,boost_until,created_at,updated_at"
    )
    .order("online", { ascending: false });
  if (e2) throw e2;
  return (rows as unknown as DbProfile[]).map(toProfile);
}

const PROFILE_SELECT_SAFE =
  "id,handle,name,age,birth_year,gender,country,city,native_lang,learning_lang,level,intents,interests,bio,avatar_url,photos,occupation,education,zodiac,chinese_variant,photo_privacy,tier,verified,online,plan,plan_expires_at,is_founder,founder_slot,founder_last_active_at,boost_until,created_at,updated_at";

export async function fetchDbProfile(id: string): Promise<DbProfile | null> {
  const sb = must();
  // Prefer privacy RPC when photo columns are revoked on direct select.
  const { data: rpcData, error: rpcErr } = await sb.rpc("get_profile_public", {
    p_id: id,
  });
  if (!rpcErr && rpcData) {
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    return (row as DbProfile) ?? null;
  }
  const { data, error } = await sb
    .from("profiles")
    .select(PROFILE_SELECT_SAFE)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return (data as DbProfile) ?? null;
}

/** Own phone / stripe id — security definer RPC after privacy migration. */
export async function fetchMyProfileSecrets(): Promise<{
  phoneE164: string;
  stripeCustomerId: string | null;
}> {
  const { data, error } = await must().rpc("my_profile_secrets");
  if (error) {
    console.warn("[my_profile_secrets]", error.message);
    return { phoneE164: "", stripeCustomerId: null };
  }
  const row = Array.isArray(data) ? data[0] : data;
  return {
    phoneE164: (row?.phone_e164 as string) || "",
    stripeCustomerId: (row?.stripe_customer_id as string) || null,
  };
}

export async function isPhoneTaken(e164: string): Promise<boolean> {
  const { data, error } = await must().rpc("is_phone_taken", {
    p_phone: e164,
  });
  if (error) {
    console.warn("[is_phone_taken]", error.message);
    return false;
  }
  return Boolean(data);
}

export function dbToMyPartial(r: DbProfile) {
  const photos =
    r.photos?.length ? r.photos : r.avatar_url ? [r.avatar_url] : [];
  const live = resolveProfileAge(r.birth_year, r.age);
  const birthYear =
    r.birth_year != null && Number.isFinite(Number(r.birth_year))
      ? Number(r.birth_year)
      : live > 0
        ? birthYearFromAge(live)
        : null;
  return {
    name: r.name || "",
    gender: (r.gender === "female" ? "female" : "male") as "male" | "female",
    age: live > 0 ? live : null,
    birthYear,
    country: (r.country === "CN"
      ? "CN"
      : r.country === "US"
      ? "US"
      : "OTHER") as "US" | "CN" | "OTHER",
    city: r.city ?? "",
    occupation: r.occupation ?? "",
    education: r.education ?? "",
    zodiac: r.zodiac ?? "",
    bio: r.bio ?? "",
    interests: r.interests ?? [],
    photos,
    nativeLang: r.native_lang ?? "English",
    learningLang: r.learning_lang ?? "中文",
    level: r.level ?? "",
    phoneE164: r.phone_e164 ?? "",
    chineseVariants: parseChineseVariants(r.chinese_variant),
    intents: (r.intents ?? ["language"]) as (
      | "language"
      | "friends"
      | "romance"
    )[],
    photoPrivacy: r.photo_privacy,
    basicsLocked: Boolean(
      (r.birth_year || r.age) && r.gender && r.country
    ),
  };
}

export function myProfileToDbPatch(
  id: string,
  p: Partial<{
    name: string;
    gender: string;
    age: number | null;
    country: string;
    city: string;
    occupation: string;
    education: string;
    zodiac: string;
    bio: string;
    interests: string[];
    photos: string[];
    nativeLang: string;
    learningLang: string;
    level: string;
    phoneE164?: string;
    chineseVariants?: ("mandarin" | "cantonese")[];
    intents: string[];
    photoPrivacy: "public" | "loggedIn" | "verified";
  }>
): Partial<DbProfile> & { id: string } {
  const patch: Partial<DbProfile> & { id: string } = { id };
  if (p.name !== undefined) patch.name = p.name;
  if (p.gender !== undefined) patch.gender = p.gender as DbProfile["gender"];
  // Only write birth_year on first age set via this helper; the /api/profile/me
  // route owns locking + annual age refresh from birth_year.
  if (p.age !== undefined && p.age !== null) {
    patch.age = p.age;
    patch.birth_year = birthYearFromAge(p.age);
  }
  if (p.country !== undefined) patch.country = p.country;
  if (p.city !== undefined) patch.city = p.city;
  if (p.occupation !== undefined) patch.occupation = p.occupation;
  if (p.education !== undefined) patch.education = p.education;
  if (p.zodiac !== undefined) patch.zodiac = p.zodiac;
  if (p.bio !== undefined) patch.bio = p.bio;
  if (p.interests !== undefined) patch.interests = p.interests;
  if (p.photos !== undefined) {
    const remote = p.photos.filter((u) => !u.startsWith("data:"));
    // data: URLs stay local until Supabase Storage is wired; don't bloat Postgres.
    if (remote.length) {
      patch.photos = remote;
      patch.avatar_url = remote[0] ?? null;
    }
  }
  if (p.nativeLang !== undefined) patch.native_lang = p.nativeLang;
  if (p.learningLang !== undefined) patch.learning_lang = p.learningLang;
  if (p.level !== undefined) patch.level = p.level;
  if (p.phoneE164 !== undefined) {
    patch.phone_e164 = p.phoneE164 || null;
  }
  if (p.chineseVariants !== undefined) {
    patch.chinese_variant = p.chineseVariants.length
      ? p.chineseVariants.join(",")
      : null;
  }
  if (p.intents !== undefined) patch.intents = p.intents;
  if (p.photoPrivacy !== undefined) patch.photo_privacy = p.photoPrivacy;
  return patch;
}

export async function fetchProfile(id: string): Promise<Profile | null> {
  const looksUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      id
    );
  if (typeof window !== "undefined" && looksUuid) {
    try {
      const res = await fetch(`/api/profile/${id}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        const json = (await res.json()) as { profile?: Profile | null };
        if (json.profile) return json.profile;
      }
      if (res.status === 404) return null;
    } catch (e) {
      console.warn("[fetchProfile] API", e);
    }
  }

  const { data, error } = await must()
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data ? toProfile(data as DbProfile) : null;
}

export async function upsertMyProfile(
  patch: Partial<DbProfile> & { id: string }
): Promise<void> {
  const { error } = await must().from("profiles").upsert(patch);
  if (error) throw error;
}

// ---- Conversations & icebreakers (female-first opener flow) ----

/** Create/find a conversation and drop an opening message into the recipient queue. */
export async function sendIcebreaker(
  recipientId: string,
  text: string
): Promise<string> {
  const sb = must();
  const me = await getCurrentUserId();
  if (!me) throw new Error("not signed in");

  // Reuse the thread in either direction. A reverse row would show up twice.
  const { data: existingRows } = await sb
    .from("conversations")
    .select("id,status,last_message_at")
    .or(
      `and(initiator_id.eq.${me},recipient_id.eq.${recipientId}),and(initiator_id.eq.${recipientId},recipient_id.eq.${me})`
    )
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(5);

  const existing =
    existingRows?.find((row) => row.status === "accepted") ?? existingRows?.[0];
  let conversationId = existing?.id as string | undefined;
  if (!conversationId) {
    const { data, error } = await sb
      .from("conversations")
      .insert({ initiator_id: me, recipient_id: recipientId, status: "pending" })
      .select("id")
      .single();
    if (error) throw error;
    conversationId = data.id as string;
  }

  const { error: ibErr } = await sb.from("icebreakers").insert({
    conversation_id: conversationId,
    sender_id: me,
    recipient_id: recipientId,
    text,
    status: "pending",
  });
  if (ibErr) throw ibErr;

  return conversationId;
}

export interface PendingIcebreaker {
  id: string;
  conversationId: string;
  text: string;
  createdAt: string;
  sender: Profile;
}

/** Openers waiting for the current user to accept. */
export async function fetchPendingIcebreakers(): Promise<PendingIcebreaker[]> {
  if (typeof window !== "undefined") {
    try {
      const res = await fetch("/api/inbox", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        const json = (await res.json()) as {
          pending?: PendingIcebreaker[];
          pendingCount?: number;
        };
        const { setBackendPendingCount } = await import("./unreadBadge");
        setBackendPendingCount(json.pendingCount ?? json.pending?.length ?? 0);
        if (Array.isArray(json.pending)) return json.pending;
      }
    } catch (e) {
      console.warn("[fetchPendingIcebreakers] API", e);
    }
  }

  const sb = must();
  const me = await getCurrentUserId();
  if (!me) return [];

  const { data, error } = await sb
    .from("icebreakers")
    .select("id,conversation_id,text,created_at,sender_id")
    .eq("recipient_id", me)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  if (error) throw error;
  if (!data || data.length === 0) return [];

  const senderIds = [...new Set(data.map((d) => d.sender_id as string))];
  const { data: profs } = await sb
    .from("profiles")
    .select("*")
    .in("id", senderIds);
  const map = new Map<string, Profile>(
    (profs as DbProfile[] | null)?.map((p) => [p.id, toProfile(p)]) ?? []
  );

  return data.map((d) => ({
    id: d.id as string,
    conversationId: d.conversation_id as string,
    text: d.text as string,
    createdAt: d.created_at as string,
    sender:
      map.get(d.sender_id as string) ??
      ({ id: d.sender_id, name: "用户" } as Profile),
  }));
}

/** How many openers the current user has sent today (for the daily quota). */
export async function countOpenersToday(): Promise<number> {
  const sb = must();
  const me = await getCurrentUserId();
  if (!me) return 0;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const { count, error } = await sb
    .from("icebreakers")
    .select("id", { count: "exact", head: true })
    .eq("sender_id", me)
    .gte("created_at", start.toISOString());
  if (error) return 0;
  return count ?? 0;
}

export async function declineIcebreaker(icebreakerId: string): Promise<void> {
  const sb = must();
  const { data, error } = await sb
    .from("icebreakers")
    .update({ status: "declined" })
    .eq("id", icebreakerId)
    .select("conversation_id")
    .single();
  if (error) throw error;
  await sb
    .from("conversations")
    .update({ status: "declined" })
    .eq("id", data.conversation_id);
}

/** Fire `onChange` whenever the pending queue changes (new / updated openers). */
export function subscribePendingIcebreakers(
  myId: string,
  onChange: () => void
): () => void {
  const sb = getSupabaseBrowser();
  if (!sb) return () => {};
  const channel = sb
    .channel(`icebreakers:${myId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "icebreakers",
        filter: `recipient_id=eq.${myId}`,
      },
      () => onChange()
    )
    .subscribe();
  return () => {
    sb.removeChannel(channel);
  };
}

export interface ConversationSummary {
  conversationId: string;
  otherId: string;
  other: Profile;
  lastMessageAt: string | null;
}

/** Accepted conversations for the current user, most recent first. */
export async function fetchConversations(): Promise<ConversationSummary[]> {
  if (typeof window !== "undefined") {
    try {
      const res = await fetch("/api/inbox", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        const json = (await res.json()) as {
          conversations?: ConversationSummary[];
          pendingCount?: number;
          pending?: unknown[];
        };
        const { setBackendPendingCount } = await import("./unreadBadge");
        setBackendPendingCount(
          json.pendingCount ??
            (Array.isArray(json.pending) ? json.pending.length : 0)
        );
        if (Array.isArray(json.conversations)) return json.conversations;
      }
    } catch (e) {
      console.warn("[fetchConversations] API", e);
    }
  }

  const sb = must();
  const me = await getCurrentUserId();
  if (!me) return [];

  const { data, error } = await sb
    .from("conversations")
    .select("id,initiator_id,recipient_id,last_message_at")
    .eq("status", "accepted")
    .order("last_message_at", { ascending: false, nullsFirst: false });
  if (error) throw error;
  if (!data || data.length === 0) return [];

  const otherIds = data.map((c) =>
    c.initiator_id === me ? c.recipient_id : c.initiator_id
  ) as string[];
  const { data: profs } = await sb
    .from("profiles")
    .select("*")
    .in("id", [...new Set(otherIds)]);
  const map = new Map<string, Profile>(
    (profs as DbProfile[] | null)?.map((p) => [p.id, toProfile(p)]) ?? []
  );

  return data.map((c) => {
    const otherId = (
      c.initiator_id === me ? c.recipient_id : c.initiator_id
    ) as string;
    return {
      conversationId: c.id as string,
      otherId,
      other: map.get(otherId) ?? ({ id: otherId, name: "用户" } as Profile),
      lastMessageAt: (c.last_message_at as string) ?? null,
    };
  });
}

/** Recipient accepts an opener → conversation becomes 'accepted' and opener becomes first message. */
export async function acceptIcebreaker(icebreakerId: string): Promise<void> {
  // Must go through the server: browser RLS only allows inserting messages as yourself,
  // but the opener must appear as the original sender.
  const res = await fetch("/api/inbox/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify({ icebreakerId }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || "accept failed");
  }
}

/** Seed the accepted icebreaker into chat when an older accept left the thread empty. */
export async function ensureOpenerMessage(
  conversationId: string
): Promise<boolean> {
  try {
    const res = await fetch("/api/inbox/ensure-opener", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ conversationId }),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { seeded?: boolean };
    return Boolean(json.seeded);
  } catch {
    return false;
  }
}

/** Find a conversation between me and `otherId` (either direction). */
export async function resolveConversation(
  otherId: string
): Promise<{ id: string; status: string } | null> {
  if (typeof window !== "undefined") {
    try {
      const res = await fetch(
        `/api/chat/conversation?otherId=${encodeURIComponent(otherId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          conversation?: { id: string; status: string } | null;
        };
        return json.conversation ?? null;
      }
    } catch (e) {
      console.warn("[resolveConversation] API", e);
    }
  }

  const sb = must();
  const me = await getCurrentUserId();
  if (!me) return null;
  const { data, error } = await sb
    .from("conversations")
    .select("id,status,initiator_id,recipient_id,last_message_at")
    .or(
      `and(initiator_id.eq.${me},recipient_id.eq.${otherId}),and(initiator_id.eq.${otherId},recipient_id.eq.${me})`
    )
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(5);
  if (error) throw error;
  if (!data?.length) return null;
  const accepted = data.find((row) => row.status === "accepted");
  const row = accepted ?? data[0];
  return { id: row.id as string, status: row.status as string };
}

// ---- Messages + Realtime ----
export async function fetchMessages(
  conversationId: string,
  myId: string
): Promise<ChatMessage[]> {
  const { data, error } = await must()
    .from("messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data as DbMessage[]).map((m) => toChatMessage(m, myId));
}

export async function sendMessage(
  conversationId: string,
  msg: {
    kind?: "text" | "voice";
    content?: string;
    audioUrl?: string;
    durationSec?: number;
    translation?: string;
  }
): Promise<string> {
  const sb = must();
  const me = await getCurrentUserId();
  if (!me) throw new Error("not signed in");
  const { data, error } = await sb
    .from("messages")
    .insert({
      conversation_id: conversationId,
      sender_id: me,
      kind: msg.kind ?? "text",
      content: msg.content ?? null,
      audio_url: msg.audioUrl ?? null,
      duration_sec: msg.durationSec ?? null,
      translation: msg.translation ?? null,
    })
    .select("id")
    .single();
  if (error) throw error;
  return (data?.id as string) || "";
}

/** Subscribe to new messages in a conversation. Returns an unsubscribe fn. */
export function subscribeMessages(
  conversationId: string,
  myId: string,
  onInsert: (m: ChatMessage) => void,
  onUpdate?: (m: ChatMessage) => void
): () => void {
  const sb = getSupabaseBrowser();
  if (!sb) return () => {};

  const channel: RealtimeChannel = sb
    .channel(`messages:${conversationId}:${crypto.randomUUID()}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "messages",
        filter: `conversation_id=eq.${conversationId}`,
      },
      (payload) => onInsert(toChatMessage(payload.new as DbMessage, myId))
    )
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "messages",
        filter: `conversation_id=eq.${conversationId}`,
      },
      (payload) => onUpdate?.(toChatMessage(payload.new as DbMessage, myId))
    )
    .subscribe();

  return () => {
    sb.removeChannel(channel);
  };
}
