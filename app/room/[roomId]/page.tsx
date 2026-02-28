"use client";

import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  getRoomUrl,
  addCallRecord,
  formatDuration,
} from "@/lib/room";
import { useSignaling } from "@/hooks/useSignaling";
import { useWebRTC } from "@/hooks/useWebRTC";
import { BarVisualizer, type AgentState } from "@/components/ui/bar-visualizer";

function resolveSignalingUrl(): string {
  if (typeof window === "undefined") {
    return "ws://localhost:8080";
  }
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.hostname}:8080`;
}

async function routeToCommunicationOutput(audio: HTMLAudioElement): Promise<void> {
  if (!navigator.mediaDevices?.enumerateDevices) return;

  try {
    const outputs = await navigator.mediaDevices.enumerateDevices();
    const preferred = outputs.find(
      (device) =>
        device.kind === "audiooutput" &&
        /(communications|headset|headphone|earpiece|bluetooth)/i.test(device.label)
    );

    if (preferred) {
      await audio.setSinkId(preferred.deviceId);
    }
  } catch {
    // Ignore: setSinkId can be blocked by permissions/policies.
  }
}

type UIState =
  | "loading"
  | "waiting-peer"
  | "connecting"
  | "connected"
  | "ended"
  | "room-full"
  | "error";

export default function RoomPage() {
  const params = useParams<{ roomId?: string }>();
  const router = useRouter();
  const roomId = typeof params?.roomId === "string" ? params.roomId : "";
  const signalingUrl = useMemo(
    () => process.env.NEXT_PUBLIC_SIGNALING_URL ?? resolveSignalingUrl(),
    []
  );

  const [uiState, setUiState] = useState<UIState>("loading");
  const [copied, setCopied] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [isMuted, setIsMuted] = useState(false);

  const peerIdRef = useRef<"A" | "B" | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const callRecordedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const sendRef = useRef<ReturnType<typeof useSignaling>["send"] | null>(null);
  const pendingSignalsRef = useRef<
    Parameters<ReturnType<typeof useSignaling>["send"]>[0][]
  >([]);
  const peerJoinedPendingOfferRef = useRef(false);
  const queuedOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const queuedAnswerRef = useRef<RTCSessionDescriptionInit | null>(null);

  const sendSignal = useCallback(
    (payload: Parameters<ReturnType<typeof useSignaling>["send"]>[0]) => {
      if (!sendRef.current) {
        pendingSignalsRef.current.push(payload);
        return;
      }
      sendRef.current(payload);
    },
    []
  );

  const {
    callState,
    localStream,
    remoteStream,
    startAsInitiator,
    startAsJoiner,
    createOffer,
    handleOffer,
    handleAnswer,
    handleIceCandidate,
    hangUp,
  } = useWebRTC({
    onSendOffer: useCallback(
      (sdp) => sendSignal({ type: "offer", sdp }),
      [sendSignal]
    ),
    onSendAnswer: useCallback(
      (sdp) => sendSignal({ type: "answer", sdp }),
      [sendSignal]
    ),
    onSendIce: useCallback(
      (candidate) => sendSignal({ type: "ice-candidate", candidate }),
      [sendSignal]
    ),
  });

  const endCall = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (!callRecordedRef.current && roomId) {
      callRecordedRef.current = true;
      addCallRecord({
        roomId,
        startedAt: startTimeRef.current ?? Date.now(),
        endedAt: Date.now(),
        durationSeconds: startTimeRef.current
          ? Math.floor((Date.now() - startTimeRef.current) / 1000)
          : null,
      });
    }
    sendSignal({ type: "leave" });
    hangUp();
    setUiState("ended");
  }, [roomId, sendSignal, hangUp]);

  // ── Signaling ───────────────────────────────────────────────────────────────
  const { send } = useSignaling({
    url: signalingUrl,
    roomId,
    onMessage: useCallback(
      async (msg: Parameters<Parameters<typeof useSignaling>[0]["onMessage"]>[0]) => {
        if (msg.type === "joined") {
          console.log("[room] signaling joined", { peerId: msg.peerId, roomId });
          peerIdRef.current = msg.peerId;
          if (msg.peerId === "A") {
            await startAsInitiator();
          } else {
            await startAsJoiner();
          }
        } else if (msg.type === "peer-joined") {
          console.log("[room] signaling peer-joined", { roomId });
          setUiState("connecting");
          const offerSent = await createOffer();
          console.log("[room] createOffer result", { offerSent, roomId });
          peerJoinedPendingOfferRef.current = !offerSent;
        } else if (msg.type === "offer") {
          console.log("[room] signaling offer", { roomId });
          setUiState("connecting");
          if (callState === "idle" || callState === "requesting-mic") {
            queuedOfferRef.current = msg.sdp;
          } else {
            await handleOffer(msg.sdp);
          }
        } else if (msg.type === "answer") {
          console.log("[room] signaling answer", { roomId });
          if (callState === "idle" || callState === "requesting-mic") {
            queuedAnswerRef.current = msg.sdp;
          } else {
            await handleAnswer(msg.sdp);
          }
        } else if (msg.type === "ice-candidate") {
          console.log("[room] signaling ice-candidate", { roomId });
          await handleIceCandidate(msg.candidate);
        } else if (msg.type === "peer-left") {
          console.log("[room] signaling peer-left", { roomId });
          endCall();
        } else if (msg.type === "room-full") {
          console.log("[room] signaling room-full", { roomId });
          setUiState("room-full");
        } else if (msg.type === "error") {
          console.log("[room] signaling error", { roomId, message: msg.message });
          setUiState("error");
        }
      },
      [
        roomId,
        callState,
        startAsInitiator,
        startAsJoiner,
        createOffer,
        handleOffer,
        handleAnswer,
        handleIceCandidate,
        endCall,
      ]
    ),
    onOpen: useCallback(() => {
      setUiState("loading");
    }, []),
    onClose: useCallback(() => {
      if (uiState !== "ended" && uiState !== "room-full") {
        setUiState("error");
      }
    }, [uiState]),
  });

  useEffect(() => {
    sendRef.current = send;
    if (pendingSignalsRef.current.length > 0) {
      const queued = [...pendingSignalsRef.current];
      pendingSignalsRef.current = [];
      queued.forEach((payload) => send(payload));
    }
  }, [send]);

  // Sync WebRTC state → UI state
  useEffect(() => {
    if (callState === "waiting") queueMicrotask(() => setUiState("waiting-peer"));
    if (callState === "connecting") queueMicrotask(() => setUiState("connecting"));
    if (callState === "error") queueMicrotask(() => setUiState("error"));
    if (callState === "ended") queueMicrotask(() => setUiState("ended"));
    if (callState === "connected") {
      queueMicrotask(() => setUiState("connected"));
      if (!startTimeRef.current) {
        startTimeRef.current = Date.now();
        timerRef.current = setInterval(() => {
          setElapsed(Math.floor((Date.now() - startTimeRef.current!) / 1000));
        }, 1000);
      }
    }
  }, [callState]);

  useEffect(() => {
    if (callState !== "waiting") return;
    if (!peerJoinedPendingOfferRef.current) return;

    void (async () => {
      const offerSent = await createOffer();
      console.log("[room] deferred createOffer result", { offerSent, roomId });
      if (offerSent) {
        peerJoinedPendingOfferRef.current = false;
      }
    })();
  }, [callState, createOffer, roomId]);

  useEffect(() => {
    if (callState === "idle" || callState === "requesting-mic") return;

    if (queuedOfferRef.current) {
      const offer = queuedOfferRef.current;
      queuedOfferRef.current = null;
      void handleOffer(offer);
    }

    if (queuedAnswerRef.current) {
      const answer = queuedAnswerRef.current;
      queuedAnswerRef.current = null;
      void handleAnswer(answer);
    }
  }, [callState, handleOffer, handleAnswer]);

  // Remote audio element
  useEffect(() => {
    if (!remoteStream) return;
    if (!remoteAudioRef.current) {
      remoteAudioRef.current = new Audio();
      remoteAudioRef.current.autoplay = true;
      remoteAudioRef.current.setAttribute("playsinline", "true");
      remoteAudioRef.current.preload = "none";
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1;
      void routeToCommunicationOutput(remoteAudioRef.current);
    }
    remoteAudioRef.current.srcObject = remoteStream;
    void remoteAudioRef.current.play().catch(() => {
      // Mobile autoplay policies may delay playback until the next user gesture.
    });
  }, [remoteStream]);

  useEffect(() => {
    if (callState !== "connected") return;
    if (!remoteAudioRef.current) return;
    void remoteAudioRef.current.play().catch(() => {
      // Keep trying after state transitions on strict autoplay policies.
    });
  }, [callState]);

  // Mute toggle
  useEffect(() => {
    if (localStream) {
      localStream.getAudioTracks().forEach((t) => {
        t.enabled = !isMuted;
      });
    }
  }, [isMuted, localStream]);

  const handleCopyLink = useCallback(async () => {
    if (!roomId) return;
    try {
      await navigator.clipboard.writeText(getRoomUrl(roomId));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  }, [roomId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      remoteAudioRef.current?.pause();
      remoteAudioRef.current = null;
    };
  }, []);

  // ── BarVisualizer state mapping ─────────────────────────────────────────────
  const localBarState: AgentState =
    uiState === "connected" ? (isMuted ? "thinking" : "speaking") : "connecting";

  const remoteBarState: AgentState =
    uiState === "connected" ? "listening" : "connecting";

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <main className="min-h-svh bg-white flex flex-col select-none font-sans antialiased tracking-tight">
      {/* Top bar */}
      <header className="flex items-center justify-between px-6 pt-safe-top sm:px-8">
        <div className="pt-8 pb-7 flex items-center justify-between w-full border-b border-stone-100 max-w-4xl mx-auto">
          <div>
            <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500">
              Maria
            </p>
            <p className="text-[12px] font-light text-stone-600 mt-1 tabular-nums">
              {roomId ? `Room • ${roomId.slice(0, 8)}...` : "No conversation"}
            </p>
          </div>

          {/* Status pill */}
          <StatusPill uiState={uiState} elapsed={elapsed} />
        </div>
      </header>

      {/* Main audio area */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-14 gap-14 sm:px-8 sm:py-16">
        {uiState === "connected" && (
          <>
            {/* Remote visualizer */}
            <div className="flex flex-col items-center gap-4 w-full max-w-3xl">
              <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500">
                Your friend
              </p>
              <div className="w-full h-24 flex items-center justify-center">
                <BarVisualizer
                  state={remoteBarState}
                  barCount={20}
                  mediaStream={remoteStream ?? undefined}
                  centerAlign
                  className="w-full h-full"
                />
              </div>
            </div>

            {/* Divider */}
            <div className="w-full max-w-3xl border-t border-stone-100" />

            {/* Local visualizer */}
            <div className="flex flex-col items-center gap-4 w-full max-w-3xl">
              <p className="text-[11px] font-light tracking-[0.18em] uppercase text-stone-500">
                {isMuted ? "Muted" : "You"}
              </p>
              <div className="w-full h-20 flex items-center justify-center">
                <BarVisualizer
                  state={localBarState}
                  barCount={20}
                  mediaStream={localStream ?? undefined}
                  centerAlign
                  className="w-full h-full"
                />
              </div>
            </div>
          </>
        )}

        {/* Waiting / Connecting state */}
        {(uiState === "waiting-peer" || uiState === "connecting" || uiState === "loading") && (
          <div className="flex flex-col items-center gap-7 w-full max-w-sm">
            <PulsingDot />
            <div className="text-center">
              <p className="text-[17px] font-normal text-stone-900">
                {uiState === "loading"
                  ? "Getting things ready..."
                  : uiState === "connecting"
                  ? "Setting up your connection"
                  : "Waiting for your friend to join"}
              </p>
              <p className="text-[13px] font-normal text-stone-600 mt-2.5">
                {uiState === "waiting-peer"
                  ? "Share the link below to invite them—no sign-up needed"
                  : "Just a moment while we connect you"}
              </p>
            </div>

            {uiState === "waiting-peer" && (
              <button
                onClick={handleCopyLink}
                disabled={!roomId}
                className="w-full h-12 rounded-lg border border-stone-100 bg-white text-[14px] font-normal text-stone-800 transition-colors duration-200 hover:bg-stone-50 active:bg-stone-100 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copied ? "Link copied" : "Copy invite link"}
              </button>
            )}
          </div>
        )}

        {/* Ended state */}
        {uiState === "ended" && (
          <div className="flex flex-col items-center gap-7 w-full max-w-sm">
            <div className="text-center">
              <p className="text-[17px] font-normal text-stone-900">
                Conversation ended
              </p>
              <p className="text-[14px] font-light text-stone-600 mt-2 tabular-nums">
                {formatDuration(elapsed)}
              </p>
            </div>
            <button
              onClick={() => router.push("/")}
              className="w-full h-12 rounded-lg bg-stone-900 text-white text-[14px] font-normal transition-colors duration-200 hover:bg-stone-800 active:bg-stone-950 cursor-pointer"
            >
              Start a new conversation
            </button>
          </div>
        )}

        {/* Room full */}
        {uiState === "room-full" && (
          <div className="flex flex-col items-center gap-7 w-full max-w-sm text-center">
            <p className="text-[17px] font-normal text-stone-900">
              This room is full
            </p>
            <p className="text-[13px] font-normal text-stone-600">
              There are already two people enjoying a conversation here.
            </p>
            <button
              onClick={() => router.push("/")}
              className="w-full h-12 rounded-lg bg-stone-900 text-white text-[14px] font-normal transition-colors duration-200 hover:bg-stone-800 active:bg-stone-950 cursor-pointer"
            >
              Start a new conversation
            </button>
          </div>
        )}

        {/* Error state */}
        {uiState === "error" && (
          <div className="flex flex-col items-center gap-7 w-full max-w-sm text-center">
            <p className="text-[17px] font-normal text-stone-900">
              Connection interrupted
            </p>
            <p className="text-[13px] font-normal text-stone-600">
              Let's try reconnecting—check your internet connection and give it another go.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="w-full h-12 rounded-lg border border-stone-100 bg-white text-[14px] font-normal text-stone-800 transition-colors duration-200 hover:bg-stone-50 active:bg-stone-100 cursor-pointer"
            >
              Try again
            </button>
          </div>
        )}
      </div>

      {/* Bottom controls */}
      {(uiState === "connected" || uiState === "connecting" || uiState === "waiting-peer") && (
        <footer className="px-6 pb-safe-bottom pb-8 sm:px-8">
          <div className="border-t border-stone-100 pt-6 max-w-4xl mx-auto">
            <div className="flex flex-col sm:flex-row items-stretch gap-3">
              {/* Mute */}
              <button
                onClick={() => setIsMuted((m) => !m)}
                disabled={uiState !== "connected"}
                className={[
                  "flex-1 h-12 rounded-lg border text-[14px] font-normal transition-colors duration-200 cursor-pointer",
                  isMuted
                    ? "border-stone-900 text-stone-900 bg-stone-50 hover:bg-stone-100"
                    : "border-stone-100 text-stone-700 bg-white hover:bg-stone-50",
                  uiState !== "connected"
                    ? "opacity-30 cursor-not-allowed pointer-events-none"
                    : "active:bg-stone-100",
                ].join(" ")}
              >
                {isMuted ? "Unmute" : "Mute mic"}
              </button>

              {/* Copy link (in-call) */}
              {uiState === "waiting-peer" ? null : (
                <button
                  onClick={handleCopyLink}
                  disabled={!roomId}
                  className="flex-1 h-12 rounded-lg border border-stone-100 bg-white text-[14px] font-normal text-stone-700 transition-colors duration-200 hover:bg-stone-50 active:bg-stone-100 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {copied ? "Link copied" : "Share with friend"}
                </button>
              )}

              {/* End call */}
              <button
                onClick={endCall}
                className="flex-1 h-12 rounded-lg bg-stone-900 text-white text-[14px] font-normal transition-colors duration-200 hover:bg-stone-800 active:bg-stone-950 cursor-pointer"
              >
                End call
              </button>
            </div>
          </div>
        </footer>
      )}
    </main>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function StatusPill({ uiState, elapsed }: { uiState: UIState; elapsed: number }) {
  const config: Record<UIState, { dot: string; label: string }> = {
    loading: { dot: "bg-stone-400 animate-pulse", label: "Getting ready..." },
    "waiting-peer": { dot: "bg-stone-500 animate-pulse", label: "Waiting for friend" },
    connecting: { dot: "bg-stone-500 animate-pulse", label: "Connecting..." },
    connected: { dot: "bg-stone-700", label: formatDuration(elapsed) },
    ended: { dot: "bg-stone-400", label: "Ended" },
    "room-full": { dot: "bg-stone-700", label: "Full" },
    error: { dot: "bg-stone-700", label: "Connection issue" },
  };

  const { dot, label } = config[uiState];

  return (
    <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-stone-100 bg-stone-50">
      <div className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      <span className="text-[12px] font-light text-stone-700 tabular-nums">
        {label}
      </span>
    </div>
  );
}

function PulsingDot() {
  return (
    <div className="relative flex items-center justify-center w-16 h-16">
      <div className="absolute w-16 h-16 rounded-full border border-stone-100 animate-pulse opacity-60" />
      <div className="w-7 h-7 rounded-full border border-stone-300 bg-stone-50" />
    </div>
  );
}
