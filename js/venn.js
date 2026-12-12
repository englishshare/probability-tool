/**
 * Venn: the probability of each elementary region, consistency warnings, and
 * the diagrams (SVG for the page, TikZ for LaTeX).
 *
 * Circles are used for 1-3 sets; for 4 sets a construction of four congruent
 * rotated ellipses found by exhaustive sampling (all 16 regions are present
 * with workable area); a region table for 5 or more sets, since no
 * arrangement of convex curves can show all 2^n regions once n >= 5.
 *
 * Depends on algebra.js, solver.js (makeSolver), linear.js (buildLinearModel).
 */
/* global flatten, fmtNum, makeSolver, buildLinearModel, isBitSet, INTERSECT_SYMBOL */

const REGION_EPSILON = 1e-9;
const SUM_EPSILON = 1e-6;
const DISPLAY_SCALE = 1e6;
const FULL_PROBABILITY = 1;

const SVG_FONT = "Cambria, 'Palatino Linotype', 'Noto Serif', 'Times New Roman', serif";
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const CIRCLE_STROKE = 2.5;
const FRAME_STROKE = 2;
const FRAME_CORNER = 14;
const DEGREES_TO_RADIANS = Math.PI / 180;

const MAX_DIAGRAM_SETS = 4;
const TIKZ_DECIMALS = 2;

/**
 * Collects the event names an expression mentions.
 * @param {object|null} node - set-expression node
 * @param {Set<string>} [found] - set to add to
 * @returns {Set<string>} the names
 */
function collectAtoms(node, found) {
  const names = found || new Set();
  if (!node) {
    return names;
  }
  if (node.type === 'ATOM') {
    names.add(node.name);
  } else if (node.type === 'COMPLEMENT') {
    collectAtoms(node.arg, names);
  } else if (node.type === 'COND') {
    collectAtoms(node.arg, names);
    collectAtoms(node.given, names);
  } else if (node.args) {
    node.args.forEach((operand) => collectAtoms(operand, names));
  }
  return names;
}

/**
 * The region of the diagram as an intersection of each set or its complement.
 * @param {Array<string>} names - event names
 * @param {number} mask - bit i set means "inside event i"
 * @returns {object} expression node
 */
function regionNode(names, mask) {
  if (names.length === 0) {
    return { type: 'UNIVERSE' };
  }
  const operands = names.map((name, index) => {
    const atom = { type: 'ATOM', name };
    return isBitSet(mask, index) ? atom : { type: 'COMPLEMENT', arg: atom };
  });
  return flatten({ type: 'INTERSECT', args: operands });
}

/**
 * Probability of each of the 2^n regions of the given sets. The linear model
 * is asked first (it pins down every region the facts imply, in any
 * direction); whatever it cannot determine falls back to the rule-based
 * solver. One solver, hence one cache, is shared by all regions instead of
 * a fresh one per region, which threw away every sub-result the regions had in
 * common.
 * @param {Iterable<string>} atomNames - event names
 * @param {object} ctx - context of facts and declarations
 * @param {object|null} [model] - linear model; built when not given
 * @returns {{names: Array<string>, regions: Array<object>}} the names and, for every
 *   region, its mask and probability
 */
function computeMinterms(atomNames, ctx, model) {
  const names = [...atomNames];
  const linear = model === undefined ? buildLinearModel(ctx, names) : model;
  const solver = makeSolver();
  const regions = [];
  for (let mask = 0; mask < 2 ** names.length; mask += 1) {
    const node = regionNode(names, mask);
    const determined = linear ? linear.valueOf(node) : null;
    const numeric = determined
      ? determined.value
      : solver.solve(node, ctx, null).numeric;
    regions.push({ mask, numeric });
  }
  return { names, regions };
}

/**
 * Names a region such as "A and B'" (the intersection of the sets).
 * @param {Array<string>} names - event names
 * @param {number} mask - region
 * @returns {string} label
 */
function describeRegion(names, mask) {
  const parts = names.map((name, index) => (isBitSet(mask, index) ? name : `${name}'`));
  return parts.join(` ${INTERSECT_SYMBOL} `);
}

