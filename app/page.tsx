"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  createOrReuseActiveRoomId,
  getRoomUrl,
  getCallHistory,
  formatDuration,
  formatRelativeTime,
  type CallRecord,
} from "@/lib/room";

export default function HomePage() {
  const router = useRouter();
  const [history, setHistory] = useState<CallRecord[]>([]);
  const [copied, setCopied] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [pendingRoom, setPendingRoom] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHistory(getCallHistory());
  }, []);

  const handleCreate = useCallback(async () => {
    const roomId = createOrReuseActiveRoomId();
    const url = getRoomUrl(roomId);
    setPendingRoom(roomId);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked on some browsers, still navigate
    }
    router.push(`/room/${roomId}`);
  }, [router]);

  return (
    <main className="min-h-svh bg-white flex flex-col font-sans antialiased tracking-tight">
      {/* Header */}
      <header className="px-6 pt-safe-top pb-0 sm:px-8">
        <div className="pt-10 pb-8 border-b border-stone-100 max-w-4xl mx-auto w-full">
          <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500 mb-2">
            Maria
          </p>
          <h1 className="text-[22px] font-light tracking-tight text-stone-900">
            A warm place to connect
          </h1>
          <p className="text-[14px] font-normal text-stone-600 mt-2">
            Simple, private conversations—just you and the people who matter.
          </p>
        </div>
      </header>

      {/* Create Section */}
      <section className="px-6 pt-10 pb-8 sm:px-8">
        <div className="max-w-4xl mx-auto w-full">
        <button
          onClick={handleCreate}
          className="w-full h-14 rounded-lg bg-stone-900 text-white text-[14px] font-normal transition-colors duration-200 hover:bg-stone-800 active:bg-stone-950 cursor-pointer"
        >
          {copied ? "Link copied, joining room" : "Start a conversation"}
        </button>

        <p className="text-center text-[12px] font-light text-stone-600 mt-4">
          A private link is created and copied to your clipboard—ready to share with someone special
        </p>
        </div>
      </section>

      {/* Divider */}
      <div className="mx-6 sm:mx-8">
        <div className="max-w-4xl mx-auto border-t border-stone-100" />
      </div>

      {/* How it works */}
      <section className="px-6 pt-8 pb-8 sm:px-8">
        <div className="max-w-4xl mx-auto w-full">
        <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500 mb-5">
          How it works
        </p>
        <div className="space-y-6">
          {[
            ["1", "Create a room", "A cozy little space just for you and your friend"],
            ["2", "Share the link", "Send it however you like—text, email, or even carrier pigeon 🐦"],
            ["3", "Connect instantly", "They join, you connect. No accounts, no fuss—just real conversation."],
          ].map(([num, title, desc]) => (
            <div key={num} className="flex items-start gap-4">
              <div className="w-7 h-7 rounded-full border border-stone-100 flex items-center justify-center shrink-0 mt-0.5 bg-stone-50">
                <span className="text-[11px] font-light text-stone-700 tabular-nums">{num}</span>
              </div>
              <div>
                <p className="text-[15px] font-normal text-stone-900">{title}</p>
                <p className="text-[13px] font-normal text-stone-600 mt-1.5">{desc}</p>
              </div>
            </div>
          ))}
        </div>
        </div>
      </section>

      {/* Call History */}
      {history.length > 0 && (
        <>
          <div className="mx-6 sm:mx-8">
            <div className="max-w-4xl mx-auto border-t border-stone-100" />
          </div>
          <section className="px-6 pt-8 pb-10 sm:px-8">
            <div className="max-w-4xl mx-auto w-full">
            <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500 mb-5">
              Your conversations
            </p>
            <div className="space-y-2">
              {history.map((record) => (
                <div
                  key={`${record.roomId}-${record.startedAt}`}
                  className="flex items-center justify-between py-4 border border-stone-100 bg-white rounded-lg px-4 cursor-pointer transition-colors duration-200 hover:bg-stone-50 active:bg-stone-100"
                  onClick={() => router.push(`/room/${record.roomId}`)}
                >
                  <div>
                    <p className="text-[14px] font-normal text-stone-900 tabular-nums">
                      Conversation • {record.roomId.slice(0, 8)}…
                    </p>
                    <p className="text-[12px] font-light text-stone-600 mt-1">
                      {formatRelativeTime(record.startedAt)}
                    </p>
                  </div>
                  <div className="text-right">
                    {record.durationSeconds !== null ? (
                      <p className="text-[12px] font-light text-stone-700 tabular-nums">
                        {formatDuration(record.durationSeconds)}
                      </p>
                    ) : (
                      <p className="text-[11px] font-light text-stone-500">—</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
            </div>
          </section>
        </>
      )}

      {/* Footer */}
      <div className="mt-auto px-6 pb-safe-bottom pb-10 pt-6 sm:px-8">
        <p className="text-center text-[11px] font-light text-stone-500 max-w-4xl mx-auto">
          End-to-end encrypted · Private conversations · No data stored
        </p>
      </div>
    </main>
  );
}
