/**
 * Rule-based solver: a memoised recursive search that turns a probability
 * query into a worked, step-by-step derivation.
 *
 * A node is solved by the first route that closes it: a stated fact, the
 * structure of the expression (complement, inclusion-exclusion, independence,
 * exclusivity, the conditional definition...), then the alternative routes
 * (complement fact, independent events solved backwards, partitions, total
 * probability) and finally, when the context carries a linear model, that
 * model for the one stuck node.
 *
 * Depends on algebra.js; the optional fallback uses explainViaLinear (linear.js).
 */
/* global flatten, canonicalKey, pairKey, toLatex, toProbLatex, fmtNum */
/* global parseCanonicalKey, explainViaLinear */

const RULE = {
  complement: 'Quy tắc phần bù',
  inclusionExclusion: 'Nguyên lý bù trừ (Inclusion–Exclusion)',
  complementOfConditional: 'Phần bù của xác suất có điều kiện',
  partitionCompletion: 'Phân hoạch phủ kín không gian mẫu',
  totalProbability: 'Công thức xác suất toàn phần',
  totalProbabilityPair: 'Công thức xác suất toàn phần (phân hoạch {E, Ē})',
  independentInverse: 'Độc lập (suy ngược)',
  bayes: 'Định lý Bayes',
  bayesPair: 'Định lý Bayes (phân hoạch {E, Ē})',
  exclusive: 'Xung khắc (mutually exclusive)',
  independent: 'Độc lập (independent events)',
  distribution: 'Luật phân phối (giao phân phối trên hợp)',
  conditionalDefinition: 'Định nghĩa xác suất có điều kiện',
  difference: 'Hiệu tập hợp (phần bù tương đối)',
};

const FLAT_FORMULA_MIN_SETS = 3;
const FLAT_FORMULA_MAX_SETS = 4;
const MAX_SPLIT_FACTORS = 8;
const MAX_LINEAR_FALLBACK_REGIONS = 1024;
const KEY_CONDITION_MARK = '|';

/**
 * Builds the outcome for a node whose probability is known.
 * @param {number} numeric - the probability
 * @returns {{numeric: number, latex: string, compound: boolean}} outcome
 */
function solved(numeric) {
  return { numeric, latex: fmtNum(numeric), compound: false };
}

/**
 * Tells whether an outcome carries a number.
 * @param {{numeric: (number|null)}} outcome - result of solving a node
 * @returns {boolean} true when the probability is known
 */
function isKnown(outcome) {
  return typeof outcome.numeric === 'number';
}

/**
 * Wraps an outcome's LaTeX in parentheses when it is subtracted or multiplied
 * and is not self-delimiting (a bare number, one P(...), a product, a
 * fraction). Without the parentheses a leading minus would negate only the
 * first term of "X + Y - Z".
 * @param {{latex: string, compound: boolean}} outcome - result of solving a node
 * @returns {string} LaTeX text
 */
function wrapIfCompound(outcome) {
  return outcome.compound ? `\\left(${outcome.latex}\\right)` : outcome.latex;
}

/**
 * The complement of an expression, simplified.
 * @param {object} node - set-expression node
 * @returns {object} simplified complement node
 */
function complementOf(node) {
  return flatten({ type: 'COMPLEMENT', arg: node });
}

/**
 * Intersection of the nodes (the whole space when there are none).
 * @param {Array<object>} nodes - set-expression nodes
 * @returns {object} simplified node
 */
function intersectionOf(nodes) {
  if (nodes.length === 0) {
    return { type: 'UNIVERSE' };
  }
  if (nodes.length === 1) {
    return nodes[0];
  }
  return flatten({ type: 'INTERSECT', args: nodes });
}

/**
 * Union of the nodes.
 * @param {Array<object>} nodes - at least one set-expression node
 * @returns {object} simplified node
 */
function unionOf(nodes) {
  return nodes.length === 1 ? nodes[0] : flatten({ type: 'UNION', args: nodes });
}

/**
 * An atom node for a declared event name.
 * @param {string} name - event name
 * @returns {object} ATOM node
 */
function atomNode(name) {
  return { type: 'ATOM', name };
}

/**
 * Distributes an intersection over a union: X and (U1 or U2) becomes
 * (X and U1) or (X and U2).
 * @param {object} factor - node intersected with the union
 * @param {object} unionNode - the union, or any node
 * @returns {object} simplified node
 */
function distributeIntersect(factor, unionNode) {
  if (unionNode.type !== 'UNION') {
    return flatten({ type: 'INTERSECT', args: [factor, unionNode] });
  }
  const parts = unionNode.args.map(
    (part) => flatten({ type: 'INTERSECT', args: [factor, part] }),
  );
  return { type: 'UNION', args: parts };
}

/**
 * Tells whether every key belongs to one declared group of independent events.
 * @param {Array<string>} keys - canonical keys
 * @param {object} ctx - context with independentGroups
 * @returns {boolean} true when one group holds them all
 */
function inSameIndependentGroup(keys, ctx) {
  return ctx.independentGroups.some((group) => keys.every((key) => group.has(key)));
}