/**
 * Warnings for a region that came out impossible.
 * @param {Array<string>} names - event names
 * @param {{mask: number, numeric: (number|null)}} region - one region
 * @returns {Array<{kind: string, text: string}>} zero or one warning
 */
function regionWarnings(names, region) {
  if (region.numeric === null) {
    return [];
  }
  const label = describeRegion(names, region.mask);
  if (region.numeric < -REGION_EPSILON) {
    return [{ kind: 'negative', text: `Vùng ${label} ra xác suất âm (${fmtNum(region.numeric)}).` }];
  }
  if (region.numeric > FULL_PROBABILITY + REGION_EPSILON) {
    const text = `Vùng ${label} ra xác suất lớn hơn 1 (${fmtNum(region.numeric)}).`;
    return [{ kind: 'over', text }];
  }
  return [];
}

/**
 * Hypotheses can contradict each other (P(A and B) larger than P(A), say) and
 * the rule engine will still push numbers through; the telltale is a region of
 * the diagram coming out negative, or a result outside [0, 1]. Better to say
 * so than to hand back a confident-looking wrong answer.
 * @param {Array<string>} names - event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {number|null} finalNumeric - the answer, if any
 * @returns {Array<{kind: string, text: string}>} warnings
 */
function consistencyWarnings(names, regions, finalNumeric) {
  const warnings = regions.flatMap((region) => regionWarnings(names, region));
  const upperLimit = FULL_PROBABILITY + REGION_EPSILON;
  const outside = finalNumeric !== null
    && (finalNumeric < -REGION_EPSILON || finalNumeric > upperLimit);
  if (outside) {
    warnings.push({ kind: 'result', text: `Kết quả ${fmtNum(finalNumeric)} nằm ngoài [0, 1].` });
  }
  const allKnown = regions.length > 0
    && regions.every((region) => region.numeric !== null);
  const sum = regions.reduce((total, region) => total + region.numeric, 0);
  if (allKnown && Math.abs(sum - FULL_PROBABILITY) > SUM_EPSILON) {
    warnings.push({ kind: 'sum', text: `Tổng xác suất của mọi vùng là ${fmtNum(sum)}, không bằng 1.` });
  }
  return warnings;
}

/**
 * Escapes the characters that matter in HTML and SVG text and attributes.
 * Event names normally come from the expression parser, which only allows
 * letters and digits, but they also arrive from saved states and shared links;
 * markup built from them must never be able to carry anything but text.
 * @param {string} text - any string
 * @returns {string} text safe to place inside markup
 */
