/**
 * Linear inference over the 2^n elementary regions (minterms).
 *
 * The rule-based solver reasons top-down: to find P(A or B) it asks for P(A),
 * P(B) and P(A and B). It cannot run a rule backwards. Here the facts are
 * treated for what they are, linear equations over the probabilities x_m of
 * the elementary regions (which of A, B, C... an outcome belongs to):
 *
 *   P(E)         = sum of x_m over the regions m inside E
 *   P(E|F) = c   =>  P(E and F) - c P(F) = 0
 *   A, B exclusive       =>  P(A and B) = 0
 *   partition B1..Bk     =>  P(Bi and Bj) = 0 and P(B1 or ... or Bk) = 1
 *   A, B, ... independent =>  P(intersection) = product of the probabilities
 *
 * Row-reducing that system answers, exactly and in any direction, every
 * question the equations determine, and exposes contradictions. Because the
 * x_m are also non-negative, linear programming goes one step further: it
 * finds the exact range a probability can take, and sees implications that
 * equations alone cannot (regions that sum to zero are each zero).
 *
 * Depends on algebra.js, solver.js (selectByMask, intersectionOf, atomNode,
 * partitionsOf), venn.js (collectAtoms) and simplex.js.
 */
/* global flatten, canonicalKey, exprToText, fmtNum, toProbLatex, toLatex */
/* global parseCanonicalKey, collectAtoms, partitionsOf, selectByMask */
/* global intersectionOf, atomNode, isBitSet, lpFeasibility, lpRange */
/* global INTERSECT_SYMBOL, allPairs */

const MAX_LINEAR_ATOMS = 12;
const LINEAR_TOLERANCE = 1e-9;
const DETERMINATION_TOLERANCE = 1e-7;
const CONFLICT_TOLERANCE = 1e-7;
const RANGE_TOLERANCE = 1e-9;
const ZERO_DENOMINATOR_LIMIT = 1e-12;
const MIDDLE_DOT = '\u00B7';

const FULL_INDEPENDENCE_MAX_SETS = 8;
const LARGE_GROUP_SUBSET_SIZE = 3;
const MAX_INDEPENDENT_GROUP_SIZE = 12;
const MIN_SUBSET_MASK = 3;

const LP_FEASIBILITY_MAX_REGIONS = 256;
const LP_RANGE_MAX_REGIONS = 64;
const MAX_LISTED_CONSTRAINTS = 8;

const LINEAR_RULE = 'Suy ra từ hệ phương trình tuyến tính trên các vùng cơ bản';
const NONNEGATIVE_NOTE = 'Suy ra nhờ mọi vùng đều có xác suất không âm '
  + '(ví dụ: nhiều vùng có tổng bằng 0 thì từng vùng bằng 0).';

/**
 * Evaluates a set expression at one elementary region.
 * @param {object} node - set-expression node
 * @param {object} indexByName - event name to bit position
 * @param {number} mask - region: bit i set means the outcome is in event i
 * @returns {boolean} true when the region lies inside the expression
 */
function evalAtMask(node, indexByName, mask) {
  switch (node.type) {
    case 'ATOM':
      return isBitSet(mask, indexByName[node.name]);
    case 'EMPTY':
      return false;
    case 'UNIVERSE':
      return true;
    case 'COMPLEMENT':
      return !evalAtMask(node.arg, indexByName, mask);
    case 'UNION':
      return node.args.some((operand) => evalAtMask(operand, indexByName, mask));
    case 'INTERSECT':
      return node.args.every((operand) => evalAtMask(operand, indexByName, mask));
    default:
      return false;
  }
}

/**
 * The events of a model and the table of their 2^n regions.
 */
class RegionSpace {
  /**
   * @param {Array<string>} names - sorted event names
   */
  constructor(names) {
    this.names = names;
    this.regionCount = 2 ** names.length;
    this.indexByName = Object.create(null);
    names.forEach((name, index) => {
      this.indexByName[name] = index;
    });
  }

  /**
   * Tells whether every event of the expression belongs to this space.
   * @param {object} node - simplified set expression
   * @returns {boolean} true when all its events are known here
   */
  covers(node) {
    for (const name of collectAtoms(node)) {
      if (!(name in this.indexByName)) {
        return false;
      }
    }
    return true;
  }

