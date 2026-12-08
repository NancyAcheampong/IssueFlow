import { describe, expect, it } from "vitest";
import { buildCommentThread } from "./commentThreading";
import type { Comment } from "./types";

function comment(overrides: Partial<Comment> & Pick<Comment, "id">): Comment {
  return {
    issueId: "issue-1",
    authorId: "user-1",
    parentId: null,
    bodyMarkdown: "body",
    bodyHtml: "<p>body</p>",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("buildCommentThread", () => {
  it("returns an empty list unchanged", () => {
    expect(buildCommentThread([])).toEqual([]);
  });

  it("keeps top-level comments in their original (createdAt-ascending) order, all at depth 0", () => {
    const comments = [comment({ id: "a" }), comment({ id: "b" }), comment({ id: "c" })];

    const threaded = buildCommentThread(comments);

    expect(threaded.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(threaded.every((c) => c.depth === 0)).toBe(true);
  });

  it("places a reply immediately after its parent, one level deeper", () => {
    const comments = [
      comment({ id: "a" }),
      comment({ id: "b" }),
      comment({ id: "reply-to-a", parentId: "a" }),
    ];

    const threaded = buildCommentThread(comments);

    expect(threaded.map((c) => ({ id: c.id, depth: c.depth }))).toEqual([
      { id: "a", depth: 0 },
      { id: "reply-to-a", depth: 1 },
      { id: "b", depth: 0 },
    ]);
  });

  it("threads arbitrarily deep (a reply to a reply)", () => {
    const comments = [
      comment({ id: "a" }),
      comment({ id: "reply-1", parentId: "a" }),
      comment({ id: "reply-2", parentId: "reply-1" }),
    ];

    const threaded = buildCommentThread(comments);

    expect(threaded.map((c) => ({ id: c.id, depth: c.depth }))).toEqual([
      { id: "a", depth: 0 },
      { id: "reply-1", depth: 1 },
      { id: "reply-2", depth: 2 },
    ]);
  });

  it("keeps multiple replies to the same parent in their original order", () => {
    const comments = [
      comment({ id: "a" }),
      comment({ id: "reply-1", parentId: "a" }),
      comment({ id: "reply-2", parentId: "a" }),
    ];

    const threaded = buildCommentThread(comments);

    expect(threaded.map((c) => c.id)).toEqual(["a", "reply-1", "reply-2"]);
  });

  it("groups each top-level thread together rather than interleaving by raw list order", () => {
    // Deliberately out of "which thread" order in the input to prove
    // grouping, not just pass-through - a's reply comes after b in the
    // raw list but must still render directly under a.
    const comments = [
      comment({ id: "a" }),
      comment({ id: "b" }),
      comment({ id: "reply-to-a", parentId: "a" }),
    ];

    const threaded = buildCommentThread(comments);

    expect(threaded.map((c) => c.id)).toEqual(["a", "reply-to-a", "b"]);
  });
});
