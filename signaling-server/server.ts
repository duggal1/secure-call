import { WebSocketServer, WebSocket } from "ws";
import { IncomingMessage } from "http";

const PORT = parseInt(process.env.PORT ?? "8080", 10);
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PENDING_PER_PEER = 128;
const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
type PeerId = "A" | "B";

interface Peer {
  ws: WebSocket;
  roomId: string;
  peerId: PeerId;
}

type RelayMessage =
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "ice-candidate"; candidate: RTCIceCandidateInit | null };

interface QueuedSignal {
  from: PeerId;
  message: RelayMessage;
}

interface Room {
  A: WebSocket | null;
  B: WebSocket | null;
  pendingForA: QueuedSignal[];
  pendingForB: QueuedSignal[];
}

const rooms = new Map<string, Room>();
const peerMap = new WeakMap<WebSocket, Peer>();
const socketIds = new WeakMap<WebSocket, number>();
const aliveMap = new WeakMap<WebSocket, boolean>();
let nextSocketId = 1;

type SignalMessage =
  | { type: "join"; roomId: string }
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "ice-candidate"; candidate: RTCIceCandidateInit | null }
  | { type: "leave" };

type ServerMessage =
  | { type: "joined"; peerId: PeerId }
  | { type: "peer-joined" }
  | { type: "peer-left" }
  | { type: "room-full" }
  | { type: "offer"; sdp: RTCSessionDescriptionInit }
  | { type: "answer"; sdp: RTCSessionDescriptionInit }
  | { type: "ice-candidate"; candidate: RTCIceCandidateInit | null }
  | { type: "error"; message: string };

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function getSocketId(ws: WebSocket): number {
  const existing = socketIds.get(ws);
  if (existing) return existing;
  const id = nextSocketId++;
  socketIds.set(ws, id);
  return id;
}

function createRoom(firstSocket: WebSocket): Room {
  return {
    A: firstSocket,
    B: null,
    pendingForA: [],
    pendingForB: [],
  };
}

function roomSnapshot(roomId: string): string {
  const room = rooms.get(roomId);
  if (!room) return "missing";
  const a = room.A ? `#${getSocketId(room.A)}` : "null";
  const b = room.B ? `#${getSocketId(room.B)}` : "null";
  return `A=${a} B=${b} qA=${room.pendingForA.length} qB=${room.pendingForB.length}`;
}

function log(event: string, details: string): void {
  console.log(`[signal] ${new Date().toISOString()} ${event} ${details}`);
}

function getOther(room: Room, peerId: PeerId): WebSocket | null {
  return peerId === "A" ? room.B : room.A;
}

function pendingQueueFor(room: Room, peerId: PeerId): QueuedSignal[] {
  return peerId === "A" ? room.pendingForA : room.pendingForB;
}

function flushQueuedSignals(room: Room, roomId: string, peerId: PeerId, ws: WebSocket): void {
  const queue = pendingQueueFor(room, peerId);
  if (queue.length === 0) return;

  const toDeliver = [...queue];
  queue.length = 0;

  toDeliver.forEach((queued) => {
    send(ws, queued.message);
    log(
      "message:flush",
      `from=${queued.from} to=#${getSocketId(ws)} type=${queued.message.type} room=${roomId}`
    );
  });
}

function queueSignal(
  room: Room,
  roomId: string,
  from: PeerId,
  to: PeerId,
  message: RelayMessage
): void {
  const queue = pendingQueueFor(room, to);
  if (queue.length >= MAX_PENDING_PER_PEER) {
    queue.shift();
  }
  queue.push({ from, message });
  log(
    "message:queue",
    `from=${from} to=${to} type=${message.type} room=${roomId} size=${queue.length}`
  );
}

function clearQueuedSignalsForPeer(room: Room, peerId: PeerId): void {
  if (peerId === "A") {
    room.pendingForA = [];
    room.pendingForB = room.pendingForB.filter((item) => item.from !== "A");
    return;
  }

  room.pendingForB = [];
  room.pendingForA = room.pendingForA.filter((item) => item.from !== "B");
}

function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_PATTERN.test(roomId);
}

function handleJoin(ws: WebSocket, roomId: string): void {
  const wsId = getSocketId(ws);
  log("join:request", `ws=#${wsId} room=${roomId}`);

  if (!isValidRoomId(roomId)) {
    send(ws, { type: "error", message: "Invalid room ID" });
    log("join:invalid-room", `ws=#${wsId} room=${roomId}`);
    return;
  }

  const existing = peerMap.get(ws);
  if (existing) {
    if (existing.roomId === roomId) {
      send(ws, { type: "joined", peerId: existing.peerId });
      const existingRoom = rooms.get(roomId);
      if (existingRoom && getOther(existingRoom, existing.peerId)) {
        send(ws, { type: "peer-joined" });
      }
      log("join:repeat", `ws=#${wsId} room=${roomId} peer=${existing.peerId}`);
      return;
    }
    log("join:reassign", `ws=#${wsId} oldRoom=${existing.roomId} newRoom=${roomId}`);
    handleDisconnect(ws);
  }

  if (!rooms.has(roomId)) {
    rooms.set(roomId, createRoom(ws));
    peerMap.set(ws, { ws, roomId, peerId: "A" });
    send(ws, { type: "joined", peerId: "A" });
    log("join:created", `ws=#${wsId} room=${roomId} peer=A state=${roomSnapshot(roomId)}`);
    return;
  }

  const room = rooms.get(roomId)!;

  if (room.A !== null && room.B !== null) {
    send(ws, { type: "room-full" });
    log("join:full", `ws=#${wsId} room=${roomId} state=${roomSnapshot(roomId)}`);
    ws.close(1000, "room-full");
    return;
  }

  if (room.A === null) {
    room.A = ws;
    peerMap.set(ws, { ws, roomId, peerId: "A" });
    send(ws, { type: "joined", peerId: "A" });
    log("join:assigned", `ws=#${wsId} room=${roomId} peer=A state=${roomSnapshot(roomId)}`);
    if (room.B) {
      send(room.B, { type: "peer-joined" });
      log("join:notify", `from=#${wsId} to=#${getSocketId(room.B)} type=peer-joined room=${roomId}`);
    }
    flushQueuedSignals(room, roomId, "A", ws);
    return;
  }

  room.B = ws;
  peerMap.set(ws, { ws, roomId, peerId: "B" });
  send(ws, { type: "joined", peerId: "B" });
  log("join:assigned", `ws=#${wsId} room=${roomId} peer=B state=${roomSnapshot(roomId)}`);
  if (room.A) {
    send(room.A, { type: "peer-joined" });
    log("join:notify", `from=#${wsId} to=#${getSocketId(room.A)} type=peer-joined room=${roomId}`);
  }
  flushQueuedSignals(room, roomId, "B", ws);
}

