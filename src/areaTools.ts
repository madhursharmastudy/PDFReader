import type { PDFViewer } from "./viewer";

type Rect = [number, number, number, number];

/** Drag a rectangle on a page. The area comes back in PDF coordinates: [left, bottom, right, top]. */
export function dragArea(container: HTMLElement, viewer: PDFViewer, color: string,
  onArea: (pageIndex: number, rect: Rect) => void) {
  const listeners = new AbortController();
  container.addEventListener("pointerdown", down => {
    const target = down.target;
    if (!(target instanceof Element) || !down.isPrimary || down.button !== 0) return;
    const page = target.closest<HTMLElement>(".page");
    const surface = page?.querySelector(".canvasWrapper");
    if (!page || !surface) return;
    const pageIndex = Number(page.dataset.pageNumber) - 1;
    const view = viewer.getPageView(pageIndex);
    if (!view?.viewport) return;
    down.preventDefault();
    const viewport = view.viewport;
    const box = surface.getBoundingClientRect();
    const clampX = (x: number) => Math.max(box.left, Math.min(box.right, x));
    const clampY = (y: number) => Math.max(box.top, Math.min(box.bottom, y));
    const startX = clampX(down.clientX), startY = clampY(down.clientY);
    const preview = document.createElement("div");
    preview.setAttribute("aria-hidden", "true");
    preview.style.cssText = `position:fixed;pointer-events:none;z-index:20;border:1.5px dashed ${color};`
      + `background:${color}55;left:${startX}px;top:${startY}px;width:0;height:0;`;
    document.body.append(preview);
    const move = (event: PointerEvent) => {
      const x = clampX(event.clientX), y = clampY(event.clientY);
      preview.style.left = Math.min(startX, x) + "px";
      preview.style.top = Math.min(startY, y) + "px";
      preview.style.width = Math.abs(x - startX) + "px";
      preview.style.height = Math.abs(y - startY) + "px";
    };
    const finish = (event: PointerEvent | null) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      preview.remove();
      if (!event) return;
      const endX = clampX(event.clientX), endY = clampY(event.clientY);
      if (Math.abs(endX - startX) < 4 || Math.abs(endY - startY) < 4) return;
      const toPdf = (x: number, y: number) => viewport.convertToPdfPoint(
        ((x - box.left) / box.width) * viewport.width, ((y - box.top) / box.height) * viewport.height) as [number, number];
      const a = toPdf(startX, startY), b = toPdf(endX, endY);
      onArea(pageIndex, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
    };
    const up = (event: PointerEvent) => finish(event);
    const cancel = () => finish(null);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
  }, { signal: listeners.signal, capture: true });
  return () => listeners.abort();
}

/** Press on a page and drag: `erase` runs for the pointer's latest position, at most once per frame. */
export function dragErase(container: HTMLElement, erase: (clientX: number, clientY: number, first: boolean) => void) {
  const listeners = new AbortController();
  container.addEventListener("pointerdown", down => {
    if (!down.isPrimary || down.button !== 0 || !(down.target instanceof Element) || !down.target.closest(".page")) return;
    down.preventDefault();
    erase(down.clientX, down.clientY, true);
    let latest: PointerEvent | null = null;
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (latest) erase(latest.clientX, latest.clientY, false);
      latest = null;
    };
    const move = (event: PointerEvent) => {
      latest = event;
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
      if (frame) cancelAnimationFrame(frame);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
  }, { signal: listeners.signal, capture: true });
  return () => listeners.abort();
}

/**
 * Drag a box on a page to take a picture of that part, as a JPEG data URL (or null if the page isn't drawn).
 * Returns a function that stops waiting for a drag.
 */
export function captureRegion(container: HTMLElement, viewer: PDFViewer, onDone: (image: string | null, problem?: string) => void) {
  let stop = () => {};
  stop = dragArea(container, viewer, "#3b82f6", (pageIndex, rect) => {
    stop();
    const view = viewer.getPageView(pageIndex);
    const canvas = (view?.div?.querySelector(".canvasWrapper canvas") ?? view?.div?.querySelector("canvas")) as HTMLCanvasElement | null | undefined;
    if (!view?.viewport || !canvas) { onDone(null, "The page picture isn't ready. Scroll that page into view and try again."); return; }
    const [x1, y1, x2, y2] = view.viewport.convertToViewportRectangle(rect) as number[];
    const sx = canvas.width / view.viewport.width, sy = canvas.height / view.viewport.height;
    const left = Math.max(0, Math.min(x1, x2) * sx), top = Math.max(0, Math.min(y1, y2) * sy);
    const width = Math.min(canvas.width - left, Math.abs(x2 - x1) * sx), height = Math.min(canvas.height - top, Math.abs(y2 - y1) * sy);
    if (width < 4 || height < 4) { onDone(null, "That box is too small. Drag a bigger one."); return; }
    const scale = Math.min(1, 1600 / Math.max(width, height));
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(width * scale));
    out.height = Math.max(1, Math.round(height * scale));
    const context = out.getContext("2d");
    if (!context) { onDone(null, "Couldn't make the picture."); return; }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, out.width, out.height);
    context.drawImage(canvas, left, top, width, height, 0, 0, out.width, out.height);
    onDone(out.toDataURL("image/jpeg", 0.85));
  });
  return () => stop();
}
