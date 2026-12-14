import { createSignal } from "solid-js";
import { parseUnifiedDiff, type ParsedDiffFile } from "../domain/unifiedDiff";
import { t } from "../i18n/locale";
import type {
  GitBranchInfo, GitCommitInfo, GitStatusFile, GitWorktreeListItem,
} from "../protocol/workspaceWire";
import type { WsClient } from "../protocol/wsClient";

export interface GitStatusSnapshot {
  isRepo: boolean;
  branch?: string | null;
  upstream?: string | null;
  ahead: number;
  behind: number;
  files: GitStatusFile[];
  repoRoot?: string;
  diffAdditions?: number;
  diffDeletions?: number;
  mergeTarget?: string | null;
  mergeAheadCount?: number;
}

export interface GitDiffViewState {
  title: string;
  diff: string;
  parsed: ParsedDiffFile[];
  truncated: boolean;
  loading: boolean;
  error?: string;
}

const DEMO_DIFF = `diff --git a/src/index.ts b/src/index.ts
index 1234567..89abcde 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,4 +1,6 @@
 export function greet(name: string) {
-  return "Hello " + name;
+  const label = name.trim() || "Tailii";
+  return \`Hello, \${label}!\`;
 }
+export const version = "2.0";
`;

export function createGitDiffStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
) {
  const [cwd, setCwd] = createSignal<string>();
  const [presented, setPresented] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [status, setStatus] = createSignal<GitStatusSnapshot>();
  const [diffState, setDiffState] = createSignal<GitDiffViewState>();
  const [commits, setCommits] = createSignal<GitCommitInfo[]>([]);
  const [branches, setBranches] = createSignal<GitBranchInfo[]>([]);
  const [worktrees, setWorktrees] = createSignal<GitWorktreeListItem[]>([]);
  const [busyAction, setBusyAction] = createSignal(false);
  let statusSeq = 0;
  let diffSeq = 0;
  let logSeq = 0;
  let branchSeq = 0;

  async function refreshStatus(targetPath?: string): Promise<void> {
    const path = targetPath ?? cwd();
    if (!path) return;
    const reqSeq = ++statusSeq;
    setLoading(true);
    setError(undefined);
    if (isDemo()) {
      setStatus({
        isRepo: true,
        branch: "feat/web-tools",
        upstream: "origin/feat/web-tools",
        ahead: 2,
        behind: 0,
        repoRoot: path,
        diffAdditions: 3,
        diffDeletions: 1,
        files: [
          { path: "src/index.ts", indexStatus: " ", worktreeStatus: "M", renamedFrom: null },
          { path: "README.md", indexStatus: "M", worktreeStatus: " ", renamedFrom: null },
          { path: "src/app.tsx", indexStatus: "?", worktreeStatus: "?", renamedFrom: null },
        ],
      });
      setLoading(false);
      return;
    }
    const client = socket();
    if (!client) {
      setLoading(false);
      setError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }
    try {
      const reply = await client.request(
        { type: "git_status_request", v: version(), id: client.makeId(), path },
        15_000,
        { accept: msg => msg.type === "git_status_response" },
      );
      if (reqSeq !== statusSeq || cwd() !== path || reply.type !== "git_status_response") return;
      setStatus({
        isRepo: reply.isRepo,
        branch: reply.branch,
        upstream: reply.upstream,
        ahead: reply.ahead ?? 0,
        behind: reply.behind ?? 0,
        files: reply.files ?? [],
        repoRoot: reply.repoRoot,
        diffAdditions: reply.diffAdditions,
        diffDeletions: reply.diffDeletions,
        mergeTarget: reply.mergeTarget,
        mergeAheadCount: reply.mergeAheadCount,
      });
    } catch (err) {
      if (reqSeq === statusSeq && cwd() === path) {
        setError(err instanceof Error ? err.message : t("Git 状態を取得できませんでした。", "Could not fetch Git status."));
      }
    } finally {
      if (reqSeq === statusSeq) setLoading(false);
    }
  }

  async function loadDiff(options: { file?: string; staged?: boolean; commit?: string; title?: string } = {}): Promise<void> {
    const path = cwd();
    if (!path) return;
    const reqSeq = ++diffSeq;
    const title = options.title ?? options.file ?? (options.commit
      ? t(`コミット ${options.commit.slice(0, 7)}`, `Commit ${options.commit.slice(0, 7)}`)
      : options.staged ? t("ステージ済みの差分", "Staged diff") : t("すべての変更差分", "All changes"));
    setDiffState({ title, diff: "", parsed: [], truncated: false, loading: true });
    if (isDemo()) {
      setDiffState({ title, diff: DEMO_DIFF, parsed: parseUnifiedDiff(DEMO_DIFF), truncated: false, loading: false });
      return;
    }
    const client = socket();
    if (!client) {
      setDiffState({ title, diff: "", parsed: [], truncated: false, loading: false, error: t("ホストに接続していません。", "Not connected to host.") });
      return;
    }
    try {
      const reply = await client.request(
        {
          type: "git_diff_request", v: version(), id: client.makeId(), path,
          ...(options.file ? { file: options.file } : {}),
          ...(options.staged !== undefined ? { staged: options.staged } : {}),
          ...(options.commit ? { commit: options.commit } : {}),
        },
        20_000,
        { accept: msg => msg.type === "git_diff_response" },
      );
      if (reqSeq !== diffSeq || cwd() !== path || reply.type !== "git_diff_response") return;
      setDiffState({
        title,
        diff: reply.diff,
        parsed: parseUnifiedDiff(reply.diff),
        truncated: !!reply.truncated,
        loading: false,
      });
    } catch (err) {
      if (reqSeq !== diffSeq || cwd() !== path) return;
      setDiffState({
        title, diff: "", parsed: [], truncated: false, loading: false,
        error: err instanceof Error ? err.message : t("差分を取得できませんでした。", "Could not fetch diff."),
      });
    }
  }

  async function loadHistory(): Promise<void> {
    const path = cwd();
    if (!path) return;
    const reqSeq = ++logSeq;
    if (isDemo()) {
      setCommits([
        { hash: "a1b2c3d4e5f6", shortHash: "a1b2c3d", subject: t("feat(web): 差分ビューアのデモ", "feat(web): diff viewer demo"), authorName: "Tailii", dateMs: Date.now() - 3600_000 },
        { hash: "9876543210ab", shortHash: "9876543", subject: t("fix(web): 画面端スワイプの調整", "fix(web): tune edge swipe handling"), authorName: "Tailii", dateMs: Date.now() - 86400_000 },
      ]);
      return;
    }
    const client = socket();
    if (!client) return;
    try {
      const reply = await client.request(
        { type: "git_log_request", v: version(), id: client.makeId(), path, limit: 50 },
        15_000,
        { accept: msg => msg.type === "git_log_response" },
      );
      if (reqSeq === logSeq && cwd() === path && reply.type === "git_log_response") setCommits(reply.commits);
    } catch { /* ignore */ }
  }

  async function loadBranchesAndWorktrees(): Promise<void> {
    const path = cwd();
    if (!path) return;
    const reqSeq = ++branchSeq;
    if (isDemo()) {
      setBranches([
        { name: "main", isCurrent: false },
        { name: "feat/web-tools", isCurrent: true },
      ]);
      setWorktrees([
        { path, branch: "feat/web-tools", uncommittedCount: 3, unmergedCommitCount: 2, hasChanges: true, inUse: true },
      ]);
      return;
    }
    const client = socket();
    if (!client) return;
    const [bRes, wRes] = await Promise.allSettled([
      client.request({ type: "git_branch_list_request", v: version(), id: client.makeId(), path }, 15_000, { accept: m => m.type === "git_branch_list_response" }),
      client.request({ type: "git_worktree_list_request", v: version(), id: client.makeId(), path }, 15_000, { accept: m => m.type === "git_worktree_list_response" }),
    ]);
    if (reqSeq !== branchSeq || cwd() !== path) return;
    if (bRes.status === "fulfilled" && bRes.value.type === "git_branch_list_response") setBranches(bRes.value.branches);
    if (wRes.status === "fulfilled" && wRes.value.type === "git_worktree_list_response") setWorktrees(wRes.value.worktrees);
  }

  async function discardFiles(files: string[]): Promise<boolean> {
    const path = cwd();
    if (!path || !files.length) return false;
    setBusyAction(true);
    setError(undefined);
    try {
      if (isDemo()) {
        setStatus(cur => cur ? { ...cur, files: cur.files.filter(f => !files.includes(f.path)) } : cur);
        return true;
      }
      const client = socket();
      if (!client) throw new Error(t("ホストに接続していません。", "Not connected to host."));
      const reply = await client.request(
        { type: "git_discard_request", v: version(), id: client.makeId(), path, files },
        15_000,
        { accept: msg => msg.type === "git_discard_response" },
      );
      if (reply.type === "git_discard_response" && !reply.ok) {
        throw new Error(reply.error || t("変更を破棄できませんでした。", "Could not discard changes."));
      }
      await refreshStatus(path);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("変更を破棄できませんでした。", "Could not discard changes."));
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  async function checkoutBranch(branch: string, create = false): Promise<boolean> {
    const path = cwd();
    if (!path || !branch.trim()) return false;
    setBusyAction(true);
    setError(undefined);
    try {
      if (isDemo()) {
        setBranches(list => list.map(b => ({ ...b, isCurrent: b.name === branch })).concat(
          create ? [{ name: branch, isCurrent: true }] : [],
        ));
        setStatus(cur => cur ? { ...cur, branch } : cur);
        return true;
      }
      const client = socket();
      if (!client) throw new Error(t("ホストに接続していません。", "Not connected to host."));
      const reply = await client.request(
        { type: "git_checkout_request", v: version(), id: client.makeId(), path, branch: branch.trim(), create },
        15_000,
        { accept: msg => msg.type === "git_checkout_response" },
      );
      if (reply.type === "git_checkout_response" && !reply.ok) {
        throw new Error(reply.error || t("ブランチを切り替えられませんでした。", "Could not switch branches."));
      }
      await Promise.all([refreshStatus(path), loadBranchesAndWorktrees()]);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ブランチを切り替えられませんでした。", "Could not switch branches."));
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  async function removeWorktree(worktreePath: string, force = false): Promise<boolean> {
    setBusyAction(true);
    setError(undefined);
    try {
      if (isDemo()) {
        setWorktrees(list => list.filter(w => w.path !== worktreePath));
        return true;
      }
      const client = socket();
      if (!client) throw new Error(t("ホストに接続していません。", "Not connected to host."));
      const reply = await client.request(
        { type: "git_worktree_remove_request", v: version(), id: client.makeId(), path: worktreePath, force },
        20_000,
        { accept: msg => msg.type === "git_worktree_remove_response" },
      );
      if (reply.type === "git_worktree_remove_response" && !reply.ok) {
        throw new Error(reply.error || t("ワークツリーを削除できませんでした。", "Could not remove worktree."));
      }
      await loadBranchesAndWorktrees();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ワークツリーを削除できませんでした。", "Could not remove worktree."));
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  async function initRepo(): Promise<boolean> {
    const path = cwd();
    if (!path) return false;
    setBusyAction(true);
    try {
      const client = socket();
      if (!client) throw new Error(t("ホストに接続していません。", "Not connected to host."));
      const reply = await client.request(
        { type: "git_init_request", v: version(), id: client.makeId(), path },
        15_000,
        { accept: msg => msg.type === "git_init_response" },
      );
      if (reply.type === "git_init_response" && !reply.ok) throw new Error(reply.error || t("git init に失敗しました。", "git init failed."));
      await refreshStatus(path);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("git init に失敗しました。", "git init failed."));
      return false;
    } finally {
      setBusyAction(false);
    }
  }

  function open(targetCwd: string): void {
    const changed = cwd() !== targetCwd;
    setCwd(targetCwd);
    setPresented(true);
    setDiffState(undefined);
    if (changed) {
      setStatus(undefined);
      setCommits([]);
      setBranches([]);
      setWorktrees([]);
      setError(undefined);
    }
    void refreshStatus(targetCwd);
    void loadHistory();
    void loadBranchesAndWorktrees();
  }

  function close(): void {
    setPresented(false);
  }

  return {
    cwd, presented, loading, error, status, diffState, commits, branches, worktrees, busyAction,
    open, close, refreshStatus, loadDiff, loadHistory, loadBranchesAndWorktrees,
    discardFiles, checkoutBranch, removeWorktree, initRepo,
  };
}

export type GitDiffStore = ReturnType<typeof createGitDiffStore>;
