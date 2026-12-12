/**
 * Practice: random exercises with a known answer.
 *
 * Every exercise starts from a joint distribution made of whole counts (so the
 * hypotheses can never contradict each other), reveals a few facts about it and
 * asks for something else. The answer is computed with exact rational
 * arithmetic, independently of the solver, so the generator doubles as a test:
 * the solver must reproduce each answer from the revealed facts alone.
 *
 * Depends on rational.js and engine.js / algebra.js / parser.js (to build the
 * context the solver reads).
 */
/* global makeFraction, addFractions, subtractFractions, multiplyFractions */
/* global divideFractions, fractionToNumber, fractionToText, decimalExpansion */
/* global parseQuery, flatten, canonicalKey, parseValueInput, pairKey, allPairs */

const EXERCISE_KINDS = [
  'pie2', 'pie3', 'conditional', 'inverse', 'independent', 'independentInverse',
  'exclusive', 'totalPair', 'bayesPair', 'totalPartition', 'bayesPartition',
];

const RNG_MULTIPLIER = 1664525;
const RNG_INCREMENT = 1013904223;
const RNG_MODULUS = 4294967296;
const PERCENT_SCALE = 100;
const TWO_SET_TOTAL = 20;
const THREE_SET_TOTAL = 40;
const TENTHS = 10;
const PROBABILITY_TENTHS_MIN = 1;
const PROBABILITY_TENTHS_MAX = 9;
const PRIOR_TENTHS_MIN = 2;
const PRIOR_TENTHS_MAX = 8;
const FIRST_BIT = 1;
const SECOND_BIT = 2;
const THIRD_BIT = 4;
const ROMAN_NUMERALS = ['I', 'II', 'III'];

const ONE = makeFraction(1);

/**
 * A seeded pseudo-random number generator.
 * @param {number} seed - any integer
 * @returns {Function} function returning numbers in [0, 1)
 */
function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, RNG_MULTIPLIER) + RNG_INCREMENT) >>> 0;
    return state / RNG_MODULUS;
  };
}

/**
 * A random integer in [low, high].
 * @param {Function} rng - random generator
 * @param {number} low - smallest value
 * @param {number} high - largest value
 * @returns {number} integer
 */
function randomInt(rng, low, high) {
  return low + Math.floor(rng() * (high - low + 1));
}

/**
 * One random element.
 * @param {Function} rng - random generator
 * @param {Array} choices - non-empty array
 * @returns {*} one of the choices
 */
function pickOne(rng, choices) {
  return choices[Math.floor(rng() * choices.length)];
}

/**
 * Splits a total into `parts` positive integers.
 * @param {Function} rng - random generator
 * @param {number} parts - number of parts, at least 2
 * @param {number} total - integer to split
 * @returns {Array<number>} positive integers summing to total
 */
function randomComposition(rng, parts, total) {
  const cuts = new Set();
  while (cuts.size < parts - 1) {
    cuts.add(randomInt(rng, 1, total - 1));
  }
  const edges = [0, ...[...cuts].sort((first, second) => first - second), total];
  return edges.slice(1).map((edge, index) => edge - edges[index]);
}

/**
 * Tells whether a region lies inside the first set.
 * @param {number} mask - region mask
 * @returns {boolean} true when bit 0 is set
 */
function inFirst(mask) {
  return (mask & FIRST_BIT) === FIRST_BIT;
}

/**
 * Tells whether a region lies inside the second set.
 * @param {number} mask - region mask
 * @returns {boolean} true when bit 1 is set
 */
function inSecond(mask) {
  return (mask & SECOND_BIT) === SECOND_BIT;
}

/**
 * Tells whether a region lies inside the third set.
 * @param {number} mask - region mask
 * @returns {boolean} true when bit 2 is set
 */
function inThird(mask) {
  return (mask & THIRD_BIT) === THIRD_BIT;
}

/**
 * Probability of the regions a predicate accepts.
 * @param {Array<number>} counts - outcomes per region (index = region mask)
 * @param {number} total - sum of the counts
 * @param {Function} predicate - region mask to boolean
 * @returns {object} fraction
 */
function regionFraction(counts, total, predicate) {
  const selected = counts.reduce(
    (sum, count, mask) => (predicate(mask) ? sum + count : sum),
    0,
  );
  return makeFraction(selected, total);
}

/**
 * A probability for the story text: 0.55 gives "55", 0.025 gives "2.5".
 * @param {object} fraction - a probability with a terminating expansion
 * @returns {string} the percentage without the percent sign
 */