  /**
   * The indicator vector of an expression: 1 on the regions inside it.
   * @param {object} node - set-expression node
   * @returns {Float64Array} one entry per region
   */
  indicator(node) {
    const simplified = flatten(node);
    const vector = new Float64Array(this.regionCount);
    for (let mask = 0; mask < this.regionCount; mask += 1) {
      vector[mask] = evalAtMask(simplified, this.indexByName, mask) ? 1 : 0;
    }
    return vector;
  }
}

/**
 * target[t] -= factor * source[t] over the length of source.
 * @param {ArrayLike<number>} target - modified in place
 * @param {ArrayLike<number>} source - vector to subtract
 * @param {number} factor - multiplier
 * @returns {void}
 */
function subtractScaled(target, source, factor) {
  for (let index = 0; index < source.length; index += 1) {
    target[index] -= factor * source[index];
  }
}

/**
 * Tells whether a row of the reduced system mentions one region only.
 * @param {{vec: Float64Array, pivot: number}} row - reduced row
 * @returns {boolean} true when every other coefficient is zero
 */
function isSingleRegion(row) {
  return row.vec.every(
    (entry, index) => index === row.pivot || Math.abs(entry) <= DETERMINATION_TOLERANCE,
  );
}

/**
 * An incrementally maintained reduced row-echelon form. Each stored row also
 * keeps `comb`: how it was built from the ORIGINAL equations, which is what
 * turns "this query is determined" into "...because of these facts".
 */
class LinearSystem {
  /**
   * @param {number} regionCount - number of unknowns
   */
  constructor(regionCount) {
    this.N = regionCount;
    this.rows = [];
    this.origin = [];
    this.conflict = null;
  }

  /**
   * Adds an equation  vector . x = rhs.
   * @param {Float64Array} vector - coefficients
   * @param {number} rhs - right-hand side
   * @param {object} meta - what the equation says (kind, label, ...)
   * @returns {boolean} false when the equation adds nothing new
   */
  add(vector, rhs, meta) {
    const index = this.origin.length;
    this.origin.push(meta);
    const reduced = this.reduce(vector, rhs, index);
    const pivot = this.findPivot(reduced.vector);
    if (pivot === -1) {
      this.recordConflict(reduced, meta, index);
      return false;
    }
    this.insertRow(reduced, pivot);
    return true;
  }

  reduce(vector, rhs, index) {
    const work = Float64Array.from(vector);
    let remaining = rhs;
    const combination = new Array(index + 1).fill(0);
    combination[index] = 1;
    for (const row of this.rows) {
      const factor = work[row.pivot];
      if (Math.abs(factor) <= LINEAR_TOLERANCE) {
        continue;
      }
      subtractScaled(work, row.vec, factor);
      remaining -= factor * row.rhs;
      subtractScaled(combination, row.comb, factor);
    }
    return { vector: work, rhs: remaining, combination };
  }

  findPivot(vector) {
    let pivot = -1;
    let largest = LINEAR_TOLERANCE;
    vector.forEach((entry, column) => {
      if (Math.abs(entry) > largest) {
        largest = Math.abs(entry);
        pivot = column;
      }
    });
    return pivot;
  }

  recordConflict(reduced, meta, index) {
    if (Math.abs(reduced.rhs) <= CONFLICT_TOLERANCE || this.conflict) {
      return;
    }
    const involved = [];
    reduced.combination.forEach((coefficient, position) => {
      if (Math.abs(coefficient) > LINEAR_TOLERANCE && position !== index) {
        involved.push(this.origin[position]);
      }
    });
    this.conflict = { meta, involved };
  }

  insertRow(reduced, pivot) {
    const pivotValue = reduced.vector[pivot];
    const vector = reduced.vector.map((entry) => entry / pivotValue);
    const rhs = reduced.rhs / pivotValue;
    const combination = reduced.combination.map((entry) => entry / pivotValue);
    for (const row of this.rows) {
      const factor = row.vec[pivot];
      if (Math.abs(factor) <= LINEAR_TOLERANCE) {
        continue;
      }
      subtractScaled(row.vec, vector, factor);
      row.rhs -= factor * rhs;
      while (row.comb.length < combination.length) {
        row.comb.push(0);
      }
      subtractScaled(row.comb, combination, factor);
    }
    this.rows.push({ vec: vector, rhs, comb: combination, pivot });
  }

