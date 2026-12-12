/**
 * Simplex method on dense tableaux, for the system  A x = b,  x >= 0.
 *
 * lpSolve first looks for any feasible point (phase I: one artificial slack
 * variable per row, driven to zero) and, when a cost vector is given,
 * minimises cost . x over the feasible set (phase II).
 *
 * Dantzig's rule (largest decrease) is fast; after DANTZIG_ITERATIONS pivots
 * Bland's rule (smallest index) takes over, because it cannot cycle. Running
 * out of iterations is reported as 'limit' and proves nothing either way.
 */

const PIVOT_EPSILON = 1e-9;
const RATIO_EPSILON = 1e-12;
const FEASIBILITY_TOLERANCE = 1e-7;
const DANTZIG_ITERATIONS = 400;
const MAX_ITERATIONS = 6000;

/**
 * Builds the starting tableau [A | I | b] with every right-hand side made
 * non-negative by flipping the sign of the row.
 * @param {Array<{vec: Float64Array, rhs: number}>} rows - equations
 * @param {number} variableCount - number of unknowns
 * @returns {object} tableau: cells, basis, width, rowCount, variableCount
 */
function buildTableau(rows, variableCount) {
  const rowCount = rows.length;
  const width = variableCount + rowCount + 1;
  const cells = rows.map((row, index) => {
    const sign = row.rhs < 0 ? -1 : 1;
    const cell = new Float64Array(width);
    for (let column = 0; column < variableCount; column += 1) {
      cell[column] = sign * row.vec[column];
    }
    cell[variableCount + index] = 1;
    cell[width - 1] = sign * row.rhs;
    return cell;
  });
  const basis = rows.map((_, index) => variableCount + index);
  return { cells, basis, width, rowCount, variableCount };
}

/**
 * Reduced costs of every column for the current basis; the last entry is minus
 * the objective value.
 * @param {object} tableau - current tableau
 * @param {Float64Array} cost - cost of every column except the right-hand side
 * @returns {Float64Array} reduced costs
 */
function reducedCosts(tableau, cost) {
  const { cells, basis, width } = tableau;
  const reduced = new Float64Array(width);
  for (let column = 0; column < width; column += 1) {
    let sum = column < width - 1 ? cost[column] : 0;
    cells.forEach((cell, row) => {
      sum -= cost[basis[row]] * cell[column];
    });
    reduced[column] = sum;
  }
  return reduced;
}

/**
 * Dantzig's rule: the column with the most negative reduced cost.
 * @param {Float64Array} reduced - reduced costs
 * @param {number} columnLimit - columns at or beyond this index may not enter
 * @returns {number} column index, or -1 when none is negative
 */
function mostNegativeColumn(reduced, columnLimit) {
  let chosen = -1;
  let lowest = -PIVOT_EPSILON;
  for (let column = 0; column < columnLimit; column += 1) {
    if (reduced[column] < lowest) {
      chosen = column;
      lowest = reduced[column];
    }
  }
  return chosen;
}

/**
 * Bland's rule: the lowest-numbered column with a negative reduced cost. It
 * cannot cycle.
 * @param {Float64Array} reduced - reduced costs
 * @param {number} columnLimit - columns at or beyond this index may not enter
 * @returns {number} column index, or -1 when none is negative
 */
function firstNegativeColumn(reduced, columnLimit) {
  for (let column = 0; column < columnLimit; column += 1) {
    if (reduced[column] < -PIVOT_EPSILON) {
      return column;
    }
  }
  return -1;
}

/**
 * Picks the column that enters the basis: Dantzig's rule, then Bland's.
 * @param {Float64Array} reduced - reduced costs
 * @param {number} columnLimit - columns at or beyond this index may not enter
 * @param {number} iteration - pivots done so far
 * @returns {number} column index, or -1 when the basis is optimal
 */
function chooseEntering(reduced, columnLimit, iteration) {
  if (iteration >= DANTZIG_ITERATIONS) {
    return firstNegativeColumn(reduced, columnLimit);
  }
  return mostNegativeColumn(reduced, columnLimit);
}

/**
 * Picks the row that leaves the basis: smallest ratio, ties by smallest
 * basic-variable index.
 * @param {object} tableau - current tableau
 * @param {number} entering - entering column
 * @returns {number} row index, or -1 when the problem is unbounded
 */
function chooseLeaving(tableau, entering) {
  const { cells, basis, width } = tableau;
  let leaving = -1;
  let bestRatio = Infinity;
  cells.forEach((cell, row) => {
    if (cell[entering] <= PIVOT_EPSILON) {
      return;
    }
    const ratio = cell[width - 1] / cell[entering];
    const isBetter = ratio < bestRatio - RATIO_EPSILON;
    const isTie = Math.abs(ratio - bestRatio) <= RATIO_EPSILON;
    if (isBetter || (isTie && basis[row] < basis[leaving])) {
      bestRatio = ratio;
      leaving = row;
    }
  });
  return leaving;
}

/**
 * Pivots the tableau on (row, column).
 * @param {object} tableau - tableau, modified in place
 * @param {number} row - pivot row
 * @param {number} column - pivot column
 * @returns {void}
 */
function pivotTableau(tableau, row, column) {
  const { cells, width } = tableau;
  const pivotCell = cells[row][column];
  for (let index = 0; index < width; index += 1) {
    cells[row][index] /= pivotCell;
  }
  cells.forEach((cell, other) => {
    const factor = cell[column];
    if (other === row || factor === 0) {
      return;
    }
    for (let index = 0; index < width; index += 1) {
      cell[index] -= factor * cells[row][index];
    }
  });
  tableau.basis[row] = column;
}

