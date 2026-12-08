import { apiRequest } from "./api";
import type {
  Board,
  Comment,
  Issue,
  IssueFilters,
  IssueStatus,
  Label,
  Project,
  SafeUser,
} from "./types";

// POST /auth/signup removed (Oct 12) - IssueFlow has no public signup.
// Account creation is now createUser() below, admin-only.

export interface LoginResult {
  user: SafeUser;
  token: string;
  refreshToken: string;
  expiresIn: number;
}

export function login(email: string, password: string) {
  return apiRequest<LoginResult>("/auth/login", {
    method: "POST",
    body: { email, password },
  });
}

// Dec 7 (D-33): trades a refresh token for a new access token *and* a
// new refresh token (rotation - the one passed in is single-use).
export function refreshAccessToken(refreshToken: string) {
  return apiRequest<{ token: string; refreshToken: string; expiresIn: number }>(
    "/auth/refresh",
    {
      method: "POST",
      body: { refreshToken },
    },
  );
}

// Revokes the refresh token server-side - see AuthContext's logout()
// for why this matters beyond just clearing local storage.
export function logoutRequest(refreshToken: string) {
  return apiRequest<null>("/auth/logout", {
    method: "POST",
    body: { refreshToken },
  });
}

export function getMe(token: string) {
  return apiRequest<{ user: SafeUser }>("/me", { token });
}

export function listProjects(token: string) {
  return apiRequest<{ projects: Project[] }>("/projects", { token });
}

export function createProject(
  token: string,
  name: string,
  description?: string,
) {
  return apiRequest<{ project: Project }>("/projects", {
    method: "POST",
    token,
    body: { name, description },
  });
}

// SRC-01..03/D-26: one function that knows how to turn filter state
// into the query string both GET .../board and (were a list view ever
// added) GET .../issues expect - comma-joined for the multi-value
// fields, omitted entirely when empty rather than sent as "".
function filtersToQueryString(filters?: IssueFilters): string {
  if (!filters) {
    return "";
  }
  const params = new URLSearchParams();
  if (filters.search) {
    params.set("search", filters.search);
  }
  if (filters.status && filters.status.length > 0) {
    params.set("status", filters.status.join(","));
  }
  if (filters.assigneeId && filters.assigneeId.length > 0) {
    params.set("assigneeId", filters.assigneeId.join(","));
  }
  if (filters.labelId && filters.labelId.length > 0) {
    params.set("labelId", filters.labelId.join(","));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function getBoard(
  token: string,
  projectId: string,
  filters?: IssueFilters,
) {
  return apiRequest<{ board: Board }>(
    `/projects/${projectId}/board${filtersToQueryString(filters)}`,
    { token },
  );
}

export interface MoveIssueInput {
  status?: IssueStatus;
  prevIssueId?: string | null;
  nextIssueId?: string | null;
  version: number;
}

export function moveIssue(
  token: string,
  issueId: string,
  input: MoveIssueInput,
) {
  return apiRequest<{ issue: Issue }>(`/issues/${issueId}/move`, {
    method: "PATCH",
    token,
    body: input,
  });
}

export function createIssue(token: string, projectId: string, title: string) {
  return apiRequest<{ issue: Issue }>(`/projects/${projectId}/issues`, {
    method: "POST",
    token,
    body: { title },
  });
}

// Phase 6: populates the status/assignee/label filter controls.
export function listLabels(token: string, projectId: string) {
  return apiRequest<{ labels: Label[] }>(`/projects/${projectId}/labels`, {
    token,
  });
}

export function listMembers(token: string, projectId: string) {
  return apiRequest<{ members: SafeUser[] }>(`/projects/${projectId}/members`, {
    token,
  });
}

export function addMember(token: string, projectId: string, email: string) {
  return apiRequest<{ member: SafeUser }>(`/projects/${projectId}/members`, {
    method: "POST",
    token,
    body: { email },
  });
}

export function removeMember(token: string, projectId: string, userId: string) {
  return apiRequest<null>(`/projects/${projectId}/members/${userId}`, {
    method: "DELETE",
    token,
  });
}

// Admin-only account provisioning (Oct 12) - replaces the old public
// signup. createUser sets the account's initial password directly;
// there's no invite/email flow.
export function createUser(
  token: string,
  email: string,
  displayName: string,
  password: string,
) {
  return apiRequest<{ user: SafeUser }>("/admin/users", {
    method: "POST",
    token,
    body: { email, displayName, password },
  });
}

export function listUsers(token: string) {
  return apiRequest<{ users: SafeUser[] }>("/admin/users", { token });
}

// Issue detail view (Dec 8) - the backend has supported all of this
// since Phase 2/3; none of it had a client function (or a page) until
// now.

export function getIssue(token: string, issueId: string) {
  return apiRequest<{ issue: Issue }>(`/issues/${issueId}`, { token });
}

export interface UpdateIssueInput {
  title?: string;
  description?: string;
  assigneeId?: string | null;
}

export function updateIssue(
  token: string,
  issueId: string,
  input: UpdateIssueInput,
) {
  return apiRequest<{ issue: Issue }>(`/issues/${issueId}`, {
    method: "PATCH",
    token,
    body: input,
  });
}

export function closeIssue(token: string, issueId: string) {
  return apiRequest<{ issue: Issue }>(`/issues/${issueId}/close`, {
    method: "POST",
    token,
  });
}

export function reopenIssue(token: string, issueId: string) {
  return apiRequest<{ issue: Issue }>(`/issues/${issueId}/reopen`, {
    method: "POST",
    token,
  });
}

export function listComments(token: string, issueId: string) {
  return apiRequest<{ comments: Comment[] }>(`/issues/${issueId}/comments`, {
    token,
  });
}

export function createComment(
  token: string,
  issueId: string,
  bodyMarkdown: string,
  parentId?: string,
) {
  return apiRequest<{ comment: Comment }>(`/issues/${issueId}/comments`, {
    method: "POST",
    token,
    body: { bodyMarkdown, parentId },
  });
}

export function createLabel(
  token: string,
  projectId: string,
  name: string,
  color: string,
) {
  return apiRequest<{ label: Label }>(`/projects/${projectId}/labels`, {
    method: "POST",
    token,
    body: { name, color },
  });
}

export function deleteLabel(token: string, projectId: string, labelId: string) {
  return apiRequest<null>(`/projects/${projectId}/labels/${labelId}`, {
    method: "DELETE",
    token,
  });
}

export function listIssueLabels(token: string, issueId: string) {
  return apiRequest<{ labels: Label[] }>(`/issues/${issueId}/labels`, {
    token,
  });
}

// Returns the issue's full, updated label list (not just the one
// attached) - matches what the server actually sends back.
export function attachLabel(token: string, issueId: string, labelId: string) {
  return apiRequest<{ labels: Label[] }>(`/issues/${issueId}/labels`, {
    method: "POST",
    token,
    body: { labelId },
  });
}

export function detachLabel(token: string, issueId: string, labelId: string) {
  return apiRequest<null>(`/issues/${issueId}/labels/${labelId}`, {
    method: "DELETE",
    token,
  });
}
