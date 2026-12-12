const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModules } = require('./helpers/load');
const M = loadModules();
const { makeExercise, exerciseContext, gradeAnswer, answerMatches, describeAnswer, EXERCISE_KINDS, solveQuery, parseQuery, flatten, findContextProblem,
  parseFractionText: Qparse, decimalExpansion: Qdecimal, fractionToNumber: Qnum, makeFraction: Qn } = M;

const exact = (answerExact) => ({ answerExact });                    // a minimal exercise for grading tests
const verdict = (ex, text) => gradeAnswer(ex, text).verdict;

test('the reported near misses are NOT accepted (they used to be, within ±0.0015)', () => {
  // answer 0.15 = 3/20
  assert.equal(verdict(exact('3/20'), '15/101'), 'close');
  assert.equal(verdict(exact('3/20'), '0.1511'), 'close');
  // answer 0.8 = 4/5: 40000/50001 is an exact fraction, and not 4/5
  assert.equal(verdict(exact('4/5'), '40000/50001'), 'close');
  // answer 0.06 = 3/50
  assert.equal(verdict(exact('3/50'), '6.1/100'), 'close');
  // answer 8/19 = 0.42105263...: 7 decimals written, but not the right 7 decimals
  assert.equal(verdict(exact('8/19'), '0.4210055'), 'close');
  for (const [ans, typed] of [['3/20', '15/101'], ['3/20', '0.1511'], ['4/5', '40000/50001'], ['3/50', '6.1/100'], ['8/19', '0.4210055']]) {
    assert.equal(answerMatches(exact(ans), typed), false, `${typed} for ${ans}`);
  }
});

test('equivalent ways of writing the same exact value are accepted', () => {
  const ex = exact('3/20');
  for (const t of ['3/20', '6/40', '0.15', '0,15', '0.150', '0.15000000', '15%', '15.0%', ' 0.15 ', '.15', '1.5/10', '150/1000']) {
    assert.equal(verdict(ex, t), 'correct', t);
  }
  assert.equal(verdict(exact('1'), '1'), 'correct');
  assert.equal(verdict(exact('1'), '100%'), 'correct');
  assert.equal(verdict(exact('0'), '0.000'), 'correct');
});

test('an infinite decimal: fractions or a CORRECT rounding with >= 3 places, never a coarse or sloppy one', () => {
  const ex = exact('2/3');
  for (const t of ['2/3', '4/6', '0.667', '0.6667', '0.666667', '0,66667', '66.67%', '0.666666666667']) {assert.equal(verdict(ex, t), 'correct', t);}
  assert.equal(verdict(ex, '0.67'), 'precision', 'right rounding, too few places');
  assert.equal(verdict(ex, '0.7'), 'precision');
  assert.equal(verdict(ex, '0.666'), 'truncated', 'cut off, not rounded');
  assert.equal(verdict(ex, '0.6666'), 'truncated');
  assert.equal(verdict(ex, '0.668'), 'close');
  assert.equal(verdict(ex, '0.66'), 'close');
  assert.equal(verdict(ex, '0.9'), 'wrong');
  assert.equal(verdict(ex, '2/3.01'), 'close');
});

test('a terminating answer with many places may be rounded to >= 3 places, but only correctly', () => {
  const ex = exact('27/64');                                         // 0.421875
  for (const t of ['27/64', '0.421875', '0.4219', '0.42188', '0.422']) {assert.equal(verdict(ex, t), 'correct', t);}
  assert.equal(verdict(ex, '0.4218'), 'truncated');
  assert.equal(verdict(ex, '0.4210055'), 'close');
  assert.equal(verdict(ex, '0.42'), 'precision', '0.42 is the right 2-place rounding, but 2 places is too coarse for a number that long');
  assert.equal(verdict(ex, '0.43'), 'close');
});

test('unparseable or impossible input is reported, not graded', () => {
  const ex = exact('3/20');
  for (const t of ['', 'abc', '1/0', '0.15x', '-0.15', '1/2/3', '0..15', '15 %%', '0.15 0.16', 'x'.repeat(60)]) {assert.equal(verdict(ex, t), 'invalid', JSON.stringify(t));}
});

