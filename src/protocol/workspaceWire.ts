// ファイルブラウザ・画像プレビュー・Git 差分・Web プレビュー・メディア配信で共通利用するワイヤー型。

export interface FileEntry {
  name: string;
  kind: "dir" | "file" | "symlink";
  size: number;
  mtimeMs: number;
  gitStatus?: string;
}

export interface GitStatusFile {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  renamedFrom: string | null;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  dateMs: number;
}

export interface GitBranchInfo {
  name: string;
  isCurrent: boolean;
  subject?: string;
  dateMs?: number;
  ahead?: number;
  behind?: number;
}

export interface GitWorktreeListItem {
  path: string;
  branch?: string | null;
  uncommittedCount?: number;
  unmergedCommitCount?: number;
  hasChanges?: boolean;
  inUse?: boolean;
  missing?: boolean;
}

export interface ServeProcessInfo {
  pid: number;
  port: number;
  command: string;
  commandLine?: string;
  cwd?: string;
  title?: string;
}

export interface ChatImageAvailable {
  type: "image_available";
  v: number;
  id: string;
  path: string;
  mime: string;
  thumbnail: string;
  width?: number;
  height?: number;
  relatedApprovalId?: string;
}

export type WorkspaceWireMessage =
  | ChatImageAvailable
  | { type: "image_fetch_request"; v: number; id: string; maxPixelSize?: number }
  | { type: "image_fetch_response"; v: number; id: string; seq: number; data: string; eof: boolean; mime?: string; error?: string }
  | { type: "file_list_request"; v: number; id: string; path: string }
  | { type: "file_list_response"; v: number; id: string; path: string; entries: FileEntry[]; truncated?: boolean }
  | { type: "file_read_request"; v: number; id: string; path: string }
  | { type: "file_read_response"; v: number; id: string; path: string; kind: "text" | "image" | "binary" | "tooLarge" | "error";
      size?: number; mtimeMs?: number; content?: string; truncated?: boolean; imageBase64?: string; imageFormat?: string; error?: string }
  | { type: "file_search_request"; v: number; id: string; path: string; query: string; limit?: number }
  | { type: "file_search_response"; v: number; id: string; path: string; query: string; entries: FileEntry[]; truncated?: boolean }
  | { type: "dir_create_request"; v: number; id: string; baseDir: string; relative: string }
  | { type: "dir_create_response"; v: number; id: string; path?: string; ok: boolean; error?: string }
  | { type: "git_status_request"; v: number; id: string; path: string }
  | { type: "git_status_response"; v: number; id: string; isRepo: boolean; branch?: string | null; upstream?: string | null;
      ahead?: number; behind?: number; files?: GitStatusFile[]; repoRoot?: string; diffAdditions?: number; diffDeletions?: number;
      mergeTarget?: string | null; mergeAheadCount?: number; mergeBusy?: string | null; mergeCanQueue?: boolean; mergeState?: string }
  | { type: "git_diff_request"; v: number; id: string; path: string; file?: string; staged?: boolean; commit?: string | null }
  | { type: "git_diff_response"; v: number; id: string; isRepo: boolean; diff: string; truncated?: boolean }
  | { type: "git_log_request"; v: number; id: string; path: string; limit?: number }
  | { type: "git_log_response"; v: number; id: string; isRepo: boolean; commits: GitCommitInfo[] }
  | { type: "git_branch_list_request"; v: number; id: string; path: string }
  | { type: "git_branch_list_response"; v: number; id: string; isRepo: boolean; branches: GitBranchInfo[] }
  | { type: "git_checkout_request"; v: number; id: string; path: string; branch: string; create: boolean }
  | { type: "git_checkout_response"; v: number; id: string; ok: boolean; branch?: string; error?: string | null }
  | { type: "git_discard_request"; v: number; id: string; path: string; files: string[] }
  | { type: "git_discard_response"; v: number; id: string; ok: boolean; error?: string | null }
  | { type: "git_init_request"; v: number; id: string; path: string }
  | { type: "git_init_response"; v: number; id: string; ok: boolean; error?: string | null }
  | { type: "git_worktree_list_request"; v: number; id: string; path: string }
  | { type: "git_worktree_list_response"; v: number; id: string; isRepo: boolean; worktrees: GitWorktreeListItem[]; removedPaths?: string[] }
  | { type: "git_worktree_remove_request"; v: number; id: string; path: string; force: boolean }
  | { type: "git_worktree_remove_response"; v: number; id: string; ok: boolean; error?: string | null }
  | { type: "git_merge_check_request"; v: number; id: string; path: string; target?: string }
  | { type: "git_merge_check_response"; v: number; id: string; ok?: boolean; branch?: string; target?: string; aheadCount?: number;
      commits?: GitCommitInfo[]; diffAdditions?: number; diffDeletions?: number; fileCount?: number; uncommittedCount?: number;
      targetLocation?: unknown; conflictPaths?: string[]; busy?: string | null; error?: string | null }
  | { type: "preview_open"; v: number; id: string; target: string }
  | { type: "preview_ready"; v: number; id: string; url: string }
  | { type: "preview_error"; v: number; id: string; message: string }
  | { type: "preview_close"; v: number; id: string }
  | { type: "serve_list_request"; v: number; id: string }
  | { type: "serve_list_response"; v: number; id: string; servers: ServeProcessInfo[] }
  | { type: "serve_stop_request"; v: number; id: string; pid: number; port: number }
  | { type: "serve_stop_response"; v: number; id: string; ok: boolean; error?: string | null }
  | { type: "web_media_token_request"; v: number; id: string; path: string }
  | { type: "web_media_token_response"; v: number; id: string; token: string; url: string; mime: string; size: number; name: string }
  | { type: "web_tunnel_open_request"; v: number; id: string; targetUrl: string; routeViaHost?: boolean }
  | { type: "web_tunnel_open_response"; v: number; id: string; token: string; proxyUrl: string; targetUrl: string; label?: string }
  | { type: "web_tunnel_close_request"; v: number; id: string; token: string }
  | { type: "web_tunnel_close_response"; v: number; id: string; ok: boolean };

