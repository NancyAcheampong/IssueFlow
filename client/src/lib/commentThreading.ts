import type { Comment } from "./types";

// **Pure** - no React dependency, same reasoning as boardLogic.ts: the
// "what order do these render in, and how indented" logic is
// unit-testable without rendering anything. See
// src/lib/commentThreading.test.ts.
//
// The API returns a flat list, oldest first (COM-03's own comment:
// "building a nested tree from parentId is left to the client"). Since
// a reply can only ever be created after its parent already exists,
// that same createdAt-ascending order already guarantees every
// comment appears after its parent - so a single pass, grouping
// children under each parent as they're encountered and recursing,
// is enough; no second sort pass needed.
export interface ThreadedComment extends Comment {
  depth: number;
}

export function buildCommentThread(comments: Comment[]): ThreadedComment[] {
  const childrenByParentId = new Map<string | null, Comment[]>();
  for (const comment of comments) {
    const key = comment.parentId;
    const siblings = childrenByParentId.get(key) ?? [];
    siblings.push(comment);
    childrenByParentId.set(key, siblings);
  }

  const result: ThreadedComment[] = [];
  function visit(parentId: string | null, depth: number): void {
    for (const comment of childrenByParentId.get(parentId) ?? []) {
      result.push({ ...comment, depth });
      visit(comment.id, depth + 1);
    }
  }
  visit(null, 0);

  return result;
}
