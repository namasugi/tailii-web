import type { ChatRole, ChatTool, ControlMessage, MessageOf } from "../protocol/messages";
import type { ChatImageAvailable } from "../protocol/workspaceWire";
import { decodeWireMessage } from "../protocol/wsClient";
import { presentChatMessage, type ChatPeerMeta } from "./chatMessagePresentation";
import type { ReviewDeck, ReviewResult } from "./reviewCards";

export interface ChatReviewReceipt {
  deckId: string;
  cards: Pick<ReviewDeck["cards"][number], "id" | "title">[];
  result: ReviewResult;
}

export type ChatRow =
  | { kind: "text"; id: string; role: ChatRole; text: string; eof: boolean; peer?: ChatPeerMeta }
  | { kind: "tool"; id: string; tool: ChatTool }
  | { kind: "image"; id: string; image: ChatImageAvailable }
  | { kind: "review"; id: string; receipt: ChatReviewReceipt };

type Anchor = Pick<MessageOf<"history_page_request">, "beforeStreamId" | "beforeToolId">;

export class ChatTimeline {
  private rows = new Map<string, ChatRow>();
  private readonly aliases = new Map<string, string>();
  private readonly reviewEchoes = new Map<string, string>();
  private reviewCount = 0;

  private presentRow(row: ChatRow): ChatRow | undefined {
    if (row.kind !== "text") return row;
    if (row.peer !== undefined) return row;
    if (!row.text) return undefined;
    const presented = presentChatMessage(row.role, row.text);
    if (!presented) return undefined;
    if (!presented.text && !presented.peer) return undefined;
    if (presented.role === row.role && presented.text === row.text && !presented.peer) return row;
    return {
      ...row,
      role: presented.role,
      text: presented.text,
      ...(presented.peer ? { peer: presented.peer } : {}),
    };
  }

  list(): ChatRow[] {
    if (this.reviewCount === 0) {
      const out: ChatRow[] = [];
      for (const row of this.rows.values()) {
        const presented = this.presentRow(row);
        if (presented) out.push(presented);
      }
      return out;
    }
    const echoes = new Map<string, ChatRow>();
    const assigned = new Set<string>();
    const records = [...this.rows.entries()];
    const reviews = records.flatMap(([id, row]) => row.kind === "review" ? [[id, row] as const] : [])
      .sort(([, a], [, b]) => Date.parse(b.receipt.result.answeredAt) - Date.parse(a.receipt.result.answeredAt));
    const newest = [...records].reverse();
    for (const [id, row] of reviews) {
      if (row.kind !== "review") continue;
      const expected = row.receipt.result.text.replaceAll("\r\n", "\n").trim();
      if (!expected) continue;
      const matches = (entry?: ChatRow) => entry?.kind === "text" && entry.role === "user" && !entry.peer && entry.eof
        && entry.text.replaceAll("\r\n", "\n").trim() === expected;
      const prior = this.reviewEchoes.get(id);
      if (prior && !echoes.has(prior) && matches(this.rows.get(prior))) {
        echoes.set(prior, row);
        assigned.add(id);
      }
    }
    for (const [id, row] of reviews) {
      if (row.kind !== "review" || assigned.has(id)) continue;
      const expected = row.receipt.result.text.replaceAll("\r\n", "\n").trim();
      if (!expected) continue;
      // 受領本文が同じ結果を繰り返す場合は、未対応の最新の発言を1つずつ使う。
      const match = newest.find(([key, entry]) => !echoes.has(key) && entry.kind === "text" && entry.role === "user"
        && !entry.peer && entry.eof && entry.text.replaceAll("\r\n", "\n").trim() === expected);
      if (!match) continue;
      this.reviewEchoes.set(id, match[0]);
      echoes.set(match[0], row);
      assigned.add(id);
    }
    return records.flatMap(([key, row]) => {
      const receipt = echoes.get(key);
      if (receipt) return [receipt];
      if (assigned.has(key)) return [];
      const presented = this.presentRow(row);
      return presented ? [presented] : [];
    });
  }

  recordReview(receipt: ChatReviewReceipt): void {
    const id = `review:${receipt.deckId}`;
    if (!this.rows.has(id)) this.reviewCount++;
    this.rows.set(id, { kind: "review", id, receipt });
  }

  private streamKey(id: string): string {
    return this.aliases.get(id) ?? `text:${id}`;
  }

