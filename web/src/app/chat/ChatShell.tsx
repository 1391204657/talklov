"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Full-viewport chat container locked to the live visualViewport so the bottom
 * composer never gets pushed off-screen on Android Edge/Chrome standalone PWAs
 * or covered by the soft keyboard / iOS Safari toolbars.
 */
export default function ChatShell({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sync = () => {
      const el = ref.current;
      if (!el) return;
      const vv = window.visualViewport;
      const h = vv
        ? Math.max(240, Math.round(vv.height))
        : Math.max(240, Math.round(window.innerHeight));
      const top = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      el.style.height = `${h}px`;
      el.style.maxHeight = `${h}px`;
      el.style.top = `${top}px`;
    };
    sync();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", sync);
    vv?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    return () => {
      vv?.removeEventListener("resize", sync);
      vv?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
    };
  }, []);

  return (
    <div
      ref={ref}
      className="app-shell fixed inset-x-0 top-0 z-10 flex flex-col overflow-hidden overscroll-none bg-background text-foreground"
      style={{
        position: "fixed",
        minHeight: 0,
        height: "100%",
        maxHeight: "100%",
        paddingTop: "env(safe-area-inset-top)",
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