/**
 * The declared partitions of a context. A context may carry one partition
 * (ctx.partition) or several (ctx.partitions); both spellings read the same.
 * @param {object} ctx - context
 * @returns {Array<Array<string>>} non-empty partitions
 */
function partitionsOf(ctx) {
  if (ctx.partitions) {
    return ctx.partitions.filter((part) => part && part.length);
  }
  return ctx.partition && ctx.partition.length ? [ctx.partition] : [];
}

/**
 * All unordered pairs of the items.
 * @param {Array<object>} items - items to pair up
 * @returns {Array<Array<object>>} pairs [first, second]
 */
function allPairs(items) {
  const pairs = [];
  items.forEach((first, index) => {
    items.slice(index + 1).forEach((second) => pairs.push([first, second]));
  });
  return pairs;
}

/**
 * Tells whether bit `index` of `mask` is set.
 * @param {number} mask - bit mask
 * @param {number} index - bit position
 * @returns {boolean} true when the bit is 1
 */
function isBitSet(mask, index) {
  return ((mask >> index) & 1) === 1;
}

/**
 * The operands selected by a bit mask.
 * @param {Array<object>} operands - nodes
 * @param {number} mask - bit mask over the operands
 * @returns {Array<object>} the selected operands
 */
function selectByMask(operands, mask) {
  return operands.filter((_, index) => isBitSet(mask, index));
}

/**
 * Sum of terms with the alternating signs of inclusion-exclusion.
 * @param {Array<{size: number, value: number}>} terms - intersections by size
 * @returns {number} signed sum
 */
function alternatingSum(terms) {
  return terms.reduce((sum, term) => {
    return sum + (term.size % 2 === 1 ? term.value : -term.value);
  }, 0);
}

/**
 * Joins the terms of inclusion-exclusion with their signs.
 * @param {Array<{size: number}>} terms - terms sorted by size
 * @param {Function} render - maps a term to its text
 * @returns {string} text such as "a + b - c"
 */
function signedJoin(terms, render) {
  return terms.map((term, index) => {
    const sign = term.size % 2 === 1 ? '+' : '-';
    return (index === 0 ? '' : ` ${sign} `) + render(term);
  }).join('');
}

/**
 * Memoised solver for one context. Create one per query, call solve().
 */
class RuleSolver {
  constructor() {
    this.ctx = null;
    this.colorOf = null;
    this.cache = new Map();
    this.cacheOrder = [];
    this.steps = [];
    this.missing = new Set();
    this.inProgress = new Set();
    this.explained = new Set();
    this.cycleCuts = 0;
    this.hasConditionalFactsCache = null;
  }

  /**
   * Solves a node and returns its probability with the LaTeX of the answer.
   * @param {object} rawNode - set-expression node
   * @param {object} ctx - context: knownProb, independentGroups, mutexPairs,
   *   partitions, and optionally the linear model as ctx.linear
   * @param {Function|null} colorOf - maps an event name to a colour, or null
   * @returns {{numeric: (number|null), latex: string, compound: boolean}} outcome
   */
  solve(rawNode, ctx, colorOf) {
    this.ctx = ctx;
    this.colorOf = colorOf;
    return this.solveNode(flatten(rawNode));
  }

  probLatex(node) {
    return toProbLatex(node, this.colorOf);
  }

  condLatex(target, given) {
    const targetText = toLatex(target, this.colorOf);
    const givenText = toLatex(given, this.colorOf);
    return `P\\left(${targetText} \\mid ${givenText}\\right)`;
  }

  unsolved(node) {
    return { numeric: null, latex: this.probLatex(node), compound: false };
  }

  pushStep(rule, eq) {
    this.steps.push({ rule, eq });
  }

  checkpoint() {
    return { stepCount: this.steps.length, cacheCount: this.cacheOrder.length };
  }

  /**
   * Undoes everything done since a checkpoint: a rule that fails halfway must
   * not leave dead-end steps, nor sub-results that would stop the next
   * attempt from showing the step that derives them.
   * @param {{stepCount: number, cacheCount: number}} point - from checkpoint()
   * @returns {void}
   */
  rollback(point) {
    this.steps.length = point.stepCount;
    while (this.cacheOrder.length > point.cacheCount) {
      this.cache.delete(this.cacheOrder.pop());
    }
  }

  remember(key, outcome) {
    this.cache.set(key, outcome);
    this.cacheOrder.push(key);
  }

  /**
   * Takes everything since a checkpoint out of the solver, to be put back
   * with reattach() if it turns out to be needed after all.
   * @param {{stepCount: number, cacheCount: number}} point - from checkpoint()
   * @returns {{steps: Array, entries: Array}} the detached work
   */
  detach(point) {
    const entries = this.cacheOrder
      .slice(point.cacheCount)
      .map((key) => [key, this.cache.get(key)]);
    const steps = this.steps.slice(point.stepCount);
    this.rollback(point);
    return { steps, entries };
  }

  reattach(detached) {
    this.steps.push(...detached.steps);
    detached.entries.forEach(([key, outcome]) => this.remember(key, outcome));
  }

  hasConditionalFacts() {
    if (this.hasConditionalFactsCache === null) {
      const keys = [...this.ctx.knownProb.keys()];
      this.hasConditionalFactsCache = keys.some(
        (key) => key.includes(KEY_CONDITION_MARK),
      );
    }
    return this.hasConditionalFactsCache;
  }

