import { describe, expect, test } from 'bun:test'
import {
  calculateTPS,
  DEFAULT_MIN_TPS_ELAPSED_MS,
  formatTPS,
  getMessageTPS,
  isValidForTPS,
  totalGeneratedTokens,
} from './tps'

describe('totalGeneratedTokens', () => {
  test('sums output and reasoning by default', () => {
    expect(totalGeneratedTokens({ output: 100, reasoning: 50 })).toBe(150)
  })

  test('excludes reasoning when configured', () => {
    expect(totalGeneratedTokens({ output: 100, reasoning: 50 }, false)).toBe(100)
  })

  test('handles zero tokens', () => {
    expect(totalGeneratedTokens({ output: 0, reasoning: 0 })).toBe(0)
  })

  test('handles reasoning-only responses', () => {
    expect(totalGeneratedTokens({ output: 0, reasoning: 50 })).toBe(50)
  })
})

describe('isValidForTPS', () => {
  const validMessage = {
    finish: 'stop' as const,
    tokens: { output: 100, reasoning: 50 },
    time: { created: 1000, firstToken: 1100, completed: 2000 },
  }

  test('returns true for valid text response', () => {
    expect(isValidForTPS(validMessage)).toBe(true)
  })

  test('returns false for summary messages', () => {
    expect(isValidForTPS({ ...validMessage, summary: true })).toBe(false)
  })

  test('returns false for tool-call responses', () => {
    expect(isValidForTPS({ ...validMessage, finish: 'tool-calls' })).toBe(false)
  })

  test('returns false for error responses', () => {
    expect(isValidForTPS({ ...validMessage, finish: 'error' })).toBe(false)
  })

  test('returns false for unknown finish reasons', () => {
    expect(isValidForTPS({ ...validMessage, finish: 'unknown' })).toBe(false)
  })

  test('returns false for null finish', () => {
    expect(isValidForTPS({ ...validMessage, finish: null })).toBe(false)
  })

  test('returns false for undefined finish', () => {
    expect(isValidForTPS({ ...validMessage, finish: undefined })).toBe(false)
  })

  test('returns false for zero tokens', () => {
    expect(
      isValidForTPS({
        ...validMessage,
        tokens: { output: 0, reasoning: 0 },
      }),
    ).toBe(false)
  })

  test('returns false for missing firstToken', () => {
    expect(
      isValidForTPS({
        ...validMessage,
        time: { ...validMessage.time, firstToken: undefined },
      }),
    ).toBe(false)
  })

  test('returns false for missing completed', () => {
    expect(
      isValidForTPS({
        ...validMessage,
        time: { ...validMessage.time, completed: undefined },
      }),
    ).toBe(false)
  })

  test('returns false for elapsed time below threshold', () => {
    expect(
      isValidForTPS({
        ...validMessage,
        time: {
          ...validMessage.time,
          completed: validMessage.time.firstToken! + DEFAULT_MIN_TPS_ELAPSED_MS - 1,
        },
      }),
    ).toBe(false)
  })

  test('returns true for elapsed time at threshold', () => {
    expect(
      isValidForTPS({
        ...validMessage,
        time: {
          ...validMessage.time,
          completed: validMessage.time.firstToken! + DEFAULT_MIN_TPS_ELAPSED_MS,
        },
      }),
    ).toBe(true)
  })
})

describe('calculateTPS', () => {
  test('calculates rate correctly', () => {
    const result = calculateTPS(150, 1000)
    expect(result?.rate).toBe(150)
    expect(result?.totalTokens).toBe(150)
    expect(result?.elapsedMs).toBe(1000)
    expect(result?.isValid).toBe(true)
  })

  test('returns undefined for zero tokens', () => {
    expect(calculateTPS(0, 1000)).toBeUndefined()
  })

  test('returns undefined for elapsed time below threshold', () => {
    expect(calculateTPS(100, DEFAULT_MIN_TPS_ELAPSED_MS - 1)).toBeUndefined()
  })

  test('handles high rates', () => {
    const result = calculateTPS(10000, 1000)
    expect(result?.rate).toBe(10000)
  })

  test('handles low rates', () => {
    const result = calculateTPS(1, 10000)
    expect(result?.rate).toBe(0) // Math.round(0.1)
  })

  test('handles non-finite rate', () => {
    expect(calculateTPS(Infinity, 1000)).toBeUndefined()
  })
})

describe('formatTPS', () => {
  test('formats rate with locale string', () => {
    const result = { rate: 1500, totalTokens: 3000, elapsedMs: 2000, isValid: true }
    expect(formatTPS(result)).toBe('1,500 tok/s')
  })
})

describe('getMessageTPS', () => {
  test('returns TPS for valid message', () => {
    const msg = {
      finish: 'stop' as const,
      tokens: { output: 100, reasoning: 50 },
      time: { created: 1000, firstToken: 1100, completed: 2000 },
    }
    const result = getMessageTPS(msg)
    expect(result?.rate).toBe(150)
    expect(result?.isValid).toBe(true)
  })

  test('returns undefined for invalid message', () => {
    expect(getMessageTPS({ finish: 'error' as const, tokens: { output: 100, reasoning: 50 }, time: { created: 1000 } })).toBeUndefined()
  })
})
