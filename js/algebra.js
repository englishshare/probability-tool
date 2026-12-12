/**
 * Set-expression algebra: canonical forms, the simplification laws, LaTeX and
 * plain-text rendering, number formatting.
 *
 * Nodes are plain objects and are never modified after creation:
 *   { type: 'ATOM', name }          { type: 'EMPTY' }     { type: 'UNIVERSE' }
 *   { type: 'COMPLEMENT', arg }     { type: 'COND', arg, given }
 *   { type: 'UNION' | 'INTERSECT', args }
 */

const EMPTY_SYMBOL = '\u2205';
const UNIVERSE_SYMBOL = '\u03A9';
const UNION_SYMBOL = '\u222A';
const INTERSECT_SYMBOL = '\u2229';
const COMPLEMENT_MARK = '~';
const CONDITION_MARK = '|';
const KEY_DELIMITERS = `()${UNION_SYMBOL}${INTERSECT_SYMBOL}${COMPLEMENT_MARK}|`;

const DUAL_TYPE = { UNION: 'INTERSECT', INTERSECT: 'UNION' };
const DOMINANT_TYPE = { UNION: 'UNIVERSE', INTERSECT: 'EMPTY' };
const NEUTRAL_TYPE = { UNION: 'EMPTY', INTERSECT: 'UNIVERSE' };

const MINIMUM_OPERANDS_FOR_LAWS = 2;
const PRECEDENCE_UNION = 1;
const PRECEDENCE_INTERSECT = 2;

const DISPLAY_DECIMALS_SCALE = 1e6;
const DEFAULT_MAX_DENOMINATOR = 1000;
const MAX_CONTINUED_FRACTION_TERMS = 40;
const CONVERGENCE_EPSILON = 1e-12;
const FRACTION_MATCH_LIMIT = 1e-6;
const FRACTION_EXACT_LIMIT = 1e-9;

const LAW_NAMES = {
  'complement-union': "Lu\u1EADt ph\u1EA7n b\u00F9 (X \u222A X' = \u03A9)",
  'complement-intersect': "Lu\u1EADt ph\u1EA7n b\u00F9 (X \u2229 X' = \u2205)",
  'absorb-union': 'Lu\u1EADt h\u1EA5p th\u1EE5 (X \u222A (X \u2229 Y) = X)',
  'absorb-intersect': 'Lu\u1EADt h\u1EA5p th\u1EE5 (X \u2229 (X \u222A Y) = X)',
};

/**
 * Writes a tree exactly as it is built, without any rewriting.
 * @param {object} node - set-expression node
 * @returns {string} structural text of the tree
 */
function rawKey(node) {
  switch (node.type) {
    case 'ATOM':
      return node.name;
    case 'EMPTY':
      return EMPTY_SYMBOL;
    case 'UNIVERSE':
      return UNIVERSE_SYMBOL;
    case 'COMPLEMENT':
      return COMPLEMENT_MARK + rawKey(node.arg);
    case 'UNION':
      return `(${node.args.map(rawKey).join(UNION_SYMBOL)})`;
    case 'INTERSECT':
      return `(${node.args.map(rawKey).join(INTERSECT_SYMBOL)})`;
    case 'COND':
      return rawKey(node.arg) + CONDITION_MARK + rawKey(node.given);
    default:
      return '?';
  }
}

/**
 * Pushes complements down to the sets themselves (De Morgan), so that
 * "not (A or B)" and "(not A) and (not B)" become the same tree.
 * @param {object} node - set-expression node
 * @param {boolean} negated - whether the node sits under a complement
 * @returns {object} equivalent node in negation normal form
 */
function nnf(node, negated) {
  switch (node.type) {
    case 'ATOM':
      return negated ? { type: 'COMPLEMENT', arg: node } : node;
    case 'EMPTY':
      return { type: negated ? 'UNIVERSE' : 'EMPTY' };
    case 'UNIVERSE':
      return { type: negated ? 'EMPTY' : 'UNIVERSE' };
    case 'COMPLEMENT':
      return nnf(node.arg, !negated);
    case 'UNION':
    case 'INTERSECT':
      return nnfOperation(node, negated);
    case 'COND':
      return {
        type: 'COND',
        arg: nnf(node.arg, false),
        given: nnf(node.given, false),
      };
    default:
      return node;
  }
}

