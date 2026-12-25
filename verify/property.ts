/**
 * Seeded property runner for tests that compare production code with a reference model.
 * Case counts are fixed, so runs are reproducible. A failure is shrunk to a locally
 * minimal input and printed with its replay command. Overrides:
 *
 *   PROPERTY_SEED=<uint32>  base seed
 *   PROPERTY_CASES=<count>  random cases per property, at most 20000
 *   PROPERTY_CASE=<index>   run only this random case
 */
const DEFAULT_SEED = 20261224
const MAX_CASES = 20_000
const MAX_SHRINK_RUNS = 500

export interface Rng {
  readonly int: (exclusiveMax: number) => number
  readonly pick: <T>(items: ReadonlyArray<T>) => T
  readonly list: <T>(maxLength: number, item: () => T) => T[]
}

export interface Property<T> {
  readonly name: string
  readonly cases: number
  /** Minimized counterexamples from planted faults. These always run first. */
  readonly examples: ReadonlyArray<ReadonlyArray<T>>
  readonly generate: (rng: Rng) => T[]
  readonly run: (input: ReadonlyArray<T>) => void
}

function makeRng(seed: number): Rng {
  let state = seed >>> 0
  const int = (exclusiveMax: number) => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) % exclusiveMax
  }
  return {
    int,
    pick: (items) => items[int(items.length)]!,
    list: (maxLength, item) => Array.from({ length: int(maxLength + 1) }, item)
  }
}

function seedForCase(seed: number, name: string, index: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0
  for (const char of `${name}:${index}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  return hash
}

function readCount(variable: string, fallback: number, max: number): number {
  const value = Number(process.env[variable] || fallback)
  if (Number.isInteger(value) && value >= 0 && value <= max) return value
  throw new Error(`${variable} must be an integer from 0 to ${max}`)
}

function failureOf<T>(property: Property<T>, input: ReadonlyArray<T>): Error | undefined {
  try {
    property.run(input)
    return undefined
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

/** Removes ever smaller chunks until no single item can be dropped without losing the failure. */
export function shrink<T>(property: Property<T>, failing: ReadonlyArray<T>): { input: T[]; runs: number } {
  let input = [...failing]
  let runs = 0
  for (let improved = true; improved; ) {
    improved = false
    for (let size = input.length; size >= 1; size = Math.floor(size / 2)) {
      for (let at = 0; at < input.length && runs < MAX_SHRINK_RUNS; runs++) {
        const candidate = [...input.slice(0, at), ...input.slice(at + size)]
        if (failureOf(property, candidate)) {
          input = candidate
          improved = true
        } else {
          at += size
        }
      }
    }
  }
  return { input, runs }
}

export function check<T>(property: Property<T>): void {
  for (const example of property.examples) property.run(example)
  const seed = readCount("PROPERTY_SEED", DEFAULT_SEED, 0xffffffff)
  const only = process.env.PROPERTY_CASE ? readCount("PROPERTY_CASE", 0, MAX_CASES) : null
  const end = only === null ? readCount("PROPERTY_CASES", property.cases, MAX_CASES) : only + 1
  for (let index = only ?? 0; index < end; index++) {
    const generated = property.generate(makeRng(seedForCase(seed, property.name, index)))
    if (!failureOf(property, generated)) continue
    const { input, runs } = shrink(property, generated)
    const cause = failureOf(property, input)
    throw new Error(
      [
        `Property "${property.name}" failed at seed ${seed}, case ${index}`,
        `Shrunk from ${generated.length} to ${input.length} items in ${runs} runs:`,
        JSON.stringify(input),
        `Replay: PROPERTY_SEED=${seed} PROPERTY_CASE=${index} bun run test -- property.test.ts`,
        cause?.message
      ].join("\n"),
      { cause }
    )
  }
}
