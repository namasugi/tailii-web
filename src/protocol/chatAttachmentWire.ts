export type ChatUploadAction =
  | { action: "start"; bytes: number; name: string; isImage?: boolean }
  | { action: "chunk"; offset: number; data: string }
  | { action: "finish" }
  | { action: "cancel" };

export type ChatAttachmentWire =
  | ({ type: "web_chat_upload_request"; v: number; id: string; uploadId: string } & ChatUploadAction)
  | { type: "web_chat_upload_response"; v: number; id: string; uploadId: string; path?: string; thumbnail?: string };

export const chatAttachmentWireTypes = [
  "web_chat_upload_request",
  "web_chat_upload_response",
] as const;

export function isChatAttachmentWireType(type: unknown): type is typeof chatAttachmentWireTypes[number] {
  return type === "web_chat_upload_request" || type === "web_chat_upload_response";
}

export function isChatAttachmentWireMessage(value: Record<string, unknown>): boolean {
  if (value.type === "web_chat_upload_response") {
    return typeof value.id === "string" && typeof value.uploadId === "string"
      && (value.path === undefined || typeof value.path === "string")
      && (value.thumbnail === undefined || typeof value.thumbnail === "string");
  }
  return value.type === "web_chat_upload_request" && typeof value.id === "string" && typeof value.uploadId === "string";
}
