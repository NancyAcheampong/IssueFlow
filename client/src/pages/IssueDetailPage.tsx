import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { usePageTitle } from "../lib/usePageTitle";
import { ApiError } from "../lib/api";
import { buildCommentThread } from "../lib/commentThreading";
import { STATUS_LABELS } from "../lib/types";
import type { Comment, Issue, Label, SafeUser } from "../lib/types";
import {
  attachLabel,
  closeIssue,
  createComment,
  createLabel,
  detachLabel,
  getIssue,
  listComments,
  listIssueLabels,
  listLabels,
  listMembers,
  reopenIssue,
  updateIssue,
} from "../lib/endpoints";
import { AppHeader } from "../components/AppHeader";
import styles from "./IssueDetailPage.module.css";

// Dec 8: the backend has supported editing, close/reopen, labels, and
// comments (with threaded replies + @mentions) since Phase 2/3 - none
// of it ever had a frontend page. This is that page. One deliberate
// scope cut: unlike BoardPage, this page does not listen for realtime
// project:changed events, so another person's edit/comment/label
// change on the same issue while you're both looking at it won't
// appear until you reload - see client/README.md Known gaps.
export function IssueDetailPage() {
  const { issueId } = useParams<{ issueId: string }>();
  const { token, user } = useAuth();

  const [issue, setIssue] = useState<Issue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [members, setMembers] = useState<SafeUser[]>([]);
  const [projectLabels, setProjectLabels] = useState<Label[]>([]);
  const [issueLabels, setIssueLabels] = useState<Label[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);

  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [assigneeDraft, setAssigneeDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const [attachSelection, setAttachSelection] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState("#2f6feb");

  const [newCommentBody, setNewCommentBody] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");

  usePageTitle(issue ? `#${issue.number} ${issue.title}` : "Issue");

  useEffect(() => {
    if (!token || !issueId) {
      return;
    }
    setLoading(true);
    getIssue(token, issueId)
      .then(({ issue: fetched }) => {
        setIssue(fetched);
        setTitleDraft(fetched.title);
        setDescriptionDraft(fetched.description ?? "");
        setAssigneeDraft(fetched.assigneeId ?? "");
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Failed to load issue."),
      )
      .finally(() => setLoading(false));
  }, [token, issueId]);

  const projectId = issue?.projectId;

  useEffect(() => {
    if (!token || !projectId || !issueId) {
      return;
    }
    listMembers(token, projectId)
      .then(({ members: fetched }) => setMembers(fetched))
      .catch(() => setMembers([]));
    listLabels(token, projectId)
      .then(({ labels: fetched }) => setProjectLabels(fetched))
      .catch(() => setProjectLabels([]));
    listIssueLabels(token, issueId)
      .then(({ labels: fetched }) => setIssueLabels(fetched))
      .catch(() => setIssueLabels([]));
    listComments(token, issueId)
      .then(({ comments: fetched }) => setComments(fetched))
      .catch(() => setComments([]));
  }, [token, projectId, issueId]);

  function memberName(userId: string): string {
    return members.find((member) => member.id === userId)?.displayName ?? "Unknown";
  }

  async function reloadComments() {
    if (!token || !issueId) {
      return;
    }
    const { comments: fresh } = await listComments(token, issueId);
    setComments(fresh);
  }

  function cancelEdit() {
    if (!issue) {
      return;
    }
    setTitleDraft(issue.title);
    setDescriptionDraft(issue.description ?? "");
    setAssigneeDraft(issue.assigneeId ?? "");
    setSaveError(null);
    setEditing(false);
  }

  async function handleSaveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !issue || !titleDraft.trim()) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const { issue: updated } = await updateIssue(token, issue.id, {
        title: titleDraft.trim(),
        description: descriptionDraft.trim(),
        assigneeId: assigneeDraft || null,
      });
      setIssue(updated);
      setEditing(false);
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : "Failed to save changes.");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleStatus() {
    if (!token || !issue) {
      return;
    }
    setTogglingStatus(true);
    try {
      const { issue: updated } =
        issue.status === "DONE"
          ? await reopenIssue(token, issue.id)
          : await closeIssue(token, issue.id);
      setIssue(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update issue status.");
    } finally {
      setTogglingStatus(false);
    }
  }

  async function handleAttachLabel() {
    if (!token || !issue || !attachSelection) {
      return;
    }
    setLabelError(null);
    try {
      const { labels } = await attachLabel(token, issue.id, attachSelection);
      setIssueLabels(labels);
      setAttachSelection("");
    } catch (err) {
      setLabelError(err instanceof ApiError ? err.message : "Failed to attach label.");
    }
  }

  async function handleDetachLabel(labelId: string) {
    if (!token || !issue) {
      return;
    }
    setLabelError(null);
    try {
      await detachLabel(token, issue.id, labelId);
      setIssueLabels((current) => current.filter((label) => label.id !== labelId));
    } catch (err) {
      setLabelError(err instanceof ApiError ? err.message : "Failed to remove label.");
    }
  }

  async function handleCreateLabel(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !issue || !newLabelName.trim()) {
      return;
    }
    setLabelError(null);
    try {
      const { label } = await createLabel(token, issue.projectId, newLabelName.trim(), newLabelColor);
      setProjectLabels((current) => [...current, label].sort((a, b) => a.name.localeCompare(b.name)));
      setNewLabelName("");
      setCreatingLabel(false);
    } catch (err) {
      setLabelError(err instanceof ApiError ? err.message : "Failed to create label.");
    }
  }

  async function handlePostComment(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !issue || !newCommentBody.trim()) {
      return;
    }
    setPostingComment(true);
    setCommentError(null);
    try {
      await createComment(token, issue.id, newCommentBody.trim());
      setNewCommentBody("");
      await reloadComments();
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.message : "Failed to post comment.");
    } finally {
      setPostingComment(false);
    }
  }

  async function handlePostReply(parentId: string) {
    if (!token || !issue || !replyBody.trim()) {
      return;
    }
    setCommentError(null);
    try {
      await createComment(token, issue.id, replyBody.trim(), parentId);
      setReplyBody("");
      setReplyingToId(null);
      await reloadComments();
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.message : "Failed to post reply.");
    }
  }

  const availableLabelsToAttach = projectLabels.filter(
    (label) => !issueLabels.some((attached) => attached.id === label.id),
  );

  return (
    <>
      <AppHeader />
      <main className={styles.page}>
        {issue && (
          <Link to={`/projects/${issue.projectId}/board`} className={styles.backLink}>
            &larr; Board
          </Link>
        )}

        {loading && <p>Loading…</p>}
        {error && <p role="alert">{error}</p>}

        {issue && !loading && (
          <>
            <header className={styles.issueHeader}>
              <span className={styles.issueNumber}>#{issue.number}</span>
              <span className={styles.statusBadge} data-status={issue.status}>
                {STATUS_LABELS[issue.status]}
              </span>
              <button type="button" onClick={() => void handleToggleStatus()} disabled={togglingStatus}>
                {issue.status === "DONE" ? "Reopen issue" : "Close issue"}
              </button>
            </header>

            {!editing ? (
              <div>
                <h1 className={styles.title}>{issue.title}</h1>
                {issue.description && <p className={styles.description}>{issue.description}</p>}
                <dl className={styles.meta}>
                  <div>
                    <dt>Assignee</dt>
                    <dd>{issue.assigneeId ? memberName(issue.assigneeId) : "Unassigned"}</dd>
                  </div>
                  <div>
                    <dt>Author</dt>
                    <dd>{memberName(issue.authorId)}</dd>
                  </div>
                </dl>
                <button type="button" onClick={() => setEditing(true)}>
                  Edit
                </button>
              </div>
            ) : (
              <form onSubmit={handleSaveEdit} className={styles.editForm}>
                <div className={styles.field}>
                  <label htmlFor="edit-title">Title</label>
                  <input
                    id="edit-title"
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    required
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="edit-description">Description</label>
                  <textarea
                    id="edit-description"
                    value={descriptionDraft}
                    onChange={(event) => setDescriptionDraft(event.target.value)}
                    rows={4}
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="edit-assignee">Assignee</label>
                  <select
                    id="edit-assignee"
                    value={assigneeDraft}
                    onChange={(event) => setAssigneeDraft(event.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {members.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                {saveError && <p role="alert">{saveError}</p>}
                <div className={styles.editActions}>
                  <button type="submit" disabled={saving || !titleDraft.trim()}>
                    Save
                  </button>
                  <button type="button" onClick={cancelEdit}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <section className={styles.section} aria-label="Labels">
              <h2>Labels</h2>
              <ul className={styles.labelChips}>
                {issueLabels.map((label) => (
                  <li
                    key={label.id}
                    className={styles.labelChip}
                    style={{ "--chip-color": label.color } as React.CSSProperties}
                  >
                    {label.name}
                    <button
                      type="button"
                      onClick={() => void handleDetachLabel(label.id)}
                      aria-label={`Remove label ${label.name}`}
                    >
                      ×
                    </button>
                  </li>
                ))}
                {issueLabels.length === 0 && <li className={styles.noLabels}>No labels</li>}
              </ul>

              {labelError && <p role="alert">{labelError}</p>}

              {availableLabelsToAttach.length > 0 && (
                <div className={styles.attachForm}>
                  <select
                    value={attachSelection}
                    onChange={(event) => setAttachSelection(event.target.value)}
                    aria-label="Attach an existing label"
                  >
                    <option value="">Select a label…</option>
                    {availableLabelsToAttach.map((label) => (
                      <option key={label.id} value={label.id}>
                        {label.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => void handleAttachLabel()} disabled={!attachSelection}>
                    Attach
                  </button>
                </div>
              )}

              {!creatingLabel ? (
                <button type="button" onClick={() => setCreatingLabel(true)}>
                  + New label
                </button>
              ) : (
                <form onSubmit={handleCreateLabel} className={styles.newLabelForm}>
                  <input
                    type="text"
                    value={newLabelName}
                    onChange={(event) => setNewLabelName(event.target.value)}
                    placeholder="Label name"
                    aria-label="New label name"
                    required
                  />
                  <input
                    type="color"
                    value={newLabelColor}
                    onChange={(event) => setNewLabelColor(event.target.value)}
                    aria-label="New label color"
                  />
                  <button type="submit" disabled={!newLabelName.trim()}>
                    Create
                  </button>
                  <button type="button" onClick={() => setCreatingLabel(false)}>
                    Cancel
                  </button>
                </form>
              )}
            </section>

            <section className={styles.section} aria-label="Comments">
              <h2>Comments</h2>

              {commentError && <p role="alert">{commentError}</p>}

              <ul className={styles.commentList}>
                {buildCommentThread(comments).map((comment) => (
                  <li
                    key={comment.id}
                    className={styles.comment}
                    style={{ marginLeft: `${comment.depth * 1.5}rem` }}
                  >
                    <div className={styles.commentMeta}>
                      <span className={styles.commentAuthor}>{memberName(comment.authorId)}</span>
                      <span className={styles.commentDate}>
                        {new Date(comment.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {/* bodyHtml is rendered + sanitized server-side (D-15,
                        sanitize-html) specifically so this is safe - the
                        client never handles raw, untrusted Markdown here. */}
                    <div className={styles.commentBody} dangerouslySetInnerHTML={{ __html: comment.bodyHtml }} />
                    {replyingToId === comment.id ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handlePostReply(comment.id);
                        }}
                        className={styles.replyForm}
                      >
                        <textarea
                          value={replyBody}
                          onChange={(event) => setReplyBody(event.target.value)}
                          aria-label={`Reply to ${memberName(comment.authorId)}`}
                          rows={2}
                          required
                        />
                        <div className={styles.editActions}>
                          <button type="submit" disabled={!replyBody.trim()}>
                            Reply
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(null);
                              setReplyBody("");
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className={styles.replyToggle}
                        onClick={() => {
                          setReplyingToId(comment.id);
                          setReplyBody("");
                        }}
                      >
                        Reply
                      </button>
                    )}
                  </li>
                ))}
                {comments.length === 0 && <li className={styles.noComments}>No comments yet.</li>}
              </ul>

              <form onSubmit={handlePostComment} className={styles.newCommentForm}>
                <label htmlFor="new-comment">
                  Add a comment{user ? ` as ${user.displayName}` : ""}
                </label>
                <textarea
                  id="new-comment"
                  value={newCommentBody}
                  onChange={(event) => setNewCommentBody(event.target.value)}
                  rows={3}
                />
                <button type="submit" disabled={postingComment || !newCommentBody.trim()}>
                  Comment
                </button>
              </form>
            </section>
          </>
        )}
      </main>
    </>
  );
}