/**
 * Negation normal form of a union or an intersection.
 * @param {object} node - UNION or INTERSECT node
 * @param {boolean} negated - whether the node sits under a complement
 * @returns {object} the node, or its dual when negated
 */
function nnfOperation(node, negated) {
  const type = negated ? DUAL_TYPE[node.type] : node.type;
  return { type, args: node.args.map((operand) => nnf(operand, negated)) };
}

/**
 * Orders two nodes by their structural text.
 * @param {object} first - node
 * @param {object} second - node
 * @returns {number} negative, zero or positive, as for Array.sort
 */
function compareNodes(first, second) {
  const firstKey = rawKey(first);
  const secondKey = rawKey(second);
  if (firstKey < secondKey) {
    return -1;
  }
  return firstKey > secondKey ? 1 : 0;
}

/**
 * Flattens nested operations of the same kind into one operand list.
 * @param {object} node - UNION or INTERSECT node
 * @param {boolean} applyLaws - whether the simplification laws are active
 * @param {Array|null} lawLog - receives one entry per law applied
 * @returns {Array<object>} operands after flattening their own subtrees
 */
function mergeOperands(node, applyLaws, lawLog) {
  const merged = [];
  for (const operand of node.args) {
    const flat = flattenCore(operand, applyLaws, lawLog);
    if (flat.type === node.type) {
      merged.push(...flat.args);
    } else {
      merged.push(flat);
    }
  }
  return merged;
}

/**
 * Removes operands whose structural text repeats an earlier one.
 * @param {Array<object>} operands - operands of one operation
 * @returns {Array<object>} operands without duplicates, in first-seen order
 */
function uniqueOperands(operands) {
  const firstByKey = new Map();
  for (const operand of operands) {
    const key = rawKey(operand);
    if (!firstByKey.has(key)) {
      firstByKey.set(key, operand);
    }
  }
  return [...firstByKey.values()];
}

/**
 * Text of a node's normal form without the simplification laws: complements
 * pushed inward and structure tidied. Equal text means the same event.
 * @param {object} node - set-expression node
 * @returns {string} law-free normal-form text
 */
function normalFormKey(node) {
  return rawKey(flattenCore(nnf(node, false), false, null));
}

/**
 * Tells whether the operands contain some X together with its complement.
 * @param {Array<object>} operands - operands of one operation
 * @param {Array<string>} operandKeys - normal-form keys of the operands
 * @returns {boolean} true when a complementary pair is present
 */
function hasComplementPair(operands, operandKeys) {
  const present = new Set(operandKeys);
  return operands.some((operand) => {
    const complement = { type: 'COMPLEMENT', arg: operand };
    return present.has(normalFormKey(complement));
  });
}

/**
 * Tells whether any inner operand of a node equals another outer operand.
 * @param {object} node - operand of the dual operation
 * @param {number} nodeIndex - position of the node among the outer operands
 * @param {Array<string>} operandKeys - normal-form keys of the outer operands
 * @returns {boolean} true when the node is absorbed by a sibling
 */
function containsSibling(node, nodeIndex, operandKeys) {
  return node.args.some((inner) => {
    const innerKey = normalFormKey(inner);
    return operandKeys.some((key, index) => index !== nodeIndex && key === innerKey);
  });
}

/**
 * Drops operands absorbed by a sibling: X | (X & Y) = X and X & (X | Y) = X.
 * @param {string} type - 'UNION' or 'INTERSECT'
 * @param {Array<object>} operands - operands of one operation
 * @param {Array<string>} operandKeys - normal-form keys of the operands
 * @returns {Array<object>} the operands that remain
 */
function removeAbsorbed(type, operands, operandKeys) {
  const dualType = DUAL_TYPE[type];
  return operands.filter((operand, index) => {
    const isDual = operand.type === dualType;
    return !(isDual && containsSibling(operand, index, operandKeys));
  });
}