function percentText(fraction) {
  const text = decimalExpansion(multiplyFractions(fraction, makeFraction(PERCENT_SCALE)));
  if (!text.includes('.')) {
    return text;
  }
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * A random probability that is a whole number of tenths.
 * @param {Function} rng - random generator
 * @param {number} low - smallest number of tenths
 * @param {number} high - largest number of tenths
 * @returns {object} fraction
 */
function randomTenths(rng, low, high) {
  return makeFraction(randomInt(rng, low, high), TENTHS);
}

/**
 * Collects the pieces of one exercise.
 */
class ExerciseBuilder {
  /**
   * @param {number} seed - the seed it was made from
   * @param {string} kind - the exercise kind
   */
  constructor(seed, kind) {
    this.exercise = {
      kind,
      seed,
      facts: [],
      partitions: [],
      indep: [],
      mutex: [],
      question: '',
      answerExact: '0',
      answer: 0,
      hint: '',
      story: null,
    };
  }

  /**
   * States a fact as an expression and its probability.
   * @param {string} expression - such as "A n B" or "A|B"
   * @param {object} probability - fraction with a terminating decimal expansion
   * @returns {void}
   */
  addFact(expression, probability) {
    this.exercise.facts.push([expression, decimalExpansion(probability)]);
  }

  /**
   * Sets the question and its exact answer.
   * @param {string} question - such as "P(A U B)"
   * @param {object} answer - fraction
   * @param {string} hint - which method to use
   * @returns {void}
   */
  setQuestion(question, answer, hint) {
    this.exercise.question = question;
    this.exercise.answerExact = fractionToText(answer);
    this.exercise.answer = fractionToNumber(answer);
    this.exercise.hint = hint;
  }

  /**
   * Sets the word-problem form of the exercise.
   * @param {Array<Array<string>>} events - [name, description] pairs
   * @param {Array<string>} lines - the statements of the problem
   * @param {string} ask - the question in words
   * @returns {void}
   */
  setStory(events, lines, ask) {
    this.exercise.story = { events, lines, ask };
  }
}

const SCHOOL_EVENTS = [
  ['A', 'học sinh học môn Toán nâng cao'],
  ['B', 'học sinh học môn Tin học nâng cao'],
];

/**
 * A random distribution over two sets, as fractions.
 * @param {Function} rng - random generator
 * @returns {object} a, b, both and either
 */
function twoSetProbabilities(rng) {
  const counts = randomComposition(rng, 4, TWO_SET_TOTAL);
  const fraction = (predicate) => regionFraction(counts, TWO_SET_TOTAL, predicate);
  return {
    a: fraction(inFirst),
    b: fraction(inSecond),
    both: fraction((mask) => inFirst(mask) && inSecond(mask)),
    either: fraction((mask) => inFirst(mask) || inSecond(mask)),
  };
}

/**
 * Builds an exercise: union or joint complement of two sets by inclusion-exclusion.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildTwoSetUnion(builder, rng) {
  const p = twoSetProbabilities(rng);
  builder.addFact('A', p.a);
  builder.addFact('B', p.b);
  builder.addFact('A n B', p.both);
  const asksUnion = rng() < 0.5;
  const question = asksUnion ? 'P(A U B)' : "P(A' n B')";
  const answer = asksUnion ? p.either : subtractFractions(ONE, p.either);
  builder.setQuestion(question, answer, 'Nguyên lý bù trừ và phần bù.');
  const ask = asksUnion
    ? 'Chọn ngẫu nhiên một học sinh. Tính xác suất em đó học ít nhất một trong hai môn.'
    : 'Chọn ngẫu nhiên một học sinh. Tính xác suất em đó không học môn nào.';
  builder.setStory(SCHOOL_EVENTS, [
    `Trong một khối lớp, ${percentText(p.a)}% học sinh học Toán nâng cao, `
      + `${percentText(p.b)}% học Tin học nâng cao và ${percentText(p.both)}% học cả hai môn.`,
  ], ask);
}

/**
 * Builds an exercise: a conditional probability from P(A) and P(A and B).
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildConditional(builder, rng) {
  const p = twoSetProbabilities(rng);
  builder.addFact('A', p.a);
  builder.addFact('A n B', p.both);
  builder.setQuestion('P(B|A)', divideFractions(p.both, p.a), 'Định nghĩa xác suất có điều kiện.');
  builder.setStory(SCHOOL_EVENTS, [
    `Trong một khối lớp, ${percentText(p.a)}% học sinh học Toán nâng cao và `
      + `${percentText(p.both)}% học cả Toán nâng cao lẫn Tin học nâng cao.`,
  ], 'Chọn ngẫu nhiên một học sinh biết em đó học Toán nâng cao. '
    + 'Tính xác suất em đó cũng học Tin học nâng cao.');
}

/**
 * Builds an exercise: P(A and B) from P(A), P(B) and P(A or B).
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildInverse(builder, rng) {
  const p = twoSetProbabilities(rng);
  builder.addFact('A', p.a);
  builder.addFact('B', p.b);
  builder.addFact('A U B', p.either);
  builder.setQuestion('P(A n B)', p.both, 'Dùng công thức bù trừ theo chiều ngược lại.');
  builder.setStory(SCHOOL_EVENTS, [
    `Trong một khối lớp, ${percentText(p.a)}% học sinh học Toán nâng cao, `
      + `${percentText(p.b)}% học Tin học nâng cao và ${percentText(p.either)}% học `
      + 'ít nhất một trong hai môn.',
  ], 'Chọn ngẫu nhiên một học sinh. Tính xác suất em đó học cả hai môn.');
}

/**
 * Builds an exercise: union of three sets by inclusion-exclusion.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildThreeSetUnion(builder, rng) {
  const counts = randomComposition(rng, 8, THREE_SET_TOTAL);
  const fraction = (predicate) => regionFraction(counts, THREE_SET_TOTAL, predicate);
  const both = (first, second) => (mask) => first(mask) && second(mask);
  const ab = fraction(both(inFirst, inSecond));
  const ac = fraction(both(inFirst, inThird));
  const bc = fraction(both(inSecond, inThird));
  const abc = fraction((mask) => inFirst(mask) && inSecond(mask) && inThird(mask));
  const a = fraction(inFirst);
  const b = fraction(inSecond);
  const c = fraction(inThird);
  builder.addFact('A', a);
  builder.addFact('B', b);
  builder.addFact('C', c);
  builder.addFact('A n B', ab);
  builder.addFact('A n C', ac);
  builder.addFact('B n C', bc);
  builder.addFact('A n B n C', abc);
  builder.setQuestion('P(A U B U C)', fraction((mask) => mask !== 0), 'Nguyên lý bù trừ cho 3 biến cố.');
  builder.setStory([
    ['A', 'em chơi bóng đá'], ['B', 'em chơi cầu lông'], ['C', 'em chơi bơi lội'],
  ], [
    `Khảo sát một nhóm học sinh: ${percentText(a)}% chơi bóng đá, ${percentText(b)}% chơi `
      + `cầu lông, ${percentText(c)}% chơi bơi lội; ${percentText(ab)}% chơi cả bóng đá và `
      + `cầu lông, ${percentText(ac)}% chơi cả bóng đá và bơi, ${percentText(bc)}% chơi cả `
      + `cầu lông và bơi, và ${percentText(abc)}% chơi cả ba môn.`,
  ], 'Chọn ngẫu nhiên một học sinh. Tính xác suất em đó chơi ít nhất một trong ba môn.');
}

const SOLVER_EVENTS = [
  ['A', 'bạn An giải được bài toán'],
  ['B', 'bạn Bình giải được bài toán'],
];

const INDEPENDENT_QUESTIONS = {
  'P(A U B)': 'Tính xác suất có ít nhất một bạn giải được bài toán.',
  "P(A n B')": 'Tính xác suất chỉ An giải được bài toán.',
  "P(A' n B')": 'Tính xác suất cả hai bạn đều không giải được bài toán.',
};

/**
 * Builds an exercise: a probability of independent events from their marginals.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildIndependent(builder, rng) {
  const pA = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  const pB = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  builder.exercise.indep.push(['A', 'B']);
  builder.addFact('A', pA);
  builder.addFact('B', pB);
  const notA = subtractFractions(ONE, pA);
  const notB = subtractFractions(ONE, pB);
  const answers = {
    'P(A U B)': subtractFractions(addFractions(pA, pB), multiplyFractions(pA, pB)),
    "P(A n B')": multiplyFractions(pA, notB),
    "P(A' n B')": multiplyFractions(notA, notB),
  };
  const question = pickOne(rng, Object.keys(answers));
  builder.setQuestion(question, answers[question], 'A và B độc lập nên P(A ∩ B) = P(A)·P(B).');
  builder.setStory(SOLVER_EVENTS, [
    'Hai bạn An và Bình giải bài toán một cách độc lập. '
      + `Xác suất An giải được là ${percentText(pA)}%, `
      + `xác suất Bình giải được là ${percentText(pB)}%.`,
  ], INDEPENDENT_QUESTIONS[question]);
}

/**
 * Builds an exercise: P(B) of independent events from P(A) and P(A or B).
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildIndependentInverse(builder, rng) {
  const pA = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  const pB = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  builder.exercise.indep.push(['A', 'B']);
  const union = subtractFractions(addFractions(pA, pB), multiplyFractions(pA, pB));
  builder.addFact('A', pA);
  builder.addFact('A U B', union);
  builder.setQuestion(
    'P(B)',
    pB,
    'A, B độc lập: P(A ∪ B) = P(A) + P(B) − P(A)·P(B), rồi giải ra P(B).',
  );
  builder.setStory(SOLVER_EVENTS, [
    'Hai bạn An và Bình giải bài toán một cách độc lập. '
      + `Xác suất An giải được là ${percentText(pA)}%, và xác suất có ít nhất một bạn `
      + `giải được là ${percentText(union)}%.`,
  ], 'Tính xác suất Bình giải được bài toán.');
}

/**
 * Builds an exercise: union of three pairwise exclusive events.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildExclusive(builder, rng) {
  const [first, second, third] = randomComposition(rng, 4, TWO_SET_TOTAL)
    .map((count) => makeFraction(count, TWO_SET_TOTAL));
  builder.addFact('A', first);
  builder.addFact('B', second);
  builder.addFact('C', third);
  builder.exercise.mutex.push(['A', 'B', 'C']);
  const total = addFractions(addFractions(first, second), third);
  builder.setQuestion(
    'P(A U B U C)',
    total,
    'Ba biến cố đôi một xung khắc: xác suất của hợp bằng tổng xác suất.',
  );
  builder.setStory([
    ['A', 'xạ thủ trúng vòng 10'], ['B', 'xạ thủ trúng vòng 9'], ['C', 'xạ thủ trúng vòng 8'],
  ], [
    `Một xạ thủ bắn một phát vào bia. Xác suất trúng vòng 10 là ${percentText(first)}%, `
      + `trúng vòng 9 là ${percentText(second)}%, trúng vòng 8 là ${percentText(third)}% `
      + '(ba kết quả này không thể cùng xảy ra).',
  ], 'Tính xác suất xạ thủ đạt ít nhất vòng 8 (trúng vòng 8, 9 hoặc 10).');
}

/**
 * The random numbers behind the two-way total-probability and Bayes exercises.
 * @param {Function} rng - random generator
 * @returns {object} prior, onB, onNotB, usesComplement and total
 */
function pairDistribution(rng) {
  const prior = randomTenths(rng, PRIOR_TENTHS_MIN, PRIOR_TENTHS_MAX);
  const onB = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  const onNotB = randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX);
  const usesComplement = rng() >= 0.5;
  const total = addFractions(
    multiplyFractions(onB, prior),
    multiplyFractions(onNotB, subtractFractions(ONE, prior)),
  );
  return { prior, onB, onNotB, usesComplement, total };
}

