import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Dynamic, For, Match, Show, Switch } from "@solidjs/web";
import { parseMarkdown, parseMarkdownCached, type MarkdownBlock, type MarkdownInline } from "../domain/markdown";
import { t } from "../i18n/locale";
import { ApiIcon } from "./ApiIcon";
import "./markdownContent.css";

export interface MarkdownContentProps {
  text: string;
  streaming?: boolean;
  streamingLabel?: string;
  onOpenUrl?: (url: string) => void;
}

function InlineNodes(props: {
  nodes: readonly MarkdownInline[];
  onOpenUrl?: (url: string) => void;
}) {
  return (
    <For each={props.nodes}>{node => (
      <Switch>
        <Match when={node.type === "text"}>{(node as Extract<MarkdownInline, { type: "text" }>).value}</Match>
        <Match when={node.type === "break"}><br /></Match>
        <Match when={node.type === "code"}>
          <code class="md-inline-code">{(node as Extract<MarkdownInline, { type: "code" }>).value}</code>
        </Match>
        <Match when={node.type === "strong"}>
          <strong><InlineNodes nodes={(node as Extract<MarkdownInline, { type: "strong" }>).children} onOpenUrl={props.onOpenUrl} /></strong>
        </Match>
        <Match when={node.type === "em"}>
          <em><InlineNodes nodes={(node as Extract<MarkdownInline, { type: "em" }>).children} onOpenUrl={props.onOpenUrl} /></em>
        </Match>
        <Match when={node.type === "del"}>
          <del><InlineNodes nodes={(node as Extract<MarkdownInline, { type: "del" }>).children} onOpenUrl={props.onOpenUrl} /></del>
        </Match>
        <Match when={node.type === "link"}>
          {(() => {
            const link = node as Extract<MarkdownInline, { type: "link" }>;
            const isHttp = /^https?:\/\//i.test(link.href);
            return isHttp && props.onOpenUrl ? (
              <button type="button" class="chat-inline-link" title={link.href} onClick={() => props.onOpenUrl?.(link.href)}>
                <InlineNodes nodes={link.children} onOpenUrl={props.onOpenUrl} />
              </button>
            ) : isHttp ? (
              <a class="chat-inline-link" href={link.href} target="_blank" rel="noopener noreferrer">
                <InlineNodes nodes={link.children} onOpenUrl={props.onOpenUrl} />
              </a>
            ) : (
              <a class="chat-inline-link" href={link.href}>
                <InlineNodes nodes={link.children} onOpenUrl={props.onOpenUrl} />
              </a>
            );
          })()}
        </Match>
      </Switch>
    )}</For>
  );
}

function CodeBlock(props: { lang: string; code: string; streaming?: boolean; streamingLabel?: string }) {
  const [copyState, setCopyState] = createSignal<"idle" | "copied" | "failed">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
  });

  const scheduleReset = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => setCopyState("idle"), 1600);
  };

  const copy = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(props.code).then(() => {
        setCopyState("copied");
        scheduleReset();
      }).catch(() => {
        setCopyState("failed");
        scheduleReset();
      });
      return;
    }
    try {
      const area = document.createElement("textarea");
      area.value = props.code;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      setCopyState(ok ? "copied" : "failed");
    } catch {
      setCopyState("failed");
    }
    scheduleReset();
  };

  return (
    <div class="md-code-block" data-sheet-no-swipe="">
      <div class="md-code-head">
        <span class="md-code-lang mono">{props.lang || "code"}</span>
        <button type="button" class="md-code-copy" aria-label={t("コードをコピー", "Copy code")} onClick={copy}>
          <ApiIcon name={copyState() === "copied" ? "circle-check" : "copy"} size={13} />
          <span>{copyState() === "copied" ? t("コピー済み", "Copied") : copyState() === "failed" ? t("失敗", "Failed") : t("コピー", "Copy")}</span>
        </button>
      </div>
      <pre class="md-pre"><code>{props.code}<Show when={props.streaming}><span class="terminal-cursor" aria-label={props.streamingLabel}> ▌</span></Show></code></pre>
    </div>
  );
}

