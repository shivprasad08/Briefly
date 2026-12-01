/**
 * Typed client for the Briefly backend (FastAPI). Types mirror backend/main.py.
 *
 * - Base URL: NEXT_PUBLIC_API_URL (default http://localhost:8000)
 * - Sends the access token; on 401 refreshes once and retries, otherwise clears
 *   auth and sends the user to the login page.
 * - Failures throw ApiError whose message is the backend's `detail` (already safe
 *   and readable), so callers can show it directly.
 */
import { LOGIN_PATH, clearAuth, isPublicPath, getAccessToken, getRefreshToken, saveAuth } from "./auth";
import { serverWake } from "./server-wake";

export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

// ---------- Types (mirror the backend Pydantic models) ----------

export interface Citation {
  n: number;
  document_id: number;
  filename: string;
  page: number | null;
  chunk_id: number;
  quote: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  refresh_token: string;
  user_id: number;
  email: string;
}

export interface UserResponse {
  id: number;
  email: string;
  created_at: string;
}

export interface SessionResponse {
  id: number;
  name: string;
  current_summary: string | null;
  created_at: string;
  updated_at: string;
  document_count: number;
  last_question: string | null;
  /** A PDF isn't in the summary yet (the LLM was busy); it fills in later. */
  summary_pending: boolean;
}

export interface DocumentResponse {
  id: number;
  filename: string;
  page_count: number | null;
  upload_timestamp: string;
  /** "indexing" while a long upload is processed in the background (the upload returned 202), then "ready". */
  status?: "indexing" | "ready" | string;
}

export interface UploadResponse {
  document_id: number;
  filename: string;
  page_count: number | null;
  status: string;
  summary_updated: boolean;
  summary_pending: boolean;
}

export interface ChatResponse {
  response: string;
  conversation_id: string;
  citations: Citation[];
}

/** Legacy per-session messages (GET /sessions/{id}/messages). */
export interface MessageResponse {
  id: number;
  role: string;
  content: string;
  timestamp: string;
  citations: Citation[] | null;
}

export type ConversationMessageRole = "user" | "assistant";