/**
 * States the facts of a two-way exercise; the second conditional is given
 * either directly or as the complement of it.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {object} p - result of pairDistribution
 * @returns {void}
 */
function addPairFacts(builder, p) {
  builder.addFact('B', p.prior);
  builder.addFact('A|B', p.onB);
  if (p.usesComplement) {
    builder.addFact("A'|B'", subtractFractions(ONE, p.onNotB));
  } else {
    builder.addFact("A|B'", p.onNotB);
  }
}

/**
 * The story statements of a two-way exercise, medical or factory flavoured.
 * @param {object} p - result of pairDistribution
 * @param {boolean} isMedical - which flavour
 * @returns {Array<string>} statements
 */
function pairStoryLines(p, isMedical) {
  const healthy = percentText(subtractFractions(ONE, p.onNotB));
  if (isMedical) {
    const second = p.usesComplement
      ? `Với người không mắc bệnh, xét nghiệm cho kết quả âm tính với xác suất ${healthy}%.`
      : 'Với người không mắc bệnh, xét nghiệm vẫn cho kết quả dương tính '
        + `(dương tính giả) với xác suất ${percentText(p.onNotB)}%.`;
    return [
      `Trong một quần thể, ${percentText(p.prior)}% số người mắc một bệnh. Với người mắc `
        + `bệnh, xét nghiệm cho kết quả dương tính với xác suất ${percentText(p.onB)}%.`,
      second,
    ];
  }
  const second = p.usesComplement
    ? `Tỉ lệ sản phẩm đạt chuẩn của dây chuyền II là ${healthy}%.`
    : `Tỉ lệ phế phẩm của dây chuyền II là ${percentText(p.onNotB)}%.`;
  return [
    `Một nhà máy có hai dây chuyền; dây chuyền I làm ra ${percentText(p.prior)}% số sản `
      + 'phẩm, phần còn lại do dây chuyền II làm ra. Tỉ lệ phế phẩm của dây chuyền I là '
      + `${percentText(p.onB)}%.`,
    second,
  ];
}

