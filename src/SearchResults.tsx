import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "./pdf";
import type { EventBus, PDFFindController } from "./viewer";
import { pageText, snippetAt, type PageText, type TextPiece } from "./lib/search";
import { lineAt, lineStarts } from "./lib/search/lines";
import { keys } from "./platform";

interface PageResult {
  key: string;
  page: number;
  line: number;
  count: number;
  before: string;
  match: string;
  after: string;
}

interface PageContent { text: PageText; starts: number[] }
const UNREADABLE: PageContent = { text: { text: "", breaks: [] }, starts: [] };
const MAX_RESULTS = 300;

export function SearchResults({ pdf, controller, bus, onSelect }: {
  pdf: PDFDocumentProxy;
  controller: PDFFindController;
  bus: EventBus;
  onSelect: (page: number) => void;
}) {
  const [results, setResults] = useState<PageResult[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const textCache = useRef(new Map<number, Promise<PageContent>>());

  useEffect(() => {
    let generation = 0;
    let timer = 0;
    textCache.current.clear();
    const refresh = async () => {
      const request = ++generation;
      const pages = (controller.pageMatches ?? []).flatMap((matches: number[], index: number) =>
        matches?.length ? [{ page: index + 1, index, matches }] : []);
      setPageCount(pages.length);
      const next: PageResult[] = [];
      for (const entry of pages) {
        if (request !== generation || next.length >= MAX_RESULTS) break;
        let text = textCache.current.get(entry.page);
        if (!text) {
          // Read the page the way find does: its offsets are into the text as stored, not as normalized for display.
          text = pdf.getPage(entry.page).then(page => page.getTextContent({ disableNormalization: true })).then(content =>
            ({ text: pageText(content.items as TextPiece[]), starts: lineStarts(content.items as TextPiece[]) }));
          textCache.current.set(entry.page, text);
        }
        const content = await text.catch(() => UNREADABLE);
        // Every match is listed on its own, with the line it is on (counted from the top of the page's text).
        for (let m = 0; m < entry.matches.length && next.length < MAX_RESULTS; m++) {
          const offset = entry.matches[m];
          const length = controller.pageMatchesLength?.[entry.index]?.[m] ?? 0;
          next.push({ key: entry.page + ":" + m, page: entry.page, line: lineAt(content.starts, offset), count: entry.matches.length,
            ...snippetAt(content.text, offset, length) });
        }
        if (next.length % 10 === 0 && request === generation) {
          setResults([...next]);
          await new Promise(resolve => window.setTimeout(resolve, 0));
        }
      }
      if (request === generation) setResults(next);
    };
    const schedule = () => {
      generation++;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 100);
    };
    const clear = () => {
      generation++;
      window.clearTimeout(timer);
      // OCR can add text between searches without replacing the PDF object.
      textCache.current.clear();
      setResults([]);
      setPageCount(0);
    };
    bus.on("updatetextlayermatches", schedule);
    bus.on("updatefindmatchescount", schedule);
    bus.on("find", clear);
    schedule();
    return () => {
      generation++;
      window.clearTimeout(timer);
      bus.off("updatetextlayermatches", schedule);
      bus.off("updatefindmatchescount", schedule);
      bus.off("find", clear);
    };
  }, [pdf, controller, bus]);

  return <aside className="search-results" aria-label="Search results">
    <h3>Matching pages <span>{pageCount}</span></h3>
    {results.length === 0 && <p className="search-hint">{keys("Search above to see matching pages. Enter and Shift+Enter navigate individual matches.")}</p>}
    <div className="search-result-list">
      {results.map(result => <button key={result.key} aria-label={"Go to page " + result.page + ", line " + result.line} onClick={() => onSelect(result.page)}>
        <strong>Page {result.page} <span>Line {result.line}</span></strong>
        <span>{result.before}<mark>{result.match}</mark>{result.after}</span>
      </button>)}
    </div>
    {results.length >= MAX_RESULTS && <p className="search-hint">Showing the first {MAX_RESULTS} matches. Use Enter to reach every match.</p>}
  </aside>;
}
