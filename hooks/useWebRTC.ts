"use client";

import { useEffect, useRef, useState, useCallback } from "react";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  {
    urls: "turn:openrelay.metered.ca:80",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];
const DISCONNECT_GRACE_MS = 10 * 60 * 1000;

interface ChromiumAudioTrackConstraints extends MediaTrackConstraints {
  googEchoCancellation?: boolean;
  googEchoCancellation2?: boolean;
  googNoiseSuppression?: boolean;
  googAutoGainControl?: boolean;
  googHighpassFilter?: boolean;
  googTypingNoiseDetection?: boolean;
  googAudioMirroring?: boolean;
}

function buildPreferredAudioConstraints(): ChromiumAudioTrackConstraints {
  const supported = navigator.mediaDevices.getSupportedConstraints();

  return {
    ...(supported.echoCancellation ? { echoCancellation: { ideal: true } } : {}),
    ...(supported.noiseSuppression ? { noiseSuppression: { ideal: true } } : {}),
    ...(supported.autoGainControl ? { autoGainControl: { ideal: true } } : {}),
    ...(supported.sampleRate ? { sampleRate: { ideal: 48000 } } : {}),
    ...(supported.sampleSize ? { sampleSize: { ideal: 16 } } : {}),
    ...(supported.channelCount ? { channelCount: { ideal: 1, max: 1 } } : {}),
    googEchoCancellation: true,
    googEchoCancellation2: true,
    googNoiseSuppression: true,
    googAutoGainControl: true,
    googHighpassFilter: true,
    googTypingNoiseDetection: true,
    googAudioMirroring: false,
  };
}

function buildStrictAudioConstraints(): MediaTrackConstraints {
  const supported = navigator.mediaDevices.getSupportedConstraints();

  return {
    ...(supported.echoCancellation ? { echoCancellation: { exact: true } } : {}),
    ...(supported.noiseSuppression ? { noiseSuppression: { exact: true } } : {}),
    ...(supported.autoGainControl ? { autoGainControl: { exact: true } } : {}),
    ...(supported.channelCount ? { channelCount: { ideal: 1, max: 1 } } : {}),
    ...(supported.sampleRate ? { sampleRate: { ideal: 48000 } } : {}),
    ...(supported.sampleSize ? { sampleSize: { ideal: 16 } } : {}),
  };
}

async function tuneInputTrack(track: MediaStreamTrack): Promise<void> {
  const supported = navigator.mediaDevices.getSupportedConstraints();
  const constraints: MediaTrackConstraints = {
    ...(supported.echoCancellation ? { echoCancellation: true } : {}),
    ...(supported.noiseSuppression ? { noiseSuppression: true } : {}),
    ...(supported.autoGainControl ? { autoGainControl: true } : {}),
    ...(supported.channelCount ? { channelCount: 1 } : {}),
    ...(supported.sampleRate ? { sampleRate: 48000 } : {}),
    ...(supported.sampleSize ? { sampleSize: 16 } : {}),
  };

  try {
    await track.applyConstraints(constraints);
  } catch {
    // Some browsers reject constraint updates after capture; ignore and continue.
  }
}

async function getUserAudio(): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    {
      audio: buildStrictAudioConstraints(),
      video: false,
    },
    {
      audio: buildPreferredAudioConstraints(),
      video: false,
    },
    {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    },
    { audio: true, video: false },
  ];

  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      await Promise.all(stream.getAudioTracks().map((track) => tuneInputTrack(track)));
      return stream;
    } catch {
      // try next
    }
  }
  throw new Error("Microphone access denied or unavailable");
}

function applyLocalAudioHints(stream: MediaStream): void {
  stream.getAudioTracks().forEach((track) => {
    track.contentHint = "speech";
  });
}

function prioritizeOpusCodec(pc: RTCPeerConnection): void {
  const transceiver = pc
    .getTransceivers()
    .find((item) => item.sender.track?.kind === "audio");

  if (!transceiver?.setCodecPreferences) {
    return;
  }

  const capabilities = RTCRtpSender.getCapabilities?.("audio");
  if (!capabilities) {
    return;
  }

  const opus = capabilities.codecs.filter((codec) =>
    codec.mimeType.toLowerCase().includes("opus")
  );
  if (opus.length === 0) {
    return;
  }

  const rest = capabilities.codecs.filter(
    (codec) => !codec.mimeType.toLowerCase().includes("opus")
  );
  transceiver.setCodecPreferences([...opus, ...rest]);
}