function escapeHtml(text) {
  const replacements = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  };
  return String(text).replace(/[&<>"']/g, (character) => replacements[character]);
}

/**
 * A probability for display inside a diagram.
 * @param {number|null|undefined} value - probability
 * @returns {string} text, or "?" when unknown
 */
function formatRegion(value) {
  if (value === null || value === undefined) {
    return '?';
  }
  return String(Math.round(value * DISPLAY_SCALE) / DISPLAY_SCALE);
}

/**
 * Probability of one region, formatted.
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {number} mask - the region
 * @returns {string} text
 */
function regionText(regions, mask) {
  const found = regions.find((region) => region.mask === mask);
  return formatRegion(found ? found.numeric : null);
}

// Geometry of the 1-3 circle diagrams, in SVG units (y points down). The same
// numbers drive the TikZ export, so the two drawings always agree.
//   frame: [x, y, width, height] of the box; circles: [cx, cy, r];
//   outside: where the "outside everything" value is written;
//   values: region mask -> [x, y]; labels: where each set's name goes.
const CIRCLE_LAYOUTS = {
  1: {
    scale: 70, width: 360, height: 300, frame: [10, 10, 340, 280], opacity: 0.3,
    circles: [[180, 150, 105]], outside: [46, 40], values: { 1: [180, 155] },
    labels: [[180, 270]], sizes: { outside: 14, value: 19, label: 16 },
  },
  2: {
    scale: 70, width: 440, height: 320, frame: [10, 10, 420, 300], opacity: 0.32,
    circles: [[175, 160, 110], [275, 160, 110]], outside: [55, 40],
    values: { 1: [118, 165], 2: [332, 165], 3: [225, 165] },
    labels: [[175, 290], [275, 290]], sizes: { outside: 14, value: 19, label: 17 },
  },
  3: {
    scale: 70, width: 460, height: 400, frame: [10, 10, 440, 380], opacity: 0.28,
    circles: [[190, 170, 115], [290, 170, 115], [240, 260, 115]], outside: [55, 40],
    values: {
      1: [140, 120], 2: [340, 120], 4: [240, 345], 3: [240, 150],
      5: [175, 255], 6: [305, 255], 7: [240, 210],
    },
    labels: [[150, 70], [330, 70], [240, 385]],
    sizes: { outside: 13, value: 16, label: 16 },
  },
};

// Four congruent ellipses (a = 210, b = 105), centres offset 60 from a common
// point perpendicular to each one's own major axis, rotated 0/45/90/135
// degrees. All 16 combinations are present with workable area at these values.
const ELLIPSE_LAYOUT = {
  semiMajor: 210,
  semiMinor: 105,
  offset: 60,
  angles: [0, 45, 90, 135],
  shift: 340,
  labelExtra: 22,
  centroids: {
    0: [12.45, -5.15], 1: [135.51, 48.52], 2: [-45.06, 71.29], 3: [68.85, 99.12],
    4: [-82.17, -18.62], 5: [-111.38, 138.36], 6: [-82.48, 34.49], 7: [-19.48, 111.43],
    8: [61.36, -130.04], 9: [-126.78, 52.47], 10: [-176.53, -18.97], 11: [-118.22, 19.06],
    12: [-21.44, -118.74], 13: [-98.62, 71.13], 14: [-92.44, -65.06], 15: [-65.74, 27.28],
  },
};

/**
 * The text that stands for "outside every set" in a circle diagram.
 * @param {Array<string>} names - event names (already escaped)
 * @returns {string} label
 */
function outsideText(names) {
  if (names.length === 1) {
    return `Ngoài ${names[0]}`;
  }
  return names.length === 2 ? `Ngoài ${names[0]}, ${names[1]}` : 'Ngoài tất cả';
}

/**
 * One SVG text element.
 * @param {number} x - horizontal position
 * @param {number} y - vertical position
 * @param {object} style - size, fill and optionally anchor
 * @param {string} content - already-escaped text
 * @returns {string} markup
 */
function svgText(x, y, style, content) {
  const anchor = style.anchor ? ` text-anchor="${style.anchor}"` : '';
  return `<text x="${x}" y="${y}" font-size="${style.size}" fill="${style.fill}"${anchor}>${content}</text>`;
}

/**
 * Opening svg tag and the frame of a diagram.
 * @param {number} width - viewBox width
 * @param {number} height - viewBox height
 * @param {Array<number>} frame - [x, y, width, height]
 * @param {number} corner - corner radius
 * @returns {string} markup
 */
function svgOpening(width, height, frame, corner) {
  const [x, y, frameWidth, frameHeight] = frame;
  return `<svg viewBox="0 0 ${width} ${height}" xmlns="${SVG_NAMESPACE}" font-family="${SVG_FONT}">`
    + `<rect x="${x}" y="${y}" width="${frameWidth}" height="${frameHeight}" rx="${corner}"`
    + ` fill="none" stroke="var(--line-strong)" stroke-width="${FRAME_STROKE}"/>`;
}

/**
 * SVG diagram for one to three sets.
 * @param {Array<string>} rawNames - event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {string} svg markup
 */
function renderCircleVenn(rawNames, regions, colorOf) {
  const names = rawNames.map(escapeHtml);
  const layout = CIRCLE_LAYOUTS[names.length];
  const colors = names.map(colorOf);
  const text = { fill: 'var(--text)', anchor: 'middle' };
  const parts = [svgOpening(layout.width, layout.height, layout.frame, FRAME_CORNER)];
  layout.circles.forEach(([cx, cy, radius], index) => {
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${colors[index]}"`
        + ` fill-opacity="${layout.opacity}" stroke="${colors[index]}"`
        + ` stroke-width="${CIRCLE_STROKE}"/>`,
    );
  });
  const [outsideX, outsideY] = layout.outside;
  const outsideStyle = { size: layout.sizes.outside, fill: 'var(--text)' };
  parts.push(svgText(outsideX, outsideY, outsideStyle,
    `${outsideText(names)}: ${regionText(regions, 0)}`));
  Object.entries(layout.values).forEach(([mask, [x, y]]) => {
    const style = { ...text, size: layout.sizes.value };
    parts.push(svgText(x, y, style, regionText(regions, Number(mask))));
  });
  layout.labels.forEach(([x, y], index) => {
    const style = { size: layout.sizes.label, fill: colors[index], anchor: 'middle' };
    parts.push(svgText(x, y, style, names[index]));
  });
  parts.push('</svg>');
  return parts.join('');
}

