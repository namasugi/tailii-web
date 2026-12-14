type PointerLocation = Pick<PointerEvent, "pointerId" | "clientX" | "clientY">;

export function createStancePress() {
  let press: (PointerLocation & { dragged: boolean }) | undefined;

  return {
    begin(event: PointerLocation & Pick<PointerEvent, "isPrimary" | "button">) {
      if (event.isPrimary && event.button === 0) {
        press = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, dragged: false };
      }
    },
    move(event: PointerLocation) {
      if (press?.pointerId === event.pointerId
          && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 9) {
        press.dragged = true;
      }
    },
    cancel() {
      if (press) press.dragged = true;
    },
    activate(clickCount: number) {
      // キーボードや支援技術によるクリックには先行するポインター操作がない。
      const allowed = clickCount === 0 || press?.dragged === false;
      press = undefined;
      return allowed;
    },
  };
}