  /**
   * P(Q) for an event with indicator q, if the equations determine it.
   * @param {Float64Array} indicator - indicator vector of the event
   * @returns {{value: number, comb: Array<number>}|null} the value and the
   *   combination of original equations that gives it, or null
   */
  determine(indicator) {
    const work = Float64Array.from(indicator);
    let value = 0;
    const combination = new Array(this.origin.length).fill(0);
    for (const row of this.rows) {
      const factor = work[row.pivot];
      if (Math.abs(factor) <= LINEAR_TOLERANCE) {
        continue;
      }
      subtractScaled(work, row.vec, factor);
      value += factor * row.rhs;
      row.comb.forEach((entry, position) => {
        combination[position] += factor * entry;
      });
    }
    const isDetermined = work.every(
      (entry) => Math.abs(entry) <= DETERMINATION_TOLERANCE,
    );
    return isDetermined ? { value, comb: combination } : null;
  }

  /**
   * Regions whose own probability is pinned down by the equations alone.
   * @returns {Array<{mask: number, value: number, comb: Array<number>}>} regions
   */
  determinedRegions() {
    return this.rows
      .filter(isSingleRegion)
      .map((row) => ({ mask: row.pivot, value: row.rhs, comb: row.comb }));
  }
}

/**
 * Text naming a region, such as "A and B'" (the intersection of the sets).
 * @param {Array<string>} names - event names
 * @param {number} mask - region
 * @returns {string} label
 */
function regionLabel(names, mask) {
  const parts = names.map((name, index) => (isBitSet(mask, index) ? name : `${name}'`));
  return parts.join(` ${INTERSECT_SYMBOL} `);
}

/**
 * Describes a stated fact in words.
 * @param {object} node - the event, or a conditional
 * @param {number} value - its probability
 * @returns {string} label
 */
function factLabel(node, value) {
  if (node.type !== 'COND') {
    return `P(${exprToText(node)}) = ${fmtNum(value)}`;
  }
  const event = exprToText(node.arg);
  const given = exprToText(node.given);
  return `P(${event} | ${given}) = ${fmtNum(value)}, tức `
    + `P(${event} ${INTERSECT_SYMBOL} ${given}) = ${fmtNum(value)} ${MIDDLE_DOT} P(${given})`;
}

/**
 * Reads a canonical key back into a tree.
 * @param {string} key - canonical key
 * @returns {object|null} the tree, or null when the key is malformed (keys
 *   come from this program, so only a damaged saved state can produce one)
 */
function readNode(key) {
  try {
    return parseCanonicalKey(key);
  } catch {
    return null;
  }
}

/**
 * The intersection of two expressions.
 * @param {object} first - set-expression node
 * @param {object} second - set-expression node
 * @returns {object} INTERSECT node
 */
function intersectNodes(first, second) {
  return { type: 'INTERSECT', args: [first, second] };
}

/**
 * Reads the stated facts of a context.
 * @param {Map<string, number>} knownProb - canonical key to probability
 * @param {Set<string>} atoms - collects the event names met
 * @returns {Array<{node: object, value: number}>} facts
 */
function readFacts(knownProb, atoms) {
  const facts = [];
  for (const [key, value] of knownProb) {
    const node = readNode(key);
    if (node) {
      facts.push({ node, value });
      collectAtoms(node, atoms);
    }
  }
  return facts;
}

/**
 * Reads the exclusive pairs of a context.
 * @param {Iterable<string>} pairKeys - keys made by pairKey
 * @param {Set<string>} atoms - collects the event names met
 * @returns {Array<Array<object>>} pairs of expressions
 */
function readMutexPairs(pairKeys, atoms) {
  const pairs = [];
  for (const pairText of pairKeys) {
    const [firstKey, secondKey] = pairText.split(' ~ ');
    const first = readNode(firstKey);
    const second = readNode(secondKey);
    if (first && second) {
      pairs.push([first, second]);
      collectAtoms(first, atoms);
      collectAtoms(second, atoms);
    }
  }
  return pairs;
}

/**
 * Reads the independent groups of a context.
 * @param {Iterable<Set<string>>} groups - groups of canonical keys
 * @param {Set<string>} atoms - collects the event names met
 * @returns {Array<Array<object>>} groups of expressions
 */
function readGroups(groups, atoms) {
  const readable = [];
  for (const group of groups) {
    const nodes = [...group].map(readNode);
    if (nodes.every(Boolean)) {
      nodes.forEach((node) => collectAtoms(node, atoms));
      readable.push(nodes);
    }
  }
  return readable;
}

