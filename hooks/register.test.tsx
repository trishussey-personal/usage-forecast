import type { CommandRunInput, On, SessionMeasureInput } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import {
  DEFAULT_THRESHOLDS,
  alerts,
  bandLayout,
  boxes,
  burnRate,
  clock,
  freshest,
  hint,
  levelFor,
  meters,
  pace,
  share,
  sharedFrom,
  sparkline,
  thresholdsFrom,
  turnsLeft,
} from './gauge'

const NOW = Date.parse('2026-10-25T12:00:00Z')
const HOUR = 3_600_000

const PANE = {
  plugin: 'usage-forecast',
  component: 'Pane',
  requestId: 'usage-forecast',
  props: {
    title: 'Usage',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'usage-forecast',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 110,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

// 2h of the 5-hour window left at 40% used: 3h gone, so it lands near 67%.
// 4 days of the week left at 72%: 3 days gone, so it runs out first.
const MEASURE: SessionMeasureInput = {
  context: { tokens: 130_000, window: 200_000, percent: 65 },
  rateLimits: [
    { kind: 'seven_day', percentUsed: 72, resetsAt: new Date(NOW + 96 * HOUR).toISOString() },
    { kind: 'five_hour', percentUsed: 40, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
  ],
  cost: { usd: 1.5 },
  changed: ['context', 'rateLimits', 'cost'],
}

test('the pane shows three gauges with colors and forecasts, on every surface', async ($, on) => {
  mock.clock(on, { now: NOW })
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(MEASURE)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    const context = await ui.find({ type: 'Text', text: /^65% / })
    expect(context?.text).toBe('65% Watch')
    expect(await ui.find({ type: 'Text', text: /130k \/ 200k/ })).toBeDefined()

    expect((await ui.find({ type: 'Text', text: /^40% / }))?.text).toBe('40% OK')
    expect(await ui.find({ type: 'Text', text: /On pace for ~67% at reset/ })).toBeDefined()

    // Under the 90% line, but the pace runs dry before the reset: yellow.
    expect((await ui.find({ type: 'Text', text: /^72% / }))?.text).toBe('72% Watch')
    expect(await ui.find({ type: 'Text', text: /Runs out in .* before reset/ })).toBeDefined()

    expect(await ui.find({ type: 'Text', text: /This session|\$\d/ })).toBeUndefined()
    await ui.unmount()
  }

  // Context and weekly turned for the worse; the 5-hour gauge stayed green.
  expect(toasts.length).toBe(2)
  expect(toasts[0]).toMatch(/^Context at 65%/)
  expect(toasts[1]).toMatch(/^Weekly at 72%/)

  // The same reading again announces nothing new.
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(2)
})

test('the band draws one row of gauges where it is raised', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure(MEASURE)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /Context/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /5-hour/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Weekly/ })).toBeDefined()
    // 65% of ten boxes: seven filled in the gauge's color, three dim.
    expect((await ui.find({ type: 'Text', text: /^■+$/ }))?.text).toBe('■■■■■■■')
    expect((await ui.find({ type: 'Text', text: /^□+$/ }))?.text).toBe('□□□')
    await ui.unmount()
  }
})

test('a window that has reset reads 0% until the next turn', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({
    ...MEASURE,
    rateLimits: [
      { kind: 'five_hour', percentUsed: 95, resetsAt: new Date(NOW - 60_000).toISOString() },
    ],
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^0% / }))?.text).toBe('0% OK')
  expect(await ui.find({ type: 'Text', text: /next turn refreshes/ })).toBeDefined()
  await ui.unmount()
})

test('with no context tokens yet the context gauge is empty, dim, and says why', async ($, on) => {
  mock.clock(on, { now: NOW })
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const calm = [{ kind: 'five_hour', percentUsed: 3, resetsAt: new Date(NOW + 4 * HOUR).toISOString() }]
  await $.session.measure({
    ...MEASURE,
    context: { tokens: 0, window: 200_000, percent: 0 },
    rateLimits: calm,
    changed: ['rateLimits'],
  })

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ type: 'Text', text: /^0%/ }))?.text).toBe('0%')
  expect(await pane.find({ type: 'Text', text: /Fills after the next reply/ })).toBeDefined()
  await pane.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ type: 'Text', text: /Context/ })).toBeDefined()
  await band.unmount()
  expect(toasts.length).toBe(0)

  // The first reply brings real tokens: the placeholder gives way.
  await $.session.measure({ ...MEASURE, rateLimits: calm, changed: ['context'] })
  const after = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await after.find({ type: 'Text', text: /Fills after/ })).toBeUndefined()
  expect(await after.find({ type: 'Text', text: /130k \/ 200k/ })).toBeDefined()
  await after.unmount()
})

test('tokens without a reported window draw no context gauge', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...MEASURE, context: { tokens: 50_000, window: 0, percent: 0 } })

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /Context|Fills after/ })).toBeUndefined()
  await pane.unmount()
})

test('before any reading the pane says so', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'mobile' })
  expect(await ui.find({ type: 'Text', text: /No usage reading yet/ })).toBeDefined()
  await ui.unmount()
})

test('the gauge math', async () => {
  expect(levelFor(59, 60, 80)).toBe('ok')
  expect(levelFor(60, 60, 80)).toBe('warn')
  expect(levelFor(80, 60, 80)).toBe('danger')

  expect(boxes(0, 10, 'boxes')).toEqual({ filled: '', empty: '□□□□□□□□□□' })
  expect(boxes(1, 10, 'boxes').filled).toBe('■')
  expect(boxes(99, 10, 'blocks')).toEqual({ filled: '█████████', empty: '░' })
  expect(boxes(100, 10, 'boxes').filled).toBe('■■■■■■■■■■')

  // Too early in the window to project.
  expect(pace(5, NOW + 4.8 * HOUR, 5 * HOUR, NOW)).toBeNull()
  expect(pace(50, NOW + 2.5 * HOUR, 5 * HOUR, NOW)).toMatchObject({
    projected: 100,
    runsOutIn: null,
    remaining: 2.5 * HOUR,
  })

  // 10k a turn from 100k toward 200k; a compaction starts the count over.
  expect(turnsLeft([100, 110, 120].map(k => k * 1000), 200_000)).toBe(8)
  expect(turnsLeft([150, 160, 40, 50].map(k => k * 1000), 200_000)).toBe(15)
  expect(turnsLeft([1000], 200_000)).toBeNull()
})

