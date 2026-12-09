import type { ProjectBibliography, ProjectNode } from "./workspace.ts";

export type BibliographyEntry = ProjectBibliography & {
  citeKey: string;
  title?: string;
  arxivId?: string;
  eprint?: string;
  volume?: string;
  pages?: string;
};

export type CitationMatchResult = {
  citeKey: string;
  pdfFilename: string | null;
  reason: "citeKey" | "arxiv" | "journal" | "title" | "unmatched";
  arxivVersion?: number;
};

export const normalizeCiteKey = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase("en-US");

export function parseCitationTarget(value: string): { citeKey: string; page?: number } | undefined {
  const match = /^cite:([^#?]+)(?:#page=(\d+))?$/i.exec(value);
  if (!match || match[0] !== value) return undefined;
  let citeKey: string;
  try { citeKey = decodeURIComponent(match[1]); } catch { return undefined; }
  if (!citeKey.trim() || /\p{Cc}/u.test(citeKey)) return undefined;
  if (match[2] === undefined) return { citeKey };
  const page = Number(match[2]);
  return Number.isSafeInteger(page) && page > 0 ? { citeKey, page } : undefined;
}

const journalNames = new Map([
  ["physrevlett", "prl"], ["prl", "prl"], ["physicalreviewletters", "prl"],
  ["revmodphys", "rmp"], ["rmp", "rmp"], ["reviewsofmodernphysics", "rmp"],
  ["physreva", "pra"], ["pra", "pra"], ["physicalreviewa", "pra"],
]);
const journalPattern = String.raw`(?<![\p{L}\p{N}])(Physical[\s._-]*Review[\s._-]*(?:Letters|A)|Reviews[\s._-]*of[\s._-]*Modern[\s._-]*Physics|Phys[\s._-]*Rev[\s._-]*(?:Lett|A)|Rev[\s._-]*Mod[\s._-]*Phys|PRL|PRA|RMP)`;
const journalIdentifier = new RegExp(`${journalPattern}[.,;:_\\s-]+(\\d+)[.,;:_\\s-]+(?:pp?\\.?\\s*)?(\\d+)(?![\\p{L}\\p{N}])`, "iu");
const arxivCategory = /^(?:adap-org|alg-geom|astro-ph|atom-ph|bayes-an|chao-dyn|chem-ph|cmp-lg|comp-gas|cond-mat|cs|dg-ga|funct-an|gr-qc|hep-(?:ex|lat|ph|th)|math(?:-ph)?|mtrl-th|nlin|nucl-(?:ex|th)|patt-sol|physics|plasm-ph|q-alg|q-bio|q-fin|quant-ph|solv-int|stat|supr-con)(?:\.[a-z]+)?$/i;
const stopWords = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "via", "with"]);
const fileStem = (value: string) => (value.split(/[\\/]/).at(-1) ?? "").replace(/\.pdf$/i, "");
const journalCode = (value: string) => journalNames.get(value.toLowerCase().replace(/[^a-z]/g, ""));