export interface ConversationResponse {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessageResponse {
  id: string;
  conversation_id: string;
  role: ConversationMessageRole;
  content: string;
  sources: Array<Record<string, unknown>> | null;
  citations: Citation[] | null;
  created_at: string;
}

export interface ConversationDetailResponse extends ConversationResponse {
  messages: ConversationMessageResponse[];
}

export interface ConversationMessageCreate {
  role: ConversationMessageRole;
  content: string;
  sources?: Array<Record<string, unknown>> | null;
  citations?: Citation[] | null;
}

export interface StatusResponse {
  status: string;
}

// ---------- Errors ----------

export class ApiError extends Error {
  readonly status: number;
  /** Seconds to wait before trying again (HTTP 429: the LLM is rate limited). */
  readonly retryAfter: number | null;

  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** True for "Briefly is busy right now" (HTTP 429 with a wait). */
export function isBusyError(error: unknown): error is ApiError & { retryAfter: number } {
  return error instanceof ApiError && error.status === 429 && error.retryAfter !== null;
}

export function errorMessage(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/** Backend timestamps are naive UTC; read them as UTC rather than local time. */
export function parseApiDate(value: string): Date {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
}

function seconds(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
}

export async function readError(response: Response): Promise<ApiError> {
  let message = `Request failed (${response.status})`;
  let retryAfter = seconds(response.headers.get("Retry-After"));
  try {
    const data = await response.json();
    const detail = data?.detail;
    retryAfter = seconds(data?.retry_after) ?? retryAfter;
    if (typeof detail === "string") message = detail;
    else if (Array.isArray(detail)) {
      // FastAPI validation errors: [{loc, msg, type}, ...]
      const messages = detail.map((item) => item?.msg).filter(Boolean);
      if (messages.length) message = messages.join("; ");
    }
  } catch {
    // not JSON
  }
  return new ApiError(response.status, message, retryAfter);
}

// ---------- Core request with one refresh-and-retry ----------

let refreshInFlight: Promise<boolean> | null = null;

async function refreshTokens(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  refreshInFlight ??= (async () => {
    try {
      const response = await serverWake.track(fetch(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      }));
      if (!response.ok) return false;
      saveAuth((await response.json()) as TokenResponse);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

function sendToLogin(): void {
  clearAuth();
  if (typeof window !== "undefined" && !isPublicPath(window.location.pathname)) {
    window.location.assign(LOGIN_PATH);
  }
}

interface RequestOptions {
  method?: string;
  json?: unknown;
  body?: BodyInit;
  signal?: AbortSignal;
  /** Read the body as an ArrayBuffer instead of JSON (e.g. a PDF). */
  binary?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}, allowRefresh = true): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body = options.body;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  }

  let response: Response;
  try {
    // A slow first request after the host has idled means the server is waking up.
    response = await serverWake.track(
      fetch(`${API_BASE_URL}${path}`, {
        method: options.method ?? "GET",
        headers,
        body,
        signal: options.signal,
      }),
    );
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    throw new ApiError(0, "Can't reach the Briefly server. Is the backend running?");
  }

  if (response.status === 401) {
    if (allowRefresh && (await refreshTokens())) {
      return request<T>(path, options, false);
    }
    sendToLogin();
    throw new ApiError(401, "Your session has expired. Please sign in again.");
  }

  if (!response.ok) {
    throw await readError(response);
  }
  if (response.status === 204) return undefined as T;
  if (options.binary) return (await response.arrayBuffer()) as T;
  return (await response.json()) as T;
}

// ---------- Account ----------

/** Current user. Refreshes an expired access token once; throws if the session is gone. */
export const getCurrentUser = () => request<UserResponse>("/auth/me");

// ---------- Sessions (notebooks) ----------

export const listSessions = () => request<SessionResponse[]>("/sessions");

export const getSession = (sessionId: number) => request<SessionResponse>(`/sessions/${sessionId}`);

export const createSession = (name: string) =>
  request<SessionResponse>("/sessions", { method: "POST", json: { name } });

export const renameSession = (sessionId: number, name: string) =>
  request<SessionResponse>(`/sessions/${sessionId}`, { method: "PATCH", json: { name } });

export const deleteSession = (sessionId: number) =>
  request<StatusResponse>(`/sessions/${sessionId}`, { method: "DELETE" });

// ---------- Documents (sources) ----------

export const listDocuments = (sessionId: number) =>
  request<DocumentResponse[]>(`/sessions/${sessionId}/documents`);

export function uploadDocument(sessionId: number, file: File): Promise<UploadResponse> {
  const form = new FormData();
  form.append("file", file, file.name);
  return request<UploadResponse>(`/sessions/${sessionId}/upload`, { method: "POST", body: form });
}

export const deleteDocument = (sessionId: number, documentId: number) =>
  request<StatusResponse>(`/sessions/${sessionId}/documents/${documentId}`, { method: "DELETE" });

/**
 * The stored PDF as bytes. Sent with the Authorization header (refreshing once on
 * 401) so the token never appears in a URL.
 */
export const fetchDocumentFile = (sessionId: number, documentId: number, signal?: AbortSignal) =>
  request<ArrayBuffer>(`/sessions/${sessionId}/documents/${documentId}/file`, { binary: true, signal });

// ---------- Chat and messages ----------

export const sendChat = (sessionId: number, query: string, conversationId: string | null) =>
  request<ChatResponse>(`/sessions/${sessionId}/chat`, {
    method: "POST",
    json: { query, conversation_id: conversationId },
  });

export const listSessionMessages = (sessionId: number) =>
  request<MessageResponse[]>(`/sessions/${sessionId}/messages`);

export const listSessionConversations = (sessionId: number) =>
  request<ConversationResponse[]>(`/sessions/${sessionId}/conversations`);

// ---------- Conversations ----------

export const listConversations = () => request<ConversationResponse[]>("/conversations");

export const createConversation = (title?: string) =>
  request<ConversationResponse>("/conversations", { method: "POST", json: { title: title || null } });

export const getConversation = (conversationId: string) =>
  request<ConversationDetailResponse>(`/conversations/${conversationId}`);

export const renameConversation = (conversationId: string, title: string) =>
  request<ConversationResponse>(`/conversations/${conversationId}`, { method: "PATCH", json: { title } });

export const appendConversationMessage = (conversationId: string, message: ConversationMessageCreate) =>
  request<ConversationMessageResponse>(`/conversations/${conversationId}/messages`, {
    method: "POST",
    json: message,
  });

export const deleteConversation = (conversationId: string) =>
  request<StatusResponse>(`/conversations/${conversationId}`, { method: "DELETE" });

// ---------- Auth ----------

/** Best-effort server-side logout (revokes the refresh token). */
export async function logout(): Promise<void> {
  const refreshToken = getRefreshToken();
  if (refreshToken) {
    try {
      await fetch(`${API_BASE_URL}/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    } catch {
      // offline: still clear local auth
    }
  }
  clearAuth();
}