const MEDICAL_EVENTS = [
  ['A', 'xét nghiệm cho kết quả dương tính'],
  ['B', 'người được xét nghiệm mắc bệnh'],
];
const FACTORY_EVENTS = [
  ['A', 'sản phẩm là phế phẩm'],
  ['B', 'sản phẩm do dây chuyền I sản xuất'],
];

/**
 * Builds an exercise: total probability over {B, not B}.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildTotalPair(builder, rng) {
  const p = pairDistribution(rng);
  addPairFacts(builder, p);
  builder.setQuestion('P(A)', p.total, 'Công thức xác suất toàn phần với hệ {B, B̄}.');
  const isMedical = rng() < 0.5;
  builder.setStory(
    isMedical ? MEDICAL_EVENTS : FACTORY_EVENTS,
    pairStoryLines(p, isMedical),
    isMedical
      ? 'Chọn ngẫu nhiên một người. Tính xác suất người đó có kết quả xét nghiệm dương tính.'
      : 'Lấy ngẫu nhiên một sản phẩm. Tính xác suất đó là phế phẩm.',
  );
}

/**
 * Builds an exercise: Bayes' formula over {B, not B}.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildBayesPair(builder, rng) {
  const p = pairDistribution(rng);
  addPairFacts(builder, p);
  const posterior = divideFractions(multiplyFractions(p.onB, p.prior), p.total);
  builder.setQuestion('P(B|A)', posterior, 'Công thức Bayes với hệ {B, B̄}.');
  const isMedical = rng() < 0.5;
  builder.setStory(
    isMedical ? MEDICAL_EVENTS : FACTORY_EVENTS,
    pairStoryLines(p, isMedical),
    isMedical
      ? 'Một người có kết quả xét nghiệm dương tính. Tính xác suất người đó thật sự mắc bệnh.'
      : 'Lấy ngẫu nhiên một sản phẩm thì được phế phẩm. '
        + 'Tính xác suất sản phẩm đó do dây chuyền I làm ra.',
  );
}

/**
 * The random numbers behind the three-way partition exercises.
 * @param {Function} rng - random generator
 * @returns {object} shares, rates, usesComplement and total
 */