/**
 * Collects everything a context states: facts, exclusive pairs, independent
 * groups, partitions, and every event name involved.
 * @param {object} ctx - context
 * @param {Array<string>} extraAtoms - event names to include anyway
 * @returns {object} facts, mutexPairs, groups, partitions, atoms
 */
function readContext(ctx, extraAtoms) {
  const atoms = new Set(extraAtoms || []);
  const facts = readFacts(ctx.knownProb, atoms);
  const mutexPairs = readMutexPairs(ctx.mutexPairs || [], atoms);
  const groups = readGroups(ctx.independentGroups || [], atoms);
  const partitions = partitionsOf(ctx).map((part) => part.map(atomNode));
  partitions.flat().forEach((member) => atoms.add(member.name));
  return { facts, mutexPairs, groups, partitions, atoms };
}

/**
 * Adds one equation per stated fact (a conditional fact becomes
 * P(E and F) - c P(F) = 0).
 * @param {LinearSystem} system - system to extend
 * @param {RegionSpace} space - the regions
 * @param {Array<{node: object, value: number}>} facts - stated facts
 * @returns {void}
 */
function addFactRows(system, space, facts) {
  for (const { node, value } of facts) {
    const label = factLabel(node, value);
    if (node.type === 'COND') {
      const numerator = space.indicator(intersectNodes(node.arg, node.given));
      const denominator = space.indicator(node.given);
      const row = numerator.map((entry, index) => entry - value * denominator[index]);
      system.add(row, 0, { kind: 'cond', node: node.arg, given: node.given, value, label });
    } else {
      system.add(space.indicator(node), value, { kind: 'fact', node, value, label });
    }
  }
}

/**
 * Adds P(A and B) = 0 for every exclusive pair.
 * @param {LinearSystem} system - system to extend
 * @param {RegionSpace} space - the regions
 * @param {Array<Array<object>>} pairs - exclusive pairs
 * @returns {void}
 */
function addMutexRows(system, space, pairs) {
  for (const [first, second] of pairs) {
    const label = `${exprToText(first)} và ${exprToText(second)} xung khắc`;
    const row = space.indicator(intersectNodes(first, second));
    system.add(row, 0, { kind: 'mutex', first, second, label });
  }
}

/**
 * Adds, for every partition, pairwise disjointness and full coverage.
 * @param {LinearSystem} system - system to extend
 * @param {RegionSpace} space - the regions
 * @param {Array<Array<object>>} partitions - lists of ATOM nodes
 * @returns {void}
 */
function addPartitionRows(system, space, partitions) {
  for (const members of partitions) {
    const names = members.map((member) => member.name);
    const title = `{${names.join(', ')}}`;
    allPairs(members).forEach(([first, second]) => {
      const label = `${first.name} và ${second.name} không giao nhau (phân hoạch ${title})`;
      const row = space.indicator(intersectNodes(first, second));
      system.add(row, 0, { kind: 'partition', first, second, label });
    });
    const cover = { type: 'UNION', args: members };
    const label = `phân hoạch ${title} phủ kín không gian mẫu`;
    system.add(space.indicator(cover), 1, { kind: 'partition', cover, label });
  }
}

/**
 * Number of set bits of a mask.
 * @param {number} mask - non-negative integer
 * @returns {number} population count
 */
function countBits(mask) {
  let count = 0;
  for (let rest = mask; rest > 0; rest &= rest - 1) {
    count += 1;
  }
  return count;
}

/**
 * The subsets of one independent group that get a product equation.
 * @param {Array<object>} group - independent events
 * @returns {Array<{nodes: Array<object>, done: boolean}>} pending subsets
 */
function subsetCandidates(group) {
  const members = group.slice(0, MAX_INDEPENDENT_GROUP_SIZE);
  const largest = members.length <= FULL_INDEPENDENCE_MAX_SETS
    ? members.length
    : LARGE_GROUP_SUBSET_SIZE;
  const candidates = [];
  for (let mask = MIN_SUBSET_MASK; mask < 2 ** members.length; mask += 1) {
    const size = countBits(mask);
    if (size >= 2 && size <= largest) {
      candidates.push({ nodes: selectByMask(members, mask), done: false });
    }
  }
  return candidates;
}