const T = { contextWarnAt: 60, contextDangerAt: 80, limitWarnAt: 70, limitDangerAt: 90 }

test('each turn adds a sample: turns left, sparklines and reset clock times', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const at = (percent: number, tokens: number): SessionMeasureInput => ({
    ...MEASURE,
    context: { tokens, window: 200_000, percent: Math.round(tokens / 2000) },
    rateLimits: [
      { kind: 'five_hour', percentUsed: percent, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })
  await $.session.measure(at(40, 100_000))
  await $.session.measure(at(44, 110_000))
  await $.session.measure(at(48, 120_000))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 4 points a turn from 48%: 13 turns to 100.
  expect(await ui.find({ type: 'Text', text: /~13 turns left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /resets in 2h 0m · \d{1,2}:\d\d(am|pm)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▁▅█$/ })).toBeDefined()
  // The pace forecast stays as it was; turns left is its own line.
  expect(await ui.find({ type: 'Text', text: /^On pace for ~\d+% at reset$/ })).toBeDefined()
  await ui.unmount()
})

test('the gauge additions', async () => {
  expect(sparkline([1])).toBe('')
  expect(sparkline([10, 10, 10])).toBe('▁▁▁')
  expect(sparkline([0, 50, 100])).toBe('▁▅█')
  // A one-point step draws small.
  expect(sparkline([40, 40, 40, 41])).toBe('▁▁▁▂')

  expect(clock(NOW + HOUR, NOW)).toMatch(/^\d{1,2}:\d\d(am|pm)$/)
  expect(clock(NOW + 72 * HOUR, NOW)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}:\d\d(am|pm)$/)

  // Auto-compact at 160k of a 200k window: count toward 160k, not 200k.
  const samples = [100, 110, 120].map(k => ({ at: NOW, tokens: k * 1000, window: 200_000 }))
  const reading = {
    at: NOW,
    context: { tokens: 120_000, window: 200_000, percent: 60 },
    compactAt: 160_000,
    limits: [],
  }
  const [context] = meters(reading, samples, NOW, T)
  expect(context!.outlook.forecast).toBe('~4 turns until auto-compact')
  expect(context!.trend).toEqual([50, 55, 60])
})

test('the hint line', async () => {
  const limit = (percent: number, resetIn: number, extra = {}) => ({
    at: NOW,
    context: null,
    limits: [
      { kind: 'five_hour', percentUsed: percent, resetsAt: new Date(NOW + resetIn).toISOString() },
    ],
    ...extra,
  })
  const tight = [80, 85, 90].map(p => ({ at: NOW, tokens: 1, limits: { five_hour: p } }))
  const list = meters(limit(90, 2 * HOUR), tight, NOW, T)

  expect(hint(list, { model: 'claude-opus-5-5', effort: 'high' }, NOW)).toMatch(
    /^5-hour tight until .* · try lower effort \(high\)$/,
  )
  expect(hint(list, { model: 'claude-opus-5-5', effort: 'low' }, NOW)).toMatch(/· try Sonnet$/)
  // Fable steps down to Opus, and effort comes first when it is high.
  expect(hint(list, { model: 'claude-fable-5-2', effort: 'medium' }, NOW)).toMatch(/· try Opus$/)
  expect(hint(list, { model: 'claude-fable-5-2', effort: 'max' }, NOW)).toMatch(/· try lower effort \(max\)$/)
  expect(hint(list, { model: 'claude-haiku-5-5', effort: 'medium' }, NOW)).toMatch(/· try lower effort \(medium\)$/)
  // Nothing lower to try: the line says only that the limit is tight.
  for (const effort of ['low', undefined]) {
    expect(hint(list, { model: 'claude-haiku-5-5', effort }, NOW)).toMatch(/^5-hour tight until [^·]*$/)
  }
  // No turn seen yet, so no model to go by.
  expect(hint(list, null, NOW)).toMatch(/· try lower effort$/)

  // Low use with the reset under an hour away.
  expect(hint(meters(limit(20, 30 * 60_000), [], NOW, T), null, NOW)).toMatch(/^Room to spare before the /)
  // Comfortable and nothing close: no line.
  expect(hint(meters(limit(20, 3 * HOUR), [], NOW, T), null, NOW)).toBeUndefined()

  const near = [140, 145, 150].map(k => ({ at: NOW, tokens: k * 1000, window: 200_000 }))
  const ctx = meters(
    { at: NOW, context: { tokens: 150_000, window: 200_000, percent: 75 }, compactAt: 160_000, limits: [] },
    near,
    NOW,
    T,
  )
  expect(hint(ctx, null, NOW)).toBe('Compacts in ~2 turns · /compact or /clear')
})

test('a pace that runs out colors the gauge only once it is well founded', async () => {
  const at = (percent: number, gone: number, kind = 'five_hour', hours = 5) => {
    const resetsAt = new Date(NOW + (1 - gone) * hours * HOUR).toISOString()
    const list = meters({ at: NOW, context: null, limits: [{ kind, percentUsed: percent, resetsAt }] }, [], NOW, T)
    return { ...list[0]!, tight: hint(list, null, NOW) }
  }
  // 11% in half an hour, or in the week's first 17 hours: said, not colored.
  for (const early of [at(11, 0.1), at(11, 0.1, 'seven_day', 168)]) {
    expect(early.outlook.forecast).toMatch(/^Runs out in .* before reset$/)
    expect(early.level).toBe('ok')
    expect(early.outlook.runsOut).toBeUndefined()
    expect(early.tight).toBeUndefined()
  }
  // Barely past 100% is a coin toss, however late.
  expect(at(63, 0.6)).toMatchObject({ level: 'ok', outlook: { forecast: expect.stringMatching(/^Runs out in /) } })
  // The line is 110% exactly: 109.5%, which rounds up to it, stays green.
  expect(at(55, 0.5).level).toBe('warn')
  expect(at(46, 0.42).level).toBe('ok')
  // Well past, with a quarter of the window gone or half the limit used.
  expect(at(30, 0.25)).toMatchObject({ level: 'warn', outlook: { runsOut: true } })
  expect(at(30, 0.24).level).toBe('ok')
  expect(at(50, 0.15)).toMatchObject({ level: 'warn', outlook: { runsOut: true } })
  expect(at(49, 0.15).level).toBe('ok')
  // The thresholds hold on their own, however early.
  expect(at(70, 0.05).level).toBe('warn')
  expect(at(90, 0.05).level).toBe('danger')
})

