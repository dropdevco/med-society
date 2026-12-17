/** A message the next summary entry will rest on, asked for from the conversation ("Add to summary"). */
export interface CiteRequest { nonce: number; messageId: string; body: string }

/** Where a message sits in an open conversation: Conversation.tsx gives each bubble this id, a summary entry links to it. */
export const messageAnchor = (id: string) => `msg-m-${id}`;

/** Where the patient panel's team-note box is, so "Write a team note" under the reply box can go to it. */
export const noteBoxId = (threadId: string) => `msg-note-${threadId}`;