/**
 * Appends an entry to the law log when one is being kept.
 * @param {Array|null} lawLog - log or null
 * @param {string} law - key into LAW_NAMES
 * @param {object} before - the expression the law was applied to
 * @param {object} after - the simpler expression it became
 * @returns {void}
 */
function recordLaw(lawLog, law, before, after) {
  if (lawLog) {
    lawLog.push({ law, before, after });
  }
}

/**
 * Applies the complement law and the absorption law to one operation.
 * @param {string} type - 'UNION' or 'INTERSECT'
 * @param {Array<object>} operands - distinct operands
 * @param {Array|null} lawLog - receives one entry per law applied
 * @returns {{collapsed: (object|null), operands: Array<object>}} the constant
 *   the operation collapsed to, or the operands that remain
 */
function simplifyWithLaws(type, operands, lawLog) {
  if (operands.length < MINIMUM_OPERANDS_FOR_LAWS) {
    return { collapsed: null, operands };
  }
  const operandKeys = operands.map(normalFormKey);
  if (hasComplementPair(operands, operandKeys)) {
    const collapsed = { type: DOMINANT_TYPE[type] };
    const lawKey = type === 'UNION' ? 'complement-union' : 'complement-intersect';
    recordLaw(lawLog, lawKey, { type, args: operands }, collapsed);
    return { collapsed, operands };
  }
  const kept = removeAbsorbed(type, operands, operandKeys);
  if (kept.length < operands.length) {
    const lawKey = type === 'UNION' ? 'absorb-union' : 'absorb-intersect';
    const after = kept.length === 1 ? kept[0] : { type, args: kept };
    recordLaw(lawLog, lawKey, { type, args: operands }, after);
  }
  return { collapsed: null, operands: kept };
}

/**
 * Builds an operation node from its operands, unwrapping a single operand and
 * putting the others in a fixed order.
 * @param {string} type - 'UNION' or 'INTERSECT'
 * @param {Array<object>} operands - at least one operand
 * @returns {object} the operand itself, or the operation node
 */
function buildOperation(type, operands) {
  if (operands.length === 1) {
    return operands[0];
  }
  return { type, args: [...operands].sort(compareNodes) };
}

/**
 * Flattens a union or an intersection: associativity, commutativity,
 * idempotence, neutral and dominant elements, and optionally the laws.
 * @param {object} node - UNION or INTERSECT node
 * @param {boolean} applyLaws - whether the simplification laws are active
 * @param {Array|null} lawLog - receives one entry per law applied
 * @returns {object} equivalent, simpler node
 */
function flattenOperation(node, applyLaws, lawLog) {
  const dominant = DOMINANT_TYPE[node.type];
  const neutral = NEUTRAL_TYPE[node.type];
  const merged = mergeOperands(node, applyLaws, lawLog);
  if (merged.some((operand) => operand.type === dominant)) {
    return { type: dominant };
  }
  const significant = merged.filter((operand) => operand.type !== neutral);
  if (significant.length === 0) {
    return { type: neutral };
  }
  const distinct = uniqueOperands(significant);
  if (!applyLaws) {
    return buildOperation(node.type, distinct);
  }
  const outcome = simplifyWithLaws(node.type, distinct, lawLog);
  if (outcome.collapsed) {
    return outcome.collapsed;
  }
  return buildOperation(node.type, outcome.operands);
}

/**
 * Simplifies a complement: double negation and the complement of a constant.
 * @param {object} node - COMPLEMENT node
 * @param {boolean} applyLaws - whether the simplification laws are active
 * @param {Array|null} lawLog - receives one entry per law applied
 * @returns {object} equivalent, simpler node
 */
function flattenComplement(node, applyLaws, lawLog) {
  const inner = flattenCore(node.arg, applyLaws, lawLog);
  if (inner.type === 'COMPLEMENT') {
    return flattenCore(inner.arg, applyLaws, lawLog);
  }
  if (inner.type === 'EMPTY') {
    return { type: 'UNIVERSE' };
  }
  if (inner.type === 'UNIVERSE') {
    return { type: 'EMPTY' };
  }
  return { type: 'COMPLEMENT', arg: inner };
}

