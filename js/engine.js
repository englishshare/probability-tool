/**
 * Engine: ties the two reasoning methods together.
 *
 * 1. The rule-based solver (solver.js) produces the textbook-style derivation:
 *    inclusion-exclusion, Bayes, the conditional definition...
 * 2. The linear model (linear.js) covers what rules cannot reach (running a
 *    fact backwards) and independently checks the facts for contradictions.
 *
 * The rules go first because their steps read like a worked solution. The
 * linear model is handed to the solver, which asks it for any single node the
 * rules cannot close, so a solution can mix both kinds of step.
 */
/* global flatten, lawSteps, collectAtoms, buildLinearModel, makeSolver */
/* global explainViaLinear, toProbLatex, fmtNum, exprToText, canonicalKey */
/* global parseQuery */

const ZERO_PROBABILITY_EPSILON = 1e-12;
const DECIMAL_COMMA_PATTERN = /(\d),(\d)/g;
const FRACTION_PATTERN = /^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/;
const DECIMAL_PATTERN = /^-?\d*\.?\d+$/;

/**
 * Runs the rule-based solver. Whatever goes wrong inside the rules, the linear
 * model can still answer from the same facts, so a failure is reported in the
 * return value instead of ending the solve.
 * @param {object} node - simplified query node
 * @param {object} ctx - context, with the linear model as ctx.linear
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {{outcome: object, steps: Array, missing: Set, failure: (Error|null)}}
 */
function runRules(node, ctx, colorOf) {
  const solver = makeSolver();
  try {
    const outcome = solver.solve(node, ctx, colorOf);
    return { outcome, steps: solver.steps, missing: solver.missing, failure: null };
  } catch (error) {
    const outcome = { numeric: null, latex: toProbLatex(node, colorOf) };
    return { outcome, steps: [], missing: new Set(), failure: error };
  }
}

/**
 * Names the method(s) that produced a list of steps.
 * @param {Array<{linear: (boolean|undefined)}>} steps - solution steps
 * @returns {string} 'rule', 'linear' or 'hybrid'
 */
function methodOf(steps) {
  const linearCount = steps.filter((step) => step.linear).length;
  if (linearCount === 0) {
    return 'rule';
  }
  return linearCount === steps.length ? 'linear' : 'hybrid';
}

/**
 * Tells whether a number is zero up to rounding noise.
 * @param {*} value - any value
 * @returns {boolean} true for a number within the epsilon of zero
 */
function isZeroProbability(value) {
  return typeof value === 'number' && Math.abs(value) < ZERO_PROBABILITY_EPSILON;
}

/**
 * Explains why a conditional probability has no value, when the reason is that
 * the condition has probability zero (that is not missing data, it is undefined).
 * @param {object} node - simplified query node
 * @param {object} ctx - context
 * @param {object|null} model - usable linear model, or null
 * @returns {string|null} message, or null when the reason is something else
 */
function undefinedConditionReason(node, ctx, model) {
  if (node.type !== 'COND') {
    return null;
  }
  const stated = ctx.knownProb.get(canonicalKey(node.given));
  const determined = model ? model.valueOf(node.given) : null;
  const statedZero = isZeroProbability(stated);
  const determinedZero = determined !== null && isZeroProbability(determined.value);
  if (!statedZero && !determinedZero) {
    return null;
  }
  const condition = exprToText(node.given);
  return 'Xác suất có điều kiện không xác định vì xác suất của điều kiện bằng 0: '
    + `P(${condition}) = 0.`;
}

/**
 * Solves a query.
 * @param {object} queryNode - the query as typed (see flattenBasic), so that any
 *   simplification made by the algebra laws can be shown as a step
 * @param {object} ctx - context: knownProb, independentGroups, mutexPairs,
 *   partitions
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {object} numeric, latex, steps, missing, via, model, atoms,
 *   undefinedReason
 */
function solveQuery(queryNode, ctx, colorOf) {
  const node = flatten(queryNode);
  const atoms = [...collectAtoms(node)];
  const model = buildLinearModel(ctx, atoms);
  const usableModel = model && !model.problem ? model : null;
  const rules = runRules(node, { ...ctx, linear: usableModel }, colorOf);
  const algebraSteps = lawSteps(queryNode, colorOf);
  const outcome = {
    numeric: rules.outcome.numeric,
    latex: rules.outcome.latex,
    steps: algebraSteps.concat(rules.steps),
    missing: rules.missing,
    model,
    atoms,
    undefinedReason: null,
  };
  if (outcome.numeric === null && usableModel) {
    const explanation = explainViaLinear(node, usableModel, colorOf);
    if (explanation) {
      outcome.numeric = explanation.numeric;
      outcome.latex = fmtNum(explanation.numeric);
      outcome.steps = algebraSteps.concat(explanation.steps);
      outcome.missing = new Set();
    }
  }
  outcome.via = methodOf(outcome.steps);
  if (outcome.numeric === null) {
    outcome.undefinedReason = undefinedConditionReason(node, ctx, usableModel);
  }
  return outcome;
}

/**
 * Would these facts, with the declarations in ctx, contradict each other?
 * Used before a new fact is accepted, so impossible data is refused with a
 * reason instead of producing a confident wrong answer later.
 * @param {object} ctx - context
 * @returns {string|null} null when the facts are consistent, else a message
 */
function findContextProblem(ctx) {
  const model = buildLinearModel(ctx, []);
  return model && model.problem ? model.problem.text : null;
}

/**
 * Reads a probability typed by the person: a decimal ("0.375" or "0,375") or a
 * simple fraction ("3/8", spaces around the slash allowed). Vietnamese writes
 * decimals with a comma, and probabilities never reach a thousand, so a comma
 * between digits is read as the decimal separator.
 * @param {string|number} text - what was typed
 * @returns {number} the value, or NaN when it is not a number
 */
function parseValueInput(text) {
  const normalized = String(text).trim().replace(DECIMAL_COMMA_PATTERN, '$1.$2');
  const fraction = normalized.match(FRACTION_PATTERN);
  if (fraction) {
    const numerator = parseFloat(fraction[1]);
    const denominator = parseFloat(fraction[2]);
    return denominator === 0 ? NaN : numerator / denominator;
  }
  return DECIMAL_PATTERN.test(normalized) ? parseFloat(normalized) : NaN;
}

/**
 * Tells whether the text is an expression this tool can read.
 * @param {string} text - candidate expression
 * @returns {boolean} true when it parses
 */
function canParseExpression(text) {
  try {
    flatten(parseQuery(text).arg);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a line such as "P(A) = 0.6" as a hypothesis: an expression this tool
 * can read, an equals sign and a number.
 * @param {string} line - one line of text
 * @returns {{exprPart: string, value: number}|null} the parts, or null
 */
function tryLineAsHypothesis(line) {
  const equalsIndex = line.lastIndexOf('=');
  if (equalsIndex === -1) {
    return null;
  }
  const exprPart = line.slice(0, equalsIndex).trim();
  const value = parseValueInput(line.slice(equalsIndex + 1));
  if (!exprPart || !Number.isFinite(value)) {
    return null;
  }
  return canParseExpression(exprPart) ? { exprPart, value } : null;
}
