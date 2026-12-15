/** LocalStorage + Replay Queue persisting enrollment progress across 10s+ offline drops (#1807 AC 6). */

export interface ChatBubble {
  id: string;
  sender: "ai" | "user";
  text: string;
  citations?: Array<{ doc_id: string; doc_name: string; version: string }>;
  pending?: boolean;
}

export interface PersistedH5State {
  sessionId: string;
  candidateToken: string;
  sourceChannel: string;
  step: "consent" | "refused" | "chat" | "stations" | "result" | "privacy";
  consentVersion: string | null;
  consentAt: string | null;
  progress: { done: number; total: number };
  messages: ChatBubble[];
  quickReplies: string[];
  pendingQueue: string[];
  booking: {
    booking_id: string;
    station_name: string;
    address: string;
    slot_label: string;
  } | null;
}

const STORAGE_KEY = "rider_h5_session_v1";

export function loadPersistedState(): PersistedH5State | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedH5State;
  } catch {
    return null;
  }
}

export function savePersistedState(state: PersistedH5State): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted private browsing
  }
}

export function clearPersistedState(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.sessionStorage.clear();
  } catch {
    // Ignore storage errors
  }
}