function BlockList(props: {
  blocks: readonly MarkdownBlock[];
  streaming?: boolean;
  streamingLabel?: string;
  onOpenUrl?: (url: string) => void;
}) {
  const blockIndices = createMemo(() => Array.from({ length: props.blocks.length }, (_, i) => i));
  return (
    <For each={blockIndices()}>{index => {
      const block = () => props.blocks[index];
      const isLast = () => Boolean(props.streaming && index === props.blocks.length - 1);
      const cursor = () => isLast() ? (
        <span class="terminal-cursor" aria-label={props.streamingLabel}> ▌</span>
      ) : null;
      return (
        <Show when={block()}>{cur => (
          <Switch>
            <Match when={cur().type === "heading"}>
              {(() => {
                const h = () => cur() as Extract<MarkdownBlock, { type: "heading" }>;
                const tag = () => `h${Math.min(6, Math.max(1, h().level))}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
                return (
                  <Dynamic component={tag()} class={`md-h md-h${h().level}`}>
                    <InlineNodes nodes={h().children} onOpenUrl={props.onOpenUrl} />
                    {cursor()}
                  </Dynamic>
                );
              })()}
            </Match>
            <Match when={cur().type === "paragraph"}>
              <p class="md-p">
                <InlineNodes nodes={(cur() as Extract<MarkdownBlock, { type: "paragraph" }>).children} onOpenUrl={props.onOpenUrl} />
                {cursor()}
              </p>
            </Match>
            <Match when={cur().type === "code"}>
              <CodeBlock
                lang={(cur() as Extract<MarkdownBlock, { type: "code" }>).lang}
                code={(cur() as Extract<MarkdownBlock, { type: "code" }>).code}
                streaming={isLast()}
                streamingLabel={props.streamingLabel}
              />
            </Match>
            <Match when={cur().type === "blockquote"}>
              <blockquote class="md-quote">
                <BlockList
                  blocks={(cur() as Extract<MarkdownBlock, { type: "blockquote" }>).blocks}
                  streaming={isLast()}
                  streamingLabel={props.streamingLabel}
                  onOpenUrl={props.onOpenUrl}
                />
              </blockquote>
            </Match>
            <Match when={cur().type === "hr"}>
              <hr class="md-hr" />
              {cursor()}
            </Match>
            <Match when={cur().type === "list"}>
              {(() => {
                const list = () => cur() as Extract<MarkdownBlock, { type: "list" }>;
                const itemIndices = createMemo(() => Array.from({ length: list().items.length }, (_, i) => i));
                const content = (
                  <For each={itemIndices()}>{itemIdx => {
                    const item = () => list().items[itemIdx];
                    return (
                      <Show when={item()}>{entry => (
                        <li class={entry().checked !== undefined ? "md-task-item" : undefined}>
                          <Show when={entry().checked !== undefined}>
                            <span class="md-task-box" data-checked={entry().checked ? "true" : "false"} aria-hidden="true">
                              {entry().checked ? "✓" : ""}
                            </span>
                          </Show>
                          <div class="md-li-body">
                            <BlockList
                              blocks={entry().blocks}
                              streaming={isLast() && itemIdx === list().items.length - 1}
                              streamingLabel={props.streamingLabel}
                              onOpenUrl={props.onOpenUrl}
                            />
                          </div>
                        </li>
                      )}</Show>
                    );
                  }}</For>
                );
                return (
                  <Show when={list().ordered} fallback={<ul class="md-list md-ul">{content}</ul>}>
                    <ol class="md-list md-ol" start={list().start !== 1 ? list().start : undefined}>{content}</ol>
                  </Show>
                );
              })()}
            </Match>
            <Match when={cur().type === "table"}>
              {(() => {
                const tbl = () => cur() as Extract<MarkdownBlock, { type: "table" }>;
                return (
                  <>
                    <div class="md-table-wrap" data-sheet-no-swipe="">
                      <table class="md-table">
                        <thead>
                          <tr>
                            <For each={tbl().headers}>{(cell, colIdx) => (
                              <th style={tbl().alignments[colIdx()] ? { "text-align": tbl().alignments[colIdx()]! } : undefined}>
                                <InlineNodes nodes={cell} onOpenUrl={props.onOpenUrl} />
                              </th>
                            )}</For>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={tbl().rows}>{row => (
                            <tr>
                              <For each={row}>{(cell, colIdx) => (
                                <td style={tbl().alignments[colIdx()] ? { "text-align": tbl().alignments[colIdx()]! } : undefined}>
                                  <InlineNodes nodes={cell} onOpenUrl={props.onOpenUrl} />
                                </td>
                              )}</For>
                            </tr>
                          )}</For>
                        </tbody>
                      </table>
                    </div>
                    {cursor()}
                  </>
                );
              })()}
            </Match>
          </Switch>
        )}</Show>
      );
    }}</For>
  );
}

const STREAMING_PARSE_INTERVAL_MS = 65;

export function MarkdownContent(props: MarkdownContentProps) {
  const [renderedText, setRenderedText] = createSignal(props.text);
  let throttleTimer: ReturnType<typeof setTimeout> | undefined;
  let rafId: number | undefined;
  let lastRenderAt = 0;

  function clearScheduled(): void {
    if (throttleTimer !== undefined) {
      clearTimeout(throttleTimer);
      throttleTimer = undefined;
    }
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
  }

  function flushNow(): void {
    lastRenderAt = Date.now();
    setRenderedText(props.text);
  }

  createEffect(
    () => ({ text: props.text, streaming: Boolean(props.streaming) }),
    ({ text, streaming }) => {
      if (!streaming || typeof requestAnimationFrame !== "function") {
        clearScheduled();
        lastRenderAt = Date.now();
        setRenderedText(text);
        return;
      }
      if (throttleTimer !== undefined || rafId !== undefined) return;
      const elapsed = Date.now() - lastRenderAt;
      const wait = Math.max(0, STREAMING_PARSE_INTERVAL_MS - elapsed);
      if (wait === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = undefined;
          flushNow();
        });
      } else {
        throttleTimer = setTimeout(() => {
          throttleTimer = undefined;
          rafId = requestAnimationFrame(() => {
            rafId = undefined;
            flushNow();
          });
        }, wait);
      }
    },
  );

  onCleanup(clearScheduled);

  const blocks = createMemo(() => {
    const text = renderedText();
    return props.streaming ? parseMarkdown(text) : parseMarkdownCached(text);
  });
  return (
    <div class="md-body">
      <Show when={blocks().length > 0} fallback={
        <p class="md-p">
          {props.text}
          <Show when={props.streaming}>
            <span class="terminal-cursor" aria-label={props.streamingLabel}> ▌</span>
          </Show>
        </p>
      }>
        <BlockList
          blocks={blocks()}
          streaming={props.streaming}
          streamingLabel={props.streamingLabel}
          onOpenUrl={props.onOpenUrl}
        />
      </Show>
    </div>
  );
}
