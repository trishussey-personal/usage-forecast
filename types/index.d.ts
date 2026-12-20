// One rate-limit window as the last API response reported it.
export type UsageForecastLimit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

// What the gauges draw: the latest figures, and when they were read.
export type UsageForecastReading = {
  at: number
  context: { tokens: number; window: number; percent: number } | null
  // No context tokens counted yet: the gauge is drawn empty until the next reply.
  contextPending?: boolean
  // The token count at which auto-compaction runs; absent when it is off.
  compactAt?: number
  limits: UsageForecastLimit[]
}

// Context tokens and each window's percent used after each main-thread turn,
// oldest first, for turns-left and the sparklines.
export type UsageForecastSample = {
  at: number
  tokens: number
  window?: number
  limits?: Record<string, number>
}

// The model and effort of the main thread's last request, for the hint line.
export type UsageForecastModel = { model: string; effort?: string | number }

// The worst level a gauge has reached in its current window: announced by a
// toast, or kept quiet after a compaction that landed on it.
export type UsageForecastAlert = {
  level: 'ok' | 'warn' | 'danger'
  // The highest percent seen since, to tell a compaction from a small dip.
  percent: number
  resetsAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'usage-forecast': {
      reading: Shaped<UsageForecastReading | null>
      samples: Shaped<UsageForecastSample[]>
      // Meter id -> what was already announced, so a toast fires once.
      alerted: Shaped<Record<string, UsageForecastAlert>>
      model: Shaped<UsageForecastModel | null>
      // Bumped once a minute so countdowns redraw between turns.
      tick: number
      // What `/gauges band` chose for this session, and the setting it was
      // chosen over: changing that setting in /config drops the choice.
      band: Shaped<{ isOn: boolean; setting: boolean } | null>
    }
  }
}