function tuneInboundReceiver(receiver: RTCRtpReceiver): void {
  receiver.jitterBufferTarget = 0.05;
  Reflect.set(receiver, "playoutDelayHint", 0.04);
}

async function configureOutboundAudioSender(pc: RTCPeerConnection): Promise<void> {
  const sender = pc.getSenders().find((item) => item.track?.kind === "audio");
  if (!sender) {
    return;
  }

  const params = sender.getParameters();
  const currentEncodings = params.encodings ?? [];
  const primary = currentEncodings[0] ?? {};
  params.encodings = [{ ...primary, maxBitrate: 96_000 }, ...currentEncodings.slice(1)];

  try {
    await sender.setParameters(params);
  } catch {
    // Safe fallback: unsupported parameter mutation on some engines.
  }
}

export type CallState =
  | "idle"
  | "requesting-mic"
  | "waiting"
  | "connecting"
  | "connected"
  | "ended"
  | "error";

interface UseWebRTCOptions {
  onSendOffer: (sdp: RTCSessionDescriptionInit) => void;
  onSendAnswer: (sdp: RTCSessionDescriptionInit) => void;
  onSendIce: (candidate: RTCIceCandidateInit | null) => void;
}

export function useWebRTC({ onSendOffer, onSendAnswer, onSendIce }: UseWebRTCOptions) {
  const [callState, setCallState] = useState<CallState>("idle");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const connectedRef = useRef(false); // guard against double-fire
  const pendingIceCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingIceEndRef = useRef(false);
  const preConnectionIceCandidatesRef = useRef<(RTCIceCandidateInit | null)[]>([]);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDisconnectTimer = useCallback(() => {
    if (!disconnectTimerRef.current) return;
    clearTimeout(disconnectTimerRef.current);
    disconnectTimerRef.current = null;
  }, []);

  const startDisconnectGracePeriod = useCallback(() => {
    if (disconnectTimerRef.current) return;

    setCallState((prev) => (prev === "connected" ? "connecting" : prev));
    disconnectTimerRef.current = setTimeout(() => {
      disconnectTimerRef.current = null;
      setCallState("ended");
    }, DISCONNECT_GRACE_MS);
  }, []);

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription) return;

    const pending = [...pendingIceCandidatesRef.current];
    pendingIceCandidatesRef.current = [];

    for (const candidate of pending) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Safe to ignore invalid or obsolete candidates.
      }
    }

    if (pendingIceEndRef.current) {
      pendingIceEndRef.current = false;
      try {
        await pc.addIceCandidate(null);
      } catch {
        // Safe to ignore if end-of-candidates is unsupported.
      }
    }
  }, []);

  const createPeerConnection = useCallback((): RTCPeerConnection => {
    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      iceTransportPolicy: "all",
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
      iceCandidatePoolSize: 6,
    });

    pc.onicecandidate = (event) => {
      onSendIce(event.candidate ? event.candidate.toJSON() : null);
    };

    // PRIMARY: connectionState — Chrome 72+, Firefox 65+, Safari 15.4+
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      console.log("[webrtc] connectionState →", s);
      if (s === "connected") {
        clearDisconnectTimer();
        if (!connectedRef.current) {
          connectedRef.current = true;
        }
        setCallState("connected");
      } else if (s === "failed") {
        try {
          pc.restartIce();
        } catch {
          // Some browsers may reject restartIce in this state.
        }
        startDisconnectGracePeriod();
      } else if (s === "disconnected") {
        startDisconnectGracePeriod();
      } else if (s === "closed") {
        clearDisconnectTimer();
        setCallState("ended");
      }
    };

    // FALLBACK: iceConnectionState — older Chrome, Firefox, all Safari < 15.4
    // Some browsers only reliably fire this, not onconnectionstatechange
    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      console.log("[webrtc] iceConnectionState →", s);
      if (s === "connected" || s === "completed") {
        clearDisconnectTimer();
        if (!connectedRef.current) {
          connectedRef.current = true;
        }
        setCallState("connected");
      } else if (s === "failed") {
        try {
          pc.restartIce();
        } catch {
          // Some browsers may reject restartIce in this state.
        }
        startDisconnectGracePeriod();
      } else if (s === "disconnected") {
        startDisconnectGracePeriod();
      } else if (s === "closed") {
        clearDisconnectTimer();
        setCallState("ended");
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStream(stream);

      const receiver = pc.getReceivers().find((item) => item.track?.id === event.track.id);
      if (receiver) {
        tuneInboundReceiver(receiver);
      }
    };

    return pc;
  }, [onSendIce, clearDisconnectTimer, startDisconnectGracePeriod]);

  const requestMic = useCallback(async (): Promise<MediaStream | null> => {
    setCallState("requesting-mic");
    try {
      const stream = await getUserAudio();
      applyLocalAudioHints(stream);
      localStreamRef.current = stream;
      setLocalStream(stream);
      return stream;
    } catch {
      setCallState("error");
      return null;
    }
  }, []);

  const startAsInitiator = useCallback(async () => {
    if (pcRef.current) return; // guard StrictMode double-call
    const stream = await requestMic();
    if (!stream) return;
    connectedRef.current = false;
    const pc = createPeerConnection();
    pcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    if (preConnectionIceCandidatesRef.current.length > 0) {
      preConnectionIceCandidatesRef.current.forEach((candidate) => {
        if (candidate) {
          pendingIceCandidatesRef.current.push(candidate);
        } else {
          pendingIceEndRef.current = true;
        }
      });
      preConnectionIceCandidatesRef.current = [];
    }
    prioritizeOpusCodec(pc);
    void configureOutboundAudioSender(pc);
    setCallState("waiting");
  }, [requestMic, createPeerConnection]);

  const startAsJoiner = useCallback(async () => {
    if (pcRef.current) return; // guard StrictMode double-call
    const stream = await requestMic();
    if (!stream) return;
    connectedRef.current = false;
    const pc = createPeerConnection();
    pcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    if (preConnectionIceCandidatesRef.current.length > 0) {
      preConnectionIceCandidatesRef.current.forEach((candidate) => {
        if (candidate) {
          pendingIceCandidatesRef.current.push(candidate);
        } else {
          pendingIceEndRef.current = true;
        }
      });
      preConnectionIceCandidatesRef.current = [];
    }
    prioritizeOpusCodec(pc);
    void configureOutboundAudioSender(pc);
    setCallState("connecting");
  }, [requestMic, createPeerConnection]);

  const createOffer = useCallback(async (): Promise<boolean> => {
    const pc = pcRef.current;
    if (!pc) return false;

    try {
      setCallState("connecting");
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      if (!offer.sdp) return false;

      onSendOffer({ type: offer.type, sdp: offer.sdp });
      return true;
    } catch {
      setCallState("error");
      return false;
    }
  }, [onSendOffer]);

  const handleOffer = useCallback(
    async (sdp: RTCSessionDescriptionInit) => {
      const pc = pcRef.current;
      if (!pc) return;

      try {
        if (pc.signalingState !== "stable") {
          await pc.setLocalDescription({ type: "rollback" });
        }

        await pc.setRemoteDescription(sdp);
        await flushPendingIce(pc);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (!answer.sdp) return;
        onSendAnswer({ type: answer.type, sdp: answer.sdp });
      } catch {
        setCallState("error");
      }
    },
    [onSendAnswer, flushPendingIce]
  );

  const handleAnswer = useCallback(async (sdp: RTCSessionDescriptionInit) => {
    const pc = pcRef.current;
    if (!pc) return;
    try {
      await pc.setRemoteDescription(sdp);
      await flushPendingIce(pc);
    } catch {
      setCallState("error");
    }
  }, [flushPendingIce]);

  const handleIceCandidate = useCallback(async (candidate: RTCIceCandidateInit | null) => {
    const pc = pcRef.current;
    if (!pc) {
      preConnectionIceCandidatesRef.current.push(candidate);
      return;
    }

    if (!pc.remoteDescription) {
      if (candidate) {
        pendingIceCandidatesRef.current.push(candidate);
      } else {
        pendingIceEndRef.current = true;
      }
      return;
    }

    try {
      await pc.addIceCandidate(candidate ? new RTCIceCandidate(candidate) : null);
    } catch {
      // stale candidate — safe to ignore
    }
  }, []);

  const hangUp = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    connectedRef.current = false;
    clearDisconnectTimer();
    pendingIceCandidatesRef.current = [];
    pendingIceEndRef.current = false;
    preConnectionIceCandidatesRef.current = [];
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);
    setCallState("ended");
  }, [clearDisconnectTimer]);

  useEffect(() => {
    return () => {
      clearDisconnectTimer();
      pcRef.current?.close();
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [clearDisconnectTimer]);

  return {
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
  };
}