  /**
   * The memoised entry point of the recursion, with a cycle guard.
   * @param {object} rawNode - set-expression node
   * @returns {object} outcome
   */
  solveNested(rawNode) {
    const node = flatten(rawNode);
    const key = canonicalKey(node);
    if (this.cache.has(key)) {
      return this.cache.get(key);
    }
    if (this.inProgress.has(key)) {
      this.cycleCuts += 1;
      return this.unsolved(node);
    }
    this.inProgress.add(key);
    const cutsBefore = this.cycleCuts;
    let outcome;
    try {
      outcome = this.solveByRoutes(node, key);
    } finally {
      this.inProgress.delete(key);
    }
    // An unresolved outcome reached only because a cycle was cut may be
    // resolvable by another route, so it is not remembered.
    const reachedByCut = !isKnown(outcome) && this.cycleCuts !== cutsBefore;
    if (!reachedByCut) {
      this.remember(key, outcome);
    }
    return outcome;
  }

  /**
   * Top-level solve: same as solveNested but answers from the cache first.
   * @param {object} node - simplified node
   * @returns {object} outcome
   */
  solveNode(node) {
    return this.solveNested(node);
  }

  /**
   * P(E | F) when stated, or implied by a stated P(not E | F). Only reads
   * what was given, never recurses, so any rule may call it safely.
   * @param {object} targetNode - the event E
   * @param {object} givenNode - the condition F
   * @returns {object|null} value with how it was found, or null
   */
  conditionalValue(targetNode, givenNode) {
    const known = this.ctx.knownProb;
    const target = flatten(targetNode);
    const given = flatten(givenNode);
    const givenKey = canonicalKey(given);
    const directKey = `${canonicalKey(target)}${KEY_CONDITION_MARK}${givenKey}`;
    if (known.has(directKey)) {
      return { numeric: known.get(directKey), via: 'direct' };
    }
    const complement = complementOf(target);
    const viaKey = `${canonicalKey(complement)}${KEY_CONDITION_MARK}${givenKey}`;
    if (!known.has(viaKey)) {
      return null;
    }
    const from = known.get(viaKey);
    return { numeric: 1 - from, via: 'complement', from, complementNode: complement };
  }

  /**
   * States, once, that a conditional probability came from its complement.
   * @param {object|null} value - from conditionalValue
   * @param {object} targetNode - the event E
   * @param {object} givenNode - the condition F
   * @returns {void}
   */
  explainConditional(value, targetNode, givenNode) {
    if (!value || value.via !== 'complement') {
      return;
    }
    const id = canonicalKey(flatten(targetNode))
      + KEY_CONDITION_MARK + canonicalKey(flatten(givenNode));
    if (this.explained.has(id)) {
      return;
    }
    this.explained.add(id);
    const from = this.condLatex(value.complementNode, givenNode);
    const own = this.condLatex(targetNode, givenNode);
    this.pushStep(
      RULE.complementOfConditional,
      `${own} = 1 - ${from} = 1 - ${fmtNum(value.from)} = ${fmtNum(value.numeric)}`,
    );
  }

  directOutcome(node, key) {
    if (node.type === 'EMPTY') {
      return solved(0);
    }
    if (node.type === 'UNIVERSE') {
      return solved(1);
    }
    if (this.ctx.knownProb.has(key)) {
      return solved(this.ctx.knownProb.get(key));
    }
    return null;
  }

  /**
   * Tries every route to a node's probability, in order of preference.
   * @param {object} node - simplified node
   * @param {string} key - canonical key of the node
   * @returns {object} outcome, unresolved when no route closes the node
   */
  solveByRoutes(node, key) {
    const direct = this.directOutcome(node, key);
    if (direct) {
      return direct;
    }
    const attemptStart = this.checkpoint();
    const structural = this.solveByStructure(node);
    if (structural && isKnown(structural)) {
      return structural;
    }
    const alternative = this.solveByAlternatives(node, key, attemptStart);
    if (alternative) {
      return alternative;
    }
    if (structural) {
      return structural;
    }
    if (node.type === 'ATOM') {
      this.missing.add(node.name);
    }
    return this.unsolved(node);
  }

  /**
   * The direct attempt left the node open. Set its steps aside, try the other
   * routes from a clean slate, and put the attempt back only if none of them
   * closes the node: an inclusion-exclusion step that went nowhere must not
   * stay in the solution next to the rule that actually settled it.
   * @param {object} node - simplified node
   * @param {string} key - canonical key of the node
   * @param {{stepCount: number, cacheCount: number}} attemptStart - checkpoint
   * @returns {object|null} outcome of the alternative route, or null
   */
  solveByAlternatives(node, key, attemptStart) {
    const detached = this.detach(attemptStart);
    const alternative = this.tryReverseComplement(node)
      || this.tryIndependentInverse(node)
      || this.tryPartitionCompletion(node)
      || this.tryTotalProbability(node, key)
      || this.tryLinear(node);
    if (!alternative) {
      this.reattach(detached);
    }
    return alternative;
  }