/**
 * Shared implementation of flatten and flattenBasic.
 * @param {object} node - set-expression node
 * @param {boolean} applyLaws - whether the simplification laws are active
 * @param {Array|null} lawLog - receives one entry per law applied
 * @returns {object} equivalent, simpler node
 */
function flattenCore(node, applyLaws, lawLog) {
  switch (node.type) {
    case 'UNION':
    case 'INTERSECT':
      return flattenOperation(node, applyLaws, lawLog);
    case 'COMPLEMENT':
      return flattenComplement(node, applyLaws, lawLog);
    case 'COND':
      return {
        type: 'COND',
        arg: flattenCore(node.arg, applyLaws, lawLog),
        given: flattenCore(node.given, applyLaws, lawLog),
      };
    default:
      return node;
  }
}

/**
 * Simplifies an expression with every law, so equal events get equal trees.
 * @param {object} node - set-expression node
 * @returns {object} simplified node
 */
function flatten(node) {
  return flattenCore(node, true, null);
}

/**
 * Tidies an expression (nesting, duplicates, constants, order) but keeps it as
 * written: no complement or absorption law. Used to show a query as typed.
 * @param {object} node - set-expression node
 * @returns {object} tidied node
 */
function flattenBasic(node) {
  return flattenCore(node, false, null);
}

const KEY_CACHE = new WeakMap();

/**
 * The one text for an event: complements pushed inward and the laws applied,
 * so every way of writing the same event gets the same key. This is what lets
 * a stated P(A' and B') be recognized as the complement of P(A or B).
 * @param {object} node - set-expression node
 * @returns {string} canonical key
 */
function canonicalKey(node) {
  if (KEY_CACHE.has(node)) {
    return KEY_CACHE.get(node);
  }
  const key = rawKey(flattenCore(nnf(node, false), true, null));
  KEY_CACHE.set(node, key);
  return key;
}

/**
 * Describes the laws that change an expression, as solution steps.
 * @param {object} node - expression as typed (see flattenBasic)
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {Array<{rule: string, eq: string}>} one step per law applied
 */
function lawSteps(node, colorOf) {
  const lawLog = [];
  flattenCore(node, true, lawLog);
  return lawLog.map((entry) => ({
    rule: LAW_NAMES[entry.law],
    eq: `${constantLatex(entry.before, colorOf)} = ${constantLatex(entry.after, colorOf)}`,
  }));
}

/**
 * LaTeX of a node, writing the two constants by name.
 * @param {object} node - set-expression node
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function constantLatex(node, colorOf) {
  return toLatex(node, colorOf);
}

/**
 * Joins two event keys into one order-independent key.
 * @param {string} firstKey - key of the first event
 * @param {string} secondKey - key of the second event
 * @returns {string} key identifying the unordered pair
 */
function pairKey(firstKey, secondKey) {
  return [firstKey, secondKey].sort().join(' ~ ');
}