/**
 * Runs simplex pivots until the basis is optimal, unbounded or out of budget.
 * @param {object} tableau - tableau, modified in place
 * @param {Float64Array} reduced - reduced costs, modified in place
 * @param {number} columnLimit - columns at or beyond this index may not enter
 * @returns {string} 'optimal', 'unbounded' or 'limit'
 */
function iterate(tableau, reduced, columnLimit) {
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    const entering = chooseEntering(reduced, columnLimit, iteration);
    if (entering < 0) {
      return 'optimal';
    }
    const leaving = chooseLeaving(tableau, entering);
    if (leaving < 0) {
      return 'unbounded';
    }
    pivotTableau(tableau, leaving, entering);
    const factor = reduced[entering];
    const pivotRow = tableau.cells[leaving];
    for (let index = 0; index < tableau.width; index += 1) {
      reduced[index] -= factor * pivotRow[index];
    }
  }
  return 'limit';
}

/**
 * After phase I, pivots any artificial variable still in the basis (at level
 * zero) out in favour of a real column; a row with no real entry is redundant
 * and is left alone, since its artificial variable can never leave zero.
 * @param {object} tableau - tableau, modified in place
 * @returns {void}
 */
function removeArtificialsFromBasis(tableau) {
  const { cells, basis, variableCount } = tableau;
  basis.forEach((variable, row) => {
    if (variable < variableCount) {
      return;
    }
    for (let column = 0; column < variableCount; column += 1) {
      if (Math.abs(cells[row][column]) > PIVOT_EPSILON) {
        pivotTableau(tableau, row, column);
        return;
      }
    }
  });
}

/**
 * Phase I: is there a non-negative x with A x = b?
 * @param {object} tableau - starting tableau, modified in place
 * @returns {string} 'feasible', 'infeasible' or 'limit'
 */
function runPhaseOne(tableau) {
  const { variableCount, rowCount, width } = tableau;
  const cost = new Float64Array(variableCount + rowCount);
  cost.fill(1, variableCount);
  const reduced = reducedCosts(tableau, cost);
  const status = iterate(tableau, reduced, width - 1);
  if (status !== 'optimal') {
    return 'limit';
  }
  const leftoverSlack = -reduced[width - 1];
  return leftoverSlack < FEASIBILITY_TOLERANCE ? 'feasible' : 'infeasible';
}

/**
 * Phase II: minimises the cost over the feasible set found by phase I.
 * @param {object} tableau - tableau after phase I, modified in place
 * @param {Float64Array} objective - cost of each unknown
 * @returns {{status: string, value: number}} status 'optimal', 'unbounded'
 *   or 'limit', and the minimum when optimal
 */
function runPhaseTwo(tableau, objective) {
  const { variableCount, rowCount, width } = tableau;
  removeArtificialsFromBasis(tableau);
  const cost = new Float64Array(variableCount + rowCount);
  cost.set(objective);
  const reduced = reducedCosts(tableau, cost);
  const status = iterate(tableau, reduced, variableCount);
  return { status, value: status === 'optimal' ? -reduced[width - 1] : NaN };
}

/**
 * Solves  A x = b, x >= 0  and optionally minimises cost . x.
 * @param {Array<{vec: Float64Array, rhs: number}>} rows - equations
 * @param {number} variableCount - number of unknowns
 * @param {Float64Array|null} objective - cost of each unknown, or null to only
 *   test feasibility
 * @returns {{status: string, value: number}} status is 'infeasible', 'unbounded',
 *   'limit' or 'optimal'; value is the minimum (0 when no objective is given)
 */
function lpSolve(rows, variableCount, objective) {
  if (rows.length === 0) {
    const unbounded = objective !== null && objective.some((cost) => cost < 0);
    return { status: unbounded ? 'unbounded' : 'optimal', value: 0 };
  }
  const tableau = buildTableau(rows, variableCount);
  const feasibility = runPhaseOne(tableau);
  if (feasibility !== 'feasible') {
    return { status: feasibility, value: NaN };
  }
  if (objective === null) {
    return { status: 'optimal', value: 0 };
  }
  return runPhaseTwo(tableau, objective);
}

/**
 * Is there any non-negative solution? Only a finished run proves anything:
 * running out of iterations says nothing, so it is never read as a conflict.
 * @param {Array<{vec: Float64Array, rhs: number}>} rows - equations
 * @param {number} variableCount - number of unknowns
 * @returns {boolean|null} true, false, or null when undecided
 */
function lpFeasibility(rows, variableCount) {
  const outcome = lpSolve(rows, variableCount, null);
  if (outcome.status === 'optimal') {
    return true;
  }
  return outcome.status === 'infeasible' ? false : null;
}

/**
 * The smallest and largest value of  indicator . x  over all non-negative
 * solutions: the exact range a probability can take given the facts.
 * @param {Array<{vec: Float64Array, rhs: number}>} rows - equations
 * @param {number} variableCount - number of unknowns
 * @param {Float64Array} indicator - coefficients of the quantity
 * @returns {{min: number, max: number}|null} the range, or null when the
 *   system is infeasible or the search was inconclusive
 */
function lpRange(rows, variableCount, indicator) {
  const lowest = lpSolve(rows, variableCount, indicator);
  const negated = indicator.map((coefficient) => -coefficient);
  const highest = lpSolve(rows, variableCount, negated);
  if (lowest.status !== 'optimal' || highest.status !== 'optimal') {
    return null;
  }
  return { min: lowest.value, max: -highest.value };
}
