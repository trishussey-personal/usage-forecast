// Pure gauge logic: no $, so the hooks module and the tests share it.

import type {
  UsageForecastAlert,
  UsageForecastLimit,
  UsageForecastModel,
  UsageForecastReading,
  UsageForecastSample,
  UsageForecastShared,
} from '../types'

export type Level = 'ok' | 'warn' | 'danger'

export type Thresholds = {
  contextWarnAt: number
  contextDangerAt: number
  limitWarnAt: number
  limitDangerAt: number
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  contextWarnAt: 60,
  contextDangerAt: 80,
  limitWarnAt: 70,
  limitDangerAt: 90,
}

// Settings as typed in /config: a value that is not a number falls back to
// its default, every value is kept within 0-100, and yellow never sits above
// red, so a slip can't silence the colors.
export function thresholdsFrom(options: Record<string, unknown>): Thresholds {
  const percent = (key: keyof Thresholds) => {
    const raw = options[key]
    const n =
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim() !== ''
          ? Number(raw)
          : NaN
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : DEFAULT_THRESHOLDS[key]
  }
  const contextDangerAt = percent('contextDangerAt')
  const limitDangerAt = percent('limitDangerAt')
  return {
    contextWarnAt: Math.min(percent('contextWarnAt'), contextDangerAt),
    contextDangerAt,
    limitWarnAt: Math.min(percent('limitWarnAt'), limitDangerAt),
    limitDangerAt,
  }
}

export type Meter = {
  id: string
  label: string
  short: string
  percent: number
  level: Level
  // The window reset after the reading: the figure is old until the next turn.
  isReset: boolean
  // No figure yet: drawn dim, without a level word.
  isPending?: boolean
  // "76k / 200k", or "resets in 2h 14m".
  detail: string
  // Percent at each recent turn, oldest first, for the sparkline.
  trend: number[]
  resetsAt?: number
  // When a limit's figure was reported. Context is always this session's own.
  at?: number
  outlook: Outlook
}

// Where a gauge is heading. Every field is absent when there is too little to
// go on.
export type Outlook = {
  // "On pace for ~58% at reset", "Runs out in 1h 10m ...", or both ends when the
  // recent pace differs ("~67% at reset, or out in 1h 10m"), and for context
  // "~9 turns left at this pace". Toasts repeat it.
  forecast?: string
  // "~13%/h, lately ~25%/h · ~15 turns left" for a limit: its own line, kept out of toasts.
  note?: string
  // Turns until the window fills (or context auto-compacts), at recent pace.
  turnsLeft?: number
  // Context counts toward the auto-compact line, not the full window.
  compacts?: boolean
  // The pace, average or recent, runs the window out before it resets, on
  // enough evidence to color the gauge.
  runsOut?: boolean
  // Either pace, average or recent, runs out, on however little evidence and
  // even if the forecast shows only the other: no color, but no talk of room to
  // spare either.
  mayRunOut?: boolean
}

export type ClockStyle = '12h' | '24h'

const HOUR = 3_600_000
const DAY = 24 * HOUR

// Each window's length, so its start is resetsAt less the length, and how far
// back its recent pace looks: a whole day for the week, so nights count too.
const WINDOWS: Record<string, { label: string; short: string; lengthMs?: number; recentMs?: number }> = {
  five_hour: { label: '5-hour', short: '5h', lengthMs: 5 * HOUR, recentMs: HOUR },
  seven_day: { label: 'Weekly', short: 'Wk', lengthMs: 7 * DAY, recentMs: DAY },
  spend_limit: { label: 'Spend', short: '$' },
}

// A window this version has no name for: "seven_day_opus" reads
// "Seven day opus", and "Wk opus" where space is tight.
function nameFor(kind: string): { label: string; short: string } {
  const words = kind.split(/[_\s-]+/).filter(Boolean)
  const spaced = words.join(' ') || 'Limit'
  const label = spaced[0]!.toUpperCase() + spaced.slice(1)
  const family = Object.keys(WINDOWS).find(one => kind.startsWith(`${one}_`))
  const short = family
    ? `${WINDOWS[family]!.short} ${kind.slice(family.length + 1).replace(/_/g, ' ')}`
    : label.split(' ')[0]!
  return { label, short }
}

// Below this share of a window gone, a projection is noise (3% in five
// minutes "projects" 180%), so no pace is drawn and no color escalates.
const MIN_ELAPSED = 0.1

