import { createEffect, createMemo, createSignal } from "solid-js";
import { For, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import { buildAiCommitPrompt } from "../domain/unifiedDiff";
import type { GitDiffStore } from "../stores/gitDiffStore";
import { ApiIcon } from "./ApiIcon";
import { Sheet } from "./Sheet";
import { SignalSpinner, UiIcon } from "./UiIcon";
import "./gitDiff.css";

export { createGitDiffStore } from "../stores/gitDiffStore";

const INITIAL_DIFF_LINES_PER_FILE = 400;
const DIFF_LINES_STEP = 800;

export interface GitDiffSheetProps {
  store: GitDiffStore;
  onAskCommit?: (prompt: string) => void;
}

type GitTab = "changes" | "diff" | "history" | "branches";

export function GitDiffSheet(props: GitDiffSheetProps) {
  const [tab, setTab] = createSignal<GitTab>("changes");
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [confirmDiscardStep, setConfirmDiscardStep] = createSignal<0 | 1 | 2>(0);
  const [commitNote, setCommitNote] = createSignal("");
  const [showCommitBox, setShowCommitBox] = createSignal(false);
  const [newBranch, setNewBranch] = createSignal("");
  const [expandedLimits, setExpandedLimits] = createSignal<Record<string, number>>({});

  const status = () => props.store.status();
  const staged = createMemo(() => (status()?.files ?? []).filter(f => f.indexStatus !== " " && f.indexStatus !== "?"));
  const unstaged = createMemo(() => (status()?.files ?? []).filter(f => f.worktreeStatus !== " " && f.worktreeStatus !== "?"));
  const untracked = createMemo(() => (status()?.files ?? []).filter(f => f.indexStatus === "?" && f.worktreeStatus === "?"));
  const diffRatio = createMemo(() => {
    const add = status()?.diffAdditions ?? 0;
    const del = status()?.diffDeletions ?? 0;
    const total = add + del;
    if (total <= 0) return undefined;
    return { addPct: Math.round((add / total) * 100), add, del };
  });

  createEffect(() => props.store.diffState()?.diff, () => {
    setExpandedLimits({});
  });

  createEffect(() => status()?.files, (files) => {
    const valid = new Set((files ?? []).map(f => f.path));
    setSelected(cur => {
      if (cur.size === 0) return cur;
      let changed = false;
      const next = new Set<string>();
      for (const path of cur) {
        if (valid.has(path)) next.add(path);
        else changed = true;
      }
      return changed ? next : cur;
    });
  });

  createEffect(() => tab(), () => {
    setConfirmDiscardStep(0);
  });

  function toggleSelected(path: string): void {
    setSelected(cur => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    setConfirmDiscardStep(0);
  }

  function openDiffView(opts: { file?: string; staged?: boolean; commit?: string; title?: string }): void {
    setExpandedLimits({});
    setTab("diff");
    void props.store.loadDiff(opts);
  }

  async function executeDiscard(): Promise<void> {
    if (confirmDiscardStep() === 0) { setConfirmDiscardStep(1); return; }
    if (confirmDiscardStep() === 1) { setConfirmDiscardStep(2); return; }
    const files = [...selected()];
    setConfirmDiscardStep(0);
    if (await props.store.discardFiles(files)) {
      setSelected(new Set<string>());
    }
  }

  function sendAiCommit(): void {
    if (!props.onAskCommit) return;
    const files = [...selected()];
    const prompt = buildAiCommitPrompt(files, commitNote());
    props.onAskCommit(prompt);
    setCommitNote("");
    setShowCommitBox(false);
    props.store.close();
  }

  return (
    <Sheet
      title={t("差分", "Diff")}
      class="git-diff-sheet"
      swipeToDismiss="header"
      swipeDownToDismiss="header"
      onClose={() => props.store.close()}
      actions={
        <button type="button" class="icon-button" aria-label={t("再読み込み", "Reload")} title={t("再読み込み", "Reload")}
          onClick={() => {
            void props.store.refreshStatus();
            void props.store.loadHistory();
            void props.store.loadBranchesAndWorktrees();
          }}>
          <ApiIcon name="refresh" size={18} />
        </button>
      }
    >
      <div class="git-shell">
        <Show when={status()?.isRepo}>
          <div class="git-summary-bar mono">
            <span class="git-branch-pill">
              <UiIcon name="branch" size={13} />
              <span>{status()?.branch || "HEAD"}</span>
            </span>
            <Show when={(status()?.ahead ?? 0) > 0 || (status()?.behind ?? 0) > 0}>
              <span class="git-sync-stat muted">
                <Show when={(status()?.ahead ?? 0) > 0}><span>+{status()?.ahead}↑</span></Show>
                <Show when={(status()?.behind ?? 0) > 0}><span>{status()?.behind}↓</span></Show>
              </span>
            </Show>
            <Show when={diffRatio()}>
              {ratio => (
                <div class="git-ratio-group">
                  <span class="git-stat-add">+{ratio().add}</span>
                  <span class="git-stat-del">−{ratio().del}</span>
                  <span class="git-ratio-bar" aria-hidden="true">
                    <i style={{ width: `${ratio().addPct}%` }} />
                  </span>
                </div>
              )}
            </Show>
          </div>
        </Show>

        <div class="git-tabs" role="tablist" aria-label={t("Git 表示", "Git views")} data-sheet-no-swipe="">
          <button type="button" role="tab" aria-selected={tab() === "changes" ? "true" : "false"}
            onClick={() => setTab("changes")}>
            <span>{t("変更", "Changes")}</span>
            <Show when={(status()?.files.length ?? 0) > 0}>
              <span class="git-tab-count mono">{status()?.files.length}</span>
            </Show>
          </button>
          <button type="button" role="tab" aria-selected={tab() === "diff" ? "true" : "false"}
            onClick={() => { setTab("diff"); if (!props.store.diffState()) void props.store.loadDiff(); }}>{t("差分", "Diff")}</button>
          <button type="button" role="tab" aria-selected={tab() === "history" ? "true" : "false"}
            onClick={() => { setTab("history"); void props.store.loadHistory(); }}>{t("履歴", "History")}</button>
          <button type="button" role="tab" aria-selected={tab() === "branches" ? "true" : "false"}
            onClick={() => { setTab("branches"); void props.store.loadBranchesAndWorktrees(); }}>{t("ブランチ", "Branches")}</button>
        </div>

        <Show when={props.store.error()}>{err => <p class="error-message git-err" role="alert">{err()}</p>}</Show>

        <Show when={props.store.loading()} fallback={
          <Show when={status()?.isRepo !== false} fallback={
            <div class="git-non-repo">
              <UiIcon name="branch" size={28} />
              <p class="muted">{t("Git 未初期化", "Not a Git repo")}</p>
              <button type="button" class="action-button" disabled={props.store.busyAction()}
                onClick={() => void props.store.initRepo()}>git init</button>
            </div>
          }>
            <div class="git-panel">
              <Show when={tab() === "changes"}>
                <div class="git-changes-toolbar">
                  <button type="button" class="action-button" onClick={() => openDiffView({ title: t("未ステージ", "Unstaged") })}>{t("未ステージ", "Unstaged")}</button>
                  <button type="button" class="action-button" onClick={() => openDiffView({ staged: true, title: t("ステージ済み", "Staged") })}>{t("ステージ済み", "Staged")}</button>
                </div>
                <Show when={(status()?.files.length ?? 0) === 0}>
                  <p class="empty-state">{t("変更なし", "No changes")}</p>
                </Show>
                <Show when={staged().length > 0}>
                  <section class="git-group">
                    <h4 class="mono">STAGED · {staged().length}</h4>
                    <For each={staged()}>{file => (
                      <div class="git-file-row">
                        <input type="checkbox" aria-label={t(`${file.path} を選択`, `Select ${file.path}`)} checked={selected().has(file.path)} onChange={() => toggleSelected(file.path)} />
                        <button type="button" class="git-file-btn" onClick={() => openDiffView({ file: file.path, staged: true, title: `${file.path} (Staged)` })}>
                          <span class="git-code mono" data-kind="staged">{file.indexStatus}</span>
                          <span class="mono">{file.path}</span>
                        </button>
                      </div>
                    )}</For>
                  </section>
                </Show>
                <Show when={unstaged().length > 0}>
                  <section class="git-group">
                    <h4 class="mono">CHANGES · {unstaged().length}</h4>
                    <For each={unstaged()}>{file => (
                      <div class="git-file-row">
                        <input type="checkbox" aria-label={t(`${file.path} を選択`, `Select ${file.path}`)} checked={selected().has(file.path)} onChange={() => toggleSelected(file.path)} />
                        <button type="button" class="git-file-btn" onClick={() => openDiffView({ file: file.path, staged: false, title: file.path })}>
                          <span class="git-code mono">{file.worktreeStatus}</span>
                          <span class="mono">{file.path}</span>
                        </button>
                      </div>
                    )}</For>
                  </section>
                </Show>
                <Show when={untracked().length > 0}>
                  <section class="git-group">
                    <h4 class="mono">UNTRACKED · {untracked().length}</h4>
                    <For each={untracked()}>{file => (
                      <div class="git-file-row">
                        <input type="checkbox" aria-label={t(`${file.path} を選択`, `Select ${file.path}`)} checked={selected().has(file.path)} onChange={() => toggleSelected(file.path)} />
                        <button type="button" class="git-file-btn" onClick={() => openDiffView({ file: file.path, title: file.path })}>
                          <span class="git-code mono" data-kind="new">?</span>
                          <span class="mono">{file.path}</span>
                        </button>
                      </div>
                    )}</For>
                  </section>
                </Show>

                <Show when={(status()?.files.length ?? 0) > 0}>
                  <div class="git-bottom-actions">
                    <Show when={selected().size > 0}>
                      <button type="button" class="action-button git-discard-btn"
                        data-step={confirmDiscardStep()}
                        disabled={props.store.busyAction()}
                        onClick={() => void executeDiscard()}>
                        <ApiIcon name="trash" size={14} />
                        <span>
                          {confirmDiscardStep() === 0 ? t(`破棄 (${selected().size})`, `Discard (${selected().size})`)
                            : confirmDiscardStep() === 1 ? t("確認", "Confirm")
                              : t("実行", "Discard now")}
                        </span>
                      </button>
                    </Show>
                    <Show when={props.onAskCommit}>
                      <button type="button" class="action-button git-ai-commit-btn" onClick={() => setShowCommitBox(open => !open)}>
                        <ApiIcon name="sparkles" size={15} /><span>{t("AI コミット", "AI Commit")}</span>
                      </button>
                    </Show>
                  </div>
                </Show>

                <Show when={showCommitBox()}>
                  <div class="git-commit-box">
                    <textarea rows={2} aria-label={t("コミットメモ", "Commit note")} placeholder={t("メモ（任意）", "Note (optional)")} value={commitNote()}
                      onInput={e => setCommitNote(e.currentTarget.value)} />
                    <button type="button" class="action-button git-send-commit" onClick={sendAiCommit}>
                      <ApiIcon name="send" size={14} /><span>{t("送信", "Send")}</span>
                    </button>
                  </div>
                </Show>
              </Show>

              <Show when={tab() === "diff"}>
                <Show when={props.store.diffState()} fallback={<p class="empty-state">{t("差分なし", "No diff")}</p>}>
                  {view => (
                    <div class="git-diff-view">
                      <div class="git-diff-title mono">{view().title}</div>
                      <Show when={view().error}>{err => <p class="error-message git-err">{err()}</p>}</Show>
                      <Show when={view().loading} fallback={
                        <Show when={view().parsed.length > 0} fallback={<p class="empty-state">{t("差分なし", "No diff")}</p>}>
                          <For each={view().parsed}>{file => {
                            const limit = () => expandedLimits()[file.path] ?? INITIAL_DIFF_LINES_PER_FILE;
                            return (
                              <section class="diff-file">
                                <header class="diff-file-header mono">
                                  <span>{file.path}</span>
                                  <span>
                                    <span class="git-stat-add">+{file.additions}</span>{" "}
                                    <span class="git-stat-del">−{file.deletions}</span>
                                  </span>
                                </header>
                                <div class="diff-lines">
                                  <For each={file.lines.slice(0, limit())}>{line => (
                                    <div class="diff-line mono" data-kind={line.kind}>
                                      <span class="diff-ln">{line.oldLine ?? ""}</span>
                                      <span class="diff-ln">{line.newLine ?? ""}</span>
                                      <span class="diff-sig">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                                      <code>{line.text || " "}</code>
                                    </div>
                                  )}</For>
                                  <Show when={file.lines.length > limit()}>
                                    <div class="diff-more">
                                      <button type="button" class="action-button mono"
                                        onClick={() => setExpandedLimits(m => ({ ...m, [file.path]: limit() + DIFF_LINES_STEP }))}>
                                        {t(
                                          `+ ${Math.min(DIFF_LINES_STEP, file.lines.length - limit())} 行 (${file.lines.length - limit()} 残り)`,
                                          `+ ${Math.min(DIFF_LINES_STEP, file.lines.length - limit())} lines (${file.lines.length - limit()} left)`,
                                        )}
                                      </button>
                                    </div>
                                  </Show>
                                </div>
                              </section>
                            );
                          }}</For>
                          <Show when={view().truncated}>
                            <p class="muted mono git-truncated">{t("200 KB まで", "Up to 200 KB")}</p>
                          </Show>
                        </Show>
                      }>
                        <div class="git-loading" role="status" aria-label={t("読み込み中", "Loading")}><SignalSpinner size={24} /></div>
                      </Show>
                    </div>
                  )}
                </Show>
              </Show>

              <Show when={tab() === "history"}>
                <ul class="git-commit-list">
                  <For each={props.store.commits()} fallback={<li class="empty-state">{t("履歴なし", "No commits")}</li>}>
                    {commit => (
                      <li>
                        <button type="button" class="git-commit-row"
                          onClick={() => openDiffView({ commit: commit.hash, title: `${commit.shortHash} ${commit.subject}` })}>
                          <span class="mono git-hash">{commit.shortHash}</span>
                          <span class="git-subject">{commit.subject}</span>
                          <small class="muted">{commit.authorName}</small>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>

              <Show when={tab() === "branches"}>
                <form class="git-new-branch" onSubmit={event => {
                  event.preventDefault();
                  const name = newBranch().trim();
                  if (!name) return;
                  void props.store.checkoutBranch(name, true).then(ok => { if (ok) setNewBranch(""); });
                }}>
                  <input type="text" aria-label={t("新規ブランチ名", "New branch name")} placeholder={t("新規ブランチ", "New branch")} value={newBranch()}
                    onInput={e => setNewBranch(e.currentTarget.value)} />
                  <button type="submit" class="action-button" disabled={props.store.busyAction() || !newBranch().trim()}>
                    <ApiIcon name="plus" size={15} /><span>{t("作成", "Create")}</span>
                  </button>
                </form>
                <section class="git-group">
                  <h4 class="mono">BRANCHES</h4>
                  <For each={props.store.branches()}>{branch => (
                    <div class="git-file-row">
                      <button type="button" class="git-file-btn" disabled={branch.isCurrent || props.store.busyAction()}
                        onClick={() => void props.store.checkoutBranch(branch.name)}>
                        <span class="git-branch-mark" data-current={branch.isCurrent ? "true" : undefined}>
                          <Show when={branch.isCurrent}><ApiIcon name="check" size={14} /></Show>
                        </span>
                        <span class="mono">{branch.name}</span>
                      </button>
                    </div>
                  )}</For>
                </section>
                <Show when={props.store.worktrees().length > 0}>
                  <section class="git-group">
                    <h4 class="mono">WORKTREES · {props.store.worktrees().length}</h4>
                    <For each={props.store.worktrees()}>{wt => (
                      <div class="git-wt-row">
                        <div class="git-wt-meta">
                          <strong class="mono git-wt-title">
                            <UiIcon name="worktree" size={14} />
                            <span>{wt.branch || "(detached)"}</span>
                          </strong>
                          <small class="mono muted">{wt.path}</small>
                          <small class="mono muted">
                            M:{wt.uncommittedCount ?? 0} · U:{wt.unmergedCommitCount ?? 0}
                            {wt.inUse ? " · ACTIVE" : ""}
                          </small>
                        </div>
                        <Show when={!wt.inUse}>
                          <button type="button" class="icon-button git-wt-remove" aria-label={t("ワークツリーを削除", "Remove worktree")}
                            disabled={props.store.busyAction()}
                            onClick={() => void props.store.removeWorktree(wt.path, !!wt.hasChanges || !!wt.missing)}>
                            <ApiIcon name="trash" size={16} />
                          </button>
                        </Show>
                      </div>
                    )}</For>
                  </section>
                </Show>
              </Show>
            </div>
          </Show>
        }>
          <div class="git-loading" role="status" aria-label={t("読み込み中", "Loading")}><SignalSpinner size={24} /></div>
        </Show>
      </div>
    </Sheet>
  );
}