// One limit at `percent`, `gone` hours into its window, after turns at
// [hours into the window, percent].
const paced = (percent: number, gone: number, turns: [number, number][], kind = 'five_hour', more = {}) => {
  const start = NOW - gone * HOUR
  const resetsAt = new Date(start + (kind === 'five_hour' ? 5 : 168) * HOUR).toISOString()
  const samples = turns.map(([at, used]) => ({ at: start + at * HOUR, tokens: 1, limits: { [kind]: used } }))
  const list = meters({ at: NOW, context: null, limits: [{ kind, percentUsed: percent, resetsAt, ...more }] }, samples, NOW, T)
  return list[0]!
}

test('the forecast gives both ends when the recent pace differs', async () => {
  // Three quiet hours in, 22 points in the last one: 30/3 an hour, or 22.
  const burst = paced(30, 3, [[1, 6], [2, 8], [2.5, 19]])
  expect(burst.outlook.forecast).toBe('On pace for ~50–74% at reset')
  expect(burst.outlook.note).toMatch(/^~10%\/h, lately ~22%\/h/)
  // Slowing down reads the same way round.
  expect(paced(30, 3, [[1, 26], [2, 28]]).outlook.forecast).toBe('On pace for ~34–50% at reset')
  // Close to the average: one figure, one rate.
  const steady = paced(30, 3, [[1, 10], [2, 20]])
  expect(steady.outlook.forecast).toBe('On pace for ~50% at reset')
  expect(steady.outlook.note).not.toMatch(/lately/)
  // Ten points apart is where it starts.
  expect(paced(30, 3, [[2, 16]]).outlook.forecast).toBe('On pace for ~50% at reset')
  expect(paced(30, 3, [[2, 15]]).outlook.forecast).toBe('On pace for ~50–60% at reset')
  // One end runs out, whichever it is.
  expect(paced(45, 3, [[2, 10]]).outlook.forecast).toBe('~75% at reset, or out in 1h 34m')
  expect(paced(66, 3, [[2, 60]]).outlook.forecast).toBe('~78% at reset, or out in 1h 33m')
  // Both do.
  expect(paced(60, 2, [[1, 10]]).outlook.forecast).toBe('Runs out in 48m to 1h 20m')
  expect(paced(60, 2, [[1, 28]]).outlook.forecast).toMatch(/^Runs out in 1h 20m, 1h 40m before reset$/)
  // The slow end lands on the reset itself.
  expect(paced(25, 1.25, [[0.25, 0]]).outlook.forecast).toBe('Runs out in 3h 0m, or right at reset')
  // The week goes by its last day.
  expect(paced(30, 72, [[24, 5], [48, 10], [71, 30]], 'seven_day').outlook.forecast).toBe('~70% at reset, or out in 3d 12h')
})

test('with no turns to go by, the recent pace is the average', async () => {
  expect(paced(30, 3, []).outlook.forecast).toBe('On pace for ~50% at reset')
  // The window's first hour is all there is.
  expect(paced(12, 0.8, [[0.4, 2]]).outlook.forecast).toBe('On pace for ~75% at reset')
  // Turns from before this window, or after the figure was reported, don't count.
  expect(paced(30, 3, [[-1, 90]]).outlook.forecast).toBe('On pace for ~50% at reset')
  expect(paced(30, 3, [[2.5, 4]], 'five_hour', { at: NOW - HOUR }).outlook.forecast).toBe('On pace for ~50% at reset')
  // An hour idle with no turn before the figure: still nothing to compare.
  expect(paced(30, 3, [], 'five_hour', { at: NOW - HOUR }).outlook.note).toBe('~10%/h')
  // With one, the idle hour counts as no use.
  expect(paced(30, 3, [[1, 15], [2.5, 4]], 'five_hour', { at: NOW - HOUR }).outlook.forecast).toBe('On pace for ~30–50% at reset')
  // A figure of unknown age has no recent pace.
  expect(paced(30, 3, [[2, 8]], 'five_hour', { at: 0 }).outlook.forecast).toBe('On pace for ~50% at reset')
  // A figure that went down is no pace at all, not a negative one.
  expect(paced(30, 3, [[2, 40]]).outlook.forecast).toBe('On pace for ~30–50% at reset')
})

test('a fast recent pace colors the gauge only past half the limit', async () => {
  // 45%: it says so, in green, and there is no talk of room to spare.
  const early = paced(45, 3, [[2, 10]])
  expect(early).toMatchObject({ level: 'ok', outlook: { mayRunOut: true } })
  expect(early.outlook.runsOut).toBeUndefined()
  expect(paced(50, 3, [[2, 15]])).toMatchObject({ level: 'warn', outlook: { runsOut: true } })
  // 50 + 2 x 30 is the 110% line; 50 + 2 x 29 is under it.
  expect(paced(50, 3, [[2, 20]]).level).toBe('warn')
  expect(paced(50, 3, [[2, 21]]).level).toBe('ok')
  // Too close to the average to count as a burst: 105% and 113%.
  expect(paced(63, 3, [[2, 38]])).toMatchObject({ level: 'ok', outlook: { mayRunOut: true } })
  // Slowing down does not take back what the average says.
  expect(paced(66, 3, [[2, 60]]).level).toBe('warn')
})

