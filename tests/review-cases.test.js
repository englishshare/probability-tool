/**
 * The adversarial scenarios TC01-TC19 of the third review. Where the review's
 * expectation needed interpreting, the comment above the test says how.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModules } = require('./helpers/load');

const modules = loadModules();
const {
  parseQuery, parseExpression, flatten, canonicalKey, solveQuery,
  findContextProblem, buildLinearModel, bestFraction, tokenize, pairKey,
} = modules;

const NUMERIC_TOLERANCE = 1e-9;

/**
 * Parses an expression and returns its canonical key.
 * @param {string} text - expression
 * @returns {string} canonical key
 */
function keyOf(text) {
  return canonicalKey(flatten(parseExpression(text)));
}

/**
 * Builds a context from [expression, probability] pairs.
 * @param {Array<Array>} facts - pairs of expression text and probability
 * @param {object} [extra] - declarations to add (groups, pairs, partitions)
 * @returns {object} context
 */
function contextOf(facts, extra) {
  const knownProb = new Map(facts.map(([text, value]) => [keyOf(text), value]));
  return {
    knownProb,
    independentGroups: [],
    mutexPairs: new Set(),
    partitions: [],
    partition: null,
    ...extra,
  };
}

/**
 * Solves P(...) typed as text, passing the tree as typed so law steps appear.
 * @param {string} query - text such as "P(A U B)"
 * @param {object} ctx - context
 * @returns {object} the engine's answer
 */
function solve(query, ctx) {
  return solveQuery(parseQuery(query).arg, ctx, null);
}

/**
 * Asserts two numbers are equal up to a small tolerance.
 * @param {number} actual - computed value
 * @param {number} expected - expected value
 * @param {number} [tolerance] - allowed difference
 * @returns {void}
 */
