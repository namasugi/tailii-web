import { afterEach, describe, expect, it } from "vitest";
import {
  agyGroupTitle, apiCostText, apiCostTitle, apiUsageErrorText, claudeMoneyText, claudeRows,
  codexLimitResetExpiryLines, codexRows, creditBalanceText, limitResetExpiryText, limitResetRows,
  monthlyCreditsErrorText, monthlyCreditsTitle, resetText, staleText,
} from "../src/domain/accountUsageDisplay";
import {
  apiAgentError, apiAgentOutcome, apiAgentProgressDisplay, formatApiAgentUsd,
} from "../src/domain/apiAgent";
import { handoffError } from "../src/domain/apiAgentHandoff";
import {
  directApiAttachmentError, directApiError, directApiPrompts, directApiSettings,
} from "../src/domain/directApi";
import {
  FilterTabStore, sessionFilterNames, suggestFilterTabName,
} from "../src/domain/filterTabs";
import { createDemoSession, SessionCreationUnconfirmed } from "../src/domain/newSession";
import {
  formatNoticeTimestamp, noticeCategories, noticeGroupLabel, NoticeHistory,
} from "../src/domain/notices";
import { paneProgress, paneSnippet } from "../src/domain/panePreview";
import { REVIEW_CARD_REASONS, reviewReasonLabel } from "../src/domain/reviewCards";
import { drawingAssetLabel, reviewPinText } from "../src/domain/reviewDraft";
import { defaultSessionFilters, type SessionListItem } from "../src/domain/sessionFilters";
import { buildAiCommitPrompt } from "../src/domain/unifiedDiff";
import { locale, setLocale } from "../src/i18n/locale";
import { newProgressCue } from "../src/kyubi/characterReaction";
import { apiAgentModes } from "../src/protocol/apiAgentWire";
import { createDemoData, demoConfirmations } from "../src/protocol/demoData";
import { createDemoReviewDeck, demoReviewMedia, loadDemoReviewMedia } from "../src/protocol/demoReviews";
import { WsClient } from "../src/protocol/wsClient";
import { createReviewStore, visibleChatText } from "../src/stores/reviewStore";
import {
  claudeModes, codexApprovals, codexModes, codexSandboxes, effortTitle,
} from "../src/stores/sessionSettingsStore";

const JP_RE = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]/;

function expectEnglish(value: string | null | undefined): void {
  expect(value).toBeTruthy();
  expect(JP_RE.test(value!)).toBe(false);
}

afterEach(() => {
  setLocale("ja");
});