function partitionDistribution(rng) {
  const shares = randomComposition(rng, 3, TENTHS)
    .map((count) => makeFraction(count, TENTHS));
  const rates = [0, 1, 2].map(
    () => randomTenths(rng, PROBABILITY_TENTHS_MIN, PROBABILITY_TENTHS_MAX),
  );
  const usesComplement = rng() < 0.5;
  const total = shares.reduce(
    (sum, share, index) => addFractions(sum, multiplyFractions(rates[index], share)),
    makeFraction(0),
  );
  return { shares, rates, usesComplement, total };
}

const FACTORY_PARTITION_EVENTS = [
  ['A', 'sản phẩm lấy ra bị lỗi'],
  ['B1', 'sản phẩm do phân xưởng I làm ra'],
  ['B2', 'sản phẩm do phân xưởng II làm ra'],
  ['B3', 'sản phẩm do phân xưởng III làm ra'],
];

/**
 * States the facts and the story of a partition exercise.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {object} p - result of partitionDistribution
 * @returns {void}
 */
function setPartitionFacts(builder, p) {
  builder.exercise.partitions.push(['B1', 'B2', 'B3']);
  builder.addFact('B1', p.shares[0]);
  builder.addFact('B2', p.shares[1]);
  builder.addFact('A|B1', p.rates[0]);
  builder.addFact('A|B2', p.rates[1]);
  if (p.usesComplement) {
    builder.addFact("A'|B3", subtractFractions(ONE, p.rates[2]));
  } else {
    builder.addFact('A|B3', p.rates[2]);
  }
}

