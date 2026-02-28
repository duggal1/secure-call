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

const SIGNALING_RECONNECT_GRACE_MS = 10 * 60 * 1000;
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 10_000;
const MAX_OUTBOX_SIZE = 512;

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
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectDeadlineRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const shouldReconnectRef = useRef(true);
  const outboxRef = useRef<SendPayload[]>([]);

  useEffect(() => {
    onMessageRef.current = onMessage;
    onOpenRef.current = onOpen;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    shouldReconnectRef.current = true;
    reconnectDeadlineRef.current = null;
    reconnectAttemptsRef.current = 0;
    outboxRef.current = [];

    const clearReconnectTimer = () => {
      if (!reconnectTimerRef.current) return;
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    };

    const flushOutbox = (ws: WebSocket) => {
      if (outboxRef.current.length === 0) return;
      const queued = [...outboxRef.current];
      outboxRef.current = [];

      queued.forEach((payload) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify(payload));
      });
    };

    const scheduleReconnect = () => {
      if (!shouldReconnectRef.current) return;

      const now = Date.now();
      if (reconnectDeadlineRef.current === null) {
        reconnectDeadlineRef.current = now + SIGNALING_RECONNECT_GRACE_MS;
      }

      const deadline = reconnectDeadlineRef.current;
      const remainingMs = deadline - now;
      if (remainingMs <= 0) {
        onCloseRef.current?.();
        return;
      }

      const attempt = reconnectAttemptsRef.current + 1;
      reconnectAttemptsRef.current = attempt;
      const proposedDelay = Math.min(
        RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1),
        RECONNECT_MAX_DELAY_MS
      );
      const delayMs = Math.min(proposedDelay, remainingMs);
      clearReconnectTimer();
      reconnectTimerRef.current = setTimeout(() => {
        connect();
      }, delayMs);
    };

    const connect = () => {
      if (!shouldReconnectRef.current) return;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptsRef.current = 0;
        reconnectDeadlineRef.current = null;
        ws.send(JSON.stringify({ type: "join", roomId }));
        flushOutbox(ws);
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
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!shouldReconnectRef.current) return;
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      shouldReconnectRef.current = false;
      clearReconnectTimer();
      reconnectDeadlineRef.current = null;
      reconnectAttemptsRef.current = 0;
      outboxRef.current = [];
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [url, roomId]);

  const send = useCallback((payload: SendPayload) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }

    if (payload.type === "leave") {
      return;
    }

    if (outboxRef.current.length >= MAX_OUTBOX_SIZE) {
      outboxRef.current.shift();
    }
    outboxRef.current.push(payload);
  }, []);

  return { send };
}
