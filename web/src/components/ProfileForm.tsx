"use client";

import {
  EDUCATION_OPTIONS,
  INTEREST_SUGGESTIONS,
  LEARNING_LANG_OPTIONS,
  MAX_PHOTOS,
  NATIVE_LANG_OPTIONS,
  ZODIAC_OPTIONS,
  levelOptionsFor,
  profileCompleteness,
  type CountryCode,
  type MyProfile,
} from "@/lib/profile";
import { ChineseVariant, Intent } from "@/lib/types";
import { useState } from "react";
import { compressImageFile } from "@/lib/photoUpload";
import { VoiceIntroRecorder } from "@/components/VoiceIntroRecorder";
import ImageLightbox from "@/components/ImageLightbox";
import { useApp } from "@/lib/store";

function useFormLocale() {
  const { locale } = useApp();
  return locale === "en" ? "en" : "zh";
}

const intentOpts: { id: Intent; zh: string; en: string }[] = [
  { id: "language", zh: "语伴", en: "Language" },
  { id: "friends", zh: "交友", en: "Friends" },
  { id: "romance", zh: "缘分", en: "Dating" },
];

export function CompletenessBar({
  profile,
  verified,
}: {
  profile: MyProfile;
  verified: boolean;
}) {
  const lang = useFormLocale();
  const en = lang === "en";
  const { percent, missing } = profileCompleteness(profile, verified, lang);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-sm">
        <span className="font-medium">
          {en ? "Profile completeness" : "资料完善度"}
        </span>
        <span className="tabular-nums text-accent">{percent}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[var(--accent)] to-[var(--accent-2)] transition-all"
          style={{ width: `${percent}%` }}
        />
      </div>
      {missing.length > 0 && percent < 100 && (
        <p className="mt-1.5 text-[11px] text-muted">
          {en ? "Still missing: " : "还可完善："}
          {missing.slice(0, 4).join(en ? ", " : "、")}
          {missing.length > 4 ? (en ? "…" : "…") : ""}
        </p>
      )}
    </div>
  );
}

type Draft = MyProfile;

