#!/usr/bin/env node
/**
 * Builds dist/cong-cu-xac-suat-tap-hop.html: index.html with the local CSS and
 * JS inlined, for sharing as ONE file (e-mail, USB stick, Zalo...).
 *
 * The source stays modular in css/ and js/; run `npm run build` after changing
 * them. No dependencies.
 *
 * In the modular page the scripts are classic scripts that share one global
 * scope (a double-clicked local file cannot load ES modules). In the built
 * file they are wrapped in a function, so none of their short names (h, $,
 * flatten, state...) lands on `window`. Tests that need a few of them set
 * window.__XS_EXPOSE__ = true before the page loads.
 */
const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const OUTPUT_PATH = path.join(PROJECT_ROOT, 'dist', 'cong-cu-xac-suat-tap-hop.html');
const BYTES_PER_KILOBYTE = 1024;

const STYLESHEET_TAG = /<link rel="stylesheet" href="(css\/[^"]+)">/g;
const LOCAL_SCRIPT_TAG = /<script defer src="(js\/[^"]+)"><\/script>\n?/g;
const REMOTE_SCRIPT_TAG = /<script defer src="(https:\/\/[^"]+)"><\/script>/g;
const SCRIPT_CLOSING_TAG = /<\/script/gi;

const TEST_EXPORTS = [
  'state', 'runSolve', 'handleImageFile', 'applySnapshot', 'serializeState',
  'shareUrl', 'declare', 'canonicalKey', 'flatten', 'parseQuery', 'exprToText',
  'loadFromHash',
];

/**
 * Reads a project file.
 * @param {string} relativePath - path from the project root
 * @returns {string} file content
 */
function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(PROJECT_ROOT, relativePath), 'utf-8');
}

/**
 * Replaces stylesheet links by inline style elements.
 * @param {string} html - page source
 * @returns {string} page with the CSS inlined
 */
function inlineStyles(html) {
  return html.replace(
    STYLESHEET_TAG,
    (_, stylePath) => `<style>\n${readProjectFile(stylePath).trim()}\n</style>`,
  );
}

/**
 * Removes the local script tags and returns their paths in page order.
 * @param {string} html - page source
 * @returns {{html: string, scripts: Array<string>}} the page without those
 *   tags, and the script paths (they share one scope and depend on the order)
 */
function extractLocalScripts(html) {
  const scripts = [];
  const stripped = html.replace(LOCAL_SCRIPT_TAG, (_, scriptPath) => {
    scripts.push(scriptPath);
    return '';
  });
  return { html: stripped, scripts };
}

/**
 * The code that publishes the test exports, only when asked to.
 * @returns {string} JavaScript source
 */
function exportHook() {
  const names = TEST_EXPORTS.join(', ');
  return `if (window.__XS_EXPOSE__) {\n  Object.assign(window, { ${names} });\n}`;
}

/**
 * Joins the scripts into one function-scoped program.
 * @param {Array<string>} scripts - script paths in order
 * @returns {string} JavaScript source
 */
function buildBundle(scripts) {
  const sections = scripts.map(
    (scriptPath) => `/* ---- ${scriptPath} ---- */\n${readProjectFile(scriptPath).trim()}`,
  );
  const body = sections.join('\n\n').replace(SCRIPT_CLOSING_TAG, '<\\/script');
  return `(function () {\n${body}\n\n${exportHook()}\n})();`;
}

/**
 * Builds the single file.
 * @returns {void}
 */
function main() {
  const withStyles = inlineStyles(readProjectFile('index.html'));
  const { html, scripts } = extractLocalScripts(withStyles);
  const bundle = buildBundle(scripts);
  // A replacer function, not a string: in a string "$'" or "$&" inside the code
  // (the tokenizer tests for the '$' character) would be read as a replacement
  // pattern and silently corrupt the bundle.
  const withScript = html.replace('</body>', () => `<script>\n${bundle}\n</script>\n</body>`);
  // An inline script runs while the page is still being parsed, so the CDN
  // libraries it uses must load first: drop `defer` from those tags.
  const output = withScript.replace(REMOTE_SCRIPT_TAG, '<script src="$1"></script>');
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, output);
  const size = (output.length / BYTES_PER_KILOBYTE).toFixed(1);
  const relative = path.relative(PROJECT_ROOT, OUTPUT_PATH);
  console.log(`Built ${relative} (${size} KB) from ${scripts.length} scripts`);
}

main();
