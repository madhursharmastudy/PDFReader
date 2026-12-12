import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { keys } from "./platform";
import { MoreMenu } from "./MoreMenu";
import type { Mark, MarkupState } from "./markup";
import type { LinkNote } from "./recent";
import { colorName, HIGHLIGHTS, type HighlightLabels } from "./highlightLabels";

interface Props {
  state: MarkupState;
  labels: HighlightLabels;
  onExport: (format: "markdown" | "json") => void;
  persisted: boolean;
  onReveal: (id: string) => void;
  onNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  onDocNote: (note: string) => void;
  onAsk: (mark: Mark) => void;
  onAddLinkNote: () => void;
  onLinkNoteText: (id: string, text: string) => void;
  onRemoveLinkNote: (id: string) => void;
  /** The note being connected right now (clicking highlights and drawings on the page connects them), or null. */
  connecting: string | null;
  onConnect: (id: string | null) => void;
}

/** Commits text after the reader pauses typing (and on blur), so every keystroke isn't a save. */
function useDebouncedField(value: string, commit: (v: string) => void) {
  const [draft, setDraft] = useState(value);
  const timer = useRef(0);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      setDraft(next);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => commit(next), 500);
    },
    onFocus: () => { focused.current = true; },
    onBlur: () => {
      focused.current = false;
      window.clearTimeout(timer.current);
      if (draft !== value) commit(draft);
    },
  };
}

function fit(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}
const autoGrow = (e: React.FormEvent<HTMLTextAreaElement>) => fit(e.currentTarget);

/** A textarea that grows with its content, including content set from outside. */
function GrowingTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => fit(ref.current), [props.value]);
  // pdf.js listens on the window and deletes the selected highlight on Backspace/Delete, even from a text box.
  return <textarea ref={ref} {...props} onInput={autoGrow} onKeyDown={(e) => { e.stopPropagation(); props.onKeyDown?.(e); }} />;
}

export function NotesPanel({ state, labels, onExport, persisted, onReveal, onNote, onRemove, onDocNote, onAsk, onAddLinkNote, onLinkNoteText, onRemoveLinkNote, connecting, onConnect }: Props) {
  const docNote = useDebouncedField(state.note, onDocNote);
  const allHighlights = state.marks.filter((m) => m.type === "highlight" || (m.type === "freetext" && m.text));
  const other = state.marks.length - allHighlights.length;
  // Filter by color meaning (only colors that are actually used are offered).
  const [filter, setFilter] = useState<string | null>(null);
  const usedColors = HIGHLIGHTS.filter(c => allHighlights.some(m => m.type === "highlight" && m.color.toLowerCase() === c.hex.toLowerCase()));
  const activeFilter = filter && usedColors.some(c => c.hex.toLowerCase() === filter) ? filter : null;
  const highlights = activeFilter ? allHighlights.filter(m => m.color.toLowerCase() === activeFilter) : allHighlights;

  return (
    <div className="notes-panel">
      <div className="notes-head">
        <span>{highlights.length ? `${highlights.length} highlight${highlights.length === 1 ? "" : "s"}` : "Notes"}</span>
        <MoreMenu label="Export" items={[
          { kind: "action", icon: "copy", label: "Copy Markdown", disabled: !state.marks.length && !docNote.value.trim() && !state.bookmarkedPages?.length,
            onSelect: () => onExport("markdown") },
          { kind: "action", icon: "download", label: "Save JSON…", disabled: state.bookmarkedPages === null, onSelect: () => onExport("json") },
        ]} />
      </div>

      <GrowingTextarea
        className="doc-note"
        placeholder="Notes about this document…"
        aria-label="Notes about this document"
        rows={3}
        {...docNote}
      />

      <div className="link-notes">
        <button className="btn ghost small" onClick={onAddLinkNote} title="A note you can connect to any highlights, areas or drawings">
          <Icon name="plus" size={13} /> Linked note
        </button>
        {state.linkNotes.length > 0 && (
          <ul className="mark-list">
            {state.linkNotes.map((note) => (
              <LinkNoteCard key={note.id} note={note} connecting={connecting === note.id}
                onText={onLinkNoteText} onRemove={onRemoveLinkNote} onConnect={onConnect} />
            ))}
          </ul>
        )}
      </div>

      {usedColors.length > 1 && (
        <div className="label-filter" role="toolbar" aria-label="Filter highlights by meaning">
          <button className={`label-chip ${activeFilter ? "" : "on"}`} onClick={() => setFilter(null)}>All</button>
          {usedColors.map(c => (
            <button key={c.hex} className={`label-chip ${activeFilter === c.hex.toLowerCase() ? "on" : ""}`}
              style={{ "--swatch": c.hex } as React.CSSProperties}
              onClick={() => setFilter(activeFilter === c.hex.toLowerCase() ? null : c.hex.toLowerCase())}>
              {colorName(c.hex, labels)}
            </button>
          ))}
        </div>
      )}

      {highlights.length === 0 ? (
        <div className="notes-empty">
          <Icon name="highlight" size={22} />
          <p>Select text and click a color to highlight it. Highlights and their notes show up here.</p>
        </div>
      ) : (
        <ul className="mark-list">
          {highlights.map((mark) => (
            <MarkCard key={mark.id} mark={mark} labels={labels} onReveal={onReveal} onNote={onNote} onRemove={onRemove} onAsk={onAsk} />
          ))}
        </ul>
      )}
      {other > 0 && <p className="notes-foot">Plus {other} drawing{other === 1 ? "" : "s"} on the pages.</p>}
      <p className="notes-foot">
        {keys(persisted ? "Saved automatically on this computer. Ctrl+S saves a PDF copy that includes them."
          : "Password-protected documents aren't saved in Folio. Use Ctrl+S to keep a copy with your highlights.")}
      </p>
    </div>
  );
}

