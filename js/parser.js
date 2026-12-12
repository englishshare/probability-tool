/**
 * Parser for set and probability expressions: a tokenizer and a
 * recursive-descent parser.
 *
 * Grammar, lowest to highest precedence:
 *   condExpr  := unionExpr (PIPE unionExpr)?
 *   unionExpr := interExpr (UNION interExpr)*
 *   interExpr := complExpr ((INTERSECT | DIFF)? complExpr)*  adjacency = implicit AND
 *   complExpr := primary PRIME*
 *   primary   := LPAREN condExpr RPAREN | OVERLINE_OPEN condExpr RBRACE
 *                | ATOM | EMPTY | UNIVERSE
 *
 * Nodes: { type: 'ATOM', name }, { type: 'EMPTY' }, { type: 'UNIVERSE' },
 * { type: 'COMPLEMENT', arg }, { type: 'UNION' | 'INTERSECT', args },
 * { type: 'COND', arg, given }.
 */

const SYMBOL_TOKENS = new Map([
  ['{', 'LBRACE'],
  ['}', 'RBRACE'],
  ['(', 'LPAREN'],
  [')', 'RPAREN'],
  ["'", 'PRIME'],
  ['\u2032', 'PRIME'],
  ['\u2019', 'PRIME'],
  ['\u222A', 'UNION'],
  ['\u22C3', 'UNION'],
  ['\u2216', 'DIFF'],
  ['\u2223', 'PIPE'],
  ['|', 'PIPE'],
  ['\u2229', 'INTERSECT'],
  ['\u22C2', 'INTERSECT'],
  ['\u2205', 'EMPTY'],
  ['\u03A9', 'UNIVERSE'],
  [',', 'COMMA'],
  ['=', 'EQUALS'],
  ['%', 'PERCENT'],
]);

const LATEX_COMMANDS = [
  ['\\cup', 'UNION'],
  ['\\cap', 'INTERSECT'],
  ['\\setminus', 'DIFF'],
  ['\\overline{', 'OVERLINE_OPEN'],
  ['\\emptyset', 'EMPTY'],
  ['\\varnothing', 'EMPTY'],
  ['\\Omega', 'UNIVERSE'],
  ['\\mid', 'PIPE'],
  ['\\vert', 'PIPE'],
  ['\\left(', 'LPAREN'],
  ['\\right)', 'RPAREN'],
  ['\\left|', 'PIPE'],
  ['\\right|', 'PIPE'],
  ['\\bar{', 'OVERLINE_OPEN'],
];

// layout-only commands change nothing about the meaning
const LAYOUT_COMMANDS = new Set([
  'left', 'right', 'displaystyle', 'textstyle', 'quad', 'qquad',
  'big', 'Big', 'bigl', 'bigr', 'Bigl', 'Bigr',
]);

const HINT_INTERSECT = 'dùng n (hoặc ∩) cho phép giao';
const HINT_COMPLEMENT = "dùng dấu ' sau tên tập cho phần bù";
const HINT_PARENTHESES = 'dùng ngoặc tròn ( )';

// Anything else is a symbol this tool does not understand. Quietly skipping it
// used to turn "A|~B" into "A|B" and "A + B" into an intersection, a different
// problem solved without a word, so it is reported with a hint instead.
const UNSUPPORTED_HINTS = {
  '+': 'dùng U (hoặc ∪) cho phép hợp',
  '&': HINT_INTERSECT,
  '*': HINT_INTERSECT,
  '\u00D7': HINT_INTERSECT,
  '\u00B7': HINT_INTERSECT,
  '-': "dùng \\ cho hiệu A \\ B, hoặc A n B'",
  '~': "dùng dấu ' sau tên tập cho phần bù, ví dụ B'",
  '!': HINT_COMPLEMENT,
  '\u00AC': HINT_COMPLEMENT,
  '[': HINT_PARENTHESES,
  ']': HINT_PARENTHESES,
  '/': 'phân số chỉ dùng ở ô giá trị, ví dụ 3/8',
};

