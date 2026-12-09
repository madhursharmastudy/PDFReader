// Online English -> Hindi lookup for the dictionary card. The page itself can't reach the network
// (see csp.cjs), so the desktop app asks the main process, which only ever contacts this one service.
const ENDPOINT = "https://api.mymemory.translated.net/get";

async function lookupOnline(rawWord, fetchImpl) {
  const word = String(rawWord ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!word) return null;
  const url = `${ENDPOINT}?q=${encodeURIComponent(word)}&langpair=en%7Chi`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Dictionary service answered ${response.status}`);
  const data = await response.json();
  const meanings = [];
  const add = (value) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (text && text.toLowerCase() !== word.toLowerCase() && !meanings.includes(text)) meanings.push(text);
  };
  add(data?.responseData?.translatedText);
  for (const match of Array.isArray(data?.matches) ? data.matches : []) add(match?.translation);
  return meanings.length ? meanings.slice(0, 4).join("; ") : null;
}

module.exports = { lookupOnline };
