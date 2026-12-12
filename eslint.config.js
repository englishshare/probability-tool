/**
 * ESLint configuration for the project's clean-code standard.
 *
 * The strict rules apply to the files listed in LINTED_FILES. The rest of the
 * code base is migrated file by file; a file joins the list once it is fully
 * compliant, so `npm run lint` stays green and the list shows the progress.
 * `npm run lint:report` runs the same rules on every file and prints how many
 * violations each one still has.
 */
const recommended = require('@eslint/js').configs.recommended;

const LINTED_FILES = [
  'eslint.config.js',
  'scripts/lint.js',
  'js/algebra.js',
  'js/solver.js',
  'js/simplex.js',
  'js/linear.js',
  'js/engine.js',
  'js/export.js',
  'js/rational.js',
  'js/grading.js',
  'js/practice.js',
  'scripts/build-single-file.js',
  'tests/helpers/load.js',
  'js/parser.js',
  'js/venn.js',
  'tests/review-cases.test.js',
];

const MAX_LINE_LENGTH = 90;
const MAX_NESTING_DEPTH = 2;
const MAX_PARAMETERS = 4;
const MAX_FUNCTION_LINES = 40;

const VAGUE_NAMES = [
  'data', 'info', 'item', 'val', 'tmp', 'temp', 'res', 'ret', 'obj', 'arr',
  'list', 'flag', 'result', 'helper', 'util', 'utils', 'stuff', 'thing',
];

const ASCII_LIMIT = 127;
const SEPARATOR_PATTERN = /(-{5,}|={5,}|_{5,}|\*{5,}|#{5,}|~{5,})/;

const BROWSER_GLOBALS = {
  window: 'readonly', document: 'readonly', navigator: 'readonly',
  location: 'readonly', history: 'readonly', localStorage: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', Image: 'readonly',
  FileReader: 'readonly', Blob: 'readonly', URL: 'readonly',
  katex: 'readonly', html2canvas: 'readonly', btoa: 'readonly', atob: 'readonly',
  TextEncoder: 'readonly', TextDecoder: 'readonly', console: 'readonly',
};

const NODE_GLOBALS = {
  require: 'readonly', module: 'writable', process: 'readonly',
  __dirname: 'readonly', console: 'readonly', Buffer: 'readonly',
};

/**
 * Checks that a comment holds only ASCII characters.
 * @param {string} text - comment text
 * @returns {boolean} true when every character code is at most ASCII_LIMIT
 */
function isAscii(text) {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > ASCII_LIMIT) {
      return false;
    }
  }
  return true;
}

/**
 * Custom rules for the parts of the standard that core ESLint cannot express.
 */
const cleanCodePlugin = {
  rules: {
    'ascii-comments': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (!isAscii(comment.value)) {
                context.report({
                  loc: comment.loc,
                  message: 'Comments must be ASCII only.',
                });
              }
            }
          },
        };
      },
    },
    'no-decorative-separators': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (SEPARATOR_PATTERN.test(comment.value)) {
                context.report({
                  loc: comment.loc,
                  message: 'Decorative separator comments are not allowed.',
                });
              }
            }
          },
        };
      },
    },
    'jsdoc-on-functions': {
      meta: { type: 'suggestion', schema: [] },
      create(context) {
        return {
          'Program > FunctionDeclaration'(node) {
            const before = context.sourceCode.getCommentsBefore(node);
            const last = before[before.length - 1];
            const hasJsdoc = last !== undefined
              && last.type === 'Block'
              && last.value.startsWith('*');
            if (!hasJsdoc) {
              context.report({
                node: node.id,
                message: `Function "${node.id.name}" needs a JSDoc comment.`,
              });
            }
          },
        };
      },
    },
  },
};

const strictRules = {
  curly: ['error', 'all'],
  'max-len': ['error', {
    code: MAX_LINE_LENGTH,
    ignoreUrls: true,
    ignoreStrings: true,
    ignoreTemplateLiterals: true,
    ignoreRegExpLiterals: true,
  }],
  'no-nested-ternary': 'error',
  'no-extra-boolean-cast': 'error',
  'no-cond-assign': ['error', 'always'],
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-empty': ['error', { allowEmptyCatch: false }],
  'no-irregular-whitespace': 'error',
  // top-level functions are shared between the script files, so only locals count
  'no-unused-vars': ['error', { vars: 'local' }],
  'no-var': 'error',
  'prefer-const': 'error',
  eqeqeq: ['error', 'always'],
  'max-depth': ['error', MAX_NESTING_DEPTH],
  'max-params': ['error', MAX_PARAMETERS],
  'max-lines-per-function': ['warn', {
    max: MAX_FUNCTION_LINES, skipBlankLines: true, skipComments: true,
  }],
  'id-denylist': ['error', ...VAGUE_NAMES],
  'clean-code/ascii-comments': 'error',
  'clean-code/no-decorative-separators': 'error',
  'clean-code/jsdoc-on-functions': 'error',
};

/**
 * Builds a configuration block that applies the strict rules.
 * @param {string[]} files - glob patterns the block covers
 * @param {string} sourceType - 'script' for browser files, 'commonjs' for Node
 * @param {object} globals - global variables the files may use
 * @returns {object} ESLint flat-config block
 */
function strictBlock(files, sourceType, globals) {
  return {
    files,
    plugins: { 'clean-code': cleanCodePlugin },
    languageOptions: { ecmaVersion: 2022, sourceType, globals },
    rules: { ...recommended.rules, ...strictRules },
  };
}

module.exports = [
  { ignores: ['dist/**', 'node_modules/**'] },
  // browser files are classic scripts: their top-level names are shared globals
  strictBlock(['js/**/*.js'], 'script', { ...BROWSER_GLOBALS }),
  strictBlock(
    ['eslint.config.js', 'scripts/**/*.js', 'tests/**/*.js'],
    'commonjs',
    { ...NODE_GLOBALS, ...BROWSER_GLOBALS },
  ),
];

module.exports.LINTED_FILES = LINTED_FILES;