test('the answer is shown exactly: terminating as decimal with its fraction, otherwise fraction with an approximation', () => {
  assert.equal(describeAnswer(exact('3/20')), '0.15 (= 3/20)');
  assert.equal(describeAnswer(exact('2/3')), '2/3 ≈ 0.666667');
  assert.equal(describeAnswer(exact('1')), '1');
});

test('generator is deterministic per seed and varies across seeds', () => {
  const a = makeExercise(42, 'pie3'), b = makeExercise(42, 'pie3'), c = makeExercise(43, 'pie3');
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.facts, c.facts);
});

test('every kind, many seeds: facts consistent, exact answer agrees with the solver, and the exact answer itself grades as correct', () => {
  for (const kind of EXERCISE_KINDS) {
    for (let seed = 1; seed <= 150; seed++) {
      const ex = makeExercise(seed, kind);
      const ctx = exerciseContext(ex);
      assert.equal(findContextProblem(ctx), null, `${kind} #${seed}: ${JSON.stringify(ex.facts)}`);
      const out = solveQuery(flatten(parseQuery(ex.question).arg), ctx, null);
      assert.ok(out.numeric != null, `${kind} #${seed}: unresolved ${ex.question} from ${JSON.stringify(ex.facts)}`);
      assert.ok(Math.abs(out.numeric - ex.answer) < 1e-9, `${kind} #${seed}: ${ex.question} solver ${out.numeric} vs exact ${ex.answerExact}`);
      assert.equal(verdict(ex, ex.answerExact), 'correct');
      const dec = Qdecimal(Qparse(ex.answerExact));
      if (dec !== null && dec.split('.')[1] && dec.split('.')[1].length >= 1) {assert.equal(verdict(ex, dec), 'correct');}
      // anything off is wrong, however close. A correct k-place rounding can differ from the truth by at most
      // 0.5 * 10^-k, so a value 0.001 away can never be one (k >= 3); and a fraction one numerator away is a different number
      const q = Qparse(ex.answerExact);
      const off = Qnum(q) + 0.001;
      assert.notEqual(verdict(ex, off.toFixed(6)), 'correct', `${kind} #${seed}: ${off.toFixed(6)} accepted for ${ex.answerExact}`);
      assert.notEqual(verdict(ex, `${q.numerator + 1n}/${q.denominator}`), 'correct');
    }
  }
});

test('textbook kinds are solved with a worked derivation, not just the linear fallback', () => {
  for (const kind of ['pie2', 'pie3', 'conditional', 'totalPair', 'bayesPair', 'totalPartition', 'bayesPartition', 'independent', 'independentInverse', 'exclusive']) {
    let viaRule = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const ex = makeExercise(seed, kind);
      const out = solveQuery(flatten(parseQuery(ex.question).arg), exerciseContext(ex), null);
      if (out.via === 'rule' && out.steps.length) {viaRule++;}
    }
    assert.ok(viaRule >= 36, `${kind}: only ${viaRule}/40 solved with a rule-based derivation`);
  }
});

test('word problems: every exercise has a story whose numbers are exactly the facts it states', () => {
  for (const kind of EXERCISE_KINDS) {
    for (let seed = 1; seed <= 60; seed++) {
      const ex = makeExercise(seed, kind);
      assert.ok(ex.story && ex.story.events.length >= 2 && ex.story.lines.length >= 1 && ex.story.ask, `${kind} #${seed}`);
      const text = ex.story.lines.join(' ');
      const percents = [...text.matchAll(/(\d+(?:\.\d+)?)%/g)].map(m => Number(m[1]) / 100);
      // every fact value (or its complement, when a story says "đạt" for "lỗi") must be quoted in the story
      for (const [, v] of ex.facts) {
        const value = Number(v);
        assert.ok(percents.some(p => Math.abs(p - value) < 1e-9 || Math.abs(p - (1 - value)) < 1e-9), `${kind} #${seed}: ${v} not in story: ${text}`);
      }
      assert.doesNotMatch(text + ex.story.ask, /undefined|NaN|null/);
    }
  }
});