function handleDisconnect(ws: WebSocket): void {
  const wsId = getSocketId(ws);
  const peer = peerMap.get(ws);
  if (!peer) {
    log("disconnect:skip", `ws=#${wsId} reason=no-peer`);
    return;
  }

  peerMap.delete(ws);

  const room = rooms.get(peer.roomId);
  if (!room) {
    log("disconnect:skip", `ws=#${wsId} room=${peer.roomId} reason=no-room`);
    return;
  }

  if (peer.peerId === "A") {
    room.A = null;
    clearQueuedSignalsForPeer(room, "A");
    if (room.B) {
      send(room.B, { type: "peer-left" });
      log("disconnect:notify", `from=#${wsId} to=#${getSocketId(room.B)} type=peer-left room=${peer.roomId}`);
    }
  } else {
    room.B = null;
    clearQueuedSignalsForPeer(room, "B");
    if (room.A) {
      send(room.A, { type: "peer-left" });
      log("disconnect:notify", `from=#${wsId} to=#${getSocketId(room.A)} type=peer-left room=${peer.roomId}`);
    }
  }

  if (room.A === null && room.B === null) {
    rooms.delete(peer.roomId);
    log("disconnect:delete-room", `ws=#${wsId} room=${peer.roomId}`);
    return;
  }

  log("disconnect:state", `ws=#${wsId} room=${peer.roomId} state=${roomSnapshot(peer.roomId)}`);
}

const wss = new WebSocketServer({ port: PORT });

wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
  const wsId = getSocketId(ws);
  aliveMap.set(ws, true);
  log("connection", `ws=#${wsId} ip=${req.socket.remoteAddress ?? "unknown"}`);

  ws.on("pong", () => {
    aliveMap.set(ws, true);
  });

  ws.on("message", (raw) => {
    let msg: SignalMessage;
    try {
      msg = JSON.parse(raw.toString()) as SignalMessage;
    } catch {
      send(ws, { type: "error", message: "Invalid JSON" });
      log("message:invalid-json", `ws=#${wsId}`);
      return;
    }

    log("message:in", `ws=#${wsId} type=${msg.type}`);

    if (msg.type === "join") {
      handleJoin(ws, msg.roomId);
      return;
    }

    const peer = peerMap.get(ws);
    if (!peer) {
      send(ws, { type: "error", message: "Not in a room" });
      log("message:error", `ws=#${wsId} type=${msg.type} reason=not-in-room`);
      return;
    }

    const room = rooms.get(peer.roomId);
    if (!room) {
      log("message:drop", `ws=#${wsId} type=${msg.type} room=${peer.roomId} reason=missing-room`);
      return;
    }

    if (msg.type === "leave") {
      log("message:leave", `ws=#${wsId} room=${peer.roomId}`);
      handleDisconnect(ws);
      ws.close();
      return;
    }

    const other = getOther(room, peer.peerId);
    const otherPeerId: PeerId = peer.peerId === "A" ? "B" : "A";
    const relayMessage: RelayMessage =
      msg.type === "offer"
        ? { type: "offer", sdp: msg.sdp }
        : msg.type === "answer"
          ? { type: "answer", sdp: msg.sdp }
          : { type: "ice-candidate", candidate: msg.candidate };

    if (!other || other.readyState !== WebSocket.OPEN) {
      queueSignal(room, peer.roomId, peer.peerId, otherPeerId, relayMessage);
      return;
    }

    send(other, relayMessage);
    log(
      "message:forward",
      `from=#${wsId} to=#${getSocketId(other)} type=${relayMessage.type} room=${peer.roomId}`
    );
  });

  ws.on("close", () => {
    log("connection:close", `ws=#${wsId}`);
    handleDisconnect(ws);
  });
  ws.on("error", () => {
    log("connection:error", `ws=#${wsId}`);
    handleDisconnect(ws);
  });
});

const heartbeatTimer = setInterval(() => {
  wss.clients.forEach((client) => {
    if (aliveMap.get(client) === false) {
      const clientId = getSocketId(client);
      log("heartbeat:terminate", `ws=#${clientId}`);
      handleDisconnect(client);
      client.terminate();
      return;
    }

    aliveMap.set(client, false);
    try {
      client.ping();
    } catch {
      const clientId = getSocketId(client);
      log("heartbeat:ping-error", `ws=#${clientId}`);
      handleDisconnect(client);
      client.terminate();
    }
  });
}, HEARTBEAT_INTERVAL_MS);

wss.on("close", () => {
  clearInterval(heartbeatTimer);
});

console.log(`Signaling server running on port ${PORT}`);