/**
 * Position of an ellipse's centre.
 * @param {number} degrees - rotation of the ellipse
 * @returns {{cx: number, cy: number}} centre relative to the common point
 */
function ellipseCentre(degrees) {
  const radians = degrees * DEGREES_TO_RADIANS;
  return {
    cx: -ELLIPSE_LAYOUT.offset * Math.sin(radians),
    cy: ELLIPSE_LAYOUT.offset * Math.cos(radians),
  };
}

/**
 * SVG diagram for four sets.
 * @param {Array<string>} rawNames - four event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {string} svg markup
 */
function renderEllipseVenn(rawNames, regions, colorOf) {
  const names = rawNames.map(escapeHtml);
  const colors = names.map(colorOf);
  const { shift, semiMajor, semiMinor, angles, centroids, labelExtra } = ELLIPSE_LAYOUT;
  const size = shift * 2;
  const parts = [svgOpening(size, size, [10, 10, size - 20, size - 20], 16)];
  angles.forEach((degrees, index) => {
    const { cx, cy } = ellipseCentre(degrees);
    parts.push(
      `<ellipse cx="${cx + shift}" cy="${cy + shift}" rx="${semiMajor}" ry="${semiMinor}"`
        + ` transform="rotate(${degrees} ${cx + shift} ${cy + shift})"`
        + ` fill="${colors[index]}" fill-opacity="0.25" stroke="${colors[index]}"`
        + ` stroke-width="${CIRCLE_STROKE}"/>`,
    );
  });
  parts.push(svgText(46, 40, { size: 14, fill: 'var(--text)' },
    `Ngoài tất cả: ${regionText(regions, 0)}`));
  for (let mask = 1; mask < 2 ** MAX_DIAGRAM_SETS; mask += 1) {
    const [x, y] = centroids[mask];
    const style = { size: 14, fill: 'var(--text)', anchor: 'middle' };
    parts.push(svgText(x + shift, y + shift, style, regionText(regions, mask)));
  }
  angles.forEach((degrees, index) => {
    const { cx, cy } = ellipseCentre(degrees);
    const radians = degrees * DEGREES_TO_RADIANS;
    const reach = semiMajor + labelExtra;
    const x = cx + reach * Math.cos(radians) + shift;
    const y = cy + reach * Math.sin(radians) + shift;
    parts.push(svgText(x, y, { size: 20, fill: colors[index], anchor: 'middle' }, names[index]));
  });
  parts.push('</svg>');
  return parts.join('');
}

/**
 * HTML table of every region, used from five sets up.
 * @param {Array<string>} rawNames - event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {{html: string, isTable: boolean}} markup
 */
function renderVennTable(rawNames, regions, colorOf) {
  const names = rawNames.map(escapeHtml);
  const chip = (name) => `<th><span class="set-chip" style="background:${colorOf(name)}22;`
    + `color:${colorOf(name)}">${name}</span></th>`;
  const head = `<thead><tr>${names.map(chip).join('')}<th>Xác suất</th></tr></thead>`;
  const rows = regions.map((region) => {
    const cells = names.map((name, index) => {
      return `<td>${isBitSet(region.mask, index) ? name : `${name}'`}</td>`;
    });
    return `<tr>${cells.join('')}<td>${formatRegion(region.numeric)}</td></tr>`;
  });
  return { html: `<table>${head}<tbody>${rows.join('')}</tbody></table>`, isTable: true };
}

