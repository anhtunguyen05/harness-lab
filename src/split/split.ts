export type SplitErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_AMOUNT'
  | 'UNKNOWN_MEMBER'
  | 'EXACT_MISMATCH'
  | 'UNSUPPORTED_CURRENCY'

export class SplitError extends Error {
  constructor(public readonly code: SplitErrorCode) {
    super(code)
  }
}

export interface Transfer {
  from: string
  to: string
  amount: number
}

export interface SplitResult {
  balances: Record<string, number>
  transfers: Transfer[]
}

const UNIT = 1000

/** R16: tỷ giá cố định (đồng cho 1 đơn vị ngoại tệ). */
const RATES: Record<string, number> = { USD: 25450, THB: 715 }
const isForeign = (currency: unknown): boolean => typeof currency === 'string' && Object.hasOwn(RATES, currency)

/** R17: số hữu hạn, tối đa 2 chữ số thập phân. */
const isMoney2dp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6

/** R18: đổi ra cent (số nguyên) để tránh sai số dấu phẩy động. */
const toCents = (v: number): number => Math.round(v * 100)

/** R18: cent → VND, làm tròn 1đ gần nhất, ,5 làm tròn lên. */
const centsToVnd = (cents: number, currency: string): number =>
  Math.floor((cents * (RATES[currency] as number) + 50) / 100)

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const fail = (code: SplitErrorCode): never => {
  throw new SplitError(code)
}

/** Xếp tên A→Z theo so sánh chuỗi mặc định của JS. */
const sortNames = (names: string[]): string[] => [...names].sort()

/** Chọn người theo `better`, hoà thì tên đứng đầu A→Z. */
function pick(names: string[], value: (n: string) => number, bigger: boolean): string {
  let best = sortNames(names)[0] as string
  for (const n of sortNames(names)) {
    if (bigger ? value(n) > value(best) : value(n) < value(best)) best = n
  }
  return best
}

/** Trả về phần chịu của từng người (đã kiểm hợp lệ hình dạng). */
function computeShares(e: Record<string, unknown>, members: string[]): Record<string, number> {
  const amount = e.amount as number
  const payer = e.payer as string

  if (e.split === 'equal') {
    const participants = (e.participants as string[] | undefined)?.length
      ? (e.participants as string[])
      : members
    const each = Math.floor(amount / participants.length / UNIT) * UNIT
    const rest = amount - each * participants.length
    const shares: Record<string, number> = {}
    for (const p of participants) shares[p] = each
    const recipient = participants.includes(payer) ? payer : (sortNames(participants)[0] as string)
    shares[recipient] = (shares[recipient] as number) + rest
    return shares
  }

  if (e.split === 'shares') {
    const ratios = e.shares as Record<string, number>
    const names = Object.keys(ratios)
    const total = names.reduce((s, n) => s + (ratios[n] as number), 0)
    const shares: Record<string, number> = {}
    let used = 0
    for (const n of names) {
      shares[n] = Math.floor((amount * (ratios[n] as number)) / total / UNIT) * UNIT
      used += shares[n] as number
    }
    const top = pick(names, (n) => ratios[n] as number, true)
    shares[top] = (shares[top] as number) + (amount - used)
    return shares
  }

  return { ...(e.exact as Record<string, number>) }
}

function checkMembers(members: unknown, expenses: unknown): asserts members is string[] {
  if (!Array.isArray(members) || members.length === 0 || !members.every(isString)) fail('INVALID_REQUEST')
  if (new Set(members as string[]).size !== (members as string[]).length) fail('INVALID_REQUEST')
  if (!Array.isArray(expenses)) fail('INVALID_REQUEST')
}