test('no room to spare while only the recent pace runs out', async () => {
  // 99% on average and 107% lately: close enough for one figure.
  const week = paced(40, 68, [[44, 24.5]], 'seven_day')
  expect(week.outlook.forecast).toBe('On pace for ~99% at reset')
  expect(week.outlook.mayRunOut).toBe(true)
})

test('turns left goes by the last dozen turns, however long the history', async () => {
  // Thirty turns at 1 point and 1k each, then twelve at 2 points and 5k.
  const samples = Array.from({ length: 42 }, (_, i) => {
    const late = Math.max(0, i - 30)
    return { at: NOW - (42 - i) * 60_000, tokens: 1000 * (i + 4 * late), window: 200_000, limits: { five_hour: i + late } }
  })
  const reading = {
    at: NOW,
    context: { tokens: 85_000, window: 200_000, percent: 43 },
    limits: [{ kind: 'five_hour', percentUsed: 52, resetsAt: new Date(NOW + HOUR).toISOString() }],
  }
  const [context, limit] = meters(reading, samples, NOW, T)
  expect(context!.outlook.turnsLeft).toBe(23)
  expect(context!.trend.length).toBe(12)
  expect(limit!.outlook.turnsLeft).toBe(24)
  expect(limit!.trend.length).toBe(12)
})

test('a turn that still carries the last window\'s figure is not counted in the new one', async ($, on) => {
  const { clock } = engine(on)
  const reset = NOW + 0.1 * HOUR
  await $.session.measure(five(90, reset))
  // A rewind after the reset, before any reply: the old figure, at a new time.
  await clock.advance(0.5 * HOUR)
  await $.session.measure({ ...five(90, reset), ...{ context: MEASURE.context, changed: ['context'] } })
  await clock.advance(0.6 * HOUR)
  await $.session.measure({ ...MEASURE, rateLimits: five(20, reset + 5 * HOUR).rateLimits })
  await clock.advance(0.5 * HOUR)
  await $.session.measure({ ...MEASURE, rateLimits: five(30, reset + 5 * HOUR).rateLimits })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 80 }, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^~20%\/h/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /lately/ })).toBeUndefined()
  await ui.unmount()
})

test('every turn of a busy hour counts toward the pace, and the last dozen draw', async ($, on) => {
  const { clock } = engine(on)
  // 10% at 3 hours in to 50% at 4, over 160 turns.
  for (let i = 0; i <= 160; i++) {
    if (i > 0) await clock.advance(22_500)
    await $.session.measure({ ...MEASURE, rateLimits: five(10 + i / 4, NOW + 2 * HOUR).rateLimits })
  }
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 80 }, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^On pace for ~63–90% at reset$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^~13%\/h, lately ~40%\/h$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▁▁[▂-▅]{10}$/ })).toBeDefined()
  await ui.unmount()
})

test('an early burst does not toast; the same pace later does', async ($, on) => {
  const { toasts } = engine(on)
  await $.session.measure(five(11, NOW + 4.5 * HOUR))
  expect(toasts.length).toBe(0)
  await $.session.measure(five(50, NOW + 4 * HOUR))
  expect(toasts.length).toBe(1)
  expect(toasts[0]).toMatch(/^5-hour at 50% · Runs out in /)
})

test('limit turns left counts from the figure now, and hides past 50', async () => {
  const reading = (percent: number) => ({
    at: NOW,
    context: null,
    limits: [
      { kind: 'five_hour', percentUsed: percent, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
    ],
  })
  const run = [40, 44, 48].map(p => ({ at: NOW, tokens: 1, limits: { five_hour: p } }))
  // Another session took it to 60% since the last turn: 4 a turn from 60.
  expect(meters(reading(60), run, NOW, T)[0]!.outlook.note).toBe('~20%/h · ~10 turns left')
  const slow = [30, 30, 30, 30, 30, 31].map(p => ({ at: NOW, tokens: 1, limits: { five_hour: p } }))
  expect(meters(reading(31), slow, NOW, T)[0]!.outlook.note).toBe('~10%/h')
})

test('a narrow pane keeps only the sparkline bars that fit', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.toast', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const weekly = (percentUsed: number, hours: number, changed: SessionMeasureInput['changed']) => ({
    ...MEASURE,
    rateLimits: [
      { kind: 'seven_day', percentUsed, resetsAt: new Date(NOW + hours * HOUR).toISOString() },
    ],
    changed,
  })
  for (let i = 0; i < 12; i++) {
    await $.session.measure(weekly(10 + i, 96, ['context', 'rateLimits']))
  }
  // "Thu 12:00pm" is wider than "Thu 5:00am", and which one shows depends on the
  // machine's time zone: a reset at each hour of the day covers them all.
  const rooms = new Set<number>()
  for (let hour = 0; hour < 24; hour++) {
    await $.session.measure(weekly(21, 96 + hour, ['rateLimits']))
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 34 } })
    const detail = await ui.find({ type: 'Text', text: /^resets in / })
    // The weekly bars rise; the context ones are flat.
    const bars = await ui.find({ type: 'Text', text: /^[▁▂▃▄▅▆▇█]*[▂▃▄▅▆▇█][▁▂▃▄▅▆▇█]*$/ })
    const room = 32 - detail!.text.length - 1
    rooms.add(room)
    // Every bar that fits, and none where there is room for fewer than three.
    expect(bars?.text.length ?? 0).toBe(room >= 3 ? room : 0)
    await ui.unmount()
  }
  // Both cases came up.
  expect([...rooms].some(room => room >= 3) && [...rooms].some(room => room < 3)).toBe(true)
})

test('threshold settings that make no sense fall back or are bounded', async () => {
  expect(thresholdsFrom({})).toEqual(DEFAULT_THRESHOLDS)
  expect(thresholdsFrom({ contextWarnAt: 'abc', limitDangerAt: '' })).toEqual(DEFAULT_THRESHOLDS)
  expect(thresholdsFrom({ contextDangerAt: '  ', limitWarnAt: true, limitDangerAt: [50] })).toEqual(
    DEFAULT_THRESHOLDS,
  )
  expect(thresholdsFrom({ contextWarnAt: -5 }).contextWarnAt).toBe(0)
  expect(thresholdsFrom({ contextWarnAt: '50', contextDangerAt: 150 })).toMatchObject({
    contextWarnAt: 50,
    contextDangerAt: 100,
  })
  // Yellow set above red: yellow drops to red's line.
  expect(thresholdsFrom({ limitWarnAt: 95, limitDangerAt: 85 })).toMatchObject({
    limitWarnAt: 85,
    limitDangerAt: 85,
  })
})

