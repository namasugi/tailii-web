import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import { summarizeReviewDeck, type ReviewAnswer, type ReviewCardShow, type ReviewDeck, type ReviewDeckSummary } from "../domain/reviewCards";
import { readStored, sessionKey, writeStored, type BrowserStorage, type SessionListItem } from "../domain/sessionFilters";
import { newSessionName } from "../domain/newSession";
import { drawingAssetLabel, readReviewDrawing, type ReviewDraftAnswer } from "../domain/reviewDraft";
import { createDemoReviewDeck } from "../protocol/demoReviews";
import type { ReviewCardsChanged } from "../protocol/reviewCardsWire";
import { WireRequestError, type WsClient } from "../protocol/wsClient";
import { fetchReviewAsset } from "./reviewMediaStore";

type FileAsset = Extract<ReviewCardShow, { path: string }>;
type AnswerRequest = { requestId: string; answers: ReviewDraftAnswer[]; note?: string };
type ReviewConversation = {
  key: string; item: SessionListItem; conversation: string; conversationId: string; idKnown: boolean; demo: boolean;
  eligible: boolean; auto: boolean;
  logged: Set<string>;
  loadingReceipts: Set<string>;
};
export type ReviewOptions = {
  storage?: BrowserStorage;
  endpoint?: () => string;
  hostSupports?: () => boolean;
};

const autoStorageKey = "tailii.web.reviewAuto.v1";
const hiddenInstruction = "\n\n[TAILII WEB CONFIRMATION CARD]\n";
const retainedSubmissionKey = "tailii.web.reviewAnswer.v1";
const staleCodes = new Set(["stale_deck", "deck_not_found", "deck_not_open"]);
const uncertainCodes = new Set(["delivery_unknown", "deck_busy", "request_conflict"]);

const hiddenInstructionPrefixes = [
  "Tailiiでこの会話の確認カード",
  "Tailii review cards ",
];

export function visibleChatText(text: string): string {
  const index = text.lastIndexOf(hiddenInstruction);
  if (index < 0) return text;
  const suffix = text.slice(index + hiddenInstruction.length);
  return hiddenInstructionPrefixes.some(prefix => suffix.startsWith(prefix)) ? text.slice(0, index) : text;
}