export const workspaceWireTypes = [
  "image_available", "image_fetch_request", "image_fetch_response",
  "file_list_request", "file_list_response", "file_read_request", "file_read_response",
  "file_search_request", "file_search_response", "dir_create_request", "dir_create_response",
  "git_status_request", "git_status_response", "git_diff_request", "git_diff_response",
  "git_log_request", "git_log_response", "git_branch_list_request", "git_branch_list_response",
  "git_checkout_request", "git_checkout_response", "git_discard_request", "git_discard_response",
  "git_init_request", "git_init_response", "git_worktree_list_request", "git_worktree_list_response",
  "git_worktree_remove_request", "git_worktree_remove_response",
  "git_merge_check_request", "git_merge_check_response",
  "preview_open", "preview_ready", "preview_error", "preview_close",
  "serve_list_request", "serve_list_response", "serve_stop_request", "serve_stop_response",
  "web_media_token_request", "web_media_token_response",
  "web_tunnel_open_request", "web_tunnel_open_response",
  "web_tunnel_close_request", "web_tunnel_close_response",
] as const;

const workspaceWireTypeSet = new Set<string>(workspaceWireTypes);

export function isWorkspaceWireType(type: unknown): type is typeof workspaceWireTypes[number] {
  return typeof type === "string" && workspaceWireTypeSet.has(type);
}

function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasStr(value: Record<string, unknown>, ...fields: string[]): boolean {
  return fields.every(field => typeof value[field] === "string");
}

export function isWorkspaceWireMessage(value: Record<string, unknown>): boolean {
  switch (value.type) {
    case "image_available":
      return hasStr(value, "id", "path", "mime", "thumbnail");
    case "image_fetch_response":
      return hasStr(value, "id", "data") && typeof value.eof === "boolean" && typeof value.seq === "number";
    case "file_list_response":
      return hasStr(value, "id", "path") && Array.isArray(value.entries);
    case "file_read_response":
      return hasStr(value, "id", "path", "kind");
    case "file_search_response":
      return hasStr(value, "id", "path", "query") && Array.isArray(value.entries);
    case "dir_create_response":
      return hasStr(value, "id") && typeof value.ok === "boolean";
    case "git_status_response":
      return hasStr(value, "id") && typeof value.isRepo === "boolean";
    case "git_diff_response":
      return hasStr(value, "id", "diff") && typeof value.isRepo === "boolean";
    case "git_log_response":
      return hasStr(value, "id") && typeof value.isRepo === "boolean" && Array.isArray(value.commits);
    case "git_branch_list_response":
      return hasStr(value, "id") && typeof value.isRepo === "boolean" && Array.isArray(value.branches);
    case "git_checkout_response":
    case "git_discard_response":
    case "git_init_response":
    case "git_worktree_remove_response":
      return hasStr(value, "id") && typeof value.ok === "boolean";
    case "git_worktree_list_response":
      return hasStr(value, "id") && typeof value.isRepo === "boolean" && Array.isArray(value.worktrees);
    case "git_merge_check_response":
      return hasStr(value, "id");
    case "preview_ready":
      return hasStr(value, "id", "url");
    case "preview_error":
      return hasStr(value, "id", "message");
    case "serve_list_response":
      return hasStr(value, "id") && Array.isArray(value.servers) && value.servers.every(item => isRec(item) && typeof item.pid === "number" && typeof item.port === "number");
    case "serve_stop_response":
      return hasStr(value, "id") && typeof value.ok === "boolean";
    case "web_media_token_response":
      return hasStr(value, "id", "token", "url", "mime", "name") && typeof value.size === "number";
    case "web_tunnel_open_response":
      return hasStr(value, "id", "token", "proxyUrl", "targetUrl");
    case "web_tunnel_close_response":
      return hasStr(value, "id") && typeof value.ok === "boolean";
    default:
      return hasStr(value, "id");
  }
}
