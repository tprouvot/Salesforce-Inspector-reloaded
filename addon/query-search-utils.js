/* global React */

let h = React.createElement;

const MAX_PREVIEW_CHARS = 400;

/**
 * Whether a Data Export query is GraphQL: either the "{ uiapi { ... } }" shorthand of the
 * query templates, or a full operation such as "query accounts { uiapi { ... } }" as in the
 * Salesforce GraphQL examples. SOQL and SOSL never start with either.
 * @param {string} query
 * @returns {boolean}
 */
export function isGraphqlQuery(query) {
  return /^(?:\{|query\b)/.test(query.trimStart());
}

/**
 * Picks the Prism language for a Data Export query: SELECT is SOQL and FIND is SOSL
 * (both from lib/prism/prism-sf.js), GraphQL as detected by isGraphqlQuery (lib/prism/prism.js),
 * the same rule Data Export uses to send it to the GraphQL endpoint. Anything else
 * keeps plain SQL.
 * @param {string} query
 * @returns {"soql"|"sosl"|"graphql"|"sql"}
 */
export function queryLanguage(query) {
  const start = query.trimStart();
  if (/^select\b/i.test(start)) {
    return "soql";
  }
  if (/^find\b/i.test(start)) {
    return "sosl";
  }
  return isGraphqlQuery(start) ? "graphql" : "sql";
}

// Parentheses track subquery depth; the other branches name an object. The last one
// only looks ahead for "(" so that parenthesis is still counted.
const OBJECT_SOURCE = /\(|\)|\bfrom\s+([a-zA-Z0-9_]+)|\breturning\s+([a-zA-Z0-9_]+)|,\s*([a-zA-Z0-9_]+)(?=\s*\()/gi;
const CLAUSE_AFTER_FROM = new Set(["where", "order", "group", "limit", "offset", "with", "for", "having"]);
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'/g;
// The query forms data-export can run: SOQL, SOSL and GraphQL.
const LEADING_QUERY = /^\s*(select\b|find\b|\{|query\b)/i;
const QUERY_PUNCTUATION = /['{]/;

// Saved queries are stored as "label:query". The prefix is a label when what follows
// is a query, unless the prefix is the start of a query whose own string literal or
// braces hold the colon ("SELECT ... 'a", "FIND {a"). So datetime literals, SOSL braces
// and GraphQL arguments never split a query, while labels like "Find duplicates" do.
export function splitSavedQuery(text) {
  const source = text || "";
  const colon = source.indexOf(":");
  if (colon < 0) {
    return {label: null, query: source};
  }
  const label = source.slice(0, colon);
  const query = source.slice(colon + 1);
  if (!LEADING_QUERY.test(query) || (LEADING_QUERY.test(label) && QUERY_PUNCTUATION.test(label))) {
    return {label: null, query: source};
  }
  return {label, query};
}

// The objects a query reads from: the SOQL FROM target and any SOSL RETURNING
// objects. A subquery FROM target is a child relationship name rather than an object,
// so only depth zero counts, and literals are blanked so their text cannot match.
function extractObjectNames(query) {
  const text = query.replace(STRING_LITERAL, literal => " ".repeat(literal.length));
  const isSosl = /\breturning\b/i.test(text);
  const names = new Set();
  let depth = 0;
  for (const match of text.matchAll(OBJECT_SOURCE)) {
    if (match[0] === "(") {
      depth++;
    } else if (match[0] === ")") {
      depth--;
    } else if (match[1] && depth === 0) {
      const candidate = match[1].toLowerCase();
      if (!CLAUSE_AFTER_FROM.has(candidate)) {
        names.add(candidate);
      }
    } else if (match[2]) {
      names.add(match[2].toLowerCase());
    } else if (match[3] && isSosl && depth === 0) {
      // A further SOSL object, as in "RETURNING Account(Id), Contact(Id)".
      names.add(match[3].toLowerCase());
    }
  }
  return names;
}

// Sorted object names present in the given entries, offered as "?" suggestions.
function objectVocabulary(entries) {
  const vocab = new Set();
  entries.forEach(entry => extractObjectNames(entry.query || "").forEach(name => vocab.add(name)));
  return Array.from(vocab).sort();
}

function splitTerms(text) {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

// "?" filters by object, anything else is a plain text search over the whole input.
// While the object name is still being typed we suggest names; a trailing space
// commits it, so "?Account status" searches Account queries for "status".
function parseSearch(value) {
  const input = value || "";
  if (!input.startsWith("?")) {
    return {isObjectSuggest: false, object: null, text: input.trim().toLowerCase(), terms: splitTerms(input)};
  }
  const [, name, space, rest] = input.match(/^\?(\S*)(\s*)([\s\S]*)$/);
  if (!name || !space) {
    return {isObjectSuggest: true, prefix: name.toLowerCase(), object: null, text: "", terms: []};
  }
  return {isObjectSuggest: false, object: name.toLowerCase(), text: rest.trim().toLowerCase(), terms: splitTerms(rest)};
}

function scoreText(haystack, text, terms) {
  if (!terms.length) {
    return 0;
  }
  const hits = terms.filter(term => haystack.includes(term)).length;
  if (!hits) {
    return -1;
  }
  if (text && haystack.includes(text)) {
    return 2;
  }
  return hits / terms.length;
}

function rankEntries(entries, getScore) {
  const scored = entries
    .map((entry, index) => ({entry, index, score: getScore(entry)}))
    .filter(result => result.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const completeMatches = scored.filter(result => result.score >= 1);
  const results = completeMatches.length ? completeMatches : scored;
  return results.map(result => result.entry);
}

function scoreEntry(entry, search) {
  const query = (entry.query || "").toLowerCase();
  if (search.object && !extractObjectNames(query).has(search.object)) {
    return -1;
  }
  return scoreText(query, search.text, search.terms);
}

// Either object-name suggestions or matching queries, strongest matches first.
export function dropdownEntries(entries, searchValue) {
  const search = parseSearch(searchValue);
  if (search.isObjectSuggest) {
    const vocab = objectVocabulary(entries);
    return {
      entries: search.prefix ? vocab.filter(name => name.startsWith(search.prefix)) : vocab,
      isObjectSuggest: true
    };
  }
  return {entries: rankEntries(entries, entry => scoreEntry(entry, search)), isObjectSuggest: false};
}

export function restDropdownEntries(entries, searchValue) {
  const input = searchValue || "";
  const text = input.trim().toLowerCase();
  const terms = splitTerms(input);
  return {
    entries: rankEntries(entries, entry => {
      const haystack = `${entry.label || ""} ${entry.method || ""} ${entry.endpoint || ""}`.toLowerCase();
      return scoreText(haystack, text, terms);
    }),
    isObjectSuggest: false
  };
}

function buildTermsPattern(terms) {
  const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const orderedTerms = [...new Set(terms)].sort((a, b) => b.length - a.length);
  return new RegExp(orderedTerms.map(escape).join("|"), "gi");
}

function matchRanges(text, terms) {
  if (!terms.length) {
    return [];
  }
  return Array.from(text.matchAll(buildTermsPattern(terms)))
    .map(match => ({start: match.index, end: match.index + match[0].length}));
}

// Rows clamp to two lines, so tokenizing multi-KB queries only wastes DOM and CPU;
// keep a short window (shifted onto the first match when searching deep inside a query).
function previewSlice(text, terms) {
  if (text.length <= MAX_PREVIEW_CHARS) {
    return text;
  }
  const firstMatchIndex = terms.length ? text.search(buildTermsPattern(terms)) : -1;
  if (firstMatchIndex < MAX_PREVIEW_CHARS / 2) {
    return text.slice(0, MAX_PREVIEW_CHARS) + "…";
  }
  const start = Math.max(0, firstMatchIndex - 60);
  const end = Math.min(text.length, start + MAX_PREVIEW_CHARS);
  return (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

function renderTextRanges(text, ranges, position, keyPrefix) {
  const start = position.offset;
  const end = start + text.length;
  position.offset = end;
  const intersections = ranges.filter(range => range.end > start && range.start < end);
  if (!intersections.length) {
    return text;
  }
  const output = [];
  let cursor = 0;
  intersections.forEach((range, index) => {
    const from = Math.max(range.start, start) - start;
    const to = Math.min(range.end, end) - start;
    if (from > cursor) {
      output.push(text.slice(cursor, from));
    }
    output.push(h("mark", {key: `${keyPrefix}-${index}`, className: "sfir-search-match"}, text.slice(from, to)));
    cursor = to;
  });
  if (cursor < text.length) {
    output.push(text.slice(cursor));
  }
  return output;
}

function highlightText(text, terms, keyPrefix) {
  return renderTextRanges(text, matchRanges(text, terms), {offset: 0}, keyPrefix);
}

export function renderHighlightedText(text, searchText) {
  return highlightText(text, splitTerms(searchText), "match");
}

function renderPrismToken(token, ranges, position, key) {
  if (typeof token === "string") {
    return renderTextRanges(token, ranges, position, key);
  }
  const aliases = token.alias ? (Array.isArray(token.alias) ? token.alias : [token.alias]) : [];
  const className = ["token", token.type, ...aliases].join(" ");
  const content = Array.isArray(token.content)
    ? token.content.map((part, index) => renderPrismToken(part, ranges, position, `${key}-${index}`))
    : renderPrismToken(token.content, ranges, position, `${key}-0`);
  return h("span", {key, className}, content);
}

// Prism owns syntax colouring; search matches are marked inside its text tokens.
function renderQuery(query, terms) {
  const preview = previewSlice(query, terms);
  const ranges = matchRanges(preview, terms);
  const position = {offset: 0};
  const language = preview.startsWith("…") ? "sql" : queryLanguage(query);
  const content = window.Prism.tokenize(preview, window.Prism.languages[language])
    .map((token, index) => renderPrismToken(token, ranges, position, `token-${index}`));
  return h("code", {className: "language-sql sfir-query-text", title: query}, content);
}

// Renders one dropdown row. Callers decide whether labels apply: only saved queries
// carry them, history entries are always a bare query.
export function renderQueryItem({label, query, useToolingApi, apiMode}, searchValue) {
  const terms = parseSearch(searchValue).terms;
  const isTooling = useToolingApi || apiMode === "Tooling";
  const isBulk = !isTooling && apiMode === "Bulk";
  return h("span", {className: "sfir-query-item"},
    label && h("span", {className: "slds-badge slds-badge_inverse sfir-query-badge", title: "Saved query label"}, highlightText(label, terms, "label")),
    renderQuery(query || "", terms),
    isTooling && h("span", {className: "slds-badge sfir-query-badge", title: "Uses Tooling API"}, "Tooling"),
    isBulk && h("span", {className: "slds-badge sfir-query-badge", title: "Uses Bulk API 2.0"}, "Bulk")
  );
}

export function renderRestItem({label, method, endpoint, body}, searchValue) {
  const terms = splitTerms(searchValue || "");
  const upperMethod = (method || "GET").toUpperCase();
  const fullEndpoint = endpoint || "";
  const preview = previewSlice(fullEndpoint, terms);
  const tooltip = body ? `${upperMethod} ${fullEndpoint}\n\n${body}` : `${upperMethod} ${fullEndpoint}`;
  return h("span", {className: "sfir-query-item"},
    label && h("span", {className: "slds-badge slds-badge_inverse sfir-query-badge", title: "Saved request label"}, highlightText(label, terms, "label")),
    h("span", {className: "slds-badge sfir-query-badge", title: "HTTP method"}, highlightText(upperMethod, terms, "method")),
    h("code", {className: "sfir-query-text", title: tooltip}, highlightText(preview, terms, "endpoint"))
  );
}
