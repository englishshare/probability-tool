/**
 * Exact rational arithmetic on BigInt fractions.
 *
 * A fraction is { numerator, denominator } with a positive denominator, always
 * in lowest terms, so two fractions are equal exactly when both parts are
 * equal. Used where floating point would blur the answer: the practice
 * generator computes exercise answers with it, and the grader compares what
 * the person typed against it.
 */

const DECIMAL_BASE = 10n;
const FACTOR_TWO = 2n;
const FACTOR_FIVE = 5n;
const DECIMAL_PATTERN_PARTS = /^(\d*)\.?(\d*)$/;

/**
 * Greatest common divisor.
 * @param {bigint} first - integer
 * @param {bigint} second - integer
 * @returns {bigint} non-negative gcd
 */
function bigGcd(first, second) {
  let larger = first < 0n ? -first : first;
  let smaller = second < 0n ? -second : second;
  while (smaller) {
    [larger, smaller] = [smaller, larger % smaller];
  }
  return larger;
}

/**
 * Builds a fraction in lowest terms.
 * @param {bigint|number} numerator - integer
 * @param {bigint|number} [denominator] - non-zero integer, 1 by default
 * @returns {{numerator: bigint, denominator: bigint}} fraction
 */
function makeFraction(numerator, denominator) {
  let top = BigInt(numerator);
  let bottom = denominator === undefined ? 1n : BigInt(denominator);
  if (bottom < 0n) {
    top = -top;
    bottom = -bottom;
  }
  const divisor = bigGcd(top, bottom) || 1n;
  return { numerator: top / divisor, denominator: bottom / divisor };
}

/**
 * Sum of two fractions.
 * @param {object} first - fraction
 * @param {object} second - fraction
 * @returns {object} fraction in lowest terms
 */
function addFractions(first, second) {
  return makeFraction(
    first.numerator * second.denominator + second.numerator * first.denominator,
    first.denominator * second.denominator,
  );
}

/**
 * Difference of two fractions.
 * @param {object} first - fraction
 * @param {object} second - fraction
 * @returns {object} fraction in lowest terms
 */
function subtractFractions(first, second) {
  return makeFraction(
    first.numerator * second.denominator - second.numerator * first.denominator,
    first.denominator * second.denominator,
  );
}

/**
 * Product of two fractions.
 * @param {object} first - fraction
 * @param {object} second - fraction
 * @returns {object} fraction in lowest terms
 */
function multiplyFractions(first, second) {
  return makeFraction(
    first.numerator * second.numerator,
    first.denominator * second.denominator,
  );
}

/**
 * Quotient of two fractions.
 * @param {object} first - fraction
 * @param {object} second - fraction
 * @returns {object} fraction in lowest terms
 */
function divideFractions(first, second) {
  return makeFraction(
    first.numerator * second.denominator,
    first.denominator * second.numerator,
  );
}

/**
 * Tells whether two fractions are the same number.
 * @param {object} first - fraction
 * @param {object} second - fraction
 * @returns {boolean} true when equal
 */
function fractionsEqual(first, second) {
  return first.numerator * second.denominator === second.numerator * first.denominator;
}

/**
 * Nearest floating-point number.
 * @param {object} fraction - fraction
 * @returns {number} approximate value
 */
function fractionToNumber(fraction) {
  return Number(fraction.numerator) / Number(fraction.denominator);
}

/**
 * Text such as "3/20", or just "7" for a whole number.
 * @param {object} fraction - fraction
 * @returns {string} text readable by parseFractionText
 */
function fractionToText(fraction) {
  if (fraction.denominator === 1n) {
    return String(fraction.numerator);
  }
  return `${fraction.numerator}/${fraction.denominator}`;
}

/**
 * Inverse of fractionToText.
 * @param {string} text - such as "3/20" or "7"
 * @returns {object} fraction
 */
function parseFractionText(text) {
  const [numerator, denominator] = String(text).split('/');
  return makeFraction(numerator, denominator === undefined ? 1 : denominator);
}

/**
 * The exact value of a plain decimal string such as "0.375".
 * @param {string} text - digits with an optional decimal point
 * @returns {object} fraction
 */
function fractionFromDecimal(text) {
  const [, whole, decimals] = String(text).match(DECIMAL_PATTERN_PARTS);
  const digits = BigInt((whole || '0') + decimals);
  return makeFraction(digits, DECIMAL_BASE ** BigInt(decimals.length));
}

/**
 * Counts how many times a prime divides a number.
 * @param {bigint} value - positive integer
 * @param {bigint} prime - the prime
 * @returns {{count: number, rest: bigint}} the exponent and what is left
 */
function stripFactor(value, prime) {
  let rest = value;
  let count = 0;
  while (rest % prime === 0n) {
    rest /= prime;
    count += 1;
  }
  return { count, rest };
}

/**
 * The decimal expansion as text, when it terminates.
 * @param {object} fraction - fraction
 * @returns {string|null} text such as "0.15", or null for an infinite expansion
 */
function decimalExpansion(fraction) {
  const twos = stripFactor(fraction.denominator, FACTOR_TWO);
  const fives = stripFactor(twos.rest, FACTOR_FIVE);
  if (fives.rest !== 1n) {
    return null;
  }
  const places = Math.max(twos.count, fives.count);
  const scale = DECIMAL_BASE ** BigInt(places);
  const scaled = (fraction.numerator * scale) / fraction.denominator;
  const digits = scaled.toString().padStart(places + 1, '0');
  if (places === 0) {
    return digits;
  }
  return `${digits.slice(0, digits.length - places)}.${digits.slice(digits.length - places)}`;
}