const OPERAND_END_TOKENS = new Set([
  'ATOM', 'RPAREN', 'PRIME', 'RBRACE', 'EMPTY', 'UNIVERSE',
]);
const OPERAND_START = /[A-Za-z(\\\u2205\u03A9]/;
const PRIMARY_START_TOKENS = new Set([
  'ATOM', 'LPAREN', 'OVERLINE_OPEN', 'EMPTY', 'UNIVERSE',
]);

const LETTER = /[A-Za-z]/;
const DIGIT = /[0-9]/;

/**
 * Tells whether a character is an ASCII letter.
 * @param {string|undefined} character - a single character
 * @returns {boolean} true for A-Z and a-z
 */
function isLetter(character) {
  return character !== undefined && LETTER.test(character);
}

/**
 * Tells whether a character is an ASCII digit.
 * @param {string|undefined} character - a single character
 * @returns {boolean} true for 0-9
 */
function isDigit(character) {
  return character !== undefined && DIGIT.test(character);
}

/**
 * Turns the text of an expression into tokens.
 */
class Tokenizer {
  /**
   * @param {string} source - the expression text
   */
  constructor(source) {
    this.source = source;
    this.position = 0;
    this.tokens = [];
  }

  /**
   * Reads the whole text.
   * @returns {Array<object>} tokens: { type, name? , value? }
   */
  run() {
    while (this.position < this.source.length) {
      this.readNext();
    }
    return this.tokens;
  }

  push(type, length) {
    this.tokens.push({ type });
    this.position += length;
  }

  readNext() {
    const character = this.source[this.position];
    if (/\s/.test(character) || character === '$') {
      this.position += 1;
    } else if (character === '\\') {
      this.readBackslash();
    } else if (character === '^') {
      this.readCaret();
    } else if (SYMBOL_TOKENS.has(character)) {
      this.push(SYMBOL_TOKENS.get(character), 1);
    } else if (isDigit(character) || this.startsDecimalPoint(character)) {
      this.readNumber();
    } else if (isLetter(character)) {
      this.readLetters();
    } else {
      this.failUnsupported(character);
    }
  }

  startsDecimalPoint(character) {
    return character === '.' && isDigit(this.source[this.position + 1]);
  }

  /**
   * Reads a LaTeX command, a spacing command, or a bare backslash (set
   * difference).
   * @returns {void}
   */
  readBackslash() {
    const rest = this.source.slice(this.position);
    const command = LATEX_COMMANDS.find(([text]) => rest.startsWith(text));
    if (command) {
      this.push(command[1], command[0].length);
      return;
    }
    const named = rest.match(/^\\([A-Za-z]+)/);
    if (named) {
      this.skipLayoutCommand(named);
      return;
    }
    if (/^\\[,;:!]/.test(rest)) {
      this.position += 2;
      return;
    }
    this.push('DIFF', 1);
  }

  skipLayoutCommand(named) {
    if (!LAYOUT_COMMANDS.has(named[1])) {
      throw new Error(`Lỗi cú pháp: lệnh LaTeX \\${named[1]} chưa được hỗ trợ.`);
    }
    this.position += named[0].length;
  }

  /**
   * Reads the complement written as ^c or ^{c}.
   * @returns {void}
   */
  readCaret() {
    const after = this.position + 1;
    const next = this.source[after];
    if (next === '{') {
      const close = this.source.indexOf('}', after);
      const end = close === -1 ? this.source.length : close;
      const inner = this.source.slice(after + 1, end).trim();
      if (inner === 'c' || inner === 'C') {
        this.push('PRIME', end + 1 - this.position);
        return;
      }
    } else if (next === 'c' || next === 'C') {
      this.push('PRIME', 2);
      return;
    }
    throw new Error('Lỗi cú pháp: dấu ^ chỉ dùng cho phần bù ^c hoặc ^{c}.');
  }

  readNumber() {
    const text = this.source.slice(this.position).match(/^[0-9.]*/)[0];
    this.tokens.push({ type: 'NUMBER', value: parseFloat(text) });
    this.position += text.length;
  }

  /**
   * Whether a capital N is the intersection sign: only between two operands,
   * so "A N B" is an intersection while "P(N)" and "P(A N)" keep N as a name.
   * @param {number} end - index just after the N
   * @returns {boolean} true when N acts as an operator
   */
  nIsIntersection(end) {
    const last = this.tokens[this.tokens.length - 1];
    const hasOperandBefore = last !== undefined && OPERAND_END_TOKENS.has(last.type);
    const after = this.source.slice(end).match(/^\s*(\S)/);
    const hasOperandAfter = after !== null && OPERAND_START.test(after[1]);
    return hasOperandBefore && hasOperandAfter;
  }

  /**
   * The token for a run of letters that is a keyword by itself, if it is one.
   * @param {string} run - the letters
   * @param {number} end - index just after the run
   * @returns {string|null} token type, or null when the run is not a keyword
   */
  keywordType(run, end) {
    if (run === 'U' || run === 'u') {
      return 'UNION';
    }
    if (run === 'N' && this.nIsIntersection(end)) {
      return 'INTERSECT';
    }
    const lower = run.toLowerCase();
    const keywords = { n: 'INTERSECT', cup: 'UNION', cap: 'INTERSECT' };
    if (run === 'n' || lower === 'cup' || lower === 'cap') {
      return keywords[lower];
    }
    if (run === 'P') {
      return 'PFUNC';
    }
    return run === 'omega' || run === 'Omega' ? 'UNIVERSE' : null;
  }

  readLetters() {
    const run = this.source.slice(this.position).match(/^[A-Za-z]+/)[0];
    const end = this.position + run.length;
    const keyword = this.keywordType(run, end);
    if (keyword) {
      this.tokens.push({ type: keyword });
      this.position = end;
      return;
    }
    this.readLetterRun(run, end);
  }

  /**
   * A run of letters that is not a keyword is several one-letter sets with an
   * implicit intersection between them: "AB" is A and B, the textbook
   * shorthand "P(AB)". Only the last letter takes trailing digits, so "B1" is
   * one set. U/u (union) and n (intersection) stay operators inside a run,
   * because text with no spaces (all OCR gives) turns "D U A" into "DUA", which
   * must still read as D union A.
   * @param {string} run - the letters
   * @param {number} end - index just after the letters
   * @returns {void}
   */
  readLetterRun(run, end) {
    const digits = this.source.slice(end).match(/^[0-9]*/)[0];
    let previousWasAtom = false;
    [...run].forEach((letter, index) => {
      if (letter === 'U' || letter === 'u' || letter === 'n') {
        this.tokens.push({ type: letter === 'n' ? 'INTERSECT' : 'UNION' });
        previousWasAtom = false;
        return;
      }
      if (previousWasAtom) {
        this.tokens.push({ type: 'INTERSECT' });
      }
      const suffix = index === run.length - 1 ? digits : '';
      this.tokens.push({ type: 'ATOM', name: letter + suffix });
      previousWasAtom = true;
    });
    this.position = end + digits.length;
  }

  failUnsupported(character) {
    const hint = UNSUPPORTED_HINTS[character];
    const advice = hint ? ` — ${hint}` : '';
    throw new Error(`Lỗi cú pháp: ký tự "${character}" không được hỗ trợ${advice}.`);
  }
}

/**
 * Splits an expression into tokens.
 * @param {string} source - expression text
 * @returns {Array<object>} tokens
 */
function tokenize(source) {
  return new Tokenizer(source).run();
}

/**
 * Recursive-descent parser over a token list.
 */
class TokenParser {
  /**
   * @param {Array<object>} tokens - from tokenize
   * @param {string} where - text added to error messages, such as " trong P(...)"
   */
  constructor(tokens, where) {
    this.tokens = tokens;
    this.where = where;
    this.position = 0;
  }

  peek() {
    return this.tokens[this.position];
  }

  next() {
    const token = this.tokens[this.position];
    this.position += 1;
    return token;
  }

  peekIs(...types) {
    const token = this.peek();
    return token !== undefined && types.includes(token.type);
  }

  fail(message) {
    throw new Error(`Lỗi cú pháp${this.where}: ${message}`);
  }

  expect(type) {
    if (!this.peekIs(type)) {
      const found = this.peek() ? this.peek().type : 'EOF';
      this.fail(`mong đợi ${type} nhưng gặp ${found}`);
    }
    return this.next();
  }

  parsePrimary() {
    const token = this.peek();
    if (!token) {
      this.fail('biểu thức kết thúc bất ngờ');
    }
    this.next();
    switch (token.type) {
      case 'LPAREN':
        return this.parseGroup('RPAREN', (inner) => inner);
      case 'OVERLINE_OPEN':
        return this.parseGroup('RBRACE', (inner) => ({ type: 'COMPLEMENT', arg: inner }));
      case 'ATOM':
        return { type: 'ATOM', name: token.name };
      case 'EMPTY':
        return { type: 'EMPTY' };
      case 'UNIVERSE':
        return { type: 'UNIVERSE' };
      default:
        return this.fail(`không nhận diện được token ${token.type}`);
    }
  }

  parseGroup(closing, wrap) {
    const inner = this.parseCondition();
    this.expect(closing);
    return wrap(inner);
  }

  parseComplement() {
    let node = this.parsePrimary();
    while (this.peekIs('PRIME')) {
      this.next();
      node = { type: 'COMPLEMENT', arg: node };
    }
    return node;
  }

  /**
   * Adjacency with no operator also means intersection. The tokenizer already
   * puts an explicit INTERSECT between letters in one unbroken run, but a
   * prime breaks that run ("BC'D": C' ends it, D starts a new one), so the
   * parser must accept adjacency as well or D would be left dangling.
   * @returns {object} node
   */
  parseIntersection() {
    let node = this.parseComplement();
    while (this.peekIs('INTERSECT', 'DIFF') || this.startsPrimary()) {
      node = this.combineIntersection(node);
    }
    return node;
  }

  startsPrimary() {
    const token = this.peek();
    return token !== undefined && PRIMARY_START_TOKENS.has(token.type);
  }

  combineIntersection(left) {
    if (!this.peekIs('INTERSECT', 'DIFF')) {
      return { type: 'INTERSECT', args: [left, this.parseComplement()] };
    }
    const operator = this.next().type;
    const right = this.parseComplement();
    const operand = operator === 'DIFF' ? { type: 'COMPLEMENT', arg: right } : right;
    return { type: 'INTERSECT', args: [left, operand] };
  }

  parseUnion() {
    let node = this.parseIntersection();
    while (this.peekIs('UNION')) {
      this.next();
      node = { type: 'UNION', args: [node, this.parseIntersection()] };
    }
    return node;
  }

  parseCondition() {
    const node = this.parseUnion();
    if (!this.peekIs('PIPE')) {
      return node;
    }
    this.next();
    return { type: 'COND', arg: node, given: this.parseUnion() };
  }

  parseAll() {
    const node = this.parseCondition();
    if (this.position !== this.tokens.length) {
      this.fail('còn dư ký hiệu chưa xử lý hết');
    }
    return node;
  }
}

/**
 * Parses a token list. The one implementation behind every entry point (there
 * used to be two near-identical copies that drifted apart).
 * @param {Array<object>} tokens - from tokenize
 * @param {string} [where] - text added to error messages
 * @returns {object} expression node
 */
function parseTokens(tokens, where) {
  return new TokenParser(tokens, where || '').parseAll();
}

/**
 * Parses a bare set expression.
 * @param {string} text - expression text
 * @returns {object} expression node
 */
function parseExpression(text) {
  return parseTokens(tokenize(text), '');
}

/**
 * Parses the inside of P(...).
 * @param {Array<object>} tokenSlice - tokens between the parentheses
 * @returns {object} expression node
 */
function parseCondExprFromTokens(tokenSlice) {
  return parseTokens(tokenSlice, ' trong P(...)');
}

/**
 * How a token changes the parenthesis depth.
 * @param {{type: string}} token - a token
 * @returns {number} +1 for an opening parenthesis, -1 for a closing one, else 0
 */
function parenthesisDelta(token) {
  if (token.type === 'LPAREN') {
    return 1;
  }
  return token.type === 'RPAREN' ? -1 : 0;
}

/**
 * Finds the parenthesis that closes the one right after P.
 * @param {Array<object>} tokens - the whole token list; tokens[1] is the "("
 * @returns {{start: number, end: number}} token positions of the pair
 */
function findProbabilityParentheses(tokens) {
  const start = 1;
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    depth += parenthesisDelta(tokens[index]);
    if (depth === 0) {
      return { start, end: index };
    }
  }
  throw new Error('Lỗi cú pháp: thiếu dấu ngoặc trong P(...)');
}

/**
 * Accepts "P(...)" or a bare set expression. Whatever follows the closing
 * parenthesis of P(...) is an error, not something to drop quietly: "P(A) U B"
 * or "P(A)=0.6" would otherwise be answered as just P(A).
 * @param {string} text - the query text
 * @returns {{type: string, arg: object}} PROBWRAP node holding the expression
 */
function parseQuery(text) {
  const tokens = tokenize(text);
  if (tokens.length === 0 || tokens[0].type !== 'PFUNC') {
    return { type: 'PROBWRAP', arg: parseExpression(text) };
  }
  if (!tokens[1] || tokens[1].type !== 'LPAREN') {
    throw new Error('Lỗi cú pháp: cần dạng P(...)');
  }
  const { start, end } = findProbabilityParentheses(tokens);
  if (end !== tokens.length - 1) {
    throw new Error('Lỗi cú pháp: còn dư ký hiệu sau dấu ngoặc đóng của P(...)');
  }
  return { type: 'PROBWRAP', arg: parseCondExprFromTokens(tokens.slice(start + 1, end)) };
}
