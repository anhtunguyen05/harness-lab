import { createHmac, timingSafeEqual } from 'node:crypto'
import type { WalletWebhookRequest } from '../../contracts/api'

export type WalletErrorCode = 'INVALID_REQUEST' | 'INVALID_AMOUNT'

export class WalletError extends Error {
  constructor(public readonly code: WalletErrorCode) {
    super(code)
  }
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** R12: so khớp HMAC-SHA256 (hex thường) của raw body, dùng timingSafeEqual. */
export function verifySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (typeof header !== 'string') return false
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'))
  const given = Buffer.from(header)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** R13: kiểm nội dung webhook. Hình dạng trước, số tiền (R1) sau. */
export function parseWebhook(input: unknown): WalletWebhookRequest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new WalletError('INVALID_REQUEST')
  const { eventId, from, to, amount } = input as Record<string, unknown>
  if (!isNonEmptyString(eventId) || !isNonEmptyString(from) || !isNonEmptyString(to) || from === to) {
    throw new WalletError('INVALID_REQUEST')
  }
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) throw new WalletError('INVALID_AMOUNT')
  return { eventId, from, to, amount }
}

/** R11/R14: kho trong bộ nhớ, chống ghi trùng theo eventId. */
export function createPaymentStore() {
  const payments: WalletWebhookRequest[] = []
  const seen = new Set<string>()
  return {
    record(p: WalletWebhookRequest): 'recorded' | 'duplicate' {
      if (seen.has(p.eventId)) return 'duplicate'
      seen.add(p.eventId)
      payments.push(p)
      return 'recorded'
    },
    list: (): WalletWebhookRequest[] => [...payments],
  }
}
