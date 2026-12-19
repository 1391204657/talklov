"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useApp } from "@/lib/store";

const EXEMPT_PREFIXES = ["/admin", "/diag", "/privacy", "/terms", "/safety", "/guides"];

/** Globally inside the app: unfinished signups must add a photo before continuing. */
export default function RequireProfilePhoto() {
  const pathname = usePathname() || "/";
  const { userId, profileSynced, registerOpen, myProfile, openProfileGap } =
    useApp();

  const photoCount = (myProfile.photos || []).filter((p) => p?.trim()).length;
  const isExempt =
    pathname === "/" || EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));

  useEffect(() => {
    if (isExempt || !profileSynced || !userId || registerOpen) return;
    if (photoCount > 0) return;
    openProfileGap();
  }, [isExempt, profileSynced, userId, registerOpen, photoCount, openProfileGap]);

  return null;
}
