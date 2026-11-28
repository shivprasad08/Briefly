/**
 * Conversation helpers, routed through the typed API client in ./api.
 * Kept as a module so existing imports keep working.
 */
export {
  appendConversationMessage,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  listSessionConversations,
  renameConversation,
} from "./api";

export type {
  ConversationDetailResponse as ConversationDetail,
  ConversationMessageResponse as PersistedConversationMessage,
  ConversationMessageRole as ConversationRole,
  ConversationResponse as ConversationSummary,
} from "./api";

export { isLoggedIn as hasConversationAuth } from "./auth";