/**
 * Wraps an event name in a LaTeX colour group when it has a colour.
 * @param {string} name - event name
 * @param {string} text - LaTeX to colour
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function colorizeLatex(name, text, colorOf) {
  const color = colorOf ? colorOf(name) : null;
  return color ? `{\\color{${color}}{${text}}}` : text;
}

/**
 * Renders an operation, adding parentheses when its parent binds tighter.
 * @param {object} node - UNION or INTERSECT node
 * @param {number} parentPrecedence - precedence of the enclosing operation
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function renderOperationLatex(node, parentPrecedence, colorOf) {
  const isUnion = node.type === 'UNION';
  const precedence = isUnion ? PRECEDENCE_UNION : PRECEDENCE_INTERSECT;
  const symbol = isUnion ? ' \\cup ' : ' \\cap ';
  const operands = node.args.map((operand) => renderLatex(operand, precedence, colorOf));
  const text = operands.join(symbol);
  return parentPrecedence > precedence ? `\\left(${text}\\right)` : text;
}

/**
 * Recursive LaTeX renderer behind toLatex.
 * @param {object} node - set-expression node
 * @param {number} parentPrecedence - precedence of the enclosing operation
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function renderLatex(node, parentPrecedence, colorOf) {
  switch (node.type) {
    case 'ATOM':
      return colorizeLatex(node.name, node.name, colorOf);
    case 'EMPTY':
      return '\\emptyset';
    case 'UNIVERSE':
      return '\\Omega';
    case 'COMPLEMENT':
      return `\\overline{${renderLatex(node.arg, 0, colorOf)}}`;
    case 'UNION':
    case 'INTERSECT':
      return renderOperationLatex(node, parentPrecedence, colorOf);
    case 'COND':
      return `${renderLatex(node.arg, 0, colorOf)} \\mid ${renderLatex(node.given, 0, colorOf)}`;
    default:
      return '?';
  }
}

/**
 * Renders a set expression as LaTeX.
 * @param {object} node - set-expression node
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function toLatex(node, colorOf) {
  return renderLatex(node, 0, colorOf);
}

/**
 * Renders P(expression) as LaTeX.
 * @param {object} node - set-expression node
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX text
 */
function toProbLatex(node, colorOf) {
  return `P\\left(${toLatex(node, colorOf)}\\right)`;
}

/**
 * Formats a number for display: six decimals at most, no trailing zeros.
 * @param {number|null|undefined} value - number to format
 * @returns {string} text, or '?' when there is no finite number
 */
function fmtNum(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '?';
  }
  return String(Math.round(value * DISPLAY_DECIMALS_SCALE) / DISPLAY_DECIMALS_SCALE);
}

/**
 * Text of an operand of an intersection, in parentheses when it is a union.
 * @param {object} operand - operand node
 * @returns {string} plain text
 */
function intersectOperandText(operand) {
  const text = exprToText(operand);
  return operand.type === 'UNION' ? `(${text})` : text;
}

/**
 * Writes a set expression as text that this tool's own parser reads back, so
 * a saved hypothesis survives a round trip unchanged. Symbols: union, intersect,
 * an apostrophe for the complement and a bar for the condition.
 * @param {object} node - set-expression node
 * @returns {string} plain text
 */
function exprToText(node) {
  switch (node.type) {
    case 'ATOM':
      return node.name;
    case 'EMPTY':
      return EMPTY_SYMBOL;
    case 'UNIVERSE':
      return UNIVERSE_SYMBOL;
    case 'COMPLEMENT':
      return node.arg.type === 'ATOM'
        ? `${node.arg.name}'`
        : `(${exprToText(node.arg)})'`;
    case 'UNION':
      return node.args.map(exprToText).join(` ${UNION_SYMBOL} `);
    case 'INTERSECT':
      return node.args.map(intersectOperandText).join(` ${INTERSECT_SYMBOL} `);
    case 'COND':
      return `${exprToText(node.arg)} | ${exprToText(node.given)}`;
    default:
      return '?';
  }
}

/**
 * Follows the continued-fraction expansion of x while the denominator allows.
 * @param {number} x - number in [0, 1]
 * @param {number} maxDenominator - largest denominator accepted
 * @returns {{numerator: number, denominator: number}} last convergent found
 */
function lastConvergent(x, maxDenominator) {
  let numerator = 1;
  let previousNumerator = 0;
  let denominator = 0;
  let previousDenominator = 1;
  let remainder = x;
  for (let term = 0; term < MAX_CONTINUED_FRACTION_TERMS; term += 1) {
    const whole = Math.floor(remainder);
    const nextDenominator = whole * denominator + previousDenominator;
    if (nextDenominator > maxDenominator) {
      break;
    }
    const nextNumerator = whole * numerator + previousNumerator;
    previousNumerator = numerator;
    numerator = nextNumerator;
    previousDenominator = denominator;
    denominator = nextDenominator;
    const fractionalPart = remainder - whole;
    const converged = Math.abs(x - numerator / denominator) < CONVERGENCE_EPSILON;
    if (converged || fractionalPart < CONVERGENCE_EPSILON) {
      break;
    }
    remainder = 1 / fractionalPart;
  }
  return { numerator, denominator };
}