/**
 * The diagram for any number of sets.
 * @param {Array<string>} names - event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {{svg: string}|{html: string, isTable: boolean}|null} the drawing, a
 *   table from five sets up, or null when there are no sets
 */
function renderVennDiagram(names, regions, colorOf) {
  if (names.length === 0) {
    return null;
  }
  if (names.length <= 3) {
    return { svg: renderCircleVenn(names, regions, colorOf) };
  }
  if (names.length === MAX_DIAGRAM_SETS) {
    return { svg: renderEllipseVenn(names, regions, colorOf) };
  }
  return renderVennTable(names, regions, colorOf);
}

/**
 * A number for TikZ coordinates: two decimals, no trailing zeros.
 * @param {number} value - coordinate
 * @returns {string} text
 */
function tikzNumber(value) {
  return String(Number(value.toFixed(TIKZ_DECIMALS)));
}

/**
 * Region probability as TikZ text.
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {number} mask - the region
 * @returns {string} number, or a bold question mark when unknown
 */
function tikzRegionText(regions, mask) {
  const found = regions.find((region) => region.mask === mask);
  return found && found.numeric !== null ? fmtNum(found.numeric) : '\\textbf{?}';
}

/**
 * A set name in LaTeX math mode, with a trailing number as a subscript.
 * @param {string} name - event name
 * @returns {string} LaTeX
 */
function tikzMathName(name) {
  return `$${name.replace(/(\d+)$/, '_{$1}')}$`;
}

/**
 * Lines that define one colour per set.
 * @param {Array<string>} names - event names
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {Array<string>} TikZ lines
 */
function tikzColorDefinitions(names, colorOf) {
  return names.map((name, index) => {
    const hex = colorOf(name).replace('#', '').toUpperCase();
    return `  \\definecolor{venn${'ABCD'[index]}}{HTML}{${hex}}`;
  });
}

/**
 * TikZ body of a circle diagram (1-3 sets).
 * @param {Array<string>} names - event names
 * @param {Array<object>} regions - the regions
 * @param {string} outsideLabel - LaTeX of the "outside" label
 * @returns {Array<string>} TikZ lines
 */
function tikzCircleBody(names, regions, outsideLabel) {
  const layout = CIRCLE_LAYOUTS[names.length];
  const point = (x, y) => `(${tikzNumber(x / layout.scale)},${tikzNumber((layout.height - y) / layout.scale)})`;
  const [fx, fy, fw, fh] = layout.frame;
  const lines = [`  \\draw[rounded corners=6pt, thick, gray] ${point(fx, fy + fh)} rectangle ${point(fx + fw, fy)};`];
  layout.circles.forEach(([cx, cy, radius], index) => {
    const color = `venn${'ABCD'[index]}`;
    lines.push(`  \\filldraw[fill=${color}, fill opacity=0.28, draw=${color}, very thick]`
      + ` ${point(cx, cy)} circle (${tikzNumber(radius / layout.scale)});`);
  });
  lines.push(`  \\node[anchor=west] at ${point(...layout.outside)} {${outsideLabel} = ${tikzRegionText(regions, 0)}};`);
  Object.entries(layout.values).forEach(([mask, [x, y]]) => {
    lines.push(`  \\node at ${point(x, y)} {${tikzRegionText(regions, Number(mask))}};`);
  });
  layout.labels.forEach(([x, y], index) => {
    lines.push(`  \\node[text=venn${'ABCD'[index]}] at ${point(x, y)} {${tikzMathName(names[index])}};`);
  });
  return lines;
}

/**
 * TikZ body of the four-ellipse diagram.
 * @param {Array<string>} names - event names
 * @param {Array<object>} regions - the regions
 * @param {string} outsideLabel - LaTeX of the "outside" label
 * @returns {Array<string>} TikZ lines
 */