  solveByStructure(node) {
    switch (node.type) {
      case 'COMPLEMENT':
        return this.solveComplement(node);
      case 'UNION':
        return node.args.length >= 2 ? this.solveUnion(node) : null;
      case 'INTERSECT':
        return node.args.length >= 2 ? this.solveIntersection(node) : null;
      case 'COND':
        return this.solveConditional(node);
      default:
        return null;
    }
  }

  solveComplement(node) {
    const inner = this.solveNested(node.arg);
    const known = isKnown(inner);
    const numeric = known ? 1 - inner.numeric : null;
    const latex = known ? fmtNum(numeric) : `1 - ${wrapIfCompound(inner)}`;
    const tail = known ? ` = 1 - ${fmtNum(inner.numeric)} = ${fmtNum(numeric)}` : '';
    this.pushStep(
      RULE.complement,
      `${this.probLatex(node)} = 1 - ${this.probLatex(node.arg)}${tail}`,
    );
    return { numeric, latex, compound: !known };
  }

  solveUnion(node) {
    return this.tryFlatInclusionExclusion(node) || this.solvePairwiseUnion(node);
  }

  /**
   * One formula for the union of 3 or 4 sets when every intersection can be
   * found; larger unions keep the pairwise recursion (the full formula would
   * be unreadably long).
   * @param {object} node - UNION node
   * @returns {object|null} outcome, or null when some intersection is unknown
   */
  tryFlatInclusionExclusion(node) {
    const count = node.args.length;
    if (count < FLAT_FORMULA_MIN_SETS || count > FLAT_FORMULA_MAX_SETS) {
      return null;
    }
    const point = this.checkpoint();
    const terms = this.collectIntersectionTerms(node.args);
    if (terms === null) {
      this.rollback(point);
      return null;
    }
    terms.sort((first, second) => first.size - second.size);
    const numeric = alternatingSum(terms);
    const symbolic = signedJoin(terms, (term) => this.probLatex(term.node));
    const numbers = signedJoin(terms, (term) => fmtNum(term.value));
    const eq = `\\begin{aligned}${this.probLatex(node)} &= ${symbolic} \\\\`
      + ` &= ${numbers} \\\\ &= ${fmtNum(numeric)}\\end{aligned}`;
    this.pushStep(RULE.inclusionExclusion, eq);
    return solved(numeric);
  }

  collectIntersectionTerms(operands) {
    const terms = [];
    const subsetCount = 2 ** operands.length;
    for (let mask = 1; mask < subsetCount; mask += 1) {
      const subset = selectByMask(operands, mask);
      const subsetNode = intersectionOf(subset);
      const outcome = this.solveNested(subsetNode);
      if (!isKnown(outcome)) {
        return null;
      }
      terms.push({ size: subset.length, node: subsetNode, value: outcome.numeric });
    }
    return terms;
  }

  solvePairwiseUnion(node) {
    const [first, ...rest] = node.args;
    const remainder = unionOf(rest);
    const overlap = distributeIntersect(first, remainder);
    this.pushStep(
      RULE.inclusionExclusion,
      `${this.probLatex(node)} = ${this.probLatex(first)} + ${this.probLatex(remainder)}`
        + ` - ${this.probLatex(overlap)}`,
    );
    const firstOutcome = this.solveNested(first);
    const remainderOutcome = this.solveNested(remainder);
    const overlapOutcome = this.solveNested(overlap);
    const outcomes = [firstOutcome, remainderOutcome, overlapOutcome];
    const allKnown = outcomes.every(isKnown);
    const numeric = allKnown
      ? firstOutcome.numeric + remainderOutcome.numeric - overlapOutcome.numeric
      : null;
    const latex = allKnown
      ? fmtNum(numeric)
      : `${firstOutcome.latex} + ${remainderOutcome.latex}`
        + ` - ${wrapIfCompound(overlapOutcome)}`;
    return { numeric, latex, compound: !allKnown };
  }

  solveIntersection(node) {
    const exclusivePair = this.findExclusivePair(node.args);
    if (exclusivePair) {
      return this.solveByExclusion(node, exclusivePair);
    }
    const keys = node.args.map(canonicalKey);
    if (inSameIndependentGroup(keys, this.ctx)) {
      return this.solveByIndependence(node);
    }
    const unionIndex = node.args.findIndex((operand) => operand.type === 'UNION');
    if (unionIndex !== -1) {
      return this.solveByDistribution(node, unionIndex);
    }
    return this.solveBySplitOrDifference(node);
  }

  findExclusivePair(operands) {
    const pairs = allPairs(operands);
    return pairs.find(([first, second]) => {
      const pair = pairKey(canonicalKey(first), canonicalKey(second));
      return this.ctx.mutexPairs.has(pair);
    }) || null;
  }

  solveByExclusion(node, exclusivePair) {
    const pairNode = { type: 'INTERSECT', args: exclusivePair };
    this.pushStep(
      RULE.exclusive,
      `${this.probLatex(pairNode)} = 0 \\Rightarrow ${this.probLatex(node)} = 0`,
    );
    return solved(0);
  }