  private mergeAliases(message: MessageOf<"chat_stream_alias">): void {
    const ids = [message.streamId, ...message.aliasStreamIds];
    const keys = new Set(ids.map(id => this.streamKey(id)));
    const existing = [...this.rows.keys()].filter(key => keys.has(key));
    const first = existing[0] ?? this.streamKey(message.streamId);
    for (const [id, key] of this.aliases) if (keys.has(key)) this.aliases.set(id, first);
    for (const id of ids) this.aliases.set(id, first);
    if (existing.length < 2) return;
    const texts = existing.map(key => this.rows.get(key)).filter(row => row?.kind === "text");
    const best = texts.reduce((previous, row) => !previous || (!previous.eof && row.eof)
      || (previous.eof === row.eof && previous.text.length < row.text.length) ? row : previous, texts[0]);
    const firstRow = this.rows.get(first);
    if (best && firstRow) this.rows.set(first, { ...best, id: firstRow.id });
    for (const key of existing.slice(1)) this.rows.delete(key);
  }

  receive(event: ControlMessage, replay = false): boolean {
    if (event.type === "chat_stream_alias") {
      this.mergeAliases(event);
      return true;
    }
    if (event.type === "tool_activity") {
      const { id } = event.activity;
      this.rows.set(`tool:${id}`, { kind: "tool", id, tool: event.activity });
      return true;
    }
    if (event.type === "image_available") {
      if (event.id.startsWith("read-")) {
        for (const existing of this.rows.values()) {
          if (existing.kind === "image" && existing.id.startsWith("att-") && existing.image.path === event.path) {
            return false;
          }
        }
      }
      this.rows.set(`image:${event.id}`, { kind: "image", id: event.id, image: event });
      return true;
    }
    if (event.type !== "chat_output" || event.streamId.startsWith("pc:")) return false;
    const key = this.streamKey(event.streamId);
    const before = this.rows.get(key);
    if (before?.kind === "text" && before.eof && (!event.eof || !event.text || event.text === before.text)) return false;
    const text = before?.kind === "text" && !before.eof && !replay ? before.text + event.text : event.text;
    this.rows.set(key, { kind: "text", id: before?.id ?? event.streamId, role: event.role, text, eof: event.eof });
    return true;
  }

  addPage(lines: string[], position: "older" | "recent"): Anchor | undefined {
    const page = new ChatTimeline();
    const aliases: MessageOf<"chat_stream_alias">[] = [];
    let anchor: Anchor | undefined;
    for (const line of lines) {
      const event = decodeWireMessage(line);
      if (event === undefined) continue;
      if (event.type === "chat_stream_alias") aliases.push(event);
      if (event.type === "chat_output" && !event.streamId.startsWith("pc:")) anchor ??= { beforeStreamId: event.streamId };
      if (event.type === "tool_activity") anchor ??= { beforeToolId: event.activity.id };
      page.receive(event);
    }
    for (const event of aliases) this.mergeAliases(event);
    const incoming = new Map<string, ChatRow>();
    for (const row of page.rows.values()) {
      if (row.kind === "review" || (row.kind === "text" && !row.text && !row.peer)) continue;
      const key = row.kind === "tool" ? `tool:${row.id}` : row.kind === "image" ? `image:${row.id}` : this.streamKey(row.id);
      const prior = this.rows.get(key);
      if (!prior) incoming.set(key, row);
      else if (position === "recent" && (row.kind === "tool" || row.kind === "image" || row.eof)) this.rows.set(key, { ...row, id: prior.id });
    }
    this.rows = position === "older" ? new Map([...incoming, ...this.rows]) : new Map([...this.rows, ...incoming]);
    return anchor;
  }

  /**
   * 古いページ要求の終端に使う、このタイムラインで最も古いホスト由来行のアンカーを返す。
   * `skipKeys` に含まれる解決不能なアンカー（live 由来・合成行など）は読み飛ばす。
   */
  oldestAnchor(skipKeys?: ReadonlySet<string>): Anchor | undefined {
    for (const row of this.rows.values()) {
      if (row.kind === "text") {
        if (!row.text && !row.peer) continue;
        if (skipKeys?.has(`s:${row.id}`)) continue;
        return { beforeStreamId: row.id };
      }
      if (row.kind === "tool") {
        if (skipKeys?.has(`t:${row.id}`)) continue;
        return { beforeToolId: row.id };
      }
    }
    return undefined;
  }

  resetPartialStreams(): void {
    for (const [key, row] of this.rows) if (row.kind === "text" && !row.eof) this.rows.delete(key);
  }

  /** 永続キャッシュから確定済みの行を復元する。既存の行はクリアされる。 */
  restoreRows(rows: readonly ChatRow[]): void {
    this.rows.clear();
    this.aliases.clear();
    this.reviewEchoes.clear();
    this.reviewCount = 0;
    for (const row of rows) {
      if (row.kind === "text") {
        if (!row.eof || (!row.text && !row.peer)) continue;
        this.rows.set(`text:${row.id}`, row);
      } else if (row.kind === "tool") {
        this.rows.set(`tool:${row.id}`, row);
      } else if (row.kind === "image") {
        this.rows.set(`image:${row.id}`, row);
      } else if (row.kind === "review") {
        this.reviewCount++;
        this.rows.set(row.id, row);
      }
    }
  }
}