// Stands for the engine beneath the mod; answers the toasts shown so far. A
// test that answers the store itself says so.
function engine(on: On, { hasStore = true } = {}) {
  const clock = mock.clock(on, { now: NOW })
  if (hasStore) mock.store(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  return { clock, toasts }
}

// One limit and a calm context, as a turn reports them.
const five = (percentUsed: number, resetsAt: number, context = 10): SessionMeasureInput => ({
  ...MEASURE,
  context: { tokens: context * 2000, window: 200_000, percent: context },
  rateLimits: [{ kind: 'five_hour', percentUsed, resetsAt: new Date(resetsAt).toISOString() }],
})

test('a gauge that flips between levels in one window toasts once per level', async ($, on) => {
  const { toasts } = engine(on)
  // 12 minutes left: too late in the window for the pace to color anything.
  const reset = NOW + 0.2 * HOUR
  await $.session.measure(five(75, reset))
  await $.session.measure(five(60, reset))
  await $.session.measure(five(75, reset))
  expect(toasts.length).toBe(1)

  await $.session.measure(five(92, reset))
  expect(toasts.length).toBe(2)
  // Better, then worse again: both were announced.
  await $.session.measure(five(75, reset))
  await $.session.measure(five(92, reset))
  expect(toasts.length).toBe(2)

  // The reset time wobbling by a second is the same window.
  await $.session.measure(five(92, reset + 1000))
  expect(toasts.length).toBe(2)

  // The next window starts over.
  await $.session.measure(five(75, reset + 5 * HOUR))
  expect(toasts.length).toBe(3)
})

test('context toasts again only after it was emptied', async ($, on) => {
  const { toasts } = engine(on)
  const reset = NOW + 4.9 * HOUR
  await $.session.measure(five(1, reset, 61))
  await $.session.measure(five(1, reset, 58))
  await $.session.measure(five(1, reset, 62))
  expect(toasts.length).toBe(1)

  // A compaction, then filling up again.
  await $.session.measure(five(1, reset, 15))
  await $.session.measure(five(1, reset, 61))
  expect(toasts.length).toBe(2)

  // A compaction from red that lands on yellow is good news: quiet, then red
  // again speaks.
  await $.session.measure(five(1, reset, 85))
  expect(toasts.length).toBe(3)
  await $.session.measure(five(1, reset, 70))
  expect(toasts.length).toBe(3)
  await $.session.measure(five(1, reset, 82))
  expect(toasts.length).toBe(4)

  // /clear leaves no tokens at all.
  await $.session.measure(five(1, reset, 0))
  await $.session.measure(five(1, reset, 61))
  expect(toasts.length).toBe(5)
})

test('toast memory survives a reading that leaves the gauge out', async () => {
  const at = (percent: number) =>
    meters({ at: NOW, context: null, limits: [{ kind: 'spend_limit', percentUsed: percent }] }, [], NOW, T)
  const first = alerts(at(75), {})
  expect(first.fresh.length).toBe(1)
  const gone = alerts([], first.marks)
  expect(alerts(at(75), gone.marks).fresh.length).toBe(0)
})

test('alerts off: no toasts', { options: { alerts: false } }, async ($, on) => {
  const { toasts } = engine(on)
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(0)
})

test('band off: nothing of ours above the prompt', { options: { band: false } }, async ($, on) => {
  engine(on)
  await $.session.measure(MEASURE)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Context/ })).toBeUndefined()
  await ui.unmount()
})

test('the blocks style draws in the pane and the band', { options: { glyphs: 'blocks' } }, async ($, on) => {
  engine(on)
  await $.session.measure(MEASURE)
  for (const target of [PANE, BAND]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /^█+$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /[■□]/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a narrow band drops its boxes and stays on one row', async ($, on) => {
  engine(on)
  await $.session.measure(MEASURE)
  const draw = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns } })
    const rows = await ui.findAll({ type: 'Text', text: /^(Ctx|5h|Wk|Context|5-hour|Weekly) .*%$/ })
    await ui.unmount()
    return rows.map(row => row.text)
  }
  expect(await draw(40)).toEqual(['Ctx 65%', '5h 40%', 'Wk 72%'])
  expect(await draw(50)).toEqual(['Ctx ■■■□□ 65%', '5h ■■□□□ 40%', 'Wk ■■■■□ 72%'])
  expect((await draw(110))[0]).toBe('Context ■■■■■■■□□□ 65%')
})

test('the band layout fits its columns, whatever the gauges', async () => {
  const limits = ['five_hour', 'seven_day', 'seven_day_opus'].map(kind => ({ kind, percentUsed: 100 }))
  const context = { tokens: 1, window: 1, percent: 100 }
  const list = meters({ at: NOW, context, limits }, [], NOW, T)
  // Four gauges are too wide for ten boxes each at 70 columns, where three have room.
  expect(bandLayout(list.slice(0, 3), 70).count).toBe(10)
  expect(bandLayout(list, 70).count).toBe(5)
  // The roomier layouts start at 66 and 96 columns, as they always have.
  const small = meters({ at: NOW, context: { ...context, percent: 5 }, limits: [] }, [], NOW, T)
  expect([65, 66, 95, 96].map(n => [bandLayout(small, n).name, bandLayout(small, n).count])).toEqual([
    ['short', 5],
    ['short', 10],
    ['short', 10],
    ['label', 10],
  ])
  // Exactly wide enough, then one column short.
  expect(bandLayout(list.slice(0, 3), 48).count).toBe(5)
  expect(bandLayout(list.slice(0, 3), 47).count).toBe(0)
  expect(bandLayout(list.slice(0, 3), 48, () => 1).count).toBe(0)
})

