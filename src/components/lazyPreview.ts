import { createSignal, untrack } from "solid-js";

export function createPreviewRequests<Origin extends string>(endpoint: () => string) {
  const [failure, setFailure] = createSignal<Origin>();
  let generation = 0;

  function dismissFailure(): void {
    setFailure(undefined);
  }

  function invalidate(): void {
    generation++;
    dismissFailure();
  }

  function intent(scope: { origin: Origin; isOpen: () => boolean }) {
    invalidate();
    const request = generation;
    const requestedEndpoint = endpoint();
    return [
      () => request === generation && endpoint() === requestedEndpoint && scope.isOpen(),
      () => setFailure(() => scope.origin),
    ] as const;
  }

  return { failure, dismissFailure, invalidate, intent };
}

export function createLazyPreview<Module, Store>(
  load: () => Promise<Module>,
  create: (module: Module) => Store,
) {
  const [current, setCurrent] = createSignal<Store>();

  function open(action: (store: Store) => void, isCurrent: () => boolean, onLoadError: () => void): void {
    if (!isCurrent()) return;
    const store = untrack(current);
    if (store) {
      action(store);
      return;
    }
    void load().then(module => {
      if (!isCurrent()) return;
      const next = current() ?? create(module);
      setCurrent(() => next);
      action(next);
    }, () => {
      if (isCurrent()) onLoadError();
    });
  }

  function reset(close: (store: Store) => void): void {
    untrack(() => {
      const store = current();
      if (store) close(store);
      setCurrent(undefined);
    });
  }

  return { current, open, reset };
}