/** R10 bước 2.1: hình dạng. */
function checkShape(e: unknown): asserts e is Record<string, unknown> {
  if (!isObject(e) || !isString(e.payer)) return fail('INVALID_REQUEST')
  if (e.split === 'equal') {
    const p = e.participants
    if (p === undefined) return
    if (!Array.isArray(p) || !p.every(isString) || new Set(p).size !== p.length) fail('INVALID_REQUEST')
  } else if (e.split === 'shares') {
    const s = e.shares
    if (!isObject(s) || Object.keys(s).length === 0) fail('INVALID_REQUEST')
    if (!Object.values(s as object).every((v) => isInt(v) && v > 0)) fail('INVALID_REQUEST')
  } else if (e.split === 'exact') {
    const x = e.exact
    if (!isObject(x) || Object.keys(x).length === 0) fail('INVALID_REQUEST')
    const okValue = isForeign(e.currency) ? isMoney2dp : isInt
    if (!Object.values(x as object).every((v) => okValue(v) && v >= 0)) fail('INVALID_REQUEST')
  } else {
    fail('INVALID_REQUEST')
  }
}

function participantsOf(e: Record<string, unknown>): string[] {
  if (e.split === 'equal') return (e.participants as string[] | undefined) ?? []
  return Object.keys((e.split === 'shares' ? e.shares : e.exact) as object)
}

/** R9: thuật toán tham lam xác định. Thay đổi `balances` truyền vào. */
export function settle(balances: Record<string, number>): Transfer[] {
  const transfers: Transfer[] = []
  const names = Object.keys(balances)
  for (;;) {
    const debtors = names.filter((n) => (balances[n] as number) < 0)
    const creditors = names.filter((n) => (balances[n] as number) > 0)
    if (debtors.length === 0 || creditors.length === 0) return transfers
    const from = pick(debtors, (n) => balances[n] as number, false)
    const to = pick(creditors, (n) => balances[n] as number, true)
    const amount = Math.min(-(balances[from] as number), balances[to] as number)
    transfers.push({ from, to, amount })
    balances[from] = (balances[from] as number) + amount
    balances[to] = (balances[to] as number) - amount
  }
}

export function splitExpenses(input: unknown): SplitResult {
  const body = isObject(input) ? input : {}
  const { members, expenses } = body
  checkMembers(members, expenses)
  const balances: Record<string, number> = {}
  for (const m of members) balances[m] = 0

  for (const e of expenses as unknown[]) {
    checkShape(e)
    // R15: loại tiền, kiểm ngay sau hình dạng, trước số tiền.
    const currency = e.currency === undefined ? 'VND' : e.currency
    if (currency !== 'VND' && !isForeign(currency)) fail('UNSUPPORTED_CURRENCY')
    const foreign = currency !== 'VND'
    // R1/R17: số tiền.
    if (foreign ? !isMoney2dp(e.amount) || e.amount <= 0 : !isInt(e.amount) || e.amount <= 0) fail('INVALID_AMOUNT')
    const payer = e.payer as string
    if (![payer, ...participantsOf(e)].every((n) => members.includes(n))) fail('UNKNOWN_MEMBER')

    const amountCents = foreign ? toCents(e.amount as number) : 0
    const amount = foreign ? centsToVnd(amountCents, currency as string) : (e.amount as number)
    let shares: Record<string, number>
    if (e.split === 'exact' && foreign) {
      // R20: so theo cent, quy đổi từng phần, phần chênh cộng vào người có phần lớn nhất.
      const exact = e.exact as Record<string, number>
      const cents = Object.fromEntries(Object.entries(exact).map(([n, v]) => [n, toCents(v)]))
      const sum = Object.values(cents).reduce((a, b) => a + b, 0)
      if (sum !== amountCents) fail('EXACT_MISMATCH')
      shares = Object.fromEntries(
        Object.entries(cents).map(([n, c]) => [n, centsToVnd(c, currency as string)]),
      )
      const diff = amount - Object.values(shares).reduce((a, b) => a + b, 0)
      const top = pick(Object.keys(cents), (n) => cents[n] as number, true)
      shares[top] = (shares[top] as number) + diff
    } else {
      if (e.split === 'exact') {
        const sum = Object.values(e.exact as Record<string, number>).reduce((a, b) => a + b, 0)
        if (sum !== amount) fail('EXACT_MISMATCH')
      }
      // R19: quy đổi trước, rồi áp dụng R3–R6 trên số VND.
      shares = computeShares({ ...e, amount }, members)
    }
    balances[payer] = (balances[payer] as number) + amount
    for (const [n, v] of Object.entries(shares)) {
      balances[n] = (balances[n] as number) - v
    }
  }

  const result = { ...balances }
  return { balances: result, transfers: settle(balances) }
}