/**
 * Every subset (of two or more members) of each independent group whose
 * product equation is worth adding. Mutual independence of g sets means
 * 2^g - g - 1 product equations, and dense elimination over that many rows is
 * quadratic in 2^g: seconds at g = 10. Past FULL_INDEPENDENCE_MAX_SETS only
 * pairs and triples are expanded; the rule-based solver handles big groups by
 * formula, so only the reverse inference from such a group gets weaker.
 * @param {Array<Array<object>>} groups - independent groups
 * @returns {Array<{nodes: Array<object>, done: boolean}>} pending subsets
 */
function independenceCandidates(groups) {
  return groups.flatMap(subsetCandidates);
}

/**
 * Adds the equation for one independent subset once enough of its members
 * are known. Mutually independent sets stay independent of any event built
 * from the others, so P(K and U) = P(K) P(U), where K is the known members
 * (their product c is a number) and U the intersection of those still
 * unknown. That is linear: P(K and U) - c P(U) = 0, so the rest of the
 * system can pin the unknowns down (for instance from P(A or B)).
 * @param {LinearSystem} system - system to extend
 * @param {RegionSpace} space - the regions
 * @param {{nodes: Array<object>}} candidate - an independent subset
 * @param {Function} memberValue - node to known probability or null
 * @returns {boolean} true when an equation was added
 */
function addIndependenceRow(system, space, candidate, memberValue) {
  const values = candidate.nodes.map(memberValue);
  const unknown = candidate.nodes.filter((_, index) => values[index] === null);
  if (unknown.length === values.length) {
    return false;
  }
  const inter = intersectionOf(candidate.nodes);
  const names = candidate.nodes.map(exprToText).join(', ');
  const label = `${names} độc lập: P(giao) = tích các xác suất`;
  const known = values.filter((value) => value !== null);
  const factor = known.reduce((product, value) => product * value, 1);
  if (unknown.length === 0) {
    system.add(space.indicator(inter), factor, { kind: 'indep', inter, factor, label });
    return true;
  }
  const rest = intersectionOf(unknown);
  const numerator = space.indicator(inter);
  const denominator = space.indicator(rest);
  const row = numerator.map((entry, index) => entry - factor * denominator[index]);
  system.add(row, 0, { kind: 'indep', inter, factor, rest, label });
  return true;
}

/**
 * Independence is a product, so it only becomes linear once some factors are
 * known; keep adding equations as more of them become determined.
 * @param {LinearSystem} system - system to extend
 * @param {RegionSpace} space - the regions
 * @param {Array<Array<object>>} groups - independent groups
 * @returns {void}
 */
function addIndependenceRows(system, space, groups) {
  const pending = independenceCandidates(groups);
  const memo = new Map();
  const memberValue = (node) => {
    const key = canonicalKey(flatten(node));
    if (!memo.has(key)) {
      const determination = system.determine(space.indicator(node));
      memo.set(key, determination ? determination.value : null);
    }
    return memo.get(key);
  };
  let progress = true;
  while (progress) {
    const open = pending.filter((candidate) => !candidate.done);
    const added = open.filter(
      (candidate) => addIndependenceRow(system, space, candidate, memberValue),
    );
    added.forEach((candidate) => {
      candidate.done = true;
    });
    progress = added.length > 0;
  }
}

/**
 * Builds the system of a context.
 * @param {RegionSpace} space - the regions
 * @param {object} parts - result of readContext
 * @returns {LinearSystem} the reduced system
 */
function assembleSystem(space, parts) {
  const system = new LinearSystem(space.regionCount);
  const total = new Float64Array(space.regionCount).fill(1);
  system.add(total, 1, { kind: 'norm', label: 'tổng xác suất của mọi vùng bằng 1' });
  addFactRows(system, space, parts.facts);
  addMutexRows(system, space, parts.mutexPairs);
  addPartitionRows(system, space, parts.partitions);
  addIndependenceRows(system, space, parts.groups);
  return system;
}

/**
 * Labels of the original equations a combination uses (normalisation aside).
 * @param {LinearSystem} system - the system
 * @param {Array<number>} combination - coefficient per original equation
 * @returns {Array<string>} labels
 */
function usedLabels(system, combination) {
  const labels = [];
  combination.forEach((coefficient, position) => {
    const meta = system.origin[position];
    if (Math.abs(coefficient) > LINEAR_TOLERANCE && meta.kind !== 'norm') {
      labels.push(meta.label);
    }
  });
  return labels;
}

