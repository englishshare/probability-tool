/**
 * Exact grading of a typed answer.
 *
 * An earlier version accepted anything within 0.0015 of the answer, so 15/101,
 * 0.1511 or 40000/50001 all passed for 0.15 and 0.8. An answer is now judged
 * by what it claims to be:
 *   - a fraction is an exact value: no rounding allowance at all;
 *   - a decimal is correct only if it is the answer correctly rounded to the
 *     number of places written, and an endless decimal needs at least three
 *     places (or a fraction);
 *   - a percent is a decimal with two more places.
 *
 * Verdicts:
 *   correct    the answer
 *   precision  the right rounding, but too coarse to count
 *   truncated  digits cut off instead of rounded (0.666 for 2/3)
 *   close      within a few percent but NOT the answer, never accepted
 *   wrong      anything else
 *   invalid    not a plain non-negative number
 *
 * Depends on rational.js, algebra.js (fmtNum).
 */
/* global makeFraction, divideFractions, fractionFromDecimal, fractionsEqual */
/* global fractionToNumber, fractionToText, parseFractionText, decimalExpansion */
/* global DECIMAL_BASE, fmtNum */

const MIN_DECIMAL_PLACES = 3;
const MAX_ANSWER_LENGTH = 40;
const CLOSE_RELATIVE_LIMIT = 0.05;
const CLOSE_ABSOLUTE_FLOOR = 0.05;
const PERCENT_EXTRA_PLACES = 2;
const PERCENT_DIVISOR = 100;
const NUMBER_SOURCE = '(\\d+(?:\\.\\d+)?|\\.\\d+)';
const PERCENT_ANSWER = new RegExp(`^${NUMBER_SOURCE} ?% ?$`);
const FRACTION_ANSWER = new RegExp(`^${NUMBER_SOURCE} ?/ ?${NUMBER_SOURCE}$`);
const DECIMAL_ANSWER = new RegExp(`^${NUMBER_SOURCE}$`);
const DECIMAL_COMMA = /(\d),(\d)/g;

/**
 * Number of digits after the decimal point.
 * @param {string} text - decimal text
 * @returns {number} count of decimal places
 */
function decimalPlaces(text) {
  return text.includes('.') ? text.split('.')[1].length : 0;
}

/**
 * Reads what the person wrote as an exact value plus how it was written.
 * @param {string} text - the typed answer
 * @returns {{value: object, form: string, places: (number|null)}|null} the
 *   value as a fraction, its form ('fraction' or 'decimal') and the number of
 *   decimal places written; null when it is not a plain non-negative number
 */
function parseTypedAnswer(text) {
  const clean = String(text).trim().replace(/\s+/g, ' ').replace(DECIMAL_COMMA, '$1.$2');
  if (!clean || clean.length > MAX_ANSWER_LENGTH) {
    return null;
  }
  const percent = clean.match(PERCENT_ANSWER);
  if (percent) {
    const value = divideFractions(
      fractionFromDecimal(percent[1]),
      makeFraction(PERCENT_DIVISOR),
    );
    return { value, form: 'decimal', places: decimalPlaces(percent[1]) + PERCENT_EXTRA_PLACES };
  }
  const fraction = clean.match(FRACTION_ANSWER);
  if (fraction) {
    const denominator = fractionFromDecimal(fraction[2]);
    if (denominator.numerator === 0n) {
      return null;
    }
    const value = divideFractions(fractionFromDecimal(fraction[1]), denominator);
    return { value, form: 'fraction', places: null };
  }
  const decimal = clean.match(DECIMAL_ANSWER);
  if (!decimal) {
    return null;
  }
  return { value: fractionFromDecimal(decimal[1]), form: 'decimal', places: decimalPlaces(decimal[1]) };
}

/**
 * Compares a typed decimal with the truth at the precision it was written.
 * @param {{value: object, places: number}} typed - the typed decimal
 * @param {object} truth - the exact answer
 * @returns {string|null} 'correct', 'precision', 'truncated', or null when it
 *   is neither the rounded nor the truncated truth
 */
function gradeDecimal(typed, truth) {
  const scale = DECIMAL_BASE ** BigInt(typed.places);
  const typedInteger = (typed.value.numerator * scale) / typed.value.denominator;
  const rounded = (2n * truth.numerator * scale + truth.denominator)
    / (2n * truth.denominator);
  const floored = (truth.numerator * scale) / truth.denominator;
  const isPreciseEnough = typed.places >= MIN_DECIMAL_PLACES;
  if (typedInteger === rounded) {
    return isPreciseEnough ? 'correct' : 'precision';
  }
  if (typedInteger === floored && isPreciseEnough) {
    return 'truncated';
  }
  return null;
}

/**
 * How near a wrong answer is, to word the feedback.
 * @param {object} typedValue - what was typed, as a fraction
 * @param {object} truth - the exact answer
 * @returns {string} 'close' or 'wrong'
 */
function nearness(typedValue, truth) {
  const expected = fractionToNumber(truth);
  const actual = fractionToNumber(typedValue);
  const limit = CLOSE_RELATIVE_LIMIT * Math.max(expected, CLOSE_ABSOLUTE_FLOOR);
  return Math.abs(actual - expected) <= limit ? 'close' : 'wrong';
}

/**
 * Grades a typed answer against an exercise.
 * @param {{answerExact: string}} exercise - exercise with its exact answer
 * @param {string} text - what the person typed
 * @returns {{verdict: string}} one of the verdicts described above
 */
function gradeAnswer(exercise, text) {
  const typed = parseTypedAnswer(text);
  if (!typed) {
    return { verdict: 'invalid' };
  }
  const truth = parseFractionText(exercise.answerExact);
  if (fractionsEqual(typed.value, truth)) {
    return { verdict: 'correct' };
  }
  const decimalVerdict = typed.form === 'decimal' ? gradeDecimal(typed, truth) : null;
  if (decimalVerdict) {
    return { verdict: decimalVerdict };
  }
  return { verdict: nearness(typed.value, truth) };
}

/**
 * Whether the typed answer is accepted.
 * @param {{answerExact: string}} exercise - exercise with its exact answer
 * @param {string} text - what the person typed
 * @returns {boolean} true for the 'correct' verdict only
 */
function answerMatches(exercise, text) {
  return gradeAnswer(exercise, text).verdict === 'correct';
}

/**
 * The answer as shown after solving: "0.15 (= 3/20)" or "2/3 = 0.666667".
 * @param {{answerExact: string}} exercise - exercise with its exact answer
 * @returns {string} text for the person
 */
function describeAnswer(exercise) {
  const answer = parseFractionText(exercise.answerExact);
  if (answer.denominator === 1n) {
    return String(answer.numerator);
  }
  const decimal = decimalExpansion(answer);
  if (decimal !== null) {
    return `${decimal} (= ${fractionToText(answer)})`;
  }
  return `${fractionToText(answer)} \u2248 ${fmtNum(fractionToNumber(answer))}`;
}
