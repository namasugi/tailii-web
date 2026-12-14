import type { DirectApiConversation } from "../domain/directApi";

type ArchiveRecord = DirectApiConversation & { endpoint: string };
export interface DirectApiArchive {
  list(endpoint: string): Promise<DirectApiConversation[]>;
  update(endpoint: string, id: string, operation: (previous: DirectApiConversation | undefined) => DirectApiConversation):
    Promise<DirectApiConversation>;
  remove(endpoint: string, id: string, mayRemove: (conversation: DirectApiConversation) => boolean): Promise<boolean>;
}

export async function directApiPartition(endpoint: string): Promise<string> {
  if (endpoint === "demo") return endpoint;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createDirectApiArchive(): DirectApiArchive {
  let opening: Promise<IDBDatabase> | undefined;

  function database(): Promise<IDBDatabase> {
    if (opening) return opening;
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tailii-web-direct-api", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("conversations", { keyPath: ["endpoint", "id"] });
        store.createIndex("endpoint", "endpoint");
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); opening = undefined; };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => { opening = undefined; throw error; });
    return opening;
  }

  return {
    async list(endpoint) {
      const db = await database();
      return new Promise<DirectApiConversation[]>((resolve, reject) => {
        const request = db.transaction("conversations").objectStore("conversations").index("endpoint").getAll(endpoint);
        request.onsuccess = () => resolve((request.result as ArchiveRecord[])
          .map(({ endpoint: _scope, ...conversation }) => conversation)
          .sort((left, right) => right.updatedAt - left.updatedAt));
        request.onerror = () => reject(request.error);
      });
    },
    async update(endpoint, id, operation) {
      const db = await database();
      return new Promise<DirectApiConversation>((resolve, reject) => {
        const transaction = db.transaction("conversations", "readwrite");
        const store = transaction.objectStore("conversations");
        const get = store.get([endpoint, id]);
        let updated: DirectApiConversation;
        let cause: unknown;
        get.onsuccess = () => {
          try {
            const { endpoint: _scope, ...conversation } = (get.result ?? {}) as ArchiveRecord;
            updated = operation(get.result ? conversation : undefined);
            store.put({ ...updated, endpoint });
          } catch (error) {
            cause = error;
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve(updated);
        transaction.onabort = () => reject(cause ?? transaction.error);
      });
    },
    async remove(endpoint, id, mayRemove) {
      const db = await database();
      return new Promise<boolean>((resolve, reject) => {
        const transaction = db.transaction("conversations", "readwrite");
        const store = transaction.objectStore("conversations");
        const key = [endpoint, id];
        const get = store.get(key);
        let removed = false;
        get.onsuccess = () => {
          const conversation = get.result as ArchiveRecord | undefined;
          if (conversation && !mayRemove(conversation)) return;
          store.delete(key);
          removed = true;
        };
        transaction.oncomplete = () => resolve(removed);
        transaction.onabort = () => reject(transaction.error);
      });
    },
  };
}