function tikzEllipseBody(names, regions, outsideLabel) {
  const { semiMajor, semiMinor, angles, centroids, labelExtra } = ELLIPSE_LAYOUT;
  const unit = 75;
  const half = 340;
  const point = (x, y) => `(${tikzNumber((x + half) / unit)},${tikzNumber((2 * half - (y + half)) / unit)})`;
  const lines = [`  \\draw[rounded corners=6pt, thick, gray] ${point(-half + 10, half - 10)} rectangle ${point(half - 10, -half + 10)};`];
  angles.forEach((degrees, index) => {
    const { cx, cy } = ellipseCentre(degrees);
    const centre = point(cx, cy);
    const color = `venn${'ABCD'[index]}`;
    lines.push(`  \\filldraw[rotate around={${-degrees}:${centre}}, fill=${color}, fill opacity=0.25,`
      + ` draw=${color}, very thick] ${centre} ellipse (${tikzNumber(semiMajor / unit)}`
      + ` and ${tikzNumber(semiMinor / unit)});`);
  });
  lines.push(`  \\node[anchor=west] at ${point(-half + 46, -half + 40)} {${outsideLabel} = ${tikzRegionText(regions, 0)}};`);
  for (let mask = 1; mask < 2 ** MAX_DIAGRAM_SETS; mask += 1) {
    const [x, y] = centroids[mask];
    lines.push(`  \\node at ${point(x, y)} {${tikzRegionText(regions, mask)}};`);
  }
  angles.forEach((degrees, index) => {
    const { cx, cy } = ellipseCentre(degrees);
    const radians = degrees * DEGREES_TO_RADIANS;
    const reach = semiMajor + labelExtra;
    const spot = point(cx + reach * Math.cos(radians), cy + reach * Math.sin(radians));
    lines.push(`  \\node[text=venn${'ABCD'[index]}] at ${spot} {${tikzMathName(names[index])}};`);
  });
  return lines;
}

/**
 * The diagram as TikZ code, with the same geometry as the SVG (centres, radii,
 * rotation angles and label positions), for people who typeset exams and
 * reports in LaTeX and want vector drawing code rather than a screenshot.
 * SVG's y axis points down and TikZ's up, hence the flip; a rotation that is
 * clockwise on screen is negative in TikZ for the same reason.
 * @param {Array<string>} names - one to four event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {string|null} a tikzpicture environment, or null outside 1-4 sets
 */
function renderVennTikz(names, regions, colorOf) {
  if (names.length < 1 || names.length > MAX_DIAGRAM_SETS) {
    return null;
  }
  const outsideLabel = `$\\overline{${names.join(' \\cup ')}}$`;
  const font = names.length === MAX_DIAGRAM_SETS ? 'scriptsize' : 'small';
  const body = names.length === MAX_DIAGRAM_SETS
    ? tikzEllipseBody(names, regions, outsideLabel)
    : tikzCircleBody(names, regions, outsideLabel);
  return [
    '% Biểu đồ Venn — cần \\usepackage{tikz}',
    `\\begin{tikzpicture}[font=\\${font}]`,
    ...tikzColorDefinitions(names, colorOf),
    ...body,
    '\\end{tikzpicture}',
  ].join('\n');
}

/**
 * The TikZ drawing as a complete document (standalone class), so it compiles
 * on its own to a PDF holding only the figure.
 * @param {Array<string>} names - one to four event names
 * @param {Array<{mask: number, numeric: (number|null)}>} regions - the regions
 * @param {Function} colorOf - maps an event name to a colour
 * @returns {string|null} the .tex source, or null outside 1-4 sets
 */
function renderVennTikzDocument(names, regions, colorOf) {
  const picture = renderVennTikz(names, regions, colorOf);
  if (!picture) {
    return null;
  }
  return [
    '% Biên dịch bằng pdfLaTeX. Dùng \\documentclass[tikz]{standalone} nên PDF chỉ chứa đúng hình.',
    '\\documentclass[tikz, border=6pt]{standalone}',
    '\\begin{document}',
    picture,
    '\\end{document}',
    '',
  ].join('\n');
}