export function ProfileBasicsFields({
  value,
  onChange,
  locked,
}: {
  value: Draft;
  onChange: (p: Partial<Draft>) => void;
  locked?: boolean;
}) {
  const en = useFormLocale() === "en";
  const lockedHint = locked
    ? en
      ? "Locked after signup"
      : "注册后不可修改"
    : en
      ? "Cannot change later"
      : "之后不可修改";

  return (
    <div className="space-y-3">
      <Field label={en ? "Display name *" : "昵称 *"}>
        <input
          value={value.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder={en ? "What should people call you?" : "你希望别人怎么称呼你"}
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        />
      </Field>

      <Field
        label={en ? "Gender *" : "性别 *"}
        hint={
          locked
            ? lockedHint
            : en
              ? "Please choose carefully — cannot change later"
              : "请如实选择，之后不可修改"
        }
      >
        <div className="grid grid-cols-2 gap-2">
          {(["male", "female"] as const).map((g) => (
            <button
              key={g}
              type="button"
              disabled={locked}
              onClick={() => onChange({ gender: g })}
              className={`rounded-xl border py-2.5 text-sm disabled:opacity-60 ${
                value.gender === g
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line"
              }`}
            >
              {g === "male"
                ? en
                  ? "Male"
                  : "男 Male"
                : en
                  ? "Female"
                  : "女 Female"}
            </button>
          ))}
        </div>
      </Field>

      <Field
        label={en ? "Age *" : "年龄 *"}
        hint={
          locked
            ? en
              ? "Locked · increases each calendar year"
              : "已锁定 · 每年自动加一岁"
            : en
              ? "Required · locked after signup; increases each year"
              : "必填 · 注册后不可改，每年自动加一岁"
        }
      >
        <input
          type="number"
          inputMode="numeric"
          min={18}
          max={99}
          required
          disabled={locked}
          value={value.age ?? ""}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (!raw) {
              onChange({ age: null });
              return;
            }
            const n = Number(raw);
            onChange({ age: Number.isFinite(n) ? n : null });
          }}
          placeholder={en ? "18–99" : "18–99"}
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent disabled:opacity-60"
        />
      </Field>

      <Field label={en ? "Country / region *" : "国家 / 地区 *"} hint={lockedHint}>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ["US", en ? "🇺🇸 US" : "🇺🇸 美国"],
              ["CN", en ? "🇨🇳 China" : "🇨🇳 中国"],
              ["OTHER", en ? "🌍 Other" : "🌍 其他"],
            ] as [CountryCode, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              disabled={locked}
              onClick={() => onChange({ country: id })}
              className={`rounded-xl border py-2 text-sm disabled:opacity-60 ${
                value.country === id
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>

      <Field label={en ? "Looking for (multi-select)" : "意图（可多选）"}>
        <div className="flex flex-wrap gap-2">
          {intentOpts.map((i) => {
            const on = value.intents.includes(i.id);
            return (
              <button
                key={i.id}
                type="button"
                onClick={() =>
                  onChange({
                    intents: on
                      ? value.intents.filter((x) => x !== i.id)
                      : [...value.intents, i.id],
                  })
                }
                className={`rounded-full border px-3 py-1.5 text-sm ${
                  on
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-line"
                }`}
              >
                {en ? i.en : i.zh}
              </button>
            );
          })}
        </div>
      </Field>
    </div>
  );
}

export function ProfileAboutFields({
  value,
  onChange,
}: {
  value: Draft;
  onChange: (p: Partial<Draft>) => void;
}) {
  const en = useFormLocale() === "en";
  const toggleInterest = (t: string) => {
    const on = value.interests.includes(t);
    onChange({
      interests: on
        ? value.interests.filter((x) => x !== t)
        : [...value.interests, t].slice(0, 8),
    });
  };

  return (
    <div className="space-y-3">
      <ProfileLangFields value={value} onChange={onChange} />

      <Field label={en ? "City" : "城市"}>
        <input
          value={value.city}
          onChange={(e) => onChange({ city: e.target.value })}
          placeholder={en ? "e.g. Austin / Shanghai" : "如：上海 / Austin"}
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        />
      </Field>
      <Field label={en ? "Occupation" : "职业"}>
        <input
          value={value.occupation}
          onChange={(e) => onChange({ occupation: e.target.value })}
          placeholder={
            en ? "e.g. Product manager / Engineer" : "如：产品经理 / Software engineer"
          }
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        />
      </Field>
      <Field label={en ? "Education" : "学历"}>
        <select
          value={value.education}
          onChange={(e) => onChange({ education: e.target.value })}
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        >
          <option value="">{en ? "Optional" : "选填"}</option>
          {EDUCATION_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>
      <Field label={en ? "Zodiac" : "星座"}>
        <select
          value={value.zodiac}
          onChange={(e) => onChange({ zodiac: e.target.value })}
          className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        >
          <option value="">{en ? "Optional" : "选填"}</option>
          {ZODIAC_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>
      <Field label={en ? "About me" : "自我介绍"}>
        <textarea
          value={value.bio}
          onChange={(e) => onChange({ bio: e.target.value })}
          rows={3}
          placeholder={
            en
              ? "A few lines about you — English or Chinese is fine."
              : "用几句话介绍自己，中英都可以～"
          }
          className="w-full resize-none rounded-xl border border-line bg-surface-2 px-4 py-3 outline-none focus:border-accent"
        />
      </Field>
      <Field
        label={
          en ? "Voice hello (playable on Discover)" : "语音打招呼（发现页可播放）"
        }
      >
        <VoiceIntroRecorder value={value} onChange={onChange} />
      </Field>
      <Field label={en ? "Interests (up to 8)" : "爱好（最多 8 个）"}>
        <div className="flex flex-wrap gap-2">
          {INTEREST_SUGGESTIONS.map((t) => {
            const on = value.interests.includes(t);
            return (
              <button
                key={t}
                type="button"
                onClick={() => toggleInterest(t)}
                className={`rounded-full border px-3 py-1 text-sm ${
                  on
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-line"
                }`}
              >
                {t}
              </button>
            );
          })}
        </div>
      </Field>
    </div>
  );
}

export function ProfileLangFields({
  value,
  onChange,
}: {
  value: Draft;
  onChange: (p: Partial<Draft>) => void;
}) {
  const en = useFormLocale() === "en";
  const levels = levelOptionsFor(value.learningLang);

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface/60 p-3.5">
      <Field label={en ? "Native language *" : "母语 *"}>
        <div className="grid grid-cols-3 gap-2">
          {NATIVE_LANG_OPTIONS.map((lang) => (
            <button
              key={lang}
              type="button"
              onClick={() =>
                onChange({
                  nativeLang: lang === "其他 Other" ? "其他" : lang,
                  chineseVariants:
                    lang === "中文"
                      ? value.chineseVariants.length
                        ? value.chineseVariants
                        : ["mandarin"]
                      : [],
                })
              }
              className={`rounded-xl border py-2 text-sm ${
                (lang === "其他 Other"
                  ? value.nativeLang === "其他"
                  : value.nativeLang === lang)
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line"
              }`}
            >
              {lang}
            </button>
          ))}
        </div>
      </Field>

      {value.nativeLang === "中文" && (
        <Field
          label={en ? "Chinese variants (multi-select)" : "中文变体（可多选）"}
          hint={en ? "Select all you speak" : "会说的都勾上"}
        >
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["mandarin", "普通话 Mandarin"],
                ["cantonese", "粤语 Cantonese"],
              ] as [ChineseVariant, string][]
            ).map(([id, label]) => {
              const on = value.chineseVariants.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() =>
                    onChange({
                      chineseVariants: on
                        ? value.chineseVariants.filter((v) => v !== id)
                        : [...value.chineseVariants, id],
                    })
                  }
                  className={`rounded-xl border py-2 text-sm ${
                    on
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-line"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Field>
      )}

      <Field label={en ? "Learning *" : "在学语言 *"}>
        <div className="grid grid-cols-3 gap-2">
          {LEARNING_LANG_OPTIONS.map((lang) => (
            <button
              key={lang}
              type="button"
              onClick={() => {
                const next = lang === "其他 Other" ? "其他" : lang;
                const opts = levelOptionsFor(next);
                onChange({
                  learningLang: next,
                  level: opts.includes(value.level) ? value.level : "",
                });
              }}
              className={`rounded-xl border py-2 text-sm ${
                (lang === "其他 Other"
                  ? value.learningLang === "其他"
                  : value.learningLang === lang)
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line"
              }`}
            >
              {lang}
            </button>
          ))}
        </div>
      </Field>

      <Field
        label={en ? "Level *" : "语言级别 *"}
        hint={en ? "Your level in the language you’re learning" : "你在学语言的水平"}
      >
        <div className="flex flex-wrap gap-2">
          {levels.map((lv) => (
            <button
              key={lv}
              type="button"
              onClick={() => onChange({ level: lv })}
              className={`rounded-full border px-3 py-1.5 text-sm ${
                value.level === lv
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line"
              }`}
            >
              {lv}
            </button>
          ))}
        </div>
      </Field>
    </div>
  );
}