// A pace that runs out is said as soon as it is drawn, but colors the gauge
// (and so toasts and hints) only when it lands well past full, with this share
// of the window gone or this much of the limit used. A burst at the start
// projects past 100% and then settles.
const FIRM_PROJECTED = 110
const FIRM_ELAPSED = 0.25
const FIRM_PERCENT = 50

// Theme keys: they follow the person's light or dark theme.
export const COLORS: Record<Level, string> = {
  ok: 'success',
  warn: 'warning',
  danger: 'error',
}

// A word beside the color, so the state reads without it.
export const WORDS: Record<Level, string> = {
  ok: 'OK',
  warn: 'Watch',
  danger: 'High',
}

export const GLYPHS = {
  boxes: { full: '■', empty: '□' },
  blocks: { full: '█', empty: '░' },
} as const

export type GlyphStyle = keyof typeof GLYPHS

export function levelFor(percent: number, warnAt: number, dangerAt: number): Level {
  if (percent >= dangerAt) return 'danger'
  if (percent >= warnAt) return 'warn'
  return 'ok'
}

const RANK: Record<Level, number> = { ok: 0, warn: 1, danger: 2 }

function worse(a: Level, b: Level): Level {
  return RANK[a] >= RANK[b] ? a : b
}

// Boxes filled for a percentage: any use at all shows one box, and only a
// full window fills the last.
export function boxes(percent: number, count: number, style: GlyphStyle) {
  const { full, empty } = GLYPHS[style] ?? GLYPHS.boxes
  const clamped = Math.max(0, Math.min(100, percent))
  let filled = Math.round((clamped / 100) * count)
  if (clamped > 0 && filled === 0) filled = 1
  if (clamped < 100 && filled === count) filled = count - 1
  return { filled: full.repeat(filled), empty: empty.repeat(count - filled) }
}

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