  solveByIndependence(node) {
    const factors = node.args.map((operand) => this.solveNested(operand));
    const allKnown = factors.every(isKnown);
    const numeric = allKnown
      ? factors.reduce((product, factor) => product * factor.numeric, 1)
      : null;
    const symbolic = node.args.map((operand) => this.probLatex(operand)).join(' \\cdot ');
    const numbers = factors.map((factor) => fmtNum(factor.numeric)).join(' \\cdot ');
    const tail = allKnown ? ` = ${numbers} = ${fmtNum(numeric)}` : '';
    this.pushStep(RULE.independent, `${this.probLatex(node)} = ${symbolic}${tail}`);
    return { numeric, latex: allKnown ? fmtNum(numeric) : symbolic, compound: false };
  }

  solveByDistribution(node, unionIndex) {
    const unionOperand = node.args[unionIndex];
    const others = node.args.filter((_, index) => index !== unionIndex);
    const distributed = flatten({
      type: 'UNION',
      args: unionOperand.args.map(
        (part) => flatten({ type: 'INTERSECT', args: [...others, part] }),
      ),
    });
    this.pushStep(
      RULE.distribution,
      `${this.probLatex(node)} = ${this.probLatex(distributed)}`,
    );
    return this.solveNested(distributed);
  }

  /**
   * Looks for a two-way split of the operands G1, G2 with a stated P(G2 | G1)
   * or P(G1 | G2). A stated conditional is preferred to one that is only the
   * complement of the needed one.
   * @param {Array<object>} operands - operands of an intersection
   * @returns {object|null} {given, target, value} or null
   */
  findConditionalSplit(operands) {
    if (!this.hasConditionalFacts() || operands.length > MAX_SPLIT_FACTORS) {
      return null;
    }
    return this.searchSplit(operands, false) || this.searchSplit(operands, true);
  }

  searchSplit(operands, allowComplement) {
    const full = 2 ** operands.length - 1;
    for (let mask = 1; mask < full; mask += 1) {
      const rest = full ^ mask;
      if (mask > rest) {
        continue;
      }
      const found = this.splitAt(operands, mask, rest, allowComplement);
      if (found) {
        return found;
      }
    }
    return null;
  }

  splitAt(operands, mask, rest, allowComplement) {
    const firstNode = intersectionOf(selectByMask(operands, mask));
    const secondNode = intersectionOf(selectByMask(operands, rest));
    const forward = this.conditionalValue(secondNode, firstNode);
    const backward = this.conditionalValue(firstNode, secondNode);
    const usable = (value) => value && (allowComplement || value.via === 'direct');
    if (usable(forward)) {
      return { given: firstNode, target: secondNode, value: forward };
    }
    if (usable(backward)) {
      return { given: secondNode, target: firstNode, value: backward };
    }
    return null;
  }

  solveBySplitOrDifference(node) {
    const negatives = node.args.filter((operand) => operand.type === 'COMPLEMENT');
    const positives = node.args.filter((operand) => operand.type !== 'COMPLEMENT');
    const split = this.findConditionalSplit(node.args);
    if (split) {
      const outcome = this.solveBySplit(node, split, negatives.length > 0);
      if (outcome) {
        return outcome;
      }
    }
    if (negatives.length === 0) {
      return null;
    }
    const removed = negatives.map((operand) => operand.arg);
    return this.solveByDifference(node, positives, removed);
  }

  solveBySplit(node, split, hasNegatives) {
    const point = this.checkpoint();
    this.explainConditional(split.value, split.target, split.given);
    const givenOutcome = this.solveNested(split.given);
    if (!isKnown(givenOutcome) && hasNegatives) {
      this.rollback(point);
      return null;
    }
    const known = isKnown(givenOutcome);
    const conditional = split.value.numeric;
    const numeric = known ? conditional * givenOutcome.numeric : null;
    const head = `${this.probLatex(node)} = ${this.condLatex(split.target, split.given)}`
      + ` \\cdot ${this.probLatex(split.given)}`;
    const tail = known
      ? ` = ${fmtNum(conditional)} \\cdot ${fmtNum(givenOutcome.numeric)} = ${fmtNum(numeric)}`
      : '';
    this.pushStep(RULE.conditionalDefinition, head + tail);
    const latex = known
      ? fmtNum(numeric)
      : `${fmtNum(conditional)} \\cdot ${wrapIfCompound(givenOutcome)}`;
    return { numeric, latex, compound: false };
  }

  solveByDifference(node, positives, removedNodes) {
    const base = intersectionOf(positives);
    const removed = unionOf(removedNodes);
    const overlap = flatten({ type: 'INTERSECT', args: [base, removed] });
    this.pushStep(
      RULE.difference,
      `${this.probLatex(node)} = ${this.probLatex(base)} - ${this.probLatex(overlap)}`,
    );
    const baseOutcome = this.solveNested(base);
    const overlapOutcome = this.solveNested(overlap);
    const known = isKnown(baseOutcome) && isKnown(overlapOutcome);
    const numeric = known ? baseOutcome.numeric - overlapOutcome.numeric : null;
    const latex = known
      ? fmtNum(numeric)
      : `${baseOutcome.latex} - ${wrapIfCompound(overlapOutcome)}`;
    return { numeric, latex, compound: !known };
  }