test('an old reading says so in the pane, and marks the limits in the band', async ($, on) => {
  const { clock } = engine(on)
  await $.session.measure(MEASURE)
  await clock.advance(4 * 60_000)
  const fresh = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await fresh.find({ type: 'Text', text: /^As of/ })).toBeUndefined()
  await fresh.unmount()

  await clock.advance(2 * 60_000)
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ type: 'Text', text: /^As of/ }))?.text).toMatch(/^As of 6m ago\./)
  await pane.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /^5-hour / }))?.text).toMatch(/ ~40%$/)
  expect((await band.find({ type: 'Text', text: /^Weekly / }))?.text).toMatch(/ ~72%$/)
  // Context is this session's own: it is never out of date.
  expect((await band.find({ type: 'Text', text: /^Context / }))?.text).toMatch(/ 65%$/)
  await band.unmount()
})

test('/gauges opens the pane, hides the band and forgets the history', async ($, on) => {
  const { toasts } = engine(on)
  const run = async (args = '') => {
    const typed = { command: 'gauges', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }
    return (await $.command.run(typed as CommandRunInput)).text
  }
  const hasBand = async () => {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const found = await ui.find({ type: 'Text', text: /Context/ })
    await ui.unmount()
    return found !== undefined
  }
  await $.session.measure(MEASURE)
  await $.session.measure({ ...MEASURE, context: { tokens: 134_000, window: 200_000, percent: 67 } })
  expect(toasts.length).toBe(2)

  expect(await run()).toBe('Usage gauges opened.')
  expect(await run('nonsense')).toMatch(/^Usage: /)

  expect(await hasBand()).toBe(true)
  expect(await run('band')).toMatch(/^Band hidden/)
  expect(await hasBand()).toBe(false)
  expect(await run(' BAND ')).toMatch(/^Band shown/)
  expect(await hasBand()).toBe(true)

  const turnsLine = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const found = await ui.find({ type: 'Text', text: /turns? left at this pace/ })
    await ui.unmount()
    return found !== undefined
  }
  expect(await turnsLine()).toBe(true)
  expect(await run('reset')).toMatch(/cleared/)
  expect(await turnsLine()).toBe(false)
  // The toast memory went too: the same levels speak again.
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(4)
})

test('a band choice yields once the setting changes in /config', { options: { band: false } }, async ($, on) => {
  engine(on)
  on('command.register', () => ({ value: { command: 'gauges' } }))
  on('session.usage', () => ({ value: { ...MEASURE, startedAt: NOW } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // Chosen while the setting was on; the module then reloaded with it off.
  let stored: unknown = { shape: 'band-1', value: { isOn: true, setting: true } }
  on('state.get', { key: 'band' }, () => ({ value: { value: stored, version: 1 } }) as never)
  on('state.set', { key: 'band' }, (_, e) => {
    stored = e.value
    return { value: { isSet: true, version: 2 } } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Context/ })).toBeUndefined()
  await ui.unmount()
})

test('the hint follows the model and effort of the last turn', async ($, on) => {
  engine(on)
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  await $.session.measure(MEASURE)
  const step = async (index: number, model: string, more = {}) => {
    const stream = $.turn.step({ turnId: 't', index, model, messageCount: 1, ...more } as never)
    for await (const _ of stream) void _
  }
  const advice = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const found = await ui.find({ type: 'Text', text: / tight until / })
    await ui.unmount()
    return found?.text
  }
  await step(0, 'claude-opus-5-5', { effort: 'high' })
  expect(await advice()).toMatch(/^Weekly tight until .* · try lower effort \(high\)$/)
  // A subagent's request is not the main thread's.
  await step(0, 'claude-sonnet-5-5', { agentId: 'a1' })
  expect(await advice()).toMatch(/lower effort \(high\)$/)
  await step(0, 'claude-sonnet-5-5', { effort: 'low' })
  expect(await advice()).toMatch(/Haiku for simple steps$/)
})

test('a limit of an unknown kind gets a readable name', async () => {
  const name = (kind: string) => {
    const [meter] = meters({ at: NOW, context: null, limits: [{ kind, percentUsed: 5 }] }, [], NOW, T)
    return [meter!.label, meter!.short]
  }
  expect(name('seven_day_opus')).toEqual(['Seven day opus', 'Wk opus'])
  expect(name('overage')).toEqual(['Overage', 'Overage'])
  expect(name('monthly_limit')).toEqual(['Monthly limit', 'Monthly'])
  expect(name('seven_day')).toEqual(['Weekly', 'Wk'])
})

test('each limit forecast has its burn rate', async ($, on) => {
  expect(burnRate(40 / (3 * HOUR), 5 * HOUR)).toBe('~13%/h')
  expect(burnRate(72 / (72 * HOUR), 7 * 24 * HOUR)).toBe('~24%/day')
  expect(burnRate(1 / (4 * HOUR), 5 * HOUR)).toBe('<1%/h')

  const { toasts } = engine(on)
  await $.session.measure(MEASURE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^~13%\/h$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^~24%\/day$/ })).toBeDefined()
  await ui.unmount()
  expect(toasts.some(text => /%\/(h|day)/.test(text))).toBe(false)
})

test(
  'a gauge turned off is not drawn and does not toast',
  { options: { showContext: false, showWeekly: false } },
  async ($, on) => {
    const { toasts } = engine(on)
    await $.session.measure(MEASURE)
    for (const target of [PANE, BAND]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      expect(await ui.find({ type: 'Text', text: /5-hour/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /Context|Weekly/ })).toBeUndefined()
      await ui.unmount()
    }
    expect(toasts.length).toBe(0)
  },
)

test(
  'with every gauge off the pane says where they went',
  { options: { showContext: false, showFiveHour: false, showWeekly: false } },
  async ($, on) => {
    engine(on)
    await $.session.measure(MEASURE)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /off in \/config/ })).toBeDefined()
    await ui.unmount()
  },
)