/**
 * Best small-denominator fraction for x, so 0.2142857 can also be read as 3/14.
 * Reports whether the match is exact to float noise or only approximate.
 * @param {number} x - probability in [0, 1]
 * @param {number} [maxDenominator] - largest denominator accepted
 * @returns {{p: number, q: number, exact: boolean}|null} fraction, or null
 */
function bestFraction(x, maxDenominator = DEFAULT_MAX_DENOMINATOR) {
  if (!Number.isFinite(x) || x < 0 || x > 1) {
    return null;
  }
  if (x === 0) {
    return { p: 0, q: 1, exact: true };
  }
  const { numerator, denominator } = lastConvergent(x, maxDenominator);
  if (denominator === 0) {
    return null;
  }
  const error = Math.abs(x - numerator / denominator);
  if (error > FRACTION_MATCH_LIMIT) {
    return null;
  }
  return { p: numerator, q: denominator, exact: error < FRACTION_EXACT_LIMIT };
}

/**
 * Reads canonical keys back into trees; a cursor walks the text.
 */
class KeyReader {
  /**
   * @param {string} key - text produced by canonicalKey
   */
  constructor(key) {
    this.key = key;
    this.position = 0;
  }

  /**
   * Throws the error for a malformed key.
   * @returns {never} always throws
   */
  fail() {
    throw new Error(`bad key: ${this.key}`);
  }

  /**
   * The character under the cursor, or an empty string at the end.
   * @returns {string} current character
   */
  peek() {
    return this.key[this.position] || '';
  }

  /**
   * Reads a name up to the next delimiter.
   * @returns {object} ATOM node
   */
  readAtom() {
    const start = this.position;
    while (this.position < this.key.length && !KEY_DELIMITERS.includes(this.peek())) {
      this.position += 1;
    }
    if (this.position === start) {
      this.fail();
    }
    return { type: 'ATOM', name: this.key.slice(start, this.position) };
  }

  /**
   * Reads a parenthesised union or intersection.
   * @returns {object} the operation node, or its only operand
   */
  readGroup() {
    this.position += 1;
    const operands = [this.readExpression()];
    let symbol = null;
    while (this.peek() === UNION_SYMBOL || this.peek() === INTERSECT_SYMBOL) {
      symbol = this.peek();
      this.position += 1;
      operands.push(this.readExpression());
    }
    if (this.peek() !== ')') {
      this.fail();
    }
    this.position += 1;
    if (symbol === null) {
      return operands[0];
    }
    return { type: symbol === UNION_SYMBOL ? 'UNION' : 'INTERSECT', args: operands };
  }

  /**
   * Reads one expression (no condition).
   * @returns {object} node
   */
  readExpression() {
    const current = this.peek();
    if (current === COMPLEMENT_MARK) {
      this.position += 1;
      return { type: 'COMPLEMENT', arg: this.readExpression() };
    }
    if (current === '(') {
      return this.readGroup();
    }
    if (current === EMPTY_SYMBOL || current === UNIVERSE_SYMBOL) {
      this.position += 1;
      return { type: current === EMPTY_SYMBOL ? 'EMPTY' : 'UNIVERSE' };
    }
    return this.readAtom();
  }

  /**
   * Reads a whole key, with an optional condition.
   * @returns {object} node
   */
  readKey() {
    const node = this.readExpression();
    if (this.peek() === CONDITION_MARK) {
      this.position += 1;
      return { type: 'COND', arg: node, given: this.readExpression() };
    }
    if (this.position !== this.key.length) {
      this.fail();
    }
    return node;
  }
}

/**
 * Inverse of canonicalKey: turns a stored key back into a set expression.
 * @param {string} key - text produced by canonicalKey
 * @returns {object} set-expression node
 */
function parseCanonicalKey(key) {
  return new KeyReader(key).readKey();
}