describe("i18n domain & non-component localization", () => {
  it("defaults to ja and switches cleanly to en", () => {
    expect(locale()).toBe("ja");
    setLocale("en");
    expect(locale()).toBe("en");
  });

  it("localizes accountUsageDisplay in English without Japanese leakage", () => {
    setLocale("en");
    const now = new Date("2026-12-13T10:00:00Z");
    expectEnglish(resetText("2026-12-13T12:00:00Z", now, "UTC"));
    expectEnglish(agyGroupTitle({ id: "third_party", name: "Other", models: "Claude", fiveHourPercent: 10 }));
    for (const row of claudeRows({ fiveHourPercent: 20, sevenDayPercent: 40, premiumPercent: 60 })) {
      expectEnglish(row.label);
    }
    for (const row of codexRows({ fiveHourPercent: 30, weeklyPercent: 50 })) {
      expectEnglish(row.label);
    }
    for (const row of limitResetRows([
      { kind: "fable", remaining: 1 },
      { kind: "session", remaining: 1 },
      { kind: "weekly", remaining: 1 },
      { kind: "full", remaining: 1 },
      { kind: "unknown_kind", remaining: 1 },
    ], now)) {
      expectEnglish(row.label);
      if (row.effect) expectEnglish(row.effect);
    }
    expectEnglish(staleText({ reason: "rate_limited", fetchedAt: "2026-12-13T09:50:00Z", retryAt: "2026-12-13T10:15:00Z" }, now, "UTC"));
    expectEnglish(limitResetExpiryText("2026-12-20T10:00:00Z", true, "UTC"));
    for (const line of codexLimitResetExpiryLines({
      rateLimitResetCreditsAvailable: 2,
      rateLimitResetCreditExpiries: ["2026-12-20T10:00:00Z", null],
    }, "UTC")) {
      expectEnglish(line);
    }
    expectEnglish(creditBalanceText({ unlimited: true }));
    expectEnglish(creditBalanceText({ balance: "1200.5" }));
    expectEnglish(creditBalanceText({ hasCredits: false }));
    expectEnglish(creditBalanceText({ hasCredits: true }));
    expectEnglish(creditBalanceText(undefined));
    expectEnglish(monthlyCreditsTitle({ month: "2026-12", credits: "10", fetchedAt: now.toISOString() }, now));
    expectEnglish(monthlyCreditsTitle({ month: "2026-11", credits: "10", fetchedAt: now.toISOString() }, now));
    expectEnglish(monthlyCreditsErrorText("login_required"));
    expectEnglish(monthlyCreditsErrorText("account_mismatch"));
    expectEnglish(monthlyCreditsErrorText("other"));
    expectEnglish(claudeMoneyText(undefined, "USD", 2));
    expectEnglish(apiCostText({ month: "2026-12", cost: "10", currency: "EUR", fetchedAt: now.toISOString() }));
    expectEnglish(apiCostTitle({ month: "2026-12", cost: "10", currency: "USD", fetchedAt: now.toISOString() }, now));
    expectEnglish(apiCostTitle({ month: "2026-11", cost: "10", currency: "USD", fetchedAt: now.toISOString() }, now));
    for (const code of ["settings_unavailable", "settings_unsupported", "key_required", "admin_key_required", "login_required", "unknown"]) {
      expectEnglish(apiUsageErrorText(code));
    }
  });

  it("localizes apiAgent and apiAgentHandoff", () => {
    setLocale("en");
    for (const code of ["no_api_key", "unsupported_key_source", "unexpected_auth", "budget_exhausted", "worker_failed"]) {
      expectEnglish(apiAgentError(code));
    }
    for (const outcome of ["success", "turn_budget_reached", "max_turns_reached", "interrupted", "failed", "result_unknown"]) {
      expectEnglish(apiAgentOutcome(outcome));
    }
    expectEnglish(apiAgentProgressDisplay({ state: "idle" }).label);
    expectEnglish(apiAgentProgressDisplay({ state: "stopping" }).label);
    expectEnglish(apiAgentProgressDisplay({ state: "running", progress: { phase: "thinking" } }).label);
    expectEnglish(apiAgentProgressDisplay({ state: "running" }, "approval").label);
    expectEnglish(formatApiAgentUsd(0.00001));
    expect(formatApiAgentUsd(0.00001)).toBe("< $0.0001");
    for (const code of ["terminal_busy", "turn_running", "held_externally", "provider_consent_required", "unknown_code"]) {
      expectEnglish(handoffError(code));
    }
  });

  it("localizes directApi prompts, validation errors, and error codes", () => {
    setLocale("en");
    expectEnglish(directApiPrompts.text);
    expectEnglish(directApiPrompts.image);

    const settings = { ...directApiSettings("openai"), model: "gpt-image-2" };
    const conversation = {
      id: "conv-1", title: "Test", updatedAt: 0, settings, topic: 0, turns: [],
    };
    expectEnglish(directApiAttachmentError(settings, [{ kind: "pdf", bytes: 100 }], conversation, "hello"));
    expectEnglish(directApiAttachmentError(
      settings,
      Array.from({ length: 6 }, () => ({ kind: "image" as const, bytes: 10 })),
      conversation,
      "hello",
    ));
    for (const code of ["auth_failed", "rate_limited", "budget_exceeded", "timeout", "not_sent", "unknown"]) {
      expectEnglish(directApiError(code));
    }

    setLocale("ja");
    expect(directApiPrompts.text).toBe("依頼内容を入力");
  });

  it("localizes filterTabs, newSession, panePreview, unifiedDiff, and reviewDraft", () => {
    setLocale("en");
    expectEnglish(sessionFilterNames.live);
    expectEnglish(sessionFilterNames.turn);
    expectEnglish(sessionFilterNames.unread);
    expectEnglish(sessionFilterNames.worktree);
    expectEnglish(sessionFilterNames.api);
    expectEnglish(suggestFilterTabName(defaultSessionFilters));
    expectEnglish(suggestFilterTabName({ ...defaultSessionFilters, live: "only", unread: "exclude" }));

    const store = new FilterTabStore(undefined);
    for (const tab of store.list()) expectEnglish(tab.label);

    expectEnglish(new SessionCreationUnconfirmed().message);
    const created = createDemoSession({ cwd: "/demo/proj", agent: "claude" }, "sess-1");
    expectEnglish(created.title);

    const progress = paneProgress({
      type: "pane_preview", v: 2, session: "s", seq: 1, active: true, mode: "codex_terminal",
      text: "• Working (1m 8s • esc to interrupt)\n  └ Running tests\n",
    });
    expectEnglish(progress?.title);
    expectEnglish(paneSnippet({
      type: "pane_preview", v: 2, session: "s", seq: 1, active: true,
      text: "✳ Thinking… (12s · esc to interrupt)\n⏵⏵ esc to interrupt",
    }));

    expectEnglish(buildAiCommitPrompt(["src/a.ts"], "extra note"));
    expectEnglish(drawingAssetLabel("before"));
    expectEnglish(drawingAssetLabel("show-0"));
    expectEnglish(reviewPinText({ x: 25, y: 75, asset: "show-0", label: "Header" }));
  });

  it("localizes notices while keeping stable group keys for NoticePreferencesSheet", () => {
    const jaGroups = [...new Set(noticeCategories.map(category => category.group))];
    setLocale("en");
    const enGroups = [...new Set(noticeCategories.map(category => category.group))];
    expect(enGroups).toEqual(jaGroups);
    for (const group of enGroups) {
      expectEnglish(noticeGroupLabel(group));
    }
    for (const category of noticeCategories) {
      expectEnglish(category.label);
    }

    const now = new Date("2026-12-13T12:00:00Z");
    expectEnglish(formatNoticeTimestamp(now, now));
    expectEnglish(formatNoticeTimestamp(new Date("2026-12-12T12:00:00Z"), now));

    const history = new NoticeHistory("ws://test.invalid", undefined);
    history.recordUpdate({ target: "codex", state: "available", version: "1.2.3" });
    history.recordHostNotices([
      { id: "n1", kind: "idle_session_closed", subject: "demo-session", createdAt: now.getTime() },
      { id: "n2", kind: "worktree_removed", subject: "wt-1", createdAt: now.getTime() },
      { id: "n3", kind: "device_registered", subject: "fp-123", createdAt: now.getTime() },
    ]);
    history.observeNotificationDelivery("device", "denied");
    for (const row of history.visibleRows()) {
      expectEnglish(row.title);
      if (row.body) expectEnglish(row.body);
    }
  });

  it("preserves REVIEW_CARD_REASONS wire values while localizing reviewReasonLabel", () => {
    setLocale("en");
    expect(REVIEW_CARD_REASONS.look).toContain("位置・ずれ");
    for (const list of Object.values(REVIEW_CARD_REASONS)) {
      for (const reason of list) {
        expectEnglish(reviewReasonLabel(reason));
      }
    }
    expect(reviewReasonLabel("Custom option")).toBe("Custom option");
  });

  it("localizes dynamic mode tuples in apiAgentWire and sessionSettingsStore", () => {
    setLocale("en");
    for (const group of [apiAgentModes, claudeModes, codexModes, codexSandboxes, codexApprovals]) {
      for (const [key, label] of group) {
        expect(key).toBeTruthy();
        expectEnglish(label);
      }
    }
    for (const effort of ["minimal", "low", "medium", "high", "xhigh", "max"]) {
      expectEnglish(effortTitle(effort));
    }

    setLocale("ja");
    expect(apiAgentModes[0][1]).toBe("通常");
    expect(codexSandboxes[0][1]).toBe("読み取り専用");
  });

  it("localizes demoData, demoReviews, characterReaction, wsClient, and reviewStore", async () => {
    setLocale("en");
    expectEnglish(demoConfirmations.approval.tool);
    expectEnglish(demoConfirmations.approval.summary);
    expectEnglish(demoConfirmations.question.summary);

    const demo = createDemoData(Date.UTC(2026, 11, 13, 12, 0, 0));
    expectEnglish(demo.hello.hostName);
    for (const session of demo.claudeSessions) {
      expectEnglish(session.title);
      expectEnglish(session.lastMessage);
    }
    for (const diag of demo.usage.host?.diagnostics ?? []) {
      expectEnglish(diag.label);
      expectEnglish(diag.detail);
      if (diag.remediation) expectEnglish(diag.remediation);
    }
    for (const notice of demo.notices) {
      expectEnglish(notice.subject);
      expectEnglish(notice.body);
    }
    for (const appNotice of demo.appNotices) {
      expectEnglish(appNotice.title);
      expectEnglish(appNotice.body);
    }

    const deck = createDemoReviewDeck({
      conversation: "demo-export-live",
      conversationId: "demo-export",
      title: "Export test",
      deckId: "rc-demo",
    });
    for (const card of deck.cards) {
      expectEnglish(card.title);
      expectEnglish(card.ask);
      if (card.before?.label) expectEnglish(card.before.label);
      for (const asset of card.show) {
        if (asset.label) expectEnglish(asset.label);
      }
      for (const opt of card.options ?? []) expectEnglish(opt);
    }
    const dialogBlob = await loadDemoReviewMedia(
      { type: "html", path: demoReviewMedia.saves, bytes: 1, mime: "text/html" },
      new AbortController().signal,
    );
    expectEnglish(await dialogBlob.text());

    const pendingCue = newProgressCue(undefined, {
      slots: [],
      pending: { id: "p1", session: "s1", kind: "approval", summary: "" },
    });
    expectEnglish(pendingCue?.text);

    const item: SessionListItem = {
      key: "claude:c1", sessionId: "c1", sessionName: "s1", agent: "claude", cwd: "/work",
      title: "Fix button", live: true, peerLive: false, peerBridged: false, busy: false, turn: true,
      worktree: false, api: false, unread: false, pinned: false, running: 0,
    };
    const slotCue = newProgressCue(undefined, {
      slots: [{ number: 1, item, state: "you", snippet: "Fix button" }],
    });
    expectEnglish(slotCue?.text);

    const client = new WsClient({ url: "ws://fixture.invalid" });
    expect(() => client.send({ type: "session_preview_watch", enabled: true, v: 2 })).toThrow(/Not connected to host/);

    const review = createReviewStore(() => undefined, () => 2, () => false, () => true, async () => true, () => {}, {
      hostSupports: () => true,
    });
    review.select(item);
    review.setAuto(true);
    const outgoing = review.wireText("Fix the padding");
    expectEnglish(outgoing);
    expect(visibleChatText(outgoing)).toBe("Fix the padding");
  });
});
