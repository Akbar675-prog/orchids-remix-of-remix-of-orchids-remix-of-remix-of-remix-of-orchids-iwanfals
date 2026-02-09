/**
 * Streaming Optimizer - Optimizes AI message streaming for better performance
 * - Character-by-character rendering with configurable delay
 * - Batch updates to reduce re-renders
 * - Smart debouncing for Markdown parsing
 */

export interface StreamingConfig {
  charDelayMs: number // Delay per character (default: 5ms)
  batchSize: number // How many characters to batch (default: 1 for real-time)
  enableBatching: boolean // Whether to batch character updates
}

const DEFAULT_CONFIG: StreamingConfig = {
  charDelayMs: 5,
  batchSize: 1,
  enableBatching: false,
}

/**
 * Streams text character by character with configurable timing
 */
export async function streamTextCharacterByCharacter(
  text: string,
  callback: (content: string) => void,
  config: Partial<StreamingConfig> = {}
) {
  const finalConfig = { ...DEFAULT_CONFIG, ...config }
  let accumulator = ""

  for (let i = 0; i < text.length; i++) {
    accumulator += text[i]

    if (finalConfig.enableBatching && (i + 1) % finalConfig.batchSize !== 0 && i < text.length - 1) {
      continue
    }

    callback(accumulator)
    await new Promise((resolve) => setTimeout(resolve, finalConfig.charDelayMs))
  }
}

/**
 * Debounced callback for expensive operations during streaming
 */
export function createStreamingDebounce(delay: number) {
  let timeoutId: NodeJS.Timeout | null = null
  let lastContent = ""

  return {
    call: (content: string, callback: (content: string) => void) => {
      lastContent = content

      if (timeoutId) {
        clearTimeout(timeoutId)
      }

      timeoutId = setTimeout(() => {
        callback(lastContent)
        timeoutId = null
      }, delay)
    },
    flush: (callback: (content: string) => void) => {
      if (timeoutId) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      if (lastContent) {
        callback(lastContent)
      }
    },
    reset: () => {
      if (timeoutId) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      lastContent = ""
    },
  }
}

/**
 * Compare two message streams efficiently
 */
export function getStreamDiff(prev: string, next: string): number {
  return Math.abs(next.length - prev.length)
}

/**
 * Determine if re-render is needed based on content change
 */
export function shouldReRenderDuringStream(
  prevContent: string,
  nextContent: string,
  minCharDiff: number = 5
): boolean {
  const diff = getStreamDiff(prevContent, nextContent)
  return diff >= minCharDiff
}
