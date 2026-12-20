// Usage Forecast: gauges for the context window, the 5-hour window and the
// weekly window, as boxes that fill, a percentage, and green/yellow/red.
//
// session.start: a first reading, the /gauges command, the pane, and a
// minute tick so the countdowns move between turns.
// command.run: /gauges opens the pane; `reset` forgets the samples and toasts,
// `band` hides or shows the band for this session.
// session.measure: the engine's own push after each main-thread turn and
// whenever a rate-limit window moves a whole point; keeps the reading, the
// per-turn samples for turns-left and sparklines, and toasts once on a turn
// for the worse.
// turn.step: notes the main thread's model and effort for the hint line.
// ui.render (Pane): the full gauges, on every surface.
// ui.render (AbovePrompt): one compact row, terminal and desktop.

import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, PluginOptions, Register, SessionUsage } from 'claude-code'

import type { UsageForecastReading } from '../types'
import {
  COLORS,
  WORDS,
  alerts,
  bandLayout,
  boxes,
  duration,
  hint,
  meters,
  sparkline,
  thresholdsFrom,
  type ClockStyle,
  type GlyphStyle,
  type Meter,
} from './gauge'

const PANE = 'usage-forecast'
const TITLE = 'Usage'
const SAMPLES = 12
// A reading older than this says how old it is: other sessions, chats and
// Cowork spend the same 5-hour and weekly windows in the meantime.
const STALE_MS = 5 * 60_000

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const reading = atom({ plugin: 'usage-forecast', key: 'reading' } as const, null, {
  shape: 'reading-4',
})
const samples = atom({ plugin: 'usage-forecast', key: 'samples' } as const, [], {
  shape: 'samples-2',
})
const alerted = atom({ plugin: 'usage-forecast', key: 'alerted' } as const, {}, {
  shape: 'alerted-2',
})
const model = atom({ plugin: 'usage-forecast', key: 'model' } as const, null, {
  shape: 'model-1',
})
const tick = atom({ plugin: 'usage-forecast', key: 'tick' } as const, 0)
const band = atom({ plugin: 'usage-forecast', key: 'band' } as const, null, {
  shape: 'band-1',
})

// Where auto-compact fires, from the free local /context estimate; absent
// when it is off or the engine has no breakdown to give.
async function compactThreshold($: EngineInterface) {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    return usage.context.breakdown?.autoCompactThreshold
  } catch {
    return undefined
  }
}

function toReading(
  usage: Pick<SessionUsage, 'context' | 'rateLimits'>,
  at: number,
  compactAt: number | undefined,
) {
  const { context } = usage
  const value: UsageForecastReading = {
    at,
    context:
      context.tokens && context.window
        ? {
            tokens: context.tokens,
            window: context.window,
            percent: Math.round(context.percent ?? (context.tokens / context.window) * 100),
          }
        : null,
    ...(context.tokens ? {} : { contextPending: true }),
    ...(compactAt ? { compactAt } : {}),
    limits: usage.rateLimits.map(({ kind, percentUsed, resetsAt }) => ({
      kind,
      percentUsed,
      ...(resetsAt ? { resetsAt } : {}),
    })),
  }
  return value
}

// A gauge's boxes: filled in its color, the rest dim. mono: desktop, VS Code
// and mobile draw text in a proportional face, and the boxes only line up gauge
// to gauge at one width each.
function drawBoxes(Text: ElementTable['Text'], meter: Meter, count: number, style: GlyphStyle, isDim: boolean) {
  const { filled, empty } = boxes(meter.percent, count, style)
  return [
    <Text key="filled" mono color={COLORS[meter.level]} dimColor={isDim}>{filled}</Text>,
    <Text key="empty" mono dimColor>{empty}</Text>,
  ]
}