function assertNear(actual, expected, tolerance = NUMERIC_TOLERANCE) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} is not ${expected}`);
}

test("TC01 tautology: P(A U A') = 1 with no facts, shown as a step", () => {
  const answer = solve("P(A U A')", contextOf([]));
  assertNear(answer.numeric, 1);
  assert.equal(answer.via, 'rule');
  assert.match(answer.steps[0].rule, /phần bù/i);
});

test("TC02 contradiction: P(A n A') = 0 with no facts", () => {
  const answer = solve("P(A n A')", contextOf([]));
  assertNear(answer.numeric, 0);
  assert.equal(answer.via, 'rule');
  assert.ok(answer.steps.length >= 1);
});

test('TC03 absorption: P(A) = 0.4 gives P(A U (A n B)) = 0.4 with B unknown', () => {
  const answer = solve('P(A U (A n B))', contextOf([['A', 0.4]]));
  assertNear(answer.numeric, 0.4);
  assert.equal(answer.via, 'rule');
  assert.ok(answer.steps.some((step) => /hấp thụ/i.test(step.rule)));
  assertNear(solve('P(A n (A U B))', contextOf([['A', 0.4]])).numeric, 0.4);
});

test("TC04 De Morgan: P(A'n B') = 0.25 gives P(A U B) = 0.75 by rule", () => {
  const ctx = contextOf([["A' n B'", 0.25]]);
  const answer = solve('P(A U B)', ctx);
  assertNear(answer.numeric, 0.75);
  assert.equal(answer.via, 'rule');
  assert.equal(keyOf("(A U B)'"), keyOf("A' n B'"));
  assert.equal(keyOf("(A n B)'"), keyOf("A' U B'"));
  assertNear(solve("P((A U B)')", ctx).numeric, 0.25);
});

test('TC05 C independent of the pair (A n B): the pair probability is found backwards', () => {
  const facts = [['A', 0.5], ['B', 0.6], ['A U B', 0.8], ['C', 0.5]];
  const pairGroup = new Set([keyOf('C'), keyOf('A n B')]);
  const ctx = contextOf(facts, { independentGroups: [pairGroup] });
  assertNear(solve('P(A n B n C)', ctx).numeric, 0.15);
  const mutual = contextOf(facts, { independentGroups: [new Set(['A', 'B', 'C'])] });
  const direct = solve('P(A n B n C)', mutual);
  assertNear(direct.numeric, 0.15);
  assert.equal(direct.via, 'rule');
});

test('hybrid derivation keeps the rule steps and uses the linear model only for stuck nodes', () => {
  const facts = [['A', 0.5], ['B', 0.6], ['A U B', 0.8], ['C', 0.5]];
  const pairGroup = new Set([keyOf('C'), keyOf('A n B')]);
  const ctx = contextOf(facts, { independentGroups: [pairGroup] });
  const answer = solve('P((A n B) U C)', ctx);
  assertNear(answer.numeric, 0.3 + 0.5 - 0.15);
  assert.equal(answer.via, 'hybrid');
  const rules = answer.steps.map((step) => step.rule);
  assert.ok(rules.some((rule) => /bù trừ/i.test(rule)), rules.join(' | '));
  assert.ok(rules.some((rule) => /hệ phương trình/i.test(rule)), rules.join(' | '));
});

test('TC06 Frechet lower bound: P(A)=0.7, P(B)=0.8, then P(A n B)=0.4 is refused', () => {
  assert.equal(findContextProblem(contextOf([['A', 0.7], ['B', 0.8]])), null);
  const problem = findContextProblem(contextOf([['A', 0.7], ['B', 0.8], ['A n B', 0.4]]));
  assert.match(problem, /âm/);
  const atBound = contextOf([['A', 0.7], ['B', 0.8], ['A n B', 0.5]]);
  assert.equal(findContextProblem(atBound), null);
});

test('TC07 three pairwise-disjoint events of 0.4 each are infeasible (only LP sees it)', () => {
  const ctx = contextOf([["A n B'", 0.4], ["B n C'", 0.4], ["C n A'", 0.4]]);
  const model = buildLinearModel(ctx, ['A', 'B', 'C']);
  assert.equal(model.problem.kind, 'infeasible');
  assert.match(findContextProblem(ctx), /không thể cùng đúng/);
  const smaller = contextOf([["A n B'", 0.3], ["B n C'", 0.3], ["C n A'", 0.3]]);
  assert.equal(findContextProblem(smaller), null);
});

test('TC08 a conditional on a zero-probability event is undefined, not NaN', () => {
  const answer = solve('P(A|B)', contextOf([['B', 0]]));
  assert.equal(answer.numeric, null);
  assert.match(answer.undefinedReason, /bằng 0/);
  const both = solve('P(A|B)', contextOf([['A n B', 0], ['B', 0]]));
  assert.equal(both.numeric, null);
  assert.match(both.undefinedReason, /P\(B\) = 0/);
});

test('TC09 a conditional fact about a zero-probability event is accepted (0 = 0)', () => {
  const ctx = contextOf([['B', 0], ['A', 0.5], ['A|B', 0.8]]);
  assert.equal(findContextProblem(ctx), null);
});

test("TC10 independence carries to complements: P(A'n B') = 0.3", () => {
  const ctx = contextOf([['A', 0.4], ['B', 0.5]], {
    independentGroups: [new Set(['A', 'B'])],
  });
  const answer = solve("P(A' n B')", ctx);
  assertNear(answer.numeric, 0.3);
  assert.equal(answer.via, 'rule');
  assertNear(solve("P(A n B')", ctx).numeric, 0.2);
});

test('TC11 independent inverse with P(A) = 1 cannot divide by zero', () => {
  const ctx = contextOf([['A', 1], ['A U B', 1]], {
    independentGroups: [new Set(['A', 'B'])],
  });
  assert.equal(solve('P(B)', ctx).numeric, null);
});

test('TC12 two partitions at once: P(B2 n C2) = 0.3 (needs linear programming)', () => {
  const ctx = contextOf([['B1', 0.3], ['C1', 0.6], ['B1 n C1', 0.2]], {
    partitions: [['B1', 'B2'], ['C1', 'C2']],
  });
  assertNear(solve('P(B2 n C2)', ctx).numeric, 0.3);
});

test('linear programming gives the exact range of an undetermined probability', () => {
  const ctx = contextOf([['A', 0.7], ['B', 0.8]]);
  const model = buildLinearModel(ctx, ['A', 'B']);
  const range = model.bounds(flatten(parseExpression('A n B')));
  assertNear(range.min, 0.5);
  assertNear(range.max, 0.7);
  const union = model.bounds(flatten(parseExpression('A U B')));
  assertNear(union.min, 0.8);
  assertNear(union.max, 1);
});

test('TC13 repeating decimals: 1/3 + 1/7 exclusive = 10/21 exactly', () => {
  const ctx = contextOf([['A', 1 / 3], ['B', 1 / 7]], {
    mutexPairs: new Set([pairKey('A', 'B')]),
  });
  const answer = solve('P(A U B)', ctx);
  assertNear(answer.numeric, 10 / 21, 1e-12);
  const fraction = bestFraction(answer.numeric);
  assert.deepEqual([fraction.p, fraction.q, fraction.exact], [10, 21, true]);
});

test('TC14 floating point: 0.1 + 0.2 exclusive, then P(A U B) = 0.3 is no contradiction', () => {
  const ctx = contextOf([['A', 0.1], ['B', 0.2], ['A U B', 0.3]], {
    mutexPairs: new Set([pairKey('A', 'B')]),
  });
  assert.equal(findContextProblem(ctx), null);
  assertNear(solve('P(A U B)', ctx).numeric, 0.3);
});

test('TC15 the letter N is an operator only between two operands', () => {
  assertNear(solve("P(N N N')", contextOf([])).numeric, 0);
  const kinds = tokenize('N U N1').map((token) => token.type);
  assert.deepEqual(kinds, ['ATOM', 'UNION', 'ATOM']);
  assert.equal(solve('P(N U N1)', contextOf([])).numeric, null);
});

test("TC16 implicit intersection with indices and complements: A'B1C'D2", () => {
  const implicit = flatten(parseExpression("A'B1C'D2"));
  assert.equal(canonicalKey(implicit), keyOf("A' n B1 n C' n D2"));
  assert.equal(implicit.args.length, 4);
});

test('TC17 operator precedence: A \\ B U C n D | E U F', () => {
  const node = flatten(parseQuery('P(A \\ B U C n D | E U F)').arg);
  assert.equal(node.type, 'COND');
  assert.equal(node.arg.type, 'UNION');
  assert.equal(node.given.type, 'UNION');
  assert.equal(canonicalKey(node.arg), keyOf("(A n B') U (C n D)"));
  assert.equal(canonicalKey(node.given), keyOf('E U F'));
});

test('TC18 a nested conditional P(A | B | C) is a syntax error', () => {
  assert.throws(() => parseQuery('P(A | B | C)'), /Lỗi cú pháp/);
  assert.throws(() => parseExpression('A | B | C'), /Lỗi cú pháp/);
});

test('TC19 thirteen independent sets: the linear model gives up, the rules still answer', () => {
  const names = 'ABCDEFGHIJKLM'.split('');
  const ctx = contextOf(names.map((name) => [name, 0.5]), {
    independentGroups: [new Set(names)],
  });
  assert.equal(buildLinearModel(ctx, ['A', 'B']), null);
  const answer = solve('P(A n B)', ctx);
  assertNear(answer.numeric, 0.25);
  assert.equal(answer.via, 'rule');
  assertNear(solve('P(A n B n C n D n E)', ctx).numeric, 1 / 32);
});
