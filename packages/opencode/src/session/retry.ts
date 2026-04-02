import type { NamedError } from "@opencode-ai/util/error"
import { MessageV2 } from "./message-v2"
import { iife } from "@/util/iife"

export namespace SessionRetry {
  export const RETRY_INITIAL_DELAY = 2000
  export const RETRY_BACKOFF_FACTOR = 2
  export const RETRY_MAX_DELAY_NO_HEADERS = 30_000 // 30 seconds
  export const RETRY_MAX_DELAY = 2_147_483_647 // max 32-bit signed integer for setTimeout

  export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const abortHandler = () => {
        clearTimeout(timeout)
        reject(new DOMException("Aborted", "AbortError"))
      }
      const timeout = setTimeout(
        () => {
          signal.removeEventListener("abort", abortHandler)
          resolve()
        },
        Math.min(ms, RETRY_MAX_DELAY),
      )
      signal.addEventListener("abort", abortHandler, { once: true })
    })
  }

  export function delay(attempt: number, error?: MessageV2.APIError) {
    if (error) {
      const headers = error.data.responseHeaders
      if (headers) {
        const retryAfterMs = headers["retry-after-ms"]
        if (retryAfterMs) {
          const parsedMs = Number.parseFloat(retryAfterMs)
          if (!Number.isNaN(parsedMs)) return parsedMs
        }

        const retryAfter = headers["retry-after"]
        if (retryAfter) {
          const parsedSeconds = Number.parseFloat(retryAfter)
          if (!Number.isNaN(parsedSeconds)) return Math.ceil(parsedSeconds * 1000)
          const parsed = Date.parse(retryAfter) - Date.now()
          if (!Number.isNaN(parsed) && parsed > 0) return Math.ceil(parsed)
        }
      }

      const bodyDelay = parseBodyResetTime(error.data.responseBody)
      if (bodyDelay) return bodyDelay

      return Math.min(RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1), RETRY_MAX_DELAY_NO_HEADERS)
    }

    const bodyDelay = parseBodyResetTime(error?.data.responseBody)
    if (bodyDelay) return bodyDelay

    return Math.min(RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1), RETRY_MAX_DELAY_NO_HEADERS)
  }

  export function retryable(error: ReturnType<NamedError["toObject"]>) {
    // context overflow errors should not be retried
    if (MessageV2.ContextOverflowError.isInstance(error)) return undefined
    if (MessageV2.APIError.isInstance(error)) {
      if (!error.data.isRetryable) return undefined
      if (error.data.responseBody?.includes("FreeUsageLimitError"))
        return `Free usage exceeded, add credits https://opencode.ai/zen`
      return error.data.message.includes("Overloaded") ? "Provider is overloaded" : error.data.message
    }

    const json = iife(() => {
      try {
        if (typeof error.data?.message === "string") {
          const parsed = JSON.parse(error.data.message)
          return parsed
        }

        return JSON.parse(error.data.message)
      } catch {
        return undefined
      }
    })
    try {
      if (!json || typeof json !== "object") return undefined
      const code = typeof json.code === "string" ? json.code : ""

      if (json.type === "error" && json.error?.type === "too_many_requests") {
        return "Too Many Requests"
      }
      if (code.includes("exhausted") || code.includes("unavailable")) {
        return "Provider is overloaded"
      }
      if (json.type === "error" && json.error?.code?.includes("rate_limit")) {
        return "Rate Limited"
      }
      return JSON.stringify(json)
    } catch {
      return undefined
    }
  }

  // Regex patterns for extracting reset times from response bodies
  const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/
  const LOCAL_DATETIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/
  // JSON keys that commonly hold reset/retry times
  const RESET_KEYS = ["reset_time", "reset_at", "retry_after", "retryAfterMs", "retry_after_ms", "x-ratelimit-reset"]

  function parseBodyResetTime(body?: string): number | undefined {
    if (!body) return undefined

    // 1. Try JSON field extraction
    const json = iife(() => {
      try {
        const parsed = JSON.parse(body)
        return parsed
      } catch {
        return undefined
      }
    })

    if (json && typeof json === "object") {
      // Check known reset time keys at any depth
      for (const key of RESET_KEYS) {
        const val = findJsonValue(json, key)
        if (val !== undefined) {
          const ms = parseTimeValue(val)
          if (ms) return ms
        }
      }

      // If error.message contains a time string, extract it
      const msg = json.error?.message ?? json.message
      if (typeof msg === "string") {
        const ms = extractTimeFromString(msg)
        if (ms) return ms
      }
    }

    // 2. Try regex extraction from raw body text
    return extractTimeFromString(body)
  }

  function findJsonValue(obj: unknown, key: string): unknown {
    if (obj === null || typeof obj !== "object") return undefined
    if (key in (obj as Record<string, unknown>)) return (obj as Record<string, unknown>)[key]
    for (const val of Object.values(obj as Record<string, unknown>)) {
      if (val && typeof val === "object") {
        const found = findJsonValue(val, key)
        if (found !== undefined) return found
      }
    }
    return undefined
  }

  function parseTimeValue(val: unknown): number | undefined {
    if (typeof val === "number") {
      // Heuristic: if < 1e12, treat as seconds; otherwise milliseconds
      return val < 1e12 ? val * 1000 : val
    }
    if (typeof val === "string") {
      const num = Number.parseFloat(val)
      if (!Number.isNaN(num)) {
        // Heuristic: if < 1e12, treat as seconds
        return num < 1e12 ? num * 1000 : num
      }
      return parseTimestamp(val)
    }
    return undefined
  }

  function parseTimestamp(str: string): number | undefined {
    const ms = Date.parse(str)
    if (Number.isNaN(ms)) return undefined
    const diff = ms - Date.now()
    return diff > 0 ? diff : undefined
  }

  function extractTimeFromString(str: string): number | undefined {
    // Try ISO timestamp first
    const isoMatch = str.match(ISO_TIMESTAMP)
    if (isoMatch) {
      const ms = Date.parse(isoMatch[0])
      if (!Number.isNaN(ms)) {
        const diff = ms - Date.now()
        if (diff > 0) return diff
      }
    }

    // Try local datetime (YYYY-MM-DD HH:mm:ss or YYYY-MM-DDTHH:mm:ss)
    const localMatch = str.match(LOCAL_DATETIME)
    if (localMatch) {
      // Treat as local time in current timezone
      const ms = Date.parse(localMatch[0])
      if (!Number.isNaN(ms)) {
        const diff = ms - Date.now()
        if (diff > 0) return diff
      }
    }

    return undefined
  }
}