export function ProfilePhotoFields({
  value,
  onChange,
}: {
  value: Draft;
  onChange: (p: Partial<Draft>) => void;
}) {
  const en = useFormLocale() === "en";
  const [preview, setPreview] = useState<number | null>(null);
  const onPick = async (files: FileList | null) => {
    if (!files?.length) return;
    const room = MAX_PHOTOS - value.photos.length;
    const picked = Array.from(files).slice(0, room);
    const urls: string[] = [];
    for (const f of picked) {
      if (!f.type.startsWith("image/")) continue;
      if (f.size > 12 * 1024 * 1024) continue;
      try {
        urls.push(await compressImageFile(f));
      } catch {
        /* skip bad files */
      }
    }
    if (urls.length) onChange({ photos: [...value.photos, ...urls] });
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        {en
          ? `Your main photo (1st) must clearly show your face — no scenery, pets, or cartoons. Up to ${MAX_PHOTOS} photos, at least 1.`
          : `主图（第 1 张）须为清晰的本人真人照片，勿用风景、宠物或卡通图。最多 ${MAX_PHOTOS} 张，至少 1 张。`}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {value.photos.map((src, i) => (
          <div
            key={i}
            className="relative aspect-[3/4] overflow-hidden rounded-xl bg-surface-2"
          >
            <button
              type="button"
              onClick={() => setPreview(i)}
              className="absolute inset-0 cursor-zoom-in"
              aria-label={en ? "Enlarge photo" : "放大查看照片"}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt="" className="h-full w-full object-cover" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange({
                  photos: value.photos.filter((_, j) => j !== i),
                });
                if (preview === i) setPreview(null);
                else if (preview != null && preview > i) setPreview(preview - 1);
              }}
              className="absolute right-1 top-1 z-10 rounded-full bg-black/55 px-1.5 text-xs text-white"
            >
              ✕
            </button>
            {i === 0 && (
              <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/55 px-1.5 text-[10px] text-white">
                {en ? "Main" : "主图"}
              </span>
            )}
          </div>
        ))}
        {value.photos.length < MAX_PHOTOS && (
          <label className="flex aspect-[3/4] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-line text-sm text-muted">
            <span className="text-2xl">＋</span>
            {en ? "Add photo" : "添加照片"}
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                onPick(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
        )}
      </div>
      {preview != null && value.photos[preview] && (
        <ImageLightbox
          src={value.photos[preview]}
          images={value.photos}
          index={preview}
          onIndex={setPreview}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <label className="text-sm text-muted">{label}</label>
        {hint && <span className="text-[11px] text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}