// A reset as a wall-clock time in the runtime's local zone: "4:42pm" within
// the day, "Fri 9:00am" further out; "16:42" and "Fri 09:00" on a 24h clock.
export function clock(at: number, now: number, style: ClockStyle = '12h'): string {
  const date = new Date(at)
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const time =
    style === '24h'
      ? `${String(hours).padStart(2, '0')}:${minutes}`
      : `${hours % 12 || 12}:${minutes}${hours < 12 ? 'am' : 'pm'}`
  if (at - now < 20 * HOUR) return time
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]} ${time}`
}

const SPARKS = '▁▂▃▄▅▆▇█'

// Recent percentages as one bar each, scaled to their own range so a slow
// climb still shows, but over at least MIN_SPAN points so a one-point step
// (limits move in whole points) draws small; flat when nothing moved.
const MIN_SPAN = 5

export function sparkline(values: number[]): string {
  if (values.length < 2) return ''
  const low = Math.min(...values)
  const span = Math.max(Math.max(...values) - low, MIN_SPAN)
  return values
    .map(v => SPARKS[Math.round(((v - low) / span) * (SPARKS.length - 1))])
    .join('')
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

// Where a speed lands at the reset, and when it fills the window if sooner.
function project(percent: number, perMs: number, remaining: number) {
  const landsAt = percent + perMs * remaining
  const msToFull = (100 - percent) / perMs
  return {
    landsAt,
    projected: Math.round(landsAt),
    runsOutIn: msToFull < remaining ? msToFull : null,
    perMs,
  }
}

// Straight-line pace over the part of the window gone: where it lands at the
// reset, whether it runs out first, how fast it is going, and whether there is
// enough behind it to color a gauge.
export function pace(percent: number, resetsAt: number, lengthMs: number, now: number) {
  const remaining = resetsAt - now
  const elapsed = lengthMs - remaining
  if (remaining <= 0 || percent <= 0 || elapsed < lengthMs * MIN_ELAPSED) {
    return null
  }
  const perMs = percent / elapsed
  return {
    ...project(percent, perMs, remaining),
    remaining,
    isFirm:
      percent / (elapsed / lengthMs) >= FIRM_PROJECTED &&
      (elapsed >= lengthMs * FIRM_ELAPSED || percent >= FIRM_PERCENT),
  }
}

// A window's percent used at a moment in it.
type Point = { at: number; percent: number }

// The speed over the last `spanMs`, from the points known in the window, oldest
// first. Between two points the climb is taken as even, so a gap in the history
// reads as the average across it; after the last, nothing more was used.
export function recentSpeed(points: Point[], now: number, spanMs: number): number {
  const from = Math.max(now - spanMs, points[0]!.at)
  const next = points.findIndex(one => one.at > from)
  const last = points[points.length - 1]!
  let then = last.percent
  if (next > 0) {
    const a = points[next - 1]!
    const b = points[next]!
    then = a.percent + ((b.percent - a.percent) * (from - a.at)) / (b.at - a.at)
  }
  return now > from ? Math.max(0, last.percent - then) / (now - from) : 0
}

// Under these the two paces say the same thing, and one figure is enough.
const SPREAD_POINTS = 10
const SPREAD_SHARE = 0.1

// A limit's forecast: the average pace since the window began, and the recent
// one where it lands somewhere else. The two are the ends of a range, in the
// order of their size. Null while it is too early for either.
function limitOutlook(percent: number, points: Point[], resetsAt: number, lengthMs: number, recentMs: number, now: number) {
  const average = pace(percent, resetsAt, lengthMs, now)
  if (!average) return null
  const { remaining } = average
  const recent = project(percent, points.length > 0 ? recentSpeed(points, now, recentMs) : average.perMs, remaining)
  const rate = burnRate(average.perMs, lengthMs)
  const isApart =
    average.runsOutIn !== null && recent.runsOutIn !== null
      ? Math.abs(average.runsOutIn - recent.runsOutIn) >= lengthMs * SPREAD_SHARE
      : Math.abs(average.landsAt - recent.landsAt) >= SPREAD_POINTS
  // A burst can color the gauge too, but only past half the limit.
  const isBurst = isApart && recent.landsAt >= FIRM_PROJECTED && percent >= FIRM_PERCENT
  const [low, high] = isApart && recent.perMs < average.perMs ? [recent, average] : [average, isApart ? recent : average]

  let forecast: string
  if (high.runsOutIn === null) {
    forecast = `On pace for ~${isApart ? `${low.projected}–` : ''}${high.projected}% at reset`
  } else if (low.runsOutIn === null && low.projected >= 100) {
    forecast = `Runs out in ${duration(high.runsOutIn)}, or right at reset`
  } else if (low.runsOutIn === null) {
    forecast = `~${low.projected}% at reset, or out in ${duration(high.runsOutIn)}`
  } else if (isApart) {
    forecast = `Runs out in ${duration(high.runsOutIn)} to ${duration(low.runsOutIn)}`
  } else {
    forecast = `Runs out in ${duration(high.runsOutIn)}, ${duration(remaining - high.runsOutIn)} before reset`
  }
  return {
    forecast,
    rate: isApart ? `${rate}, lately ${burnRate(recent.perMs, lengthMs)}` : rate,
    mayRunOut: average.runsOutIn !== null || recent.runsOutIn !== null,
    runsOut: (average.runsOutIn !== null && average.isFirm) || isBurst,
  }
}

// "~13%/h", or "~24%/day" for a window of days, where an hour barely shows.
export function burnRate(perMs: number, lengthMs: number): string {
  const [unit, ms] = lengthMs > DAY ? ['day', DAY] : ['h', HOUR]
  const percent = Math.round(perMs * ms)
  return percent < 1 ? `<1%/${unit}` : `~${percent}%/${unit}`
}

// Turns left before a value reaches its ceiling, from the average growth of
// the turns since the last drop (a compaction, /clear or a reset starts the
// count over).
// `current` is the figure now, when newer than the last sample (another
// session spends the same limit windows between this one's turns).
export function turnsLeft(values: number[], ceiling: number, current?: number): number | null {
  let start = 0
  for (let i = 1; i < values.length; i++) {
    if (values[i]! < values[i - 1]!) start = i
  }
  const run = values.slice(start)
  if (run.length < 2) return null
  const growth = (run[run.length - 1]! - run[0]!) / (run.length - 1)
  if (growth <= 0) return null
  const now = Math.max(current ?? run[run.length - 1]!, run[run.length - 1]!)
  return Math.max(0, Math.floor((ceiling - now) / growth))
}

const turns = (n: number) => `~${n} turn${n === 1 ? '' : 's'}`

function contextMeter(
  context: NonNullable<UsageForecastReading['context']>,
  compactAt: number | undefined,
  samples: UsageForecastSample[],
  t: Thresholds,
): Meter {
  // Auto-compact fires before the window is full: count toward that line.
  const ceiling = compactAt && compactAt < context.window ? compactAt : context.window
  const recent = samples.slice(-TURNS)
  const left = turnsLeft(
    recent.map(one => one.tokens),
    ceiling,
  )
  const until = ceiling === context.window ? 'left at this pace' : 'until auto-compact'
  return {
    id: 'context',
    label: 'Context',
    short: 'Ctx',
    percent: context.percent,
    level: levelFor(context.percent, t.contextWarnAt, t.contextDangerAt),
    isReset: false,
    detail: `${tokens(context.tokens)} / ${tokens(context.window)}`,
    trend: recent
      .filter(one => one.window)
      .map(one => Math.round((one.tokens / one.window!) * 100)),
    outlook: {
      ...(left === null ? {} : { forecast: `${turns(left)} ${until}`, turnsLeft: left }),
      ...(ceiling === context.window ? {} : { compacts: true }),
    },
  }
}

// The latest turns that sparklines and turns left go by.
const TURNS = 12

// Past this many turns the estimate is noise from whole-point steps.
const MAX_TURNS = 50

function limitMeter(
  limit: UsageForecastLimit,
  samples: UsageForecastSample[],
  readAt: number,
  now: number,
  t: Thresholds,
  clockStyle: ClockStyle,
): Meter {
  const known = WINDOWS[limit.kind]
  const resetsAt = limit.resetsAt ? Date.parse(limit.resetsAt) : NaN
  const hasReset = Number.isFinite(resetsAt)
  const isReset = hasReset && resetsAt <= now
  const percent = isReset ? 0 : limit.percentUsed
  let level = levelFor(percent, t.limitWarnAt, t.limitDangerAt)
  let forecast: string | undefined
  let rate: string | undefined
  let runsOut = false
  let mayRunOut = false
  const readingAt = limit.at ?? readAt
  const trend = samples
    .slice(-TURNS)
    .map(one => one.limits?.[limit.kind])
    .filter((v): v is number => v !== undefined)
  // Count this window's turns alone: the figure may be another session's, in a
  // window that began after this one's last turn.
  const startsAt = hasReset && known?.lengthMs ? resetsAt - known.lengthMs : -Infinity
  const run = samples.flatMap(one => {
    const used = one.limits?.[limit.kind]
    return used !== undefined && one.at >= startsAt ? [{ at: one.at, percent: used }] : []
  })
  const counted =
    isReset || percent >= 100
      ? null
      : turnsLeft(
          run.slice(-TURNS).map(one => one.percent),
          100,
          percent,
        )
  const left = counted !== null && counted <= MAX_TURNS ? counted : null

  if (isReset) {
    forecast = 'Window reset; your next turn refreshes it'
  } else if (percent >= 100) {
    forecast = 'Limit reached'
  } else if (hasReset && known?.lengthMs && known.recentMs) {
    // The window began empty and stands at this figure as of its reading. With
    // no turn in between (or a figure of unknown age, at 0) there is nothing to
    // tell a recent pace from the average.
    const between = run.filter(one => one.at > startsAt && one.at < readingAt)
    const points =
      between.length > 0 ? [{ at: startsAt, percent: 0 }, ...between, { at: readingAt, percent }] : []
    const outlook = limitOutlook(percent, points, resetsAt, known.lengthMs, known.recentMs, now)
    if (outlook) ({ forecast, rate, mayRunOut, runsOut } = outlook)
    if (runsOut) level = worse(level, 'warn')
  }

  const note = [rate, left === null ? undefined : `${turns(left)} left`].filter(Boolean).join(' · ')
  const { label, short } = known ?? nameFor(limit.kind)

  return {
    id: limit.kind,
    label,
    short,
    percent,
    level,
    isReset,
    detail: isReset
      ? 'reset'
      : hasReset
        ? `resets in ${duration(resetsAt - now)} · ${clock(resetsAt, now, clockStyle)}`
        : '',
    trend,
    at: readingAt,
    ...(hasReset ? { resetsAt } : {}),
    outlook: {
      ...(forecast ? { forecast } : {}),
      ...(note ? { note } : {}),
      ...(left === null ? {} : { turnsLeft: left }),
      ...(runsOut ? { runsOut } : {}),
      ...(mayRunOut ? { mayRunOut } : {}),
    },
  }
}

const ORDER = ['context', 'five_hour', 'seven_day']

// No context tokens yet (a new session, or just after /clear): an empty,
// dim context gauge says so, rather than the gauge looking missing.
function pendingContext(): Meter {
  return {
    id: 'context',
    label: 'Context',
    short: 'Ctx',
    percent: 0,
    level: 'ok',
    isReset: false,
    isPending: true,
    detail: 'Fills after the next reply',
    trend: [],
    outlook: {},
  }
}

// Two reset times for one window: the same moment, give or take a wobble.
const isSameReset = (a: number, b: number) => Math.abs(a - b) <= 60_000

// What the store holds, checked: it is a file, and another version of the mod
// may have written it. A reading time ahead of now (a clock set back) would
// never be beaten, so it is dropped; so are windows long over or absurdly far
// off, and the reset time is written out afresh.
export function sharedFrom(stored: unknown, now: number): UsageForecastShared {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
  const good = Object.entries(stored).flatMap(([kind, one]) => {
    const { at, percentUsed, resetsAt } = (one ?? {}) as Record<string, unknown>
    const reset = typeof resetsAt === 'string' ? Date.parse(resetsAt) : NaN
    return typeof at === 'number' && at <= now &&
      typeof percentUsed === 'number' && percentUsed >= 0 && percentUsed <= 1000 &&
      reset > now - 7 * DAY && reset < now + 366 * DAY
      ? [[kind, { at, percentUsed, resetsAt: new Date(reset).toISOString() }] as const]
      : []
  })
  return Object.fromEntries(good)
}

// The shared figures with a reading's own added where they are newer.
export function share(shared: UsageForecastShared, reading: UsageForecastReading): UsageForecastShared {
  const next = { ...shared }
  for (const { kind, percentUsed, resetsAt } of reading.limits) {
    if (!resetsAt || (shared[kind]?.at ?? 0) > reading.at) continue
    next[kind] = { at: reading.at, percentUsed, resetsAt }
  }
  return next
}

// The reading with each limit at its newest known figure. The mod cannot see
// which account a session uses, so it goes by the window: another session's
// figure counts only for a limit this session has too, in the same window, or
// in a live one after this session's own has ended.
export function freshest(
  reading: UsageForecastReading,
  shared: UsageForecastShared,
  now: number,
): UsageForecastReading {
  const limits = reading.limits.map(own => {
    const other = shared[own.kind]
    if (!other || other.at <= reading.at || !own.resetsAt) return own
    const ownReset = Date.parse(own.resetsAt)
    const otherReset = Date.parse(other.resetsAt)
    const isOurs = isSameReset(ownReset, otherReset) || (ownReset <= now && otherReset > now)
    return isOurs ? { kind: own.kind, ...other } : own
  })
  return { ...reading, limits }
}

// Every gauge the reading has a figure for, context first, then the windows.
// Context with no tokens yet is drawn pending; with tokens but no reported
// window there is no percentage to draw, so it is left out.
export function meters(
  reading: UsageForecastReading,
  samples: UsageForecastSample[],
  now: number,
  t: Thresholds,
  clockStyle: ClockStyle = '12h',
): Meter[] {
  const list: Meter[] = []
  if (reading.context) list.push(contextMeter(reading.context, reading.compactAt, samples, t))
  else if (reading.contextPending) list.push(pendingContext())
  for (const limit of reading.limits) list.push(limitMeter(limit, samples, reading.at, now, t, clockStyle))
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length)
  return list.sort((a, b) => rank(a.id) - rank(b.id))
}

// A drop of this many points is a compaction, a /clear or a bigger window, not
// the small dip of an old tool result leaving the context.
const CONTEXT_DROP = 10

// What still holds of a gauge's mark: nothing in a limit's next window (a reset
// time that clearly moved, not a second's wobble), and for a context that was emptied,
// the level it landed at, so a compaction from red to yellow stays quiet.
function carryMark(meter: Meter, mark: UsageForecastAlert): UsageForecastAlert | undefined {
  if (meter.id === 'context') {
    const isEmptied = meter.isPending || meter.percent <= mark.percent - CONTEXT_DROP
    if (!isEmptied) return mark
    return meter.level === 'ok' ? undefined : { level: meter.level, percent: meter.percent }
  }
  if (meter.resetsAt === undefined || mark.resetsAt === undefined) return mark
  return isSameReset(meter.resetsAt, mark.resetsAt) ? mark : undefined
}

// Which gauges to announce: those at a level worse than any announced in the
// same window, so one that flips between two levels speaks once. `marks` is the
// memory to keep for next time; a gauge missing from the list keeps its mark.
export function alerts(list: Meter[], seen: Record<string, UsageForecastAlert>) {
  const marks = { ...seen }
  const fresh: Meter[] = []
  for (const meter of list) {
    const old = marks[meter.id]
    const mark = old && carryMark(meter, old)
    if (!mark) delete marks[meter.id]
    const isWorse = RANK[meter.level] > RANK[mark?.level ?? 'ok']
    if (isWorse) fresh.push(meter)
    if (!mark && !isWorse) continue
    const resetsAt = meter.resetsAt ?? mark?.resetsAt
    marks[meter.id] = {
      level: isWorse ? meter.level : mark!.level,
      // The highest seen, so a slow slide down still adds up to a drop.
      percent: Math.max(meter.percent, mark?.percent ?? 0),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    }
  }
  return { fresh, marks }
}

// The band's layouts, roomiest first: each needs `from` columns and to fit.
const LAYOUTS = [
  { from: 96, name: 'label', count: 10, gap: 3 },
  { from: 66, name: 'short', count: 10, gap: 3 },
  { from: 0, name: 'short', count: 5, gap: 3 },
  { from: 0, name: 'short', count: 0, gap: 2 },
] as const

// The roomiest layout that keeps the band on one row; under that, figures
// alone. `extra` is the cells a gauge's figure takes beyond its percentage.
export function bandLayout(list: Meter[], columns: number, extra: (meter: Meter) => number = () => 0) {
  const fits = (one: (typeof LAYOUTS)[number]) => {
    const cells = list.map(
      meter =>
        meter[one.name].length +
        (one.count ? one.count + 1 : 0) +
        ` ${meter.percent}%`.length +
        extra(meter),
    )
    const gaps = one.gap * (list.length - 1)
    // Two more for the band's own padding.
    return columns >= one.from && cells.reduce((a, b) => a + b, gaps + 2) <= columns
  }
  return LAYOUTS.find(fits) ?? LAYOUTS[LAYOUTS.length - 1]!
}

// A few turns left, or a pace that runs out: worth a nudge.
const TIGHT_TURNS = 5
const HIGH_EFFORT: unknown[] = ['high', 'xhigh', 'max']

// What to try when a limit runs tight: the first that fits the model in use,
// each model stepping down to the next cheaper one. None fits a Haiku, or a
// model with no name here, unless its effort is known to be medium or more.
const LEVERS: { fits: (m: UsageForecastModel) => boolean; say: (m: UsageForecastModel) => string }[] = [
  { fits: m => HIGH_EFFORT.includes(m.effort), say: m => `lower effort (${m.effort})` },
  { fits: m => /fable/i.test(m.model), say: () => 'Opus' },
  { fits: m => /opus/i.test(m.model), say: () => 'Sonnet' },
  { fits: m => /sonnet/i.test(m.model), say: () => 'Haiku for simple steps' },
  { fits: m => m.effort === 'medium', say: m => `lower effort (${m.effort})` },
]

// One line of advice from the gauges, or none: pressure on a limit first,
// then context near auto-compact, then room to spare before a reset. `all` has
// the gauges turned off too: they say nothing, but one that is
// half used, or may run out at either pace, leaves no room.
export function hint(
  list: Meter[],
  model: UsageForecastModel | null,
  now: number,
  clockStyle: ClockStyle = '12h',
  all: Meter[] = list,
): string | undefined {
  const isLive = (one: Meter) => one.id !== 'context' && !one.isReset && one.resetsAt
  const limits = list.filter(isLive)
  const tight = limits.find(
    ({ outlook }) =>
      outlook.runsOut || (outlook.turnsLeft !== undefined && outlook.turnsLeft <= TIGHT_TURNS),
  )
  if (tight) {
    const lever = model ? LEVERS.find(one => one.fits(model))?.say(model) : 'lower effort'
    return `${tight.label} tight until ${clock(tight.resetsAt!, now, clockStyle)}` + (lever ? ` · try ${lever}` : '')
  }

  const context = list.find(one => one.id === 'context')?.outlook
  if (context?.compacts && context.turnsLeft !== undefined && context.turnsLeft <= 3) {
    return `Compacts in ${turns(context.turnsLeft)} · /compact or /clear`
  }

  const soon = limits.find(one => one.id === 'five_hour' && one.resetsAt! - now <= HOUR)
  if (soon && all.filter(isLive).every(one => one.percent < 50 && !one.outlook.mayRunOut)) {
    return `Room to spare before the ${clock(soon.resetsAt!, now, clockStyle)} reset`
  }
  return undefined
}
