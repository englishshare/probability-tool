/**
 * Export: LaTeX that compiles outside the browser, and shareable links.
 *
 * The page draws formulas with KaTeX, which understands {\color{#7EB6D9}{A}}.
 * Real LaTeX does not: "#" is the macro-parameter character and \color wants
 * [HTML]{7EB6D9}. So the strings built for the screen are translated before
 * they leave it:
 *   - for pasting into a document of one's own: colours dropped entirely;
 *   - for the downloadable .tex: colours kept, as \textcolor[HTML]{...}{...}
 *     (xcolor), inside a complete document.
 */
/* global bestFraction, fmtNum */

const TEX_COLOR_GROUP = /\{\\color\{#([0-9A-Fa-f]{6})\}\{([^{}]*)\}\}/g;
const SHARE_FORMAT_VERSION = 2;
const BYTE_RADIX = 16;
const HEX_DIGITS_PER_BYTE = 2;
const BASE64_BLOCK = 4;
const BINARY_CHUNK = 8192;

const TEX_SYMBOLS = {
  '\u222A': '$\\cup$',
  '\u2229': '$\\cap$',
  '\u03A9': '$\\Omega$',
  '\u2205': '$\\emptyset$',
  '\u00B7': '$\\cdot$',
  '\u2248': '$\\approx$',
  '\u2212': '$-$',
  '\u0112': '$\\overline{E}$',
  '|': '$\\mid$',
  '<': '$<$',
  '>': '$>$',
};
const TEX_ESCAPED_CHARACTERS = '&%$#_{}';
const TEX_REPLACEMENTS = {
  '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/**
 * Removes the colour groups, for pasting into a document of one's own.
 * @param {string} tex - LaTeX written for the screen
 * @returns {string} LaTeX without colours
 */
function stripLatexColor(tex) {
  return tex.replace(TEX_COLOR_GROUP, '$2');
}

/**
 * Rewrites the colour groups in the syntax of the xcolor package.
 * @param {string} tex - LaTeX written for the screen
 * @returns {string} LaTeX using \textcolor[HTML]{...}{...}
 */
function colorToXcolor(tex) {
  return tex.replace(
    TEX_COLOR_GROUP,
    (_, hex, body) => `\\textcolor[HTML]{${hex.toUpperCase()}}{${body}}`,
  );
}

/**
 * Translates one character of plain text into LaTeX text mode.
 * @param {string} character - a single character
 * @returns {string} LaTeX for the character
 */
function texCharacter(character) {
  if (TEX_SYMBOLS[character]) {
    return TEX_SYMBOLS[character];
  }
  if (TEX_ESCAPED_CHARACTERS.includes(character)) {
    return `\\${character}`;
  }
  return TEX_REPLACEMENTS[character] || character;
}

/**
 * Plain-text strings (rule names, notes) into LaTeX text mode.
 * @param {string} text - plain text
 * @returns {string} LaTeX text
 */
function texText(text) {
  return [...String(text)].map(texCharacter).join('');
}

/**
 * The closing line "P(...) = value" with an exact or approximate fraction.
 * @param {string} queryLatex - LaTeX of the query
 * @param {{numeric: (number|null), latex: string}} finalResult - the answer
 * @returns {string} LaTeX
 */
function finalLineLatex(queryLatex, finalResult) {
  if (finalResult.numeric === null) {
    return `${queryLatex} = ${finalResult.latex}`;
  }
  const fraction = bestFraction(finalResult.numeric);
  if (!fraction || fraction.q <= 1) {
    return `${queryLatex} = ${fmtNum(finalResult.numeric)}`;
  }
  const relation = fraction.exact ? ' = ' : ' \\approx ';
  const tail = `${relation}\\dfrac{${fraction.p}}{${fraction.q}}`;
  return `${queryLatex} = ${fmtNum(finalResult.numeric)}${tail}`;
}

/**
 * The equations of one step: its main formula, then any listed equations.
 * @param {{eq: string, lines: (Array<string>|undefined)}} step - solution step
 * @returns {Array<string>} LaTeX equations
 */
function stepEquations(step) {
  return [step.eq, ...(step.lines || [])];
}

/**
 * Just the equations, for pasting into an existing document (needs amsmath).
 * @param {Array<object>} steps - solution steps
 * @param {string} queryLatex - LaTeX of the query
 * @param {{numeric: (number|null), latex: string}} finalResult - the answer
 * @returns {string} LaTeX without colours
 */
function buildLatexSnippet(steps, queryLatex, finalResult) {
  const finalLine = finalLineLatex(queryLatex, finalResult);
  if (steps.length === 0) {
    return stripLatexColor(finalLine);
  }
  const equations = steps.flatMap(stepEquations);
  const rows = [...equations, finalLine].join(' \\\\\n');
  return stripLatexColor(`\\begin{gathered}\n${rows}\n\\end{gathered}`);
}

const DOCUMENT_PREAMBLE = [
  '% Lời giải được tạo bởi "Công cụ giải Xác suất & Tập hợp".',
  '% Biên dịch bằng pdfLaTeX (mặc định của Overleaf). '
    + 'Dòng [T5]{fontenc} và lmodern để gõ được tiếng Việt.',
  '\\documentclass[12pt]{article}',
  '\\usepackage[utf8]{inputenc}',
  '\\usepackage[T5]{fontenc}',
  '\\usepackage{lmodern}',
  '\\usepackage{amsmath, amssymb}',
  '\\usepackage{xcolor}',
  '\\usepackage[margin=2.2cm]{geometry}',
  '\\setlength{\\parindent}{0pt}',
  '\\allowdisplaybreaks',
  '\\begin{document}',
  '',
  '\\section*{Lời giải}',
  '',
];

/**
 * LaTeX lines listing the hypotheses.
 * @param {Array<{text: (string|undefined), latex: (string|undefined)}>} givens
 * @returns {Array<string>} lines, empty when there are no givens
 */
function givensLines(givens) {
  if (!givens || givens.length === 0) {
    return [];
  }
  const items = givens.map((given) => {
    const content = given.text !== undefined && given.text !== null
      ? texText(given.text)
      : `$${given.latex}$`;
    return `  \\item ${content}`;
  });
  return ['\\textbf{Giả thiết:}', '\\begin{itemize}', ...items, '\\end{itemize}', ''];
}

/**
 * LaTeX lines for one numbered step.
 * @param {{rule: string, eq: string, note: (string|undefined),
 *   lines: (Array|undefined)}} step - solution step
 * @returns {Array<string>} lines
 */
function stepLines(step) {
  const lines = [`  \\item \\textbf{${texText(step.rule)}}`, '  \\[', `    ${step.eq}`, '  \\]'];
  if (step.note) {
    lines.push(`  ${texText(step.note)}`);
  }
  (step.lines || []).forEach((equation) => {
    lines.push('  \\[', `    ${equation}`, '  \\]');
  });
  return lines;
}

/**
 * A complete document; compiles with pdfLaTeX (for example Overleaf's default).
 * @param {Array<object>} steps - solution steps
 * @param {string} queryLatex - LaTeX of the query
 * @param {{numeric: (number|null), latex: string}} finalResult - the answer
 * @param {Array<object>} givens - hypotheses, each {text} or {latex}
 * @returns {string} the .tex source
 */
function buildLatexDocument(steps, queryLatex, finalResult, givens) {
  const lines = [...DOCUMENT_PREAMBLE, `\\textbf{Cần tính:} $${queryLatex}$`, ''];
  lines.push(...givensLines(givens));
  if (steps.length > 0) {
    lines.push('\\textbf{Các bước giải:}', '\\begin{enumerate}');
    steps.forEach((step) => lines.push(...stepLines(step)));
    lines.push('\\end{enumerate}', '');
  }
  lines.push(
    '\\textbf{Kết quả:}',
    '\\[',
    `  ${finalLineLatex(queryLatex, finalResult)}`,
    '\\]',
    '',
    '\\end{document}',
    '',
  );
  return colorToXcolor(lines.join('\n'));
}

/**
 * UTF-8 bytes of a string. Built from encodeURIComponent so it works in every
 * browser and test environment, with no obsolete escape/unescape and no
 * dependency on TextEncoder.
 * @param {string} text - any string
 * @returns {Array<number>} bytes
 */
function utf8BytesOf(text) {
  const percentEncoded = encodeURIComponent(text);
  const bytes = [];
  for (let index = 0; index < percentEncoded.length; index += 1) {
    if (percentEncoded[index] === '%') {
      const hex = percentEncoded.slice(index + 1, index + 1 + HEX_DIGITS_PER_BYTE);
      bytes.push(parseInt(hex, BYTE_RADIX));
      index += HEX_DIGITS_PER_BYTE;
    } else {
      bytes.push(percentEncoded.charCodeAt(index));
    }
  }
  return bytes;
}

/**
 * Inverse of utf8BytesOf.
 * @param {Array<number>} bytes - UTF-8 bytes
 * @returns {string} the string; throws URIError for invalid UTF-8
 */
function textOfUtf8Bytes(bytes) {
  const percentEncoded = bytes
    .map((byte) => `%${byte.toString(BYTE_RADIX).padStart(HEX_DIGITS_PER_BYTE, '0')}`)
    .join('');
  return decodeURIComponent(percentEncoded);
}

/**
 * Base64 text safe for a URL fragment ("-" and "_", no padding).
 * @param {Array<number>} bytes - bytes to encode
 * @returns {string} base64url text
 */
function toBase64Url(bytes) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += BINARY_CHUNK) {
    binary += String.fromCharCode(...bytes.slice(start, start + BINARY_CHUNK));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Inverse of toBase64Url.
 * @param {string} text - base64url text
 * @returns {Array<number>} bytes; throws for characters outside base64
 */
function fromBase64Url(text) {
  let base64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % BASE64_BLOCK !== 0) {
    base64 += '=';
  }
  return [...atob(base64)].map((character) => character.charCodeAt(0));
}

/**
 * The whole problem fits in a short URL fragment: JSON, then UTF-8, then
 * base64url. A fragment is never sent to a server, so sharing stays private
 * and a static page (GitHub Pages) needs no backend to open it.
 * @param {object} state - serialisable state of the page
 * @returns {string} text for the fragment
 */
function encodeShareState(state) {
  return toBase64Url(utf8BytesOf(JSON.stringify(state)));
}

/**
 * Reads a fragment made by encodeShareState.
 * @param {string} text - the fragment
 * @returns {object|null} the state, or null when it is damaged or from another
 *   format version
 */
function decodeShareState(text) {
  try {
    const state = JSON.parse(textOfUtf8Bytes(fromBase64Url(text)));
    return state && state.v === SHARE_FORMAT_VERSION ? state : null;
  } catch {
    return null;
  }
}
