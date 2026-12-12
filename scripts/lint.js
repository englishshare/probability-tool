/**
 * Lint runner for the clean-code standard.
 *
 *   node scripts/lint.js          lints the migrated files and fails on any error
 *   node scripts/lint.js --all    reports violations of every project file
 */
const path = require('path');
const { ESLint } = require('eslint');
const { LINTED_FILES } = require('../eslint.config.js');

const PROJECT_ROOT = path.join(__dirname, '..');
const ALL_TARGETS = ['js', 'tests', 'scripts', 'eslint.config.js'];
const REPORT_FLAG = '--all';
const FAILURE_EXIT_CODE = 1;

/**
 * Counts the messages of one lint result by severity.
 * @param {object} fileResult - one entry of the ESLint results
 * @returns {{errors: number, warnings: number}} message counts
 */
function countMessages(fileResult) {
  return {
    errors: fileResult.errorCount,
    warnings: fileResult.warningCount,
  };
}

/**
 * Totals how many times each rule was violated across all files.
 * @param {Array<object>} results - ESLint results
 * @returns {Map<string, number>} violations per rule id
 */
function countByRule(results) {
  const counts = new Map();
  for (const fileResult of results) {
    for (const message of fileResult.messages) {
      const ruleId = message.ruleId || 'syntax';
      counts.set(ruleId, (counts.get(ruleId) || 0) + 1);
    }
  }
  return counts;
}

/**
 * Prints the per-file and per-rule violation tables.
 * @param {Array<object>} results - ESLint results
 * @returns {void}
 */
function printReport(results) {
  console.log('Violations per file (errors / warnings):');
  for (const fileResult of results) {
    const { errors, warnings } = countMessages(fileResult);
    const name = path.relative(PROJECT_ROOT, fileResult.filePath);
    console.log(`  ${name.padEnd(28)} ${errors} / ${warnings}`);
  }
  console.log('Violations per rule:');
  const sorted = [...countByRule(results)].sort((a, b) => b[1] - a[1]);
  for (const [ruleId, count] of sorted) {
    console.log(`  ${ruleId.padEnd(34)} ${count}`);
  }
}

/**
 * Prints every message of the files that are not clean.
 * @param {Array<object>} results - ESLint results
 * @returns {Promise<void>} resolves when the text has been printed
 */
async function printMessages(results) {
  const eslint = new ESLint({ cwd: PROJECT_ROOT });
  const formatter = await eslint.loadFormatter('stylish');
  const text = formatter.format(results);
  if (text) {
    console.log(text);
  }
}

/**
 * Runs the linter and sets the process exit code.
 * @returns {Promise<void>} resolves when linting is finished
 */
async function main() {
  const reportAll = process.argv.includes(REPORT_FLAG);
  const targets = reportAll ? ALL_TARGETS : LINTED_FILES;
  const eslint = new ESLint({ cwd: PROJECT_ROOT });
  const results = await eslint.lintFiles(targets);
  if (reportAll) {
    printReport(results);
    return;
  }
  await printMessages(results);
  const errorTotal = results.reduce((sum, entry) => sum + entry.errorCount, 0);
  console.log(`${LINTED_FILES.length} files linted, ${errorTotal} errors.`);
  if (errorTotal > 0) {
    process.exitCode = FAILURE_EXIT_CODE;
  }
}

main();