  solveConditional(node) {
    return this.tryComplementConditional(node)
      || this.tryBayes(node)
      || this.solveByConditionalDefinition(node);
  }

  tryComplementConditional(node) {
    const value = this.conditionalValue(node.arg, node.given);
    if (!value || value.via !== 'complement') {
      return null;
    }
    this.explainConditional(value, node.arg, node.given);
    return solved(value.numeric);
  }

  solveByConditionalDefinition(node) {
    const overlap = flatten({ type: 'INTERSECT', args: [node.arg, node.given] });
    const numerator = this.solveNested(overlap);
    const denominator = this.solveNested(node.given);
    const usable = isKnown(numerator) && isKnown(denominator)
      && denominator.numeric !== 0;
    const numeric = usable ? numerator.numeric / denominator.numeric : null;
    const head = `${this.condLatex(node.arg, node.given)} = `
      + `\\dfrac{${this.probLatex(overlap)}}{${this.probLatex(node.given)}}`;
    const tail = usable
      ? ` = \\dfrac{${fmtNum(numerator.numeric)}}{${fmtNum(denominator.numeric)}}`
        + ` = ${fmtNum(numeric)}`
      : '';
    this.pushStep(RULE.conditionalDefinition, head + tail);
    // a fraction bar already delimits numerator and denominator
    const latex = usable
      ? fmtNum(numeric)
      : `\\dfrac{${numerator.latex}}{${denominator.latex}}`;
    return { numeric, latex, compound: false };
  }

  /**
   * P(X) = 1 - P(not X) when the complement is a stated fact.
   * @param {object} node - simplified node
   * @returns {object|null} outcome, or null
   */
  tryReverseComplement(node) {
    if (node.type === 'COMPLEMENT' || node.type === 'COND') {
      return null;
    }
    const complement = complementOf(node);
    const complementKey = canonicalKey(complement);
    if (!this.ctx.knownProb.has(complementKey)) {
      return null;
    }
    const stated = this.ctx.knownProb.get(complementKey);
    const numeric = 1 - stated;
    this.pushStep(
      RULE.complement,
      `${this.probLatex(node)} = 1 - ${this.probLatex(complement)}`
        + ` = 1 - ${fmtNum(stated)} = ${fmtNum(numeric)}`,
    );
    return solved(numeric);
  }

  nodeFromKey(key) {
    try {
      return flatten(parseCanonicalKey(key));
    } catch {
      return null;
    }
  }

  /**
   * Independent X and Y with Y known and either P(X and Y) or P(X or Y)
   * stated: solve for P(X).
   * @param {object} node - an ATOM node
   * @returns {object|null} outcome, or null
   */
  tryIndependentInverse(node) {
    if (node.type !== 'ATOM') {
      return null;
    }
    const ownKey = canonicalKey(node);
    for (const group of this.ctx.independentGroups) {
      const found = group.has(ownKey) ? this.inverseWithGroup(node, ownKey, group) : null;
      if (found) {
        return found;
      }
    }
    return null;
  }

  inverseWithGroup(node, ownKey, group) {
    for (const partnerKey of group) {
      const isOwn = partnerKey === ownKey;
      const found = isOwn ? null : this.inverseWithPartner(node, partnerKey);
      if (found) {
        return found;
      }
    }
    return null;
  }

  inverseWithPartner(node, partnerKey) {
    const partner = this.nodeFromKey(partnerKey);
    if (!partner) {
      return null;
    }
    const intersection = flatten({ type: 'INTERSECT', args: [node, partner] });
    const union = flatten({ type: 'UNION', args: [node, partner] });
    const known = this.ctx.knownProb;
    const hasIntersection = known.has(canonicalKey(intersection));
    if (!hasIntersection && !known.has(canonicalKey(union))) {
      return null;
    }
    const point = this.checkpoint();
    const partnerOutcome = this.solveNested(partner);
    const outcome = isKnown(partnerOutcome)
      ? this.solveFromPartner(node, partner, partnerOutcome.numeric, hasIntersection)
      : null;
    if (!outcome) {
      this.rollback(point);
    }
    return outcome;
  }

  solveFromPartner(node, partner, partnerProbability, hasIntersection) {
    const own = this.probLatex(node);
    const other = this.probLatex(partner);
    if (hasIntersection) {
      const joint = flatten({ type: 'INTERSECT', args: [node, partner] });
      return this.inverseFromIntersection(own, other, joint, partnerProbability);
    }
    const joint = flatten({ type: 'UNION', args: [node, partner] });
    return this.inverseFromUnion(own, other, joint, partnerProbability);
  }

  inverseFromIntersection(own, other, joint, partnerProbability) {
    if (partnerProbability === 0) {
      return null;
    }
    const stated = this.ctx.knownProb.get(canonicalKey(joint));
    const numeric = stated / partnerProbability;
    const jointLatex = this.probLatex(joint);
    this.pushStep(
      RULE.independentInverse,
      `\\begin{aligned}${jointLatex} &= ${own}${other} \\\\`
        + ` \\Rightarrow ${own} &= \\dfrac{${jointLatex}}{${other}}`
        + ` = \\dfrac{${fmtNum(stated)}}{${fmtNum(partnerProbability)}}`
        + ` = ${fmtNum(numeric)}\\end{aligned}`,
    );
    return solved(numeric);
  }

