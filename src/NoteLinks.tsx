import { useEffect, useRef, useState } from "react";
import type { MarkupController } from "./markup";

interface Line { id: string; x1: number; y1: number; x2: number; y2: number; color: string }

/**
 * Dotted lines from each note card in the Notes list to the highlight it belongs to.
 * A line shows only while both ends are on screen, so scrolling hides and reveals it.
 * Positions are worked out when something moves (scroll, resize, list change), not on every frame.
 */
export function NoteLinks({ markupRef, stage, active }: {
  markupRef: { current: MarkupController | null };
  stage: HTMLElement | null;
  active: boolean;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const last = useRef("");

  useEffect(() => {
    if (!active || !stage) { last.current = ""; setLines([]); return; }
    let queued = false;
    let frame = 0;
    const compute = () => {
      queued = false;
      const markup = markupRef.current;
      const scroller = document.querySelector<HTMLElement>(".sidebar-scroll");
      const next: Line[] = [];
      if (markup && scroller) {
        const clip = scroller.getBoundingClientRect();
        const view = stage.getBoundingClientRect();
        document.querySelectorAll<HTMLElement>(".mark-card[data-mark-id]").forEach((card) => {
          const id = card.dataset.markId!;
          const box = (card.querySelector(".mark-quote") ?? card).getBoundingClientRect();
          const y1 = box.top + Math.min(box.height, 22) / 2;
          if (y1 < clip.top + 4 || y1 > clip.bottom - 4) return; // card scrolled out of the list
          const anchor = markup.markAnchor(id);
          if (!anchor) return;
          if (anchor.x < view.left || anchor.x > view.right || anchor.y < view.top + 4 || anchor.y > view.bottom - 4) return; // highlight off screen
          next.push({ id, x1: Math.round(card.getBoundingClientRect().right), y1: Math.round(y1),
            x2: Math.round(anchor.x), y2: Math.round(anchor.y),
            color: card.style.getPropertyValue("--mark") || "#d99a00" });
        });
      }
      // Linked notes: one line from the note to each highlight, area or drawing it is connected to.
      if (markup && scroller) {
        const clip = scroller.getBoundingClientRect();
        const view = stage.getBoundingClientRect();
        document.querySelectorAll<HTMLElement>(".link-note[data-note-id]").forEach((card) => {
          const box = card.getBoundingClientRect();
          const y1 = box.top + Math.min(box.height, 30) / 2;
          if (y1 < clip.top + 4 || y1 > clip.bottom - 4) return;
          let ids: string[] = [];
          try { ids = JSON.parse(card.dataset.links ?? "[]"); } catch { /* no lines */ }
          for (const markId of ids) {
            const anchor = markup.markAnchor(markId);
            if (!anchor || anchor.x < view.left || anchor.x > view.right || anchor.y < view.top + 4 || anchor.y > view.bottom - 4) continue;
            next.push({ id: card.dataset.noteId + ":" + markId, x1: Math.round(box.right), y1: Math.round(y1),
              x2: Math.round(anchor.x), y2: Math.round(anchor.y), color: card.style.getPropertyValue("--mark") || "#d99a00" });
          }
        });
      }
      const key = JSON.stringify(next);
      if (key !== last.current) { last.current = key; setLines(next); }
    };
    const schedule = () => { if (!queued) { queued = true; frame = requestAnimationFrame(compute); } };
    const scroller = document.querySelector<HTMLElement>(".sidebar-scroll");
    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const sizes = new ResizeObserver(schedule);
    sizes.observe(stage);
    if (scroller) sizes.observe(scroller);
    const changes = new MutationObserver(schedule);
    if (scroller) changes.observe(scroller, { childList: true, subtree: true, characterData: true });
    const timer = window.setInterval(schedule, 700);
    schedule();
    return () => {
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      sizes.disconnect();
      changes.disconnect();
      window.clearInterval(timer);
      cancelAnimationFrame(frame);
    };
  }, [active, stage, markupRef]);

  if (!active || !lines.length) return null;
  return (
    <svg aria-hidden="true" style={{ position: "fixed", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 5 }}>
      {lines.map((l) => {
        const dx = Math.max(40, Math.abs(l.x2 - l.x1) / 2);
        return (
          <g key={l.id} style={{ filter: "drop-shadow(0 0 1px rgba(0,0,0,0.5))" }}>
            <path d={`M${l.x1},${l.y1} C${l.x1 + dx},${l.y1} ${l.x2 - dx},${l.y2} ${l.x2},${l.y2}`}
              fill="none" stroke={l.color} strokeWidth="1.6" strokeDasharray="5 4" strokeLinecap="round" opacity="0.9" />
            <circle cx={l.x2} cy={l.y2} r="3" fill={l.color} />
          </g>
        );
      })}
    </svg>
  );
}
