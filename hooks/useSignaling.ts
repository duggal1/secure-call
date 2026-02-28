"use client";

import { useEffect, useRef, useCallback } from "react";

export type SignalingMessage =
  | { type: "joined"; peerId: "A" | "B" }
  | { type: "peer-joined" }
  | { type: "peer-left" }
  | { type: "room-full" }
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "ice-candidate"; candidate: RTCIceCandidateInit | null }
  | { type: "error"; message: string };

type SendPayload =
  | { type: "join"; roomId: string }
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "ice-candidate"; candidate: RTCIceCandidateInit | null }
  | { type: "leave" };

interface UseSignalingOptions {
  url: string;
  roomId: string;
  onMessage: (msg: SignalingMessage) => void;
  onOpen?: () => void;
  onClose?: () => void;
}

export function useSignaling({
  url,
  roomId,
  onMessage,
  onOpen,
  onClose,
}: UseSignalingOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const onMessageRef = useRef(onMessage);
  const onOpenRef = useRef(onOpen);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onMessageRef.current = onMessage;
    onOpenRef.current = onOpen;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "join", roomId }));
      onOpenRef.current?.();
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as SignalingMessage;
        onMessageRef.current(msg);
      } catch {
        // ignore malformed
      }
    };

    ws.onclose = () => {
      onCloseRef.current?.();
    };

    ws.onerror = () => {
      ws.close();
    };

    return () => {
      ws.close();
    };
  }, [url, roomId]);

  const send = useCallback((payload: SendPayload) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  return { send };
}