function titleWords(value: string) {
  return new Set((value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
    .filter((word) => /\p{L}/u.test(word) && !stopWords.has(word)));
}

export function extractPdfIdentifiers(filenameOrPath: string) {
  const stem = fileStem(filenameOrPath);
  const modern = /(?:^|arxiv[.:]|[^\p{L}\p{N}.])(\d{4}\.\d{4,5})(?:v(\d+))?(?![\p{L}\p{N}])/iu.exec(stem);
  const legacy = modern ? null : /(?:^|\/|arxiv:)([a-z][a-z.-]+)[/_](\d{7})(?:v(\d+))?(?![\p{L}\p{N}])/iu.exec(filenameOrPath);
  const arxivId = modern?.[1] ?? (legacy && arxivCategory.test(legacy[1]) ? `${legacy[1].toLowerCase()}/${legacy[2]}` : undefined);
  const version = modern?.[2] ?? legacy?.[3];
  const journal = journalIdentifier.exec(stem);
  return {
    arxivId: arxivId ? `arxiv:${arxivId}` : undefined,
    arxivVersion: arxivId && version && Number.isSafeInteger(Number(version)) ? Number(version) : undefined,
    journalId: journal ? `journal:${journalCode(journal[1])}:${journal[2]}:${journal[3]}` : undefined,
    titleWords: titleWords(stem),
  };
}

export function resolveCitation(byKey: ReadonlyMap<string, ProjectNode>, citeKey: string) {
  const exact = byKey.get(normalizeCiteKey(citeKey));
  if (exact) return exact;
  const { arxivId, journalId } = extractPdfIdentifiers(citeKey);
  return (arxivId ? byKey.get(arxivId) : undefined) ?? (journalId ? byKey.get(journalId) : undefined);
}

export function buildCitationIndex(nodes: ProjectNode[]) {
  const byKey = new Map<string, ProjectNode>();
  const aliases = new Map<string, { node: ProjectNode; version: number }>();
  function addAlias(key: string | undefined, node: ProjectNode, version = 0) {
    if (!key) return;
    const old = aliases.get(key);
    if (!old || version > old.version || (version === old.version && node.path < old.node.path)) {
      aliases.set(key, { node, version });
    }
  }
  for (const node of nodes) {
    if (node.kind !== "pdf") continue;
    if (node.citeKey) byKey.set(normalizeCiteKey(node.citeKey), node);
    for (const value of [node.path, node.title, node.bib?.sourceFile]) {
      if (!value) continue;
      const { arxivId, arxivVersion, journalId } = extractPdfIdentifiers(value);
      const stem = normalizeCiteKey(fileStem(value));
      if (arxivId !== `arxiv:${stem}`) addAlias(stem, node, arxivVersion);
      addAlias(arxivId, node, arxivVersion);
      addAlias(journalId, node);
    }
  }
  for (const [key, { node }] of aliases) if (!byKey.has(key)) byKey.set(key, node);
  return { byKey, resolve: (citeKey: string) => resolveCitation(byKey, citeKey) };
}

export function matchBibliographyToPdfs(entries: readonly BibliographyEntry[], pdfFilenames: readonly string[]): CitationMatchResult[] {
  const pdfs = [...pdfFilenames].sort().map((name) => ({ name, ...extractPdfIdentifiers(name) }));
  return entries.map((entry) => {
    const { citeKey, sourceFile } = entry;
    const exact = (sourceFile && (pdfs.find(({ name }) => name === sourceFile) ??
      pdfs.find(({ name }) => normalizeCiteKey(fileStem(name)) === normalizeCiteKey(fileStem(sourceFile))))) ||
      pdfs.find(({ name }) => normalizeCiteKey(fileStem(name)) === normalizeCiteKey(citeKey));
    if (exact) return { citeKey, pdfFilename: exact.name, reason: "citeKey" };

    const arxivId = [entry.arxivId, entry.eprint, entry.doi, entry.url, citeKey]
      .map((value) => extractPdfIdentifiers(value ?? "").arxivId).find(Boolean);
    if (arxivId) {
      const match = pdfs.filter((pdf) => pdf.arxivId === arxivId)
        .sort((a, b) => (b.arxivVersion ?? 0) - (a.arxivVersion ?? 0))[0];
      if (match) return { citeKey, pdfFilename: match.name, reason: "arxiv", ...(match.arxivVersion === undefined ? {} : { arxivVersion: match.arxivVersion }) };
    }

    const venue = entry.venue ?? "";
    const journalId = extractPdfIdentifiers(entry.doi ?? "").journalId ?? extractPdfIdentifiers(venue).journalId ??
      extractPdfIdentifiers(`${venue} ${entry.volume ?? ""} ${entry.pages ?? ""}`).journalId;
    const journal = journalId && pdfs.find((pdf) => pdf.journalId === journalId);
    if (journal) return { citeKey, pdfFilename: journal.name, reason: "journal" };

    const words = titleWords(entry.title ?? "");
    let titleMatch: { name: string; score: number } | undefined;
    if (words.size >= 3) for (const pdf of pdfs) {
      let overlap = 0;
      for (const word of words) if (pdf.titleWords.has(word)) overlap++;
      const score = overlap / (words.size + pdf.titleWords.size - overlap);
      if (overlap >= 3 && score >= 0.7 && (!titleMatch || score > titleMatch.score)) titleMatch = { name: pdf.name, score };
    }
    return titleMatch ? { citeKey, pdfFilename: titleMatch.name, reason: "title" } : { citeKey, pdfFilename: null, reason: "unmatched" };
  });
}