/**
 * The problem report for an equation that reduced to 0 = c.
 * @param {LinearSystem} system - the system
 * @returns {object|null} problem, or null when there is no such conflict
 */
function conflictProblem(system) {
  if (!system.conflict) {
    return null;
  }
  const others = system.conflict.involved
    .filter((meta) => meta.kind !== 'norm')
    .map((meta) => meta.label);
  const against = others.length ? others.join('; ') : 'điều kiện tổng xác suất bằng 1';
  return {
    kind: 'inconsistent',
    text: `Giả thiết "${system.conflict.meta.label}" mâu thuẫn với ${against}.`,
  };
}

/**
 * The problem report for a region forced below 0 or above 1.
 * @param {LinearSystem} system - the system
 * @param {Array<string>} names - event names
 * @returns {object|null} problem, or null when every region is plausible
 */
function regionProblem(system, names) {
  for (const region of system.determinedRegions()) {
    const isNegative = region.value < -DETERMINATION_TOLERANCE;
    const isOver = region.value > 1 + DETERMINATION_TOLERANCE;
    if (isNegative || isOver) {
      const used = usedLabels(system, region.comb);
      const adjective = isNegative ? 'âm' : 'lớn hơn 1';
      const source = used.length ? ` — từ: ${used.join('; ')}` : '';
      return {
        kind: isNegative ? 'negative' : 'over',
        text: `Với các giả thiết này, vùng ${regionLabel(names, region.mask)} có xác suất `
          + `${adjective} (${fmtNum(region.value)})${source}.`,
      };
    }
  }
  return null;
}

/**
 * The problem report for facts with no non-negative solution (linear
 * programming; small models only).
 * @param {LinearSystem} system - the system
 * @returns {object|null} problem, or null when feasible or undecided
 */
function infeasibleProblem(system) {
  const isSmall = system.N <= LP_FEASIBILITY_MAX_REGIONS
    && system.rows.length <= LP_FEASIBILITY_MAX_REGIONS;
  if (!isSmall || lpFeasibility(system.rows, system.N) !== false) {
    return null;
  }
  return {
    kind: 'infeasible',
    text: 'Các giả thiết không thể cùng đúng: không có cách gán xác suất không âm cho '
      + 'các vùng sao cho thỏa mãn đồng thời tất cả (kiểm tra bằng quy hoạch tuyến tính). '
      + 'Hãy kiểm tra lại các giá trị đã nhập.',
  };
}

/**
 * The linear model of a context: answers valueOf(event) and bounds(event), and
 * reports `problem` when the facts cannot all hold.
 */
class LinearModel {
  /**
   * @param {RegionSpace} space - the regions
   * @param {LinearSystem} system - the reduced system
   */
  constructor(space, system) {
    this.space = space;
    this.names = space.names;
    this.idx = space.indexByName;
    this.N = space.regionCount;
    this.regionCount = space.regionCount;
    this.sys = system;
    this.origin = system.origin;
    this.rangeCache = new Map();
    this.problem = conflictProblem(system)
      || regionProblem(system, space.names)
      || infeasibleProblem(system);
  }

  /**
   * The exact range of an event's probability given the facts (linear
   * programming; only for small models).
   * @param {object} node - set-expression node
   * @returns {{min: number, max: number}|null} range, or null when unavailable
   */
  bounds(node) {
    const simplified = flatten(node);
    const usable = !this.problem && this.regionCount <= LP_RANGE_MAX_REGIONS
      && this.space.covers(simplified);
    if (!usable) {
      return null;
    }
    const key = canonicalKey(simplified);
    if (!this.rangeCache.has(key)) {
      const indicator = this.space.indicator(simplified);
      this.rangeCache.set(key, lpRange(this.sys.rows, this.N, indicator));
    }
    return this.rangeCache.get(key);
  }

  /**
   * P(event) when the facts determine it.
   * @param {object} node - set-expression node
   * @returns {{value: number, comb: (Array|null), byBounds: (boolean|undefined)}|null}
   *   value with the combination of equations that gives it (comb is null when
   *   it follows only from non-negativity), or null when undetermined
   */
  valueOf(node) {
    const simplified = flatten(node);
    if (!this.space.covers(simplified)) {
      return null;
    }
    const exact = this.sys.determine(this.space.indicator(simplified));
    if (exact) {
      return exact;
    }
    const range = this.bounds(simplified);
    if (range && range.max - range.min <= RANGE_TOLERANCE) {
      return { value: range.min, comb: null, byBounds: true };
    }
    return null;
  }
}