// The settings as /config stores them, read once per load.
function settingsFrom(options: PluginOptions) {
  const style: GlyphStyle = options.glyphs === 'blocks' ? 'blocks' : 'boxes'
  const clockStyle: ClockStyle = options.clock === '24h' ? '24h' : '12h'
  return {
    thresholds: thresholdsFrom(options),
    style,
    clockStyle,
    hasBand: options.band !== false,
    hasAlerts: options.alerts !== false,
    hidden: [
      ...(options.showContext === false ? ['context'] : []),
      ...(options.showFiveHour === false ? ['five_hour'] : []),
      ...(options.showWeekly === false ? ['seven_day'] : []),
    ],
  }
}

// The gauges as they stand now, or null before any reading. Reading the tick
// redraws a drawing each minute, so countdowns and ages move between turns.
async function current($: EngineInterface, settings: ReturnType<typeof settingsFrom>) {
  const value = await read($, reading)
  if (value === null) return null
  await read($, tick)
  const now = await $.clock.now()
  const all = meters(value, await read($, samples), now, settings.thresholds, settings.clockStyle)
  const age = now - value.at
  return {
    all,
    list: all.filter(meter => !settings.hidden.includes(meter.id)),
    now,
    age,
    isStale: age >= STALE_MS,
  }
}