test('the 24h clock', { options: { clock: '24h' } }, async ($, on) => {
  expect(clock(NOW + HOUR, NOW, '24h')).toMatch(/^\d\d:\d\d$/)
  expect(clock(NOW + 72 * HOUR, NOW, '24h')).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/)

  engine(on)
  await $.session.measure(MEASURE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^resets in 2h 0m · \d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tight until \w{3} \d\d:\d\d/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\d(am|pm)/ })).toBeUndefined()
  await ui.unmount()
})

test('a reload keeps the age of figures that did not change', async ($, on) => {
  const { clock } = engine(on)
  on('command.register', () => ({ value: { command: 'gauges' } }))
  on('session.usage', () => ({ value: { ...MEASURE, startedAt: NOW } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.measure(MEASURE)
  await clock.advance(10 * 60_000)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^As of 10m ago/ })).toBeDefined()
  await ui.unmount()
})

test('toast memory stored by 0.2.3 is declined', async ($, on) => {
  const { toasts } = engine(on)
  const stored = { shape: 'alerted-1', value: { context: 'warn@' } }
  on('state.get', { key: 'alerted' }, () => ({ value: { value: stored, version: 1 } }) as never)
  on('state.set', { key: 'alerted' }, () => ({ value: { isSet: true, version: 2 } }) as never)
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(2)
})

test('no room to spare while a gauge that is turned off is nearly full', async () => {
  const limits = [
    { kind: 'five_hour', percentUsed: 20, resetsAt: new Date(NOW + HOUR / 2).toISOString() },
    { kind: 'seven_day', percentUsed: 97, resetsAt: new Date(NOW + HOUR).toISOString() },
  ]
  const all = meters({ at: NOW, context: null, limits }, [], NOW, T)
  const shown = all.filter(one => one.id === 'five_hour')
  expect(hint(shown, null, NOW)).toMatch(/^Room to spare/)
  expect(hint(shown, null, NOW, '12h', all)).toBeUndefined()
})

const WEEK_RESET = new Date(NOW + 96 * HOUR).toISOString()
const FIVE_RESET = new Date(NOW + 2 * HOUR).toISOString()

test('no room to spare while another limit is forecast to run out', async () => {
  const week = (percent: number, gone: number) =>
    meters(
      {
        at: NOW,
        context: null,
        limits: [
          { kind: 'five_hour', percentUsed: 20, resetsAt: new Date(NOW + 0.5 * HOUR).toISOString() },
          { kind: 'seven_day', percentUsed: percent, resetsAt: new Date(NOW + (1 - gone) * 168 * HOUR).toISOString() },
        ],
      },
      [],
      NOW,
      T,
    )
  // Too early to color the weekly gauge, but it says it runs out.
  const list = week(20, 0.15)
  expect(list[1]).toMatchObject({ level: 'ok' })
  expect(hint(list, null, NOW)).toBeUndefined()
  // The same with the weekly gauge turned off.
  expect(hint(list.slice(0, 1), null, NOW, '12h', list)).toBeUndefined()
  expect(hint(week(10, 0.15), null, NOW)).toMatch(/^Room to spare before the /)
})

test('a newer figure from another session wins, and context stays this one\'s own', async ($, on) => {
  let stored: Record<string, unknown> = {}
  const { clock } = engine(on, { hasStore: false })
  on('command.register', () => ({ value: { command: 'gauges' } }))
  on('session.usage', () => ({ value: { ...MEASURE, startedAt: NOW } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: stored }))
  on('store.set', (_, e) => {
    stored = e.value as Record<string, unknown>
    return { value: undefined }
  })
  await $.session.measure(MEASURE)
  // This session's own limits went out, and nothing else.
  expect(stored).toEqual({
    seven_day: { at: NOW, percentUsed: 72, resetsAt: WEEK_RESET },
    five_hour: { at: NOW, percentUsed: 40, resetsAt: FIVE_RESET },
  })

  // Six minutes on, another session has spent more of the 5-hour window.
  stored = { ...stored, five_hour: { at: NOW + 5.5 * 60_000, percentUsed: 55, resetsAt: FIVE_RESET } }
  await clock.advance(6 * 60_000)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /^5-hour / }))?.text).toMatch(/ 55%$/)
  expect((await band.find({ type: 'Text', text: /^Weekly / }))?.text).toMatch(/ ~72%$/)
  expect((await band.find({ type: 'Text', text: /^Context / }))?.text).toMatch(/ 65%$/)
  await band.unmount()

  // The minute tick brings the next one in, with no reply here.
  stored = { ...stored, seven_day: { at: NOW + 6.5 * 60_000, percentUsed: 80, resetsAt: WEEK_RESET } }
  await clock.advance(60_000)
  const later = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await later.find({ type: 'Text', text: /^Weekly / }))?.text).toMatch(/ 80%$/)
  await later.unmount()

  // A reply that moves no figure is still news: it goes out with its time.
  await $.session.measure({ ...MEASURE, changed: ['cost'] })
  expect((stored.five_hour as { at: number }).at).toBe(NOW + 7 * 60_000)
  // And it doesn't beat the figure another session had meanwhile.
  stored = { ...stored, five_hour: { at: NOW + 7.5 * 60_000, percentUsed: 60, resetsAt: FIVE_RESET } }
  await clock.advance(6 * 60_000)

  // A /clear changes the context alone: no new limits, so nothing goes out.
  const before = JSON.stringify(stored)
  await $.session.measure({ ...MEASURE, context: { tokens: 0, window: 200_000, percent: 0 }, changed: ['context'] })
  expect(JSON.stringify(stored)).toBe(before)
  // Nor does it make the old ones look new. The pane gives the oldest's age.
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /^As of 6m ago/ })).toBeDefined()
  await pane.unmount()
})

