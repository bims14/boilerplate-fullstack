import {
  advanceExperiment,
  createExperiment,
  historical,
  net,
  type Config,
  type Scenario,
  type Shift,
} from './engine'

export interface TrialRequest {
  scenario: Scenario
  config: Config
  repeats: number
}
export interface TrialResult {
  history: number
  baseline: number
  smart: number
  differences: number[]
}

export function evaluateShift({ scenario, config, repeats }: TrialRequest): TrialResult {
  let baseline = 0
  let smart = 0
  const differences: number[] = []
  for (let i = 0; i < repeats; i++) {
    const run = advanceExperiment(
      { ...createExperiment(scenario, { ...config, seed: (config.seed + i) % 2147483648 }), running: true },
      scenario,
      scenario.duration,
      { recordSamples: false },
    )
    const base = net(run.baseline.metrics, run.config, run.time)
    const recommended = net(run.smart.metrics, run.config, run.time)
    baseline += base
    smart += recommended
    differences.push(recommended - base)
  }
  return {
    history: net(historical(scenario, scenario.duration).metrics, config, scenario.duration),
    baseline: baseline / repeats,
    smart: smart / repeats,
    differences,
  }
}

export function spreadShifts(shifts: readonly Shift[], limit = 5): Shift[] {
  const ordered = shifts.toSorted((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
  const count = Math.min(ordered.length, limit)
  return Array.from({ length: count }, (_, i) => ordered[Math.floor(((i + 0.5) * ordered.length) / count)])
}