/**
 * The statement of a partition exercise.
 * @param {object} p - result of partitionDistribution
 * @returns {string} one paragraph
 */
function partitionStory(p) {
  const passRate = percentText(subtractFractions(ONE, p.rates[2]));
  const last = p.usesComplement
    ? `tỉ lệ sản phẩm đạt của phân xưởng III là ${passRate}%.`
    : `tỉ lệ sản phẩm lỗi của phân xưởng III là ${percentText(p.rates[2])}%.`;
  return `Một nhà máy có ba phân xưởng. Phân xưởng I làm ra ${percentText(p.shares[0])}% sản `
    + `lượng, phân xưởng II làm ra ${percentText(p.shares[1])}%, phần còn lại là của phân `
    + `xưởng III. Tỉ lệ sản phẩm lỗi của phân xưởng I và II lần lượt là `
    + `${percentText(p.rates[0])}% và ${percentText(p.rates[1])}%; ${last}`;
}

/**
 * Builds an exercise: total probability over a partition of three.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildTotalPartition(builder, rng) {
  const p = partitionDistribution(rng);
  setPartitionFacts(builder, p);
  builder.setQuestion('P(A)', p.total, 'Xác suất toàn phần; P(B3) = 1 − P(B1) − P(B2).');
  builder.setStory(
    FACTORY_PARTITION_EVENTS,
    [partitionStory(p)],
    'Lấy ngẫu nhiên một sản phẩm của nhà máy. Tính xác suất sản phẩm đó bị lỗi.',
  );
}

/**
 * Builds an exercise: Bayes' formula over a partition of three.
 * @param {ExerciseBuilder} builder - exercise being built
 * @param {Function} rng - random generator
 * @returns {void} nothing; fills the builder
 */
function buildBayesPartition(builder, rng) {
  const p = partitionDistribution(rng);
  setPartitionFacts(builder, p);
  const chosen = randomInt(rng, 0, 2);
  const joint = multiplyFractions(p.rates[chosen], p.shares[chosen]);
  builder.setQuestion(
    `P(B${chosen + 1}|A)`,
    divideFractions(joint, p.total),
    'Công thức Bayes; cần cả P(A) từ xác suất toàn phần.',
  );
  builder.setStory(
    FACTORY_PARTITION_EVENTS,
    [partitionStory(p)],
    'Lấy ngẫu nhiên một sản phẩm thì được sản phẩm lỗi. '
      + `Tính xác suất sản phẩm đó do phân xưởng ${ROMAN_NUMERALS[chosen]} làm ra.`,
  );
}

const KIND_BUILDERS = {
  pie2: buildTwoSetUnion,
  pie3: buildThreeSetUnion,
  conditional: buildConditional,
  inverse: buildInverse,
  independent: buildIndependent,
  independentInverse: buildIndependentInverse,
  exclusive: buildExclusive,
  totalPair: buildTotalPair,
  bayesPair: buildBayesPair,
  totalPartition: buildTotalPartition,
  bayesPartition: buildBayesPartition,
};

/**
 * Makes an exercise.
 * @param {number} seed - the same seed always gives the same exercise
 * @param {string} [kind] - one of EXERCISE_KINDS; chosen from the seed if omitted
 * @returns {object} exercise: facts, declarations, question, exact answer, hint
 *   and the word-problem story
 */
function makeExercise(seed, kind) {
  const rng = makeRng(seed);
  const chosen = kind || EXERCISE_KINDS[Math.floor(rng() * EXERCISE_KINDS.length)];
  const builder = new ExerciseBuilder(seed, chosen);
  KIND_BUILDERS[chosen](builder, rng);
  return builder.exercise;
}

/**
 * The context the solver reads, built from an exercise's facts and declarations.
 * @param {object} exercise - from makeExercise
 * @returns {object} context: knownProb, independentGroups, mutexPairs, partitions
 */
function exerciseContext(exercise) {
  const knownProb = new Map();
  for (const [expression, value] of exercise.facts) {
    const key = canonicalKey(flatten(parseQuery(expression).arg));
    knownProb.set(key, parseValueInput(value));
  }
  const mutexPairs = new Set();
  for (const group of exercise.mutex) {
    allPairs(group).forEach(([first, second]) => mutexPairs.add(pairKey(first, second)));
  }
  return {
    knownProb,
    independentGroups: exercise.indep.map((group) => new Set(group)),
    mutexPairs,
    partitions: exercise.partitions.map((part) => part.slice()),
    partition: exercise.partitions[0] || null,
  };
}
