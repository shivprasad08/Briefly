export type ConversationRole = 'user' | 'assistant';

export interface ConversationSummary {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersistedConversationMessage {
  id: string;
  conversation_id: string;
  role: ConversationRole;
  content: string;
  sources: Array<Record<string, unknown>> | null;
  created_at: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: PersistedConversationMessage[];
}

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

function authHeaders(): HeadersInit {
  const token = typeof window === 'undefined' ? null : localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function hasConversationAuth(): boolean {
  return typeof window !== 'undefined' && Boolean(localStorage.getItem('access_token'));
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...options.headers,
    },
  });

  if (!response.ok) {
    throw new Error(`Conversation request failed (${response.status})`);
  }

  return response.json() as Promise<T>;
}

export function listConversations(): Promise<ConversationSummary[]> {
  return request<ConversationSummary[]>('/conversations');
}

export function createConversation(title?: string): Promise<ConversationSummary> {
  return request<ConversationSummary>('/conversations', {
    method: 'POST',
    body: JSON.stringify({ title: title || null }),
  });
}

export function getConversation(id: string): Promise<ConversationDetail> {
  return request<ConversationDetail>(`/conversations/${id}`);
}

export function appendConversationMessage(
  id: string,
  message: Pick<PersistedConversationMessage, 'role' | 'content'> & {
    sources?: Array<Record<string, unknown>> | null;
  },
): Promise<PersistedConversationMessage> {
  return request<PersistedConversationMessage>(`/conversations/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify(message),
  });
}

export function renameConversation(id: string, title: string): Promise<ConversationSummary> {
  return request<ConversationSummary>(`/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export function deleteConversation(id: string): Promise<{ status: string }> {
  return request<{ status: string }>(`/conversations/${id}`, { method: 'DELETE' });
}
