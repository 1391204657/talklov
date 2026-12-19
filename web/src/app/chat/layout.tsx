import type { Metadata } from "next";
import { noIndexMetadata } from "@/lib/seo";
import ChatShell from "./ChatShell";

export const metadata: Metadata = {
  ...noIndexMetadata,
  title: { absolute: "聊天 · TalkLov" },
};

export default function ChatLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <ChatShell>{children}</ChatShell>;
}
