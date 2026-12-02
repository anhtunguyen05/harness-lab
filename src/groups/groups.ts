import { SplitError, type Transfer, settle, splitExpenses } from '../split/split'

export interface Group {
  id: string
  members: string[]
  cashOnly: string[]
  treasurer: string | undefined
}

export interface Payment {
  from: string
  to: string
  amount: number
}

export interface GroupSummary {
  balances: Record<string, number>
  transfers: Transfer[]
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string'
const isNameList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every(isString) && new Set(v).size === v.length
const fail = (code: ConstructorParameters<typeof SplitError>[0]): never => {
  throw new SplitError(code)
}

/** R22: kiểm body tạo nhóm. Hình dạng → UNKNOWN_MEMBER → ràng buộc thủ quỹ. */
export function parseGroup(input: unknown): Omit<Group, 'id'> {
  if (!isObject(input)) return fail('INVALID_REQUEST')
  const { members, cashOnly = [], treasurer } = input
  if (!isNameList(members) || members.length === 0) return fail('INVALID_REQUEST')
  if (!isNameList(cashOnly)) return fail('INVALID_REQUEST')
  if (treasurer !== undefined && !isString(treasurer)) return fail('INVALID_REQUEST')
  if (![...cashOnly, ...(treasurer === undefined ? [] : [treasurer])].every((n) => members.includes(n))) {
    return fail('UNKNOWN_MEMBER')
  }
  if (cashOnly.length > 0 && treasurer === undefined) return fail('INVALID_REQUEST')
  if (treasurer !== undefined && cashOnly.includes(treasurer)) return fail('INVALID_REQUEST')
  return { members, cashOnly, treasurer }
}

/** R24: đổi hoá đơn nhà hàng thành khoản chi chia tỷ lệ (R6) trên số tiền đã tính giảm giá + phí 5%. */
export function restaurantToExpense(e: Record<string, unknown>, members: string[]): Record<string, unknown> {
  const { payer, items } = e
  if (!isString(payer) || !Array.isArray(items) || items.length === 0) return fail('INVALID_REQUEST')
  for (const it of items) {
    if (!isObject(it) || !isString(it.name) || it.name.length === 0 || !isString(it.person)) {
      return fail('INVALID_REQUEST')
    }
  }
  const list = items as Record<string, unknown>[]
  if (e.currency !== undefined && e.currency !== 'VND') return fail('UNSUPPORTED_CURRENCY')
  const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
  if (!list.every((it) => isMoney(it.price) && it.price > 0)) return fail('INVALID_AMOUNT')
  const total = list.reduce((s, it) => s + (it.price as number), 0)
  const discount = e.discount === undefined ? 0 : e.discount
  if (!isMoney(discount) || discount < 0 || discount > total) return fail('INVALID_AMOUNT')
  if (![payer, ...list.map((it) => it.person as string)].every((n) => members.includes(n))) {
    return fail('UNKNOWN_MEMBER')
  }
  const afterDiscount = total - discount
  const fee = Math.floor((afterDiscount * 5 + 50) / 100)
  const shares: Record<string, number> = {}
  for (const it of list) {
    const p = it.person as string
    shares[p] = (shares[p] ?? 0) + (it.price as number)
  }
  return { payer, amount: afterDiscount + fee, split: 'shares', shares }
}

/** R26: chạy R9 nguyên văn rồi đưa mọi giao dịch của người tiền mặt qua thủ quỹ. */
export function routeThroughTreasurer(transfers: Transfer[], group: Pick<Group, 'cashOnly' | 'treasurer'>): Transfer[] {
  const { cashOnly, treasurer } = group
  if (treasurer === undefined || cashOnly.length === 0) return transfers
  return transfers.flatMap((t) => {
    if (!cashOnly.includes(t.from) && !cashOnly.includes(t.to)) return [t]
    const legs = [
      { from: t.from, to: treasurer, amount: t.amount },
      { from: treasurer, to: t.to, amount: t.amount },
    ]
    return legs.filter((l) => l.from !== l.to)
  })
}

/** R25: số dư từ các khoản chi, trừ các lần chuyển M2 trong nhóm, rồi sinh transfers (R26). */
export function summarize(group: Group, deltas: Record<string, number>[], payments: Payment[]): GroupSummary {
  const balances: Record<string, number> = {}
  for (const m of group.members) balances[m] = 0
  for (const d of deltas) for (const [n, v] of Object.entries(d)) balances[n] = (balances[n] as number) + v
  for (const p of payments) {
    if (!group.members.includes(p.from) || !group.members.includes(p.to)) continue
    balances[p.from] = (balances[p.from] as number) + p.amount
    balances[p.to] = (balances[p.to] as number) - p.amount
  }
  return { balances: { ...balances }, transfers: routeThroughTreasurer(settle(balances), group) }
}

/** R22/R23: kho nhóm trong bộ nhớ, thuộc về một lần createApp(). */
export function createGroupStore() {
  const groups = new Map<string, { group: Group; deltas: Record<string, number>[] }>()
  const find = (id: string) => groups.get(id) ?? fail('INVALID_REQUEST')
  return {
    create(input: unknown): string {
      const id = `g${groups.size + 1}`
      groups.set(id, { group: { id, ...parseGroup(input) }, deltas: [] })
      return id
    },
    addExpense(id: string, body: unknown): void {
      const entry = find(id)
      const { members } = entry.group
      const expense =
        isObject(body) && body.type === 'restaurant' ? restaurantToExpense(body, members) : body
      // Dùng lại R1–R10 (M1/M3): chỉ ghi khi hợp lệ.
      entry.deltas.push(splitExpenses({ members, expenses: [expense] }).balances)
    },
    summary(id: string, payments: Payment[]): GroupSummary {
      const entry = find(id)
      return summarize(entry.group, entry.deltas, payments)
    },
  }
}
