/**
 * A press inside an App's frame never reaches the page around it, so a menu
 * of the UI would stay open. The page gets the same press on the frame's
 * view, where the UI takes it as one beside its menu.
 */
export function pressBehind(view: HTMLElement, press: PointerEvent): void {
  const { left, top } = view.getBoundingClientRect();
  const init: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    pointerId: press.pointerId,
    pointerType: press.pointerType,
    isPrimary: press.isPrimary,
    clientX: left + press.clientX,
    clientY: top + press.clientY,
  };
  view.dispatchEvent(
    new PointerEvent('pointerdown', { ...init, button: 0, buttons: 1 }),
  );
  view.dispatchEvent(new PointerEvent('pointercancel', init));
}