/**
 * Builds the linear model of a context.
 * @param {object} ctx - context: knownProb, independentGroups, mutexPairs,
 *   partitions
 * @param {Array<string>} extraAtoms - event names to include even if no fact
 *   mentions them
 * @returns {LinearModel|null} the model, or null when there are no events or
 *   more than MAX_LINEAR_ATOMS (a 2^n table would be too large)
 */
function buildLinearModel(ctx, extraAtoms) {
  const parts = readContext(ctx, extraAtoms);
  const names = [...parts.atoms].sort();
  if (names.length === 0 || names.length > MAX_LINEAR_ATOMS) {
    return null;
  }
  const space = new RegionSpace(names);
  return new LinearModel(space, assembleSystem(space, parts));
}

/**
 * The equations a row stands for, as LaTeX.
 * @param {object} meta - row description
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX, or an empty string for the normalisation row
 */
function constraintLatex(meta, colorOf) {
  const prob = (node) => toProbLatex(node, colorOf);
  switch (meta.kind) {
    case 'fact':
      return `${prob(meta.node)} = ${fmtNum(meta.value)}`;
    case 'cond':
      return `${prob(intersectNodes(meta.node, meta.given))} = `
        + `${fmtNum(meta.value)} \\cdot ${prob(meta.given)}`;
    case 'mutex':
    case 'partition':
      return meta.cover
        ? `${prob(meta.cover)} = 1`
        : `${prob(intersectNodes(meta.first || meta.node, meta.second || meta.given))} = 0`;
    case 'indep':
      return meta.rest
        ? `${prob(meta.inter)} = ${fmtNum(meta.factor)} \\cdot ${prob(meta.rest)}`
        : `${prob(meta.inter)} = ${fmtNum(meta.factor)}`;
    default:
      return '';
  }
}

/**
 * The original equations a determination uses, with their coefficients.
 * @param {LinearModel} model - the model
 * @param {{comb: Array<number>}} determination - from valueOf
 * @returns {Array<{coef: number, meta: object}>} terms
 */
function termsOf(model, determination) {
  const terms = [];
  determination.comb.forEach((coefficient, position) => {
    if (Math.abs(coefficient) > LINEAR_TOLERANCE) {
      terms.push({ coef: coefficient, meta: model.origin[position] });
    }
  });
  return terms;
}

/**
 * The sign text between terms of a sum.
 * @param {number} coefficient - the term's coefficient
 * @param {boolean} isFirst - whether it opens the sum
 * @returns {string} '', '-', ' + ' or ' - '
 */
function signOf(coefficient, isFirst) {
  if (isFirst) {
    return coefficient < 0 ? '-' : '';
  }
  return coefficient < 0 ? ' - ' : ' + ';
}

/**
 * One term of a derivation: its symbolic and numeric text.
 * @param {{coef: number, meta: object}} term - equation and coefficient
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {{symbolic: string, numeric: string}} texts
 */
function plainTerm(term, colorOf) {
  const size = Math.abs(term.coef);
  const isUnit = Math.abs(size - 1) < LINEAR_TOLERANCE;
  const factor = isUnit ? '' : `${fmtNum(size)} \\cdot `;
  if (term.meta.kind === 'norm') {
    return { symbolic: isUnit ? '1' : fmtNum(size), numeric: isUnit ? '1' : fmtNum(size) };
  }
  const probability = toProbLatex(term.meta.node, colorOf);
  return {
    symbolic: factor + probability,
    numeric: factor + fmtNum(term.meta.value),
  };
}

/**
 * "P(A and B) = P(A) + P(B) - P(A or B) = 0.5 + 0.6 - 0.8 = 0.3" when only
 * plain facts are involved.
 * @param {Array<object>} terms - equations used, with their coefficients
 * @param {string} lhs - LaTeX of the quantity
 * @param {number} value - its value
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {string} LaTeX
 */
function plainDerivation(terms, lhs, value, colorOf) {
  let symbolic = '';
  let numeric = '';
  terms.forEach((term, index) => {
    const sign = signOf(term.coef, index === 0);
    const parts = plainTerm(term, colorOf);
    symbolic += sign + parts.symbolic;
    numeric += sign + parts.numeric;
  });
  return `${lhs} = ${symbolic} = ${numeric} = ${fmtNum(value)}`;
}