function MarkCard({ mark, labels, onReveal, onNote, onRemove, onAsk }: {
  mark: Mark;
  labels: HighlightLabels;
  onReveal: (id: string) => void;
  onNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  onAsk: (mark: Mark) => void;
}) {
  const note = useDebouncedField(mark.note, (v) => onNote(mark.id, v.trim()));
  return (
    <li className="mark-card" data-mark-id={mark.id} style={{ "--mark": mark.color } as React.CSSProperties}>
      <button className="mark-quote" onClick={() => onReveal(mark.id)} title="Show on page">
        <span className="mark-page">p. {mark.page + 1}</span>
        {mark.type === "highlight" && labels[mark.color.toLowerCase()] && <span className="mark-label">{labels[mark.color.toLowerCase()]}</span>}
        {mark.text || (mark.type === "freetext" ? "Text box" : "Highlight")}
      </button>
      {mark.type === "highlight" && (
        <GrowingTextarea className="mark-note" placeholder="Add a note…" aria-label="Note" rows={1} {...note} />
      )}
      <div className="mark-actions">
        {mark.type === "highlight" && (
          <button className="pill-btn" onClick={() => onAsk(mark)} title="Ask AI about this highlight" aria-label="Ask AI about this highlight">
            <Icon name="sparkle" size={14} />
          </button>
        )}
        {mark.note.trim() && (
          <button className="pill-btn" onClick={() => onNote(mark.id, "")} title="Clear this note (the highlight stays)" aria-label="Clear note">
            <Icon name="close" size={14} />
          </button>
        )}
        <button className="pill-btn" onClick={() => onRemove(mark.id)} title="Delete the highlight and its note" aria-label="Delete highlight">
          <Icon name="trash" size={14} />
        </button>
      </div>
    </li>
  );
}

function LinkNoteCard({ note, connecting, onText, onRemove, onConnect }: {
  note: LinkNote;
  connecting: boolean;
  onText: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  onConnect: (id: string | null) => void;
}) {
  const text = useDebouncedField(note.text, (v) => onText(note.id, v.trim()));
  return (
    <li className={`mark-card link-note${connecting ? " connecting" : ""}`} data-note-id={note.id} data-links={JSON.stringify(note.links)}
      style={{ "--mark": note.color } as React.CSSProperties}>
      <GrowingTextarea className="mark-note" placeholder="Write a note, then connect it with +" aria-label="Linked note" rows={2} {...text} />
      <div className="mark-actions">
        <span className="link-count">{note.links.length} connected</span>
        <button className={`pill-btn plus-btn${connecting ? " on" : ""}`} onClick={() => onConnect(connecting ? null : note.id)}
          title={connecting ? "Finish connecting" : "Connect to highlights, areas or drawings"} aria-label="Connect" aria-pressed={connecting}>
          <Icon name="plus" size={14} />
        </button>
        <button className="pill-btn" onClick={() => onRemove(note.id)} title="Delete this note (connected items stay)" aria-label="Delete linked note">
          <Icon name="trash" size={14} />
        </button>
      </div>
    </li>
  );
}