  inverseFromUnion(own, other, joint, partnerProbability) {
    if (partnerProbability === 1) {
      return null;
    }
    const stated = this.ctx.knownProb.get(canonicalKey(joint));
    const numeric = (stated - partnerProbability) / (1 - partnerProbability);
    const jointLatex = this.probLatex(joint);
    this.pushStep(
      RULE.independentInverse,
      `\\begin{aligned}${jointLatex} &= ${own} + ${other} - ${own}${other} \\\\`
        + ` \\Rightarrow ${own} &= \\dfrac{${jointLatex} - ${other}}{1 - ${other}}`
        + ` = \\dfrac{${fmtNum(stated)} - ${fmtNum(partnerProbability)}}`
        + `{1 - ${fmtNum(partnerProbability)}} = ${fmtNum(numeric)}\\end{aligned}`,
    );
    return solved(numeric);
  }

  /**
   * The last member of a declared partition is whatever the others leave out.
   * @param {object} node - an ATOM node
   * @returns {object|null} outcome, or null
   */
  tryPartitionCompletion(node) {
    if (node.type !== 'ATOM') {
      return null;
    }
    for (const part of partitionsOf(this.ctx)) {
      const found = this.completePartition(node, part);
      if (found) {
        return found;
      }
    }
    return null;
  }

  completePartition(node, part) {
    if (!part.includes(node.name) || part.length < 2) {
      return null;
    }
    const point = this.checkpoint();
    const others = part.filter((name) => name !== node.name).map(atomNode);
    const outcomes = others.map((other) => this.solveNested(other));
    if (!outcomes.every(isKnown)) {
      this.rollback(point);
      return null;
    }
    const numeric = 1 - outcomes.reduce((sum, outcome) => sum + outcome.numeric, 0);
    const symbolic = others.map((other) => this.probLatex(other)).join(' - ');
    const numbers = outcomes.map((outcome) => fmtNum(outcome.numeric)).join(' - ');
    this.pushStep(
      RULE.partitionCompletion,
      `${this.probLatex(node)} = 1 - ${symbolic} = 1 - ${numbers} = ${fmtNum(numeric)}`,
    );
    return solved(numeric);
  }

  /**
   * P(X) as a sum of P(X | Bj) P(Bj) over a declared partition, or over
   * {G, not G} for a condition G whose two conditionals are both known.
   * @param {object} node - simplified node
   * @param {string} key - canonical key of the node
   * @returns {object|null} outcome, or null
   */
  tryTotalProbability(node, key) {
    return this.totalOverDeclaredPartitions(node, key)
      || this.totalOverComplementPairs(node, key);
  }

  totalOverDeclaredPartitions(node, key) {
    for (const part of partitionsOf(this.ctx)) {
      const members = part.includes(key) ? null : part.map(atomNode);
      const found = members
        && this.attemptTotalProbability(node, members, RULE.totalProbability);
      if (found) {
        return found;
      }
    }
    return null;
  }

  conditionKeysFor(ownKeys) {
    const givens = new Set();
    for (const factKey of this.ctx.knownProb.keys()) {
      const bar = factKey.indexOf(KEY_CONDITION_MARK);
      if (bar > 0 && ownKeys.has(factKey.slice(0, bar))) {
        givens.add(factKey.slice(bar + 1));
      }
    }
    return givens;
  }

  totalOverComplementPairs(node, key) {
    const ownKeys = new Set([key, canonicalKey(complementOf(node))]);
    const tried = new Set();
    for (const givenKey of this.conditionKeysFor(ownKeys)) {
      const given = this.nodeFromKey(givenKey);
      const found = given ? this.totalOverPair(node, given, ownKeys, tried) : null;
      if (found) {
        return found;
      }
    }
    return null;
  }

  totalOverPair(node, given, ownKeys, tried) {
    const complement = complementOf(given);
    const pairId = [canonicalKey(given), canonicalKey(complement)].sort().join('#');
    if (tried.has(pairId) || ownKeys.has(canonicalKey(given))) {
      return null;
    }
    tried.add(pairId);
    const members = [given, complement];
    return this.attemptTotalProbability(node, members, RULE.totalProbabilityPair);
  }

  attemptTotalProbability(node, givenNodes, rule) {
    const point = this.checkpoint();
    const terms = [];
    for (const given of givenNodes) {
      const term = this.totalProbabilityTerm(node, given);
      if (term === null) {
        this.rollback(point);
        return null;
      }
      terms.push(term);
    }
    return this.renderTotalProbability(node, rule, terms);
  }

  totalProbabilityTerm(node, given) {
    const conditional = this.conditionalValue(node, given);
    if (!conditional) {
      return null;
    }
    const weight = this.solveNested(given);
    if (!isKnown(weight)) {
      return null;
    }
    this.explainConditional(conditional, node, given);
    return { node: given, cond: conditional.numeric, p: weight.numeric };
  }