/**
 * The equations a determination rests on, as LaTeX lines.
 * @param {Array<object>} metas - descriptions of the rows used
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {Array<string>} LaTeX lines
 */
function constraintLines(metas, colorOf) {
  return metas
    .filter((meta) => meta.kind !== 'norm')
    .slice(0, MAX_LISTED_CONSTRAINTS)
    .map((meta) => constraintLatex(meta, colorOf))
    .filter(Boolean);
}

/**
 * Explains a determined value: a short formula chain when only plain facts
 * are involved, otherwise the value together with the equations it rests on.
 * @param {LinearModel} model - the model
 * @param {object} node - the event
 * @param {{value: number, comb: (Array|null)}} determination - from valueOf
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {{eq: string, note: string, lines: Array<string>}} step content
 */
function describeDetermination(model, node, determination, colorOf) {
  const lhs = toProbLatex(node, colorOf);
  if (determination.comb === null) {
    return {
      eq: `${lhs} = ${fmtNum(determination.value)}`,
      note: NONNEGATIVE_NOTE,
      lines: constraintLines(model.origin, colorOf),
    };
  }
  const terms = termsOf(model, determination);
  const isPlain = terms.length > 0
    && terms.every((term) => term.meta.kind === 'fact' || term.meta.kind === 'norm');
  if (isPlain) {
    return {
      eq: plainDerivation(terms, lhs, determination.value, colorOf),
      note: '',
      lines: [],
    };
  }
  const metas = terms.map((term) => term.meta);
  return {
    eq: `${lhs} = ${fmtNum(determination.value)}`,
    note: terms.length ? 'Các phương trình đã dùng:' : '',
    lines: constraintLines(metas, colorOf),
  };
}

/**
 * A solution step produced by the linear model, tagged so the engine can tell
 * which method produced a solution.
 * @param {{eq: string, note: string, lines: Array<string>}} content - step text
 * @returns {object} step
 */
function linearStep(content) {
  return {
    rule: LINEAR_RULE,
    eq: content.eq,
    note: content.note,
    lines: content.lines,
    linear: true,
  };
}

/**
 * Steps for a conditional probability: numerator, denominator, then the
 * definition.
 * @param {LinearModel} model - the model
 * @param {object} node - COND node
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {{numeric: number, steps: Array}|null} derivation, or null
 */
function explainConditional(model, node, colorOf) {
  const overlap = flatten(intersectNodes(node.arg, node.given));
  const numerator = model.valueOf(overlap);
  const denominator = model.valueOf(node.given);
  if (!numerator || !denominator || denominator.value <= ZERO_DENOMINATOR_LIMIT) {
    return null;
  }
  const value = numerator.value / denominator.value;
  const event = toLatex(node.arg, colorOf);
  const given = toLatex(node.given, colorOf);
  const definition = `P\\left(${event} \\mid ${given}\\right) = `
    + `\\dfrac{${toProbLatex(overlap, colorOf)}}{${toProbLatex(node.given, colorOf)}}`
    + ` = \\dfrac{${fmtNum(numerator.value)}}{${fmtNum(denominator.value)}} = ${fmtNum(value)}`;
  return {
    numeric: value,
    steps: [
      linearStep(describeDetermination(model, overlap, numerator, colorOf)),
      linearStep(describeDetermination(model, node.given, denominator, colorOf)),
      { rule: 'Định nghĩa xác suất có điều kiện', eq: definition, linear: true },
    ],
  };
}

/**
 * Steps for a query the rule-based solver could not close, derived from the
 * linear model.
 * @param {object} node - simplified query node
 * @param {LinearModel} model - the model
 * @param {Function|null} colorOf - maps an event name to a colour, or null
 * @returns {{numeric: number, steps: Array}|null} derivation, or null when the
 *   facts do not determine the query
 */
function explainViaLinear(node, model, colorOf) {
  if (node.type === 'COND') {
    return explainConditional(model, node, colorOf);
  }
  const determination = model.valueOf(node);
  if (!determination) {
    return null;
  }
  const content = describeDetermination(model, node, determination, colorOf);
  return { numeric: determination.value, steps: [linearStep(content)] };
}