function reviewInstructions(conversation: string, automatic: boolean): string {
  const escaped = conversation.replace(/'/g, "'\\''");
  return t(
    [
      automatic ? "Tailiiでこの会話の確認カードの自動生成がオンです。" : "Tailiiでこの会話の確認カードを依頼しました。",
      "このターンの作業が終わったら、人が目で見て判断する点がある場合だけ、同じ会話に確認カードを登録してください。作業の進捗だけの報告やテスト済みの箇所には不要です。カードだけを頼まれた場合、確認資料だけを作ってください。",
      `書式は tailii-host review guide。登録は tailii-host review put --conversation '${escaped}' --json を使い、標準入力で JSON を一度渡してください。確定したら答えを待たずにターンを終えてください。`,
      "1枚に1つの判断。1〜3枚を目安に、見出し・一文の質問・実物のスクリーンショットや差分を載せ、options に具体的な直し方を2〜3件入れてください。たとえば「もう少し深く重ねる」「少し浅くする」「元に戻す」。前回の指摘を直したら、変わったカードだけ同じ id で出し直してください。",
      "比較にHTMLが役立つ場合は show に type=html とファイルの path を指定してください。デザイン素材は一つのファイルにまとめます。JS、外部通信、フォーム、外部参照を使わず、必要な画像は埋め込みます。",
      'HTMLのひな型: <!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>今回の変更</title><style>body{margin:0;padding:16px;background:#0a0908;color:#f2ede4;font:16px/1.5 system-ui}h1{font-size:1.2rem}img{max-width:100%;height:auto}figure{margin:0 0 16px}figcaption{color:#ff78ab}</style><main><h1>今回の変更</h1><figure><figcaption>今回</figcaption><!-- 実物の画像や比較内容をここに配置 --></figure></main></html>',
    ].join("\n"),
    [
      automatic ? "Tailii review cards auto-generation is enabled for this conversation." : "Tailii review cards were requested for this conversation.",
      "When this turn finishes, register review cards in the same conversation only if there is something requiring visual/human judgment. Skip pure progress updates or already-tested items. If only cards were requested, create only the review assets.",
      `See tailii-host review guide for the schema. Register with tailii-host review put --conversation '${escaped}' --json by piping JSON once via stdin. Once registered, end the turn without waiting for an answer.`,
      'One decision per card. Aim for 1-3 cards with a title, a one-sentence question, real screenshots or diffs, and 2-3 concrete fix options (e.g., "Overlap deeper", "Make shallower", "Revert"). After fixing previous feedback, re-submit only changed cards with the same id.',
      "When HTML helps comparison, use type=html with a file path in show. Keep design assets self-contained in a single file with no JS, external requests, forms, or external references, embedding required images.",
      'HTML template: <!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Current changes</title><style>body{margin:0;padding:16px;background:#0a0908;color:#f2ede4;font:16px/1.5 system-ui}h1{font-size:1.2rem}img{max-width:100%;height:auto}figure{margin:0 0 16px}figcaption{color:#ff78ab}</style><main><h1>Current changes</h1><figure><figcaption>Current</figcaption><!-- Place real images or comparisons here --></figure></main></html>',
    ].join("\n"),
  );
}

function summaryMatches(summary: ReviewDeckSummary | undefined, deck: ReviewDeck): boolean {
  return summary?.deckId === deck.deckId && summary.updatedAt === deck.updatedAt;
}

export function createReviewStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
  ready: () => boolean,
  send: (text: string, forReview?: "manual") => Promise<boolean>,
  feedback: (text: string, deck: ReviewDeck) => void,
  options: ReviewOptions,
) {
  let current: ReviewConversation | undefined;
  let revision = 0;
  let loadRevision = 0;
  let answerRevision = 0;
  let deckOpen = false;
  let answering = false;
  let requestingCard = false;
  const preferences = new Map<string, boolean>();
  const demoDecks = new Map<string, ReviewDeck>();
  const unfinished = new Map<string, AnswerRequest>();
  const [eligible, setEligible] = createSignal(false);
  const [taskOwned, setTaskOwned] = createSignal(false);
  const [auto, changeAuto] = createSignal(false);
  const [summary, setSummary] = createSignal<ReviewDeckSummary>();
  const [deck, setDeck] = createSignal<ReviewDeck>();
  const [loading, setLoading] = createSignal(false);
  const [requesting, setRequesting] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [outcome, setOutcome] = createSignal<string>();
  const [retryAvailable, setRetryAvailable] = createSignal(false);
  const supported = () => eligible() && (isDemo() || options.hostSupports?.() === true);
  const canSetAuto = () => supported() && !taskOwned();

  function answerKey(owner: ReviewConversation, deckId: string): string {
    return JSON.stringify([owner.key, deckId]);
  }

  function reset(): void {
    current = undefined;
    revision++;
    loadRevision++;
    answerRevision++;
    deckOpen = false;
    answering = false;
    requestingCard = false;
    setEligible(false);
    setTaskOwned(false);
    changeAuto(false);
    setSummary(undefined);
    setDeck(undefined);
    setLoading(false);
    setRequesting(false);
    setSending(false);
    setRetryAvailable(false);
    setError(undefined);
    setOutcome(undefined);
  }

  function select(item: SessionListItem): void {
    reset();
    const demo = isDemo();
    const key = JSON.stringify([options.endpoint?.() ?? (demo ? "demo" : "host"), item.key]);
    current = {
      key, item, demo, conversationId: item.sessionId, conversation: item.sessionName ?? item.sessionId,
      idKnown: demo || item.sessionName !== item.sessionId,
      eligible: !item.api && item.agent !== "agy",
      auto: !item.taskId && (savedAuto(key) ?? false),
      logged: new Set(),
      loadingReceipts: new Set(),
    };
    setEligible(current.eligible);
    setTaskOwned(!!item.taskId);
    changeAuto(current.auto);
    if (demo && item.sessionId === "demo-export" && !demoDecks.has(current.key)) {
      makeDemoDeck("demo-review-export");
    }
    if (demo) {
      const cached = demoDecks.get(current.key);
      if (cached) setSummary(summarizeReviewDeck(cached));
    }
  }

  function savedAuto(key: string): boolean | undefined {
    const value = preferences.get(key) ?? readStored<unknown>(options.storage, autoStorageKey + key, undefined);
    return typeof value === "boolean" ? value : undefined;
  }

  function setAuto(value: boolean): void {
    if (!current || current.item.taskId || !supported()) return;
    current.auto = value;
    changeAuto(value);
    preferences.set(current.key, value);
    writeStored(options.storage, autoStorageKey + current.key, value);
  }

  function wireText(text: string, forReview?: "manual"): string {
    if (!current || current.demo || !supported()) return text;
    if (forReview === "manual") {
      return `${t("確認カードにしてください。", "Please create review cards.")}${hiddenInstruction}${reviewInstructions(current.conversation, false)}`;
    }
    if (!current.auto || current.item.taskId || text.trimStart().startsWith("/")) return text;
    return text + hiddenInstruction + reviewInstructions(current.conversation, true);
  }

  function makeDemoDeck(deckId: string): void {
    if (!current?.eligible) return;
    const next = createDemoReviewDeck({
      deckId, conversation: current.conversation, conversationId: current.conversationId, title: current.item.title,
    });
    demoDecks.set(current.key, next);
    if (deckOpen) setDeck(next);
    setSummary(summarizeReviewDeck(next));
    setOutcome(undefined);
  }

  function completeDemoTurn(forReview?: "manual"): void {
    if (current?.demo && (current.auto || forReview === "manual")) makeDemoDeck(`demo-review-${newSessionName()}`);
  }

  function updateSummary(next?: ReviewDeckSummary): void {
    if (next?.deckId === summary()?.deckId && next?.updatedAt === summary()?.updatedAt && next?.state === summary()?.state) return;
    setSummary(next);
    if (!next || !deckOpen) return;
    if (next.deckId !== deck()?.deckId || next.updatedAt !== deck()?.updatedAt) void loadDeck(next);
  }

  function logReceipt(owner: ReviewConversation, value: ReviewDeck): void {
    if (current !== owner || value.conversationId !== owner.conversationId || value.state !== "answered"
      || !value.result || owner.logged.has(value.deckId)) return;
    owner.logged.add(value.deckId);
    feedback(value.result.text, value);
  }

  async function restoreReceipts(owner: ReviewConversation, client: WsClient, summaries: ReviewDeckSummary[]): Promise<void> {
    const answered = summaries.filter(item => item.state === "answered" && !owner.logged.has(item.deckId)
      && !owner.loadingReceipts.has(item.deckId))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 8);
    const receipts = await Promise.all(answered.map(async item => {
      owner.loadingReceipts.add(item.deckId);
      try {
        const reply = await client.request({ type: "review_cards_get_request", v: version(), id: client.makeId(), deckId: item.deckId },
          undefined, { accept: value => value.type === "review_cards_get_response" });
        if (reply.type === "review_cards_get_response" && reply.deck?.deckId === item.deckId) return reply.deck;
      } catch { /* 会話の受信済み発話は表示したままにする。 */ }
      finally { owner.loadingReceipts.delete(item.deckId); }
    }));
    if (socket() !== client) return;
    for (const receipt of receipts.reverse()) if (receipt) logReceipt(owner, receipt);
  }

  async function refresh(conversation?: string, verifiedId?: string): Promise<void> {
    const owner = current;
    const client = socket();
    if (!owner || !client || owner.demo || !supported()) return;
    if (conversation) owner.conversation = conversation;
    if (verifiedId && owner.conversationId !== verifiedId) {
      const nextKey = JSON.stringify([options.endpoint?.() ?? "host", sessionKey(owner.item.agent, verifiedId)]);
      const preference = savedAuto(nextKey) ?? savedAuto(owner.key);
      owner.key = nextKey;
      owner.conversationId = verifiedId;
      if (preference !== undefined) setAuto(preference);
    }
    if (verifiedId) owner.idKnown = true;
    // 新規会話の表示名だけ分かる場合は、ホストで安定した会話IDを確認するまで照合を待つ。
    if (!owner.idKnown) return;
    const epoch = ++revision;
    try {
      const reply = await client.request({
        type: "review_cards_list_request", v: version(), id: client.makeId(), conversationIds: [owner.conversationId],
      }, undefined, { accept: value => value.type === "review_cards_list_response" });
      if (current !== owner || epoch !== revision || reply.type !== "review_cards_list_response") return;
      if (reply.error) throw new Error(reply.error.message);
      const own = reply.decks.filter(value => value.conversationId === owner.conversationId);
      updateSummary(own.find(value => value.state === "open") ?? own.find(value => value.state === "answered"));
      void restoreReceipts(owner, client, own);
    } catch (cause) {
      if (current === owner && epoch === revision) setError(errorMessage(cause));
    }
  }

  function changed(event: ReviewCardsChanged): void {
    const owner = current;
    if (!owner || owner.demo || !owner.idKnown || !supported() || event.conversationId !== owner.conversationId) return;
    revision++; // 一覧が遅れて届いても、この更新を巻き戻さない。
    if (event.deck?.state === "open") {
      updateSummary(event.deck);
    } else {
      setSummary(undefined);
      // change は answer_result より先に届くことがある。送信中は相関済みの応答で確定する。
      if (!answering) void refresh();
    }
  }

  async function open(): Promise<void> {
    if (!current || !supported()) return;
    deckOpen = true;
    const requested = summary();
    if (requested) await loadDeck(requested);
    else await refresh();
  }

  async function loadDeck(requested: ReviewDeckSummary): Promise<void> {
    const owner = current;
    if (!owner || !supported()) return;
    const client = socket();
    const load = ++loadRevision;
    if (owner.demo) {
      setDeck(demoDecks.get(owner.key));
      return;
    }
    if (!client) {
      setError(t("接続が戻ると確認カードを読み込めます。", "Review cards will load once the connection is restored."));
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const reply = await client.request({ type: "review_cards_get_request", v: version(), id: client.makeId(), deckId: requested.deckId },
        undefined, { accept: value => value.type === "review_cards_get_response" });
      if (current !== owner || load !== loadRevision || reply.type !== "review_cards_get_response") return;
      if (summary()?.deckId !== requested.deckId) return;
      if (reply.error) throw new Error(reply.error.message);
      const value = reply.deck;
      if (value?.deckId !== requested.deckId || value.conversationId !== owner.conversationId) {
        throw new Error(t("確認カードの会話を照合できませんでした。", "Could not match the review cards to this conversation."));
      }
      if (value.updatedAt < requested.updatedAt && value.state === "open") {
        throw new Error(t("確認カードを読み直してください。", "Please reload the review cards."));
      }
      setDeck(value);
      setSummary(summarizeReviewDeck(value));
      if (value.state !== "open") retain(answerKey(owner, value.deckId), undefined);
      setRetryAvailable(!!retained(answerKey(owner, value.deckId)));
      setOutcome(value.state === "answered" ? t("この確認カードは送信済みです。", "These review cards have already been submitted.") : undefined);
      logReceipt(owner, value);
    } catch (cause) {
      if (current === owner && load === loadRevision) setError(errorMessage(cause));
    } finally {
      if (current === owner && load === loadRevision) setLoading(false);
    }
  }

  function close(): void {
    deckOpen = false;
    loadRevision++;
    setLoading(false);
  }

  function disconnected(): void {
    revision++;
    loadRevision++;
    answerRevision++;
    setLoading(false);
    if (sending() && current && deck()) {
      setRetryAvailable(!!retained(answerKey(current, deck()!.deckId)));
      setError(t("送信を確認できませんでした。接続が戻ったら同じ回答で再試行できます。", "Could not confirm submission. You can retry with the same answers once reconnected."));
    }
    answering = false;
    setSending(false);
  }

  async function request(): Promise<boolean> {
    const owner = current;
    if (!owner || !supported() || !ready() || requestingCard || answering) return false;
    requestingCard = true;
    setRequesting(true);
    setError(undefined);
    try {
      const accepted = await send(t("確認カードにしてください。", "Please create review cards."), "manual");
      if (current !== owner) return false;
      if (!accepted) {
        setError(t("確認カードの作成を依頼できませんでした。会話の状態を確認してから再試行してください。", "Could not request review cards. Check the conversation state and try again."));
      }
      else if (!owner.demo) setOutcome(t("作成を依頼しました。", "Requested review cards."));
      return accepted;
    } finally {
      if (current === owner) {
        requestingCard = false;
        setRequesting(false);
      }
    }
  }

  function canAnswer(): boolean {
    const value = deck();
    return supported() && ready() && !!value && value.state === "open" && !sending()
      && (summaryMatches(summary(), value) || retryAvailable() && (!summary() || summary()?.deckId === value.deckId));
  }

  function retained(key: string): AnswerRequest | undefined {
    return unfinished.get(key) ?? readStored<AnswerRequest | undefined>(options.storage, retainedSubmissionKey + key, undefined);
  }

  function retain(key: string, request: AnswerRequest | undefined): void {
    if (request) unfinished.set(key, request);
    else unfinished.delete(key);
    writeStored(options.storage, retainedSubmissionKey + key, request ?? null);
  }

  async function retry(): Promise<boolean> {
    const owner = current;
    const value = deck();
    const pending = owner && value && retained(answerKey(owner, value.deckId));
    return pending ? answer(pending.answers, pending.note) : false;
  }

  async function answer(answers: ReviewDraftAnswer[], note?: string): Promise<boolean> {
    const owner = current;
    const client = socket();
    const value = deck();
    if (!owner || !value || answering || !canAnswer() || (!client && !owner.demo) || value.conversationId !== owner.conversationId) return false;
    if (!answers.some(item => item.verdict !== "skip")) return false;
    let imageBytesLeft = 8 * 1024 * 1024;
    const prepared: ReviewDraftAnswer[] = answers.map(({ drawing, ...item }) => {
      const card = value.cards.find(candidate => candidate.id === item.cardId);
      const validated = item.verdict === "fix" && card ? readReviewDrawing(drawing, card) : undefined;
      if (!validated) return item;
      if ((validated.png?.length ?? 0) > imageBytesLeft) delete validated.png;
      imageBytesLeft -= validated.png?.length ?? 0;
      return { ...item, drawing: validated };
    });
    if (owner.demo) {
      const recorded: ReviewAnswer[] = prepared.map(({ drawing, ...item }) => drawing
        ? { ...item, note: [item.note, t(`手描きの指摘（${drawingAssetLabel(drawing.asset)}）`, `Hand-drawn annotation (${drawingAssetLabel(drawing.asset)})`)].filter(Boolean).join("\n") }
        : item);
      const text = recorded.map(item => {
        const title = value.cards.find(card => card.id === item.cardId)?.title;
        if (item.verdict === "ok") return `${title}  OK`;
        if (item.verdict === "skip") return `${title}  ${t("未確認", "Skipped")}`;
        return `${title}  ${[item.reasons?.join(t("・", ", ")), item.note].filter(Boolean).join(t("。", ". "))}`;
      }).join("\n");
      const answeredAt = new Date().toISOString();
      const next: ReviewDeck = { ...value, state: "answered", updatedAt: answeredAt,
        result: { requestId: "demo-answer", answers: recorded, note, text, answeredAt } };
      demoDecks.set(owner.key, next);
      setDeck(next);
      setSummary(summarizeReviewDeck(next));
      setOutcome(t("元の会話に送りました。", "Sent back to the conversation."));
      logReceipt(owner, next);
      return true;
    }
    if (!client) return false;
    const key = answerKey(owner, value.deckId);
    const pending = retained(key);
    if (pending && JSON.stringify([pending.answers, pending.note]) !== JSON.stringify([prepared, note])) {
      setError(t("前回の送信結果を確かめるには、同じ回答で再試行してください。", "To verify the previous submission, retry with the same answers."));
      return false;
    }
    const submission = pending ?? { requestId: newSessionName(), answers: prepared, note };
    retain(key, submission);
    const epoch = ++answerRevision;
    answering = true;
    setSending(true);
    setError(undefined);
    setOutcome(undefined);
    const connected = () => current === owner && epoch === answerRevision && socket() === client && ready();
    try {
      const reply = await client.request({ ...submission, type: "review_cards_answer", deckId: value.deckId, v: version() },
        125_000, { accept: event => event.type === "review_cards_answer_result" && event.deckId === value.deckId
          && (!event.ok || event.result.requestId === submission.requestId) });
      if (reply.type !== "review_cards_answer_result") return false;
      if (!reply.ok) throw new WireRequestError(reply.error.code, reply.error.message);
      retain(key, undefined);
      if (!connected()) return false;
      setRetryAvailable(false);
      const next: ReviewDeck = { ...value, state: "answered", updatedAt: reply.result.answeredAt, result: reply.result };
      if (deck()?.deckId === value.deckId) setDeck(next);
      if (!summary() || summary()?.deckId === value.deckId) setSummary(summarizeReviewDeck(next));
      setOutcome(t("元の会話に送りました。", "Sent back to the conversation."));
      logReceipt(owner, next);
      return true;
    } catch (cause) {
      const code = cause instanceof WireRequestError ? cause.code : undefined;
      const uncertain = code === undefined || uncertainCodes.has(code);
      if (!uncertain) retain(key, undefined);
      if (connected()) {
        setRetryAvailable(uncertain);
        setError(uncertain
          ? t(`${errorMessage(cause)} 同じ回答で再試行できます。`, `${errorMessage(cause)} You can retry with the same answers.`)
          : errorMessage(cause));
        if (code && staleCodes.has(code)) {
          setSummary(undefined);
          void refresh();
        }
      }
      return false;
    } finally {
      if (connected()) {
        answering = false;
        setSending(false);
      }
    }
  }

  function errorMessage(value: unknown): string {
    return value instanceof Error ? value.message : t("確認カードを取得できませんでした。", "Could not fetch review cards.");
  }

  async function loadAsset(asset: FileAsset, signal: AbortSignal): Promise<Blob> {
    const client = socket();
    const owner = current;
    const value = deck();
    if (!client || !owner || owner.demo || value?.conversationId !== owner.conversationId) {
      throw new Error(t("確認カードの素材を読み込めません。", "Cannot load review card assets."));
    }
    const registered = (candidate: ReviewCardShow) => candidate.type === asset.type && "path" in candidate
      && candidate.path === asset.path && candidate.bytes === asset.bytes && candidate.mime === asset.mime;
    if (value.cards.some(card => card.show.some(registered) || !!card.before && registered(card.before))) {
      return fetchReviewAsset(client, version(), value.deckId, asset, signal);
    }
    const previous = value.previous;
    if (previous?.cards.some(card => card.show.some(registered))) {
      return fetchReviewAsset(client, version(), previous.deckId, asset, signal);
    }
    throw new Error(t("この確認カードに素材が見つかりません。", "Asset not found in these review cards."));
  }

  return { supported, canSetAuto, auto, setAuto, summary, deck, loading, requesting, sending, error, outcome, retryAvailable,
    canAnswer, open, close, request, answer, retry, loadAsset, select, reset, refresh, changed, disconnected, wireText, completeDemoTurn };
}
