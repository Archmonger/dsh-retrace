/**
 * Client entry type stub. The client half is plain ESM importing React and
 * registering `slots`, `locale` and `conversationEvents` services. It talks to
 * the Host through the same-origin HTTP route `/api/plugins/simple-chat-edit/*`.
 */
export const name: 'dsh-simple-chat-edit'
export const inject: string[]
export function apply(ctx: unknown): void
