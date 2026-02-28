export interface CallRecord {
  roomId: string;
  startedAt: number;
  endedAt: number | null;
  durationSeconds: number | null;
}

const STORAGE_KEY = "privacall_history";
const MAX_HISTORY = 20;

export function generateRoomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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