// What the Inbox's remaining bulk action (Mark all as read, src/actions/reviews.ts) hands back: its inverse as `undo`
// (an action name and its body) so the page can press Undo after a reload.

/** The inverse a bulk action hands back: the page calls this action with this body. */
export interface Undo {
  action: string;
  body: Record<string, unknown>;
}