test('only newer figures for the same window, or the one after it, are taken', async () => {
  const own = (resetsAt: string) => ({
    at: NOW - 60_000,
    context: null,
    limits: [{ kind: 'five_hour', percentUsed: 40, resetsAt }],
  })
  const other = (at: number, resetsAt: string) => ({ five_hour: { at, percentUsed: 70, resetsAt } })
  const percent = (reading: ReturnType<typeof own>, shared: ReturnType<typeof other>) =>
    freshest(reading, shared, NOW).limits[0]!.percentUsed
  const later = new Date(NOW + 4 * HOUR).toISOString()
  const ended = new Date(NOW - 30_000).toISOString()

  expect(percent(own(FIVE_RESET), other(NOW, FIVE_RESET))).toBe(70)
  expect(percent(own(FIVE_RESET), other(NOW - 120_000, FIVE_RESET))).toBe(40)
  // A different window while this one runs: another account.
  expect(percent(own(FIVE_RESET), other(NOW, later))).toBe(40)
  expect(percent(own(ended), other(NOW, later))).toBe(70)
  // A limit this session never had (an API key) is not added.
  expect(freshest({ ...own(FIVE_RESET), limits: [] }, other(NOW, FIVE_RESET), NOW).limits).toEqual([])

  // An older reading never overwrites a newer stored one.
  const stored = other(NOW, FIVE_RESET)
  expect(share(stored, own(FIVE_RESET))).toEqual(stored)
})

test('a damaged store is ignored', async ($, on) => {
  const good = { at: NOW, percentUsed: 5, resetsAt: FIVE_RESET }
  for (const bad of [null, 'x', 7, [good]]) expect(sharedFrom(bad, NOW)).toEqual({})
  expect(
    sharedFrom(
      {
        a: good,
        b: null,
        c: { ...good, at: '1' },
        d: { ...good, resetsAt: 'soon' },
        e: { ...good, percentUsed: -1 },
        f: { ...good, at: NOW + 1 },
        g: { ...good, percentUsed: 1e308 },
        h: { ...good, resetsAt: '9999-01-01T00:00:00Z' },
        i: { ...good, resetsAt: new Date(NOW - 8 * 24 * HOUR).toISOString() },
      },
      NOW,
    ),
  ).toEqual({ a: good })

  const { toasts } = engine(on, { hasStore: false })
  on('store.get', () => {
    throw new Error('locked')
  })
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(2)
})

// What session.start needs beneath it.
function starts(on: On, usage: SessionMeasureInput = MEASURE) {
  on('command.register', () => ({ value: { command: 'gauges' } }))
  on('session.usage', () => ({ value: { ...usage, startedAt: NOW } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

test('a figure stored during the auto-compact estimate is kept', async ($, on) => {
  const { clock } = engine(on, { hasStore: false })
  const theirs = { at: NOW + 100, percentUsed: 55, resetsAt: FIVE_RESET }
  let stored: Record<string, unknown> = {}
  on('store.get', () => ({ value: stored }))
  on('store.set', (_, e) => {
    stored = e.value as Record<string, unknown>
    return { value: undefined }
  })
  on('session.usage', async () => {
    stored = { five_hour: theirs }
    await clock.advance(200)
    return { value: { ...MEASURE, startedAt: NOW } as never }
  })
  await $.session.measure(MEASURE)
  expect(stored.five_hour).toEqual(theirs)
})

test('figures from before the mod loaded count as old', async ($, on) => {
  engine(on, { hasStore: false })
  starts(on)
  on('store.get', () => ({
    value: { five_hour: { at: NOW - 60_000, percentUsed: 88, resetsAt: FIVE_RESET } },
  }))
  await $.session.start(START)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /^5-hour / }))?.text).toMatch(/ 88%$/)
  expect((await band.find({ type: 'Text', text: /^Weekly / }))?.text).toMatch(/ ~72%$/)
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /^From before the gauges loaded\. Chats/ })).toBeDefined()
  await pane.unmount()
})

test('another session\'s new window does not inherit the old one\'s turns', async () => {
  const run = [86, 90, 94].map(p => ({ at: NOW - 2 * HOUR, tokens: 1, limits: { five_hour: p } }))
  const own = {
    at: NOW - 2 * HOUR,
    context: null,
    limits: [{ kind: 'five_hour', percentUsed: 94, resetsAt: new Date(NOW - HOUR).toISOString() }],
  }
  const shared = { five_hour: { at: NOW, percentUsed: 3, resetsAt: new Date(NOW + 4 * HOUR).toISOString() } }
  const list = meters(freshest(own, shared, NOW), run, NOW, T)
  expect(list[0]!.percent).toBe(3)
  expect(list[0]!.outlook.turnsLeft).toBeUndefined()
  expect(hint(list, null, NOW)).toBeUndefined()
})

test('a store that refuses the write changes nothing here', async ($, on) => {
  const { toasts } = engine(on, { hasStore: false })
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => {
    throw new Error('locked')
  })
  await $.session.measure(MEASURE)
  await $.session.measure(MEASURE)
  expect(toasts.length).toBe(2)
})

test('the pane gives the age of its oldest figure', async ($, on) => {
  const { clock } = engine(on, { hasStore: false })
  on('store.set', () => ({ value: undefined }))
  on('store.get', () => ({
    value: { five_hour: { at: NOW + 60_000, percentUsed: 50, resetsAt: FIVE_RESET } },
  }))
  starts(on)
  await $.session.measure(MEASURE)
  await clock.advance(10 * 60_000)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^As of 10m ago/ })).toBeDefined()
  await ui.unmount()
})

test('a limit that moves is a new report; one that only leaves is not', async ($, on) => {
  const { clock } = engine(on)
  const weekly = async () => {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const found = await ui.find({ type: 'Text', text: /^Weekly / })
    await ui.unmount()
    return found?.text
  }
  await $.session.measure(MEASURE)
  await clock.advance(6 * 60_000)
  // The 5-hour window ran out and left: the weekly figure is as old as it was.
  const left = MEASURE.rateLimits.filter(one => one.kind === 'seven_day')
  await $.session.measure({ ...MEASURE, rateLimits: left, changed: ['rateLimits'] })
  expect(await weekly()).toMatch(/ ~72%$/)

  await $.session.measure({ ...MEASURE, rateLimits: [{ ...left[0]!, percentUsed: 73 }], changed: ['rateLimits'] })
  expect(await weekly()).toMatch(/ 73%$/)
})
