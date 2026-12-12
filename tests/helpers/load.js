/**
 * Loads the browser modules of js/ for tests.
 *
 * The modules are classic browser scripts that share one global scope (so the
 * page works straight from file:// with no bundler). To test them in Node they
 * are evaluated in that same order inside one function scope, and every
 * top-level function, class and const they declare is handed back.
 *
 * vm.Script runs the code in this realm, so arrays and objects it creates are
 * the same kind as the tests' own (strict deepEqual works across the boundary).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const ORDER = [
  'parser', 'algebra', 'solver', 'simplex', 'linear', 'venn', 'engine', 'export',
  'rational', 'grading', 'practice', 'ocr',
];
const TOP_LEVEL_NAME = /^(?:function\s+(\w+)|class\s+(\w+)|(?:const|let)\s+(\w+))/gm;

/**
 * Collects the names declared at the top level of some source code.
 * @param {string} code - JavaScript source
 * @returns {Array<string>} names, without repeats
 */
function topLevelNames(code) {
  const names = new Set();
  for (const match of code.matchAll(TOP_LEVEL_NAME)) {
    names.add(match[1] || match[2] || match[3]);
  }
  return [...names];
}

/**
 * Evaluates the modules and returns everything they declare.
 * @param {Array<string>} [files] - module names, without ".js"
 * @returns {object} name to value, for every top-level declaration
 */
function loadModules(files) {
  const wanted = files || ORDER;
  const code = wanted
    .filter((name) => fs.existsSync(path.join(ROOT, 'js', `${name}.js`)))
    .map((name) => fs.readFileSync(path.join(ROOT, 'js', `${name}.js`), 'utf-8'))
    .join('\n;\n');
  const exported = topLevelNames(code).join(', ');
  const source = `(function (document) {\n${code}\nreturn { ${exported} };\n})`;
  const factory = new vm.Script(source, { filename: 'js-modules.js' }).runInThisContext();
  return factory(undefined);
}

module.exports = { loadModules, ROOT, ORDER };
