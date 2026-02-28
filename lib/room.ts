export interface CallRecord {
  roomId: string;
  startedAt: number;
  endedAt: number | null;
  durationSeconds: number | null;
}

const STORAGE_KEY = "privacall_history";
const MAX_HISTORY = 20;
const ACTIVE_ROOM_KEY = "privacall_active_room";
const ACTIVE_ROOM_TTL_MS = 60 * 60 * 1000;

interface ActiveRoom {
  roomId: string;
  expiresAt: number;
}

export function generateRoomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function readActiveRoom(): ActiveRoom | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(ACTIVE_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveRoom>;
    if (typeof parsed.roomId !== "string" || typeof parsed.expiresAt !== "number") {
      localStorage.removeItem(ACTIVE_ROOM_KEY);
      return null;
    }
    return { roomId: parsed.roomId, expiresAt: parsed.expiresAt };
  } catch {
    localStorage.removeItem(ACTIVE_ROOM_KEY);
    return null;
  }
}

export function getActiveRoomId(now: number = Date.now()): string | null {
  const active = readActiveRoom();
  if (!active) return null;
  if (active.expiresAt <= now) {
    localStorage.removeItem(ACTIVE_ROOM_KEY);
    return null;
  }
  return active.roomId;
}

export function createOrReuseActiveRoomId(now: number = Date.now()): string {
  const existing = getActiveRoomId(now);
  if (existing) return existing;

  const roomId = generateRoomId();
  const active: ActiveRoom = {
    roomId,
    expiresAt: now + ACTIVE_ROOM_TTL_MS,
  };
  localStorage.setItem(ACTIVE_ROOM_KEY, JSON.stringify(active));
  return roomId;
}

export function setActiveRoomId(roomId: string, now: number = Date.now()): void {
  if (typeof window === "undefined") return;
  const active: ActiveRoom = {
    roomId,
    expiresAt: now + ACTIVE_ROOM_TTL_MS,
  };
  localStorage.setItem(ACTIVE_ROOM_KEY, JSON.stringify(active));
}

export function getRoomUrl(roomId: string): string {
  if (typeof window === "undefined") return "";
  return `${window.location.origin}/room/${roomId}`;
}

export function getCallHistory(): CallRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as CallRecord[];
  } catch {
    return [];
  }
}

export function addCallRecord(record: CallRecord): void {
  if (typeof window === "undefined") return;
  const history = getCallHistory();
  const updated = [record, ...history].slice(0, MAX_HISTORY);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(diff / 3_600_000);
  const days = Math.floor(diff / 86_400_000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}
