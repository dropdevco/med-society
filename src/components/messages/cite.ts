/** A message the next summary entry will rest on, asked for from the conversation ("Add to summary"). */
export interface CiteRequest { nonce: number; messageId: string; body: string }

/** Where a message sits in an open conversation: Conversation.tsx gives each bubble this id, a summary entry links to it. */
export const messageAnchor = (id: string) => `msg-m-${id}`;