export const register: Register = (on, options) => {
  const settings = settingsFrom(options)
  const { style, clockStyle, hasBand, hasAlerts, hidden } = settings

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'gauges',
      description: 'Show context, 5-hour and weekly usage gauges in a pane',
      argumentHint: '[reset|band]',
    })
    // The band setting changed in /config since `/gauges band`: it wins again.
    const choice = await read($, band)
    if (choice && choice.setting !== hasBand) await update($, band, () => null)
    const usage = await $.session.usage()
    const now = await $.clock.now()
    // A reload answers with the last reply's figures again: they keep their age.
    await update($, reading, old => {
      const value = toReading(usage, now, undefined)
      const isSame = JSON.stringify(old?.limits) === JSON.stringify(value.limits)
      return old && isSame ? { ...value, at: old.at } : value
    })
    $.clock.every(60_000, () => {
      void update($, tick, n => n + 1)
    })
    void $.ui.open({ id: PANE, title: TITLE })
    const compactAt = await compactThreshold($)
    if (compactAt) await update($, reading, value => value && { ...value, compactAt })

    return result
  })

  on('command.run', { command: 'gauges' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()
    if (word === 'reset') {
      await update($, samples, () => [])
      await update($, alerted, () => ({}))
      return { text: 'Turn history and toast memory cleared.' }
    }
    if (word === 'band') {
      const isOn = !((await read($, band))?.isOn ?? hasBand)
      await update($, band, () => ({ isOn, setting: hasBand }))
      return { text: `Band ${isOn ? 'shown' : 'hidden'} for this session. Change the default in /config.` }
    }
    if (word !== '') return { text: 'Usage: /gauges to open the pane, /gauges reset, or /gauges band.' }
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: 'Usage gauges opened.' }
  })

  on('session.measure', async ($, e, next) => {
    const now = await $.clock.now()
    // A context change is a finished turn: the moment to recount the
    // auto-compact line and take a sample.
    const isTurn = e.changed.includes('context')
    const compactAt = isTurn ? await compactThreshold($) : (await read($, reading))?.compactAt
    const value = toReading(e, now, compactAt)
    await update($, reading, () => value)

    const context = value.context
    if (isTurn && context) {
      const limits = Object.fromEntries(value.limits.map(one => [one.kind, one.percentUsed]))
      await update($, samples, list =>
        [...list, { at: now, tokens: context.tokens, window: context.window, limits }].slice(-SAMPLES),
      )
    }

    // Toast only for a level worse than any announced in the same window.
    const gauges = await current($, settings)
    if (gauges) {
      const { fresh, marks } = alerts(gauges.list, await read($, alerted))
      await update($, alerted, () => marks)
      for (const { label, percent, outlook } of hasAlerts ? fresh : []) {
        $.ui.toast(`${label} at ${percent}%` + (outlook.forecast ? ` · ${outlook.forecast}` : ''))
      }
    }

    return next(e)
  })

  // Streams: the one form that loads is a generator forwarding the stream.
  // Noted after the request, off its latency path; never rewritten.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined && e.index === 0) {
      const seen = await read($, model)
      if (seen?.model !== e.model || seen?.effort !== e.effort) {
        await update($, model, () => ({
          model: e.model,
          ...(e.effort === undefined ? {} : { effort: e.effort }),
        }))
      }
    }
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const gauges = await current($, settings)
    if (gauges === null) {
      return <Text dimColor>No usage reading yet. It arrives with the first reply.</Text>
    }
    const { all, list, now, age, isStale } = gauges
    const count = e.props.bodyColumns >= 34 ? 20 : 10
    const advice = hint(list, await read($, model), now, clockStyle, all)
    // As many of the latest bars as fit beside the detail; none under three.
    const width = e.props.bodyColumns - 2
    const spark = (meter: Meter) => {
      const room = width - meter.detail.length - 1
      return room >= 3 ? sparkline(meter.trend.slice(-room)) : ''
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        {list.length === 0 && (
          <Text dimColor>
            {hidden.length > 0 ? 'No figures to show. Some gauges are off in /config.' : 'No figures reported yet.'}
          </Text>
        )}
        {list.map(meter => (
          <Box key={meter.id} flexDirection="column" marginBottom={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text weight="bold">{meter.label}</Text>
              {meter.isPending ? (
                <Text dimColor tabular>{meter.percent}%</Text>
              ) : (
                <Text color={COLORS[meter.level]} weight="bold" tabular dimColor={meter.isReset}>
                  {meter.percent}% {WORDS[meter.level]}
                </Text>
              )}
            </Box>
            <Text mono>{drawBoxes(Text, meter, count, style, meter.isReset)}</Text>
            {(meter.detail !== '' || meter.trend.length > 1) && (
              <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
                <Text dimColor>{meter.detail}</Text>
                <Text mono dimColor>{spark(meter)}</Text>
              </Box>
            )}
            {meter.outlook.forecast && (
              <Text color={meter.level === 'ok' ? undefined : COLORS[meter.level]} dimColor={meter.level === 'ok'}>
                {meter.outlook.forecast}
              </Text>
            )}
            {meter.outlook.note && <Text dimColor>{meter.outlook.note}</Text>}
          </Box>
        ))}
        {advice && <Text dimColor>{advice}</Text>}
        {isStale && (
          <Text dimColor>As of {duration(age)} ago. Other sessions may have used more since.</Text>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !((await read($, band))?.isOn ?? hasBand)) return next(e)
    const gauges = await current($, settings)
    if (gauges === null || gauges.list.length === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    // Other sessions spend the limits too: an old figure is dim, with a ~.
    const isOld = (meter: Meter) => gauges.isStale && meter.id !== 'context'
    const layout = bandLayout(gauges.list, e.props.bodyColumns, meter => (isOld(meter) ? 1 : 0))

    return (
      <Box flexDirection="row" columnGap={layout.gap} paddingX={1}>
        {gauges.list.map(meter => {
          const isDim = meter.isReset || isOld(meter)
          return (
            <Text key={meter.id}>
              <Text dimColor>{meter[layout.name]} </Text>
              {layout.count > 0 && drawBoxes(Text, meter, layout.count, style, isDim)}
              {layout.count > 0 && ' '}
              <Text
                color={meter.isPending ? undefined : COLORS[meter.level]}
                weight={meter.isPending ? undefined : 'bold'}
                tabular
                dimColor={isDim || meter.isPending}
              >
                {isOld(meter) ? '~' : ''}
                {meter.percent}%
              </Text>
            </Text>
          )
        })}
      </Box>
    )
  })
}
