export interface AgentMessageResp {
  reply: string;
  quick_replies: string[];
  progress: { done: number; total: number };
  citations: Array<{ doc_id: string; doc_name: string; version: string }>;
  actions: string[];
}

export interface StationItem {
  station_id: string;
  name: string;
  city: string;
  district: string;
  address: string;
  open_quota: number;
  slots: string[];
}

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) || "";

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`HTTP ${resp.status}: ${txt}`);
  }
  return (await resp.json()) as T;
}

export function createSession(sourceChannel: string, city = "shanghai") {
  return postJson<{ session_id: string; candidate_token: string }>("/api/v1/agent/sessions", {
    source_channel: sourceChannel,
    city,
  });
}

export function submitConsent(sessionId: string, policyVersion: string, acceptedAt: string) {
  return postJson<{ status: string }>("/api/v1/privacy/consent", {
    session_id: sessionId,
    policy_version: policyVersion,
    accepted: true,
    accepted_at: acceptedAt,
  });
}

export function sendMessage(sessionId: string, text: string) {
  return postJson<AgentMessageResp>(`/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/messages`, { text });
}

export async function fetchStations(city = "shanghai"): Promise<StationItem[]> {
  const resp = await fetch(`${API_BASE}/api/v1/stations?city=${encodeURIComponent(city)}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = (await resp.json()) as { stations: StationItem[] };
  return data.stations;
}

export function createBooking(sessionId: string, stationId: string, slotLabel: string) {
  return postJson<{
    booking_id: string;
    station_id: string;
    station_name: string;
    address: string;
    slot_label: string;
    status: string;
  }>("/api/v1/bookings", {
    session_id: sessionId,
    station_id: stationId,
    slot_label: slotLabel,
  });
}

export async function fetchMyData(sessionId: string): Promise<Record<string, unknown>> {
  const resp = await fetch(`${API_BASE}/api/v1/privacy/my-data/${encodeURIComponent(sessionId)}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return (await resp.json()) as Record<string, unknown>;
}

export function submitDsr(sessionId: string, rightType: "access" | "correct" | "delete" | "withdraw", note = "") {
  return postJson<{ request_id: string; status: string; session_erased: boolean }>("/api/v1/privacy/dsr", {
    session_id: sessionId,
    right_type: rightType,
    note,
  });
}
