#!/usr/bin/env node
/**
 * Gate for the result-sheet planner.
 *
 * The desktop half is a single plain ESM file that the plugin loader reads
 * uncompiled — it cannot be imported by a test runner (its imports resolve only
 * inside the app). So this check lifts the planner functions out of the source
 * by brace matching and exercises that exact code: the same functions the app
 * runs, no bundler, no test framework.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'desktop', 'plugin.js'), 'utf8')

function extractFunction(name) {
  const marker = `function ${name}(`
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`function ${name} not found in desktop/plugin.js`)
  let depth = 0
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}`)
}

const NAMES = ['chunkRows', 'fixedResultLayout', 'normalizeAspect', 'canUseDynamicLayout', 'chooseColumns', 'planResultLayout']
const CONFIG = [
  'const RESULT_GAP = 12',
  'const MIN_COLUMN_WIDTH = 160',
  'const MIN_MEDIA_HEIGHT = 160',
  'const MAX_MEDIA_HEIGHT = 760',
  'const CARD_META_HEIGHT = 36',
  'const WIDE_ASPECT = 1.2'
]
for (const line of CONFIG) {
  if (!source.includes(line)) throw new Error(`planner constant drifted: expected "${line}"`)
}

const body = [...CONFIG, ...NAMES.map(extractFunction), `export { ${NAMES.join(', ')} }`].join('\n\n')
const planner = await import('data:text/javascript;base64,' + Buffer.from(body).toString('base64'))
const { planResultLayout, canUseDynamicLayout } = planner

const failures = []
const check = (label, condition, detail) => {
  if (!condition) failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

function everyIndexOnce(rows, count) {
  const seen = rows.flat()
  if (seen.length !== count || new Set(seen).size !== count) return false
  for (let index = 0; index < count; index += 1) if (!seen.includes(index)) return false
  return true
}

// 1. The fallback table must stay byte-identical to the old fixed sheet: a board
//    with no measurements changes nothing just because the planner went dynamic.
const FIXED = {
  2: [[0, 1]],
  3: [[0, 1], [2]],
  4: [[0, 1], [2, 3]],
  5: [[0, 1, 2], [3, 4]],
  6: [[0, 1, 2], [3, 4, 5]]
}
for (const [count, rows] of Object.entries(FIXED)) {
  const planned = planResultLayout({ count: Number(count) })
  check(`unmeasured ${count} keeps the fixed table`, JSON.stringify(planned.rows) === JSON.stringify(rows), JSON.stringify(planned.rows))
}

check('zero cards plan no rows', planResultLayout({ count: 0 }).rows.length === 0)
check('one card fills the sheet', JSON.stringify(planResultLayout({ count: 1 }).rows) === '[[0]]')

// 2. Every slot appears exactly once, for every count, on both planner paths.
for (let count = 0; count <= 20; count += 1) {
  const fixed = planResultLayout({ count })
  check(`count ${count} covers every slot (fixed)`, everyIndexOnce(fixed.rows, count), JSON.stringify(fixed.rows))

  const portrait = Array.from({ length: count }, () => 0.75)
  const dynamic = planResultLayout({ count, aspects: portrait, width: 1400, height: 900 })
  check(`count ${count} covers every slot (dynamic)`, everyIndexOnce(dynamic.rows, count), JSON.stringify(dynamic.rows))
}

// 3. The regression upstream wrote the measured planner for (#106/#107):
//    three portraits used to land as two-over-one with the third stretched
//    across the whole row; they now share one row of three.
const threePortraits = planResultLayout({ count: 3, aspects: [0.75, 0.75, 0.75], width: 1200, height: 900 })
check(
  'three portraits share one row',
  threePortraits.rows.length === 1 && threePortraits.rows[0].length === 3,
  JSON.stringify(threePortraits.rows)
)

// Four portraits on a wide board used to leave two huge gutters under a 2×2.
const fourPortraits = planResultLayout({ count: 4, aspects: [0.75, 0.75, 0.75, 0.75], width: 1600, height: 900 })
check(
  'four portraits fill four columns',
  fourPortraits.rows.length === 1 && fourPortraits.rows[0].length === 4,
  JSON.stringify(fourPortraits.rows)
)

// A narrow sheet falls back to fewer columns instead of thumbnail strips.
const narrow = planResultLayout({ count: 4, aspects: [0.75, 0.75, 0.75, 0.75], width: 420, height: 700 })
check('narrow sheet keeps pictures readable', narrow.rows.every(row => row.length <= 2), JSON.stringify(narrow.rows))

// 4. All-landscape batches keep the fixed table — the measured search buys
//    nothing on a wide board, and stability wins.
check(
  'all-landscape stays on the fixed table',
  canUseDynamicLayout({ count: 4, aspects: [1.5, 1.5, 1.5, 1.5], width: 1600 }) === false
)
check(
  'one unknown shape blocks the dynamic path',
  canUseDynamicLayout({ count: 4, aspects: [0.75, undefined, 0.75, 0.75], width: 1600 }) === false
)
check('no measured width blocks the dynamic path', canUseDynamicLayout({ count: 4, aspects: [0.75, 0.75, 0.75, 0.75], width: 0 }) === false)

// 5. Scrolling only when the board cannot fit on one screen.
check('more than six cards scrolls', planResultLayout({ count: 7, aspects: [0.75], width: 1200 }).scroll === true)
check('three portraits do not scroll', threePortraits.scroll === false)

if (failures.length > 0) {
  console.error(`result layout gate failed (${failures.length}):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('result layout ok: fixed fallback 0–6, measured columns 0–20, three portraits in one row')