  renderTotalProbability(node, rule, terms) {
    const numeric = terms.reduce((sum, term) => sum + term.cond * term.p, 0);
    const symbolic = terms
      .map((term) => this.condLatex(node, term.node) + this.probLatex(term.node))
      .join(' + ');
    const products = terms
      .map((term) => `${fmtNum(term.cond)} \\cdot ${fmtNum(term.p)}`)
      .join(' + ');
    const values = terms.map((term) => fmtNum(term.cond * term.p)).join(' + ');
    this.pushStep(
      rule,
      `\\begin{aligned}${this.probLatex(node)} &= ${symbolic} \\\\`
        + ` &= ${products} \\\\ &= ${values} = ${fmtNum(numeric)}\\end{aligned}`,
    );
    return solved(numeric);
  }

  /**
   * P(E | F) by Bayes over a declared partition holding E, else over {E, not E}.
   * @param {object} node - COND node
   * @returns {object|null} outcome, or null
   */
  tryBayes(node) {
    for (const candidate of this.bayesCandidates(node.arg, node.given)) {
      const found = this.attemptBayes(node, candidate);
      if (found) {
        return found;
      }
    }
    return null;
  }

  bayesCandidates(arg, given) {
    const argKey = canonicalKey(arg);
    const givenKey = canonicalKey(given);
    const candidates = [];
    const declared = partitionsOf(this.ctx).find(
      (part) => part.includes(argKey) && !part.includes(givenKey),
    );
    if (declared) {
      candidates.push({
        nodes: declared.map(atomNode),
        rule: RULE.bayes,
        declared: true,
      });
    }
    candidates.push({
      nodes: [arg, complementOf(arg)],
      rule: RULE.bayesPair,
      declared: false,
    });
    return candidates;
  }

  bayesConditional(given, member, declared) {
    const value = this.conditionalValue(given, member);
    if (value) {
      this.explainConditional(value, given, member);
      return value.numeric;
    }
    if (!declared) {
      return null;
    }
    const outcome = this.solveNested({ type: 'COND', arg: given, given: member });
    return isKnown(outcome) ? outcome.numeric : null;
  }

  bayesTerms(given, candidate) {
    const terms = [];
    for (const member of candidate.nodes) {
      const conditional = this.bayesConditional(given, member, candidate.declared);
      const weight = this.solveNested(member);
      if (conditional === null || !isKnown(weight)) {
        return null;
      }
      terms.push({
        node: member,
        cond: conditional,
        p: weight.numeric,
        product: conditional * weight.numeric,
      });
    }
    return terms;
  }

  attemptBayes(node, candidate) {
    const point = this.checkpoint();
    const terms = this.bayesTerms(node.given, candidate);
    const argKey = canonicalKey(node.arg);
    const targetIndex = candidate.nodes.findIndex(
      (member) => canonicalKey(member) === argKey,
    );
    const denominator = terms ? terms.reduce((sum, term) => sum + term.product, 0) : 0;
    if (terms === null || targetIndex < 0 || denominator === 0) {
      this.rollback(point);
      return null;
    }
    const target = terms[targetIndex];
    const numeric = target.product / denominator;
    const equation = this.bayesEquation(node, { terms, target, denominator, numeric });
    this.pushStep(candidate.rule, equation);
    return solved(numeric);
  }

  bayesEquation(node, figures) {
    const { terms, target, denominator, numeric } = figures;
    const { arg, given } = node;
    const sumSymbolic = terms
      .map((term) => this.condLatex(given, term.node) + this.probLatex(term.node))
      .join(' + ');
    const sumNumbers = terms
      .map((term) => `${fmtNum(term.cond)} \\cdot ${fmtNum(term.p)}`)
      .join(' + ');
    const numerator = this.condLatex(given, arg) + this.probLatex(arg);
    return `\\begin{aligned}${this.condLatex(arg, given)} &= \\dfrac{${numerator}}{${sumSymbolic}} \\\\`
      + ` &= \\dfrac{${fmtNum(target.cond)} \\cdot ${fmtNum(target.p)}}{${sumNumbers}} \\\\`
      + ` &= \\dfrac{${fmtNum(target.product)}}{${fmtNum(denominator)}}`
      + ` = ${fmtNum(numeric)}\\end{aligned}`;
  }

  /**
   * When the rules cannot close a node but the facts determine it as a whole
   * (a formula run backwards, a probability pinned down by a partition...),
   * the linear model supplies just that node as one step and the rules carry
   * on from there, instead of the whole solution being replaced by a linear one.
   * @param {object} node - simplified node
   * @returns {object|null} outcome, or null when no model or not determined
   */
  tryLinear(node) {
    const model = this.ctx.linear;
    if (!model || model.problem || model.regionCount > MAX_LINEAR_FALLBACK_REGIONS) {
      return null;
    }
    const explanation = explainViaLinear(node, model, this.colorOf);
    if (!explanation) {
      return null;
    }
    this.steps.push(...explanation.steps);
    return solved(explanation.numeric);
  }
}

/**
 * Creates a solver. One solver belongs to one context: its cache is keyed by
 * event only, so the same solver must always be given the same context.
 * @returns {RuleSolver} a fresh solver
 */
function makeSolver() {
  return new RuleSolver();
}
