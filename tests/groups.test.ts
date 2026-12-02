import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

type App = ReturnType<typeof createApp>

const SECRET = 'test-secret-gia'
let saved: string | undefined
beforeEach(() => {
  saved = process.env.WALLET_WEBHOOK_SECRET
  process.env.WALLET_WEBHOOK_SECRET = SECRET
})
afterEach(() => {
  if (saved === undefined) Reflect.deleteProperty(process.env, 'WALLET_WEBHOOK_SECRET')
  else process.env.WALLET_WEBHOOK_SECRET = saved
})

const createGroup = async (app: App, body: unknown) => request(app).post('/groups').send(body as object)
const newGroup = async (app: App, body: unknown): Promise<string> => (await createGroup(app, body)).body.id
const addExpense = (app: App, id: string, body: unknown) =>
  request(app)
    .post(`/groups/${id}/expenses`)
    .send(body as object)
const summary = (app: App, id: string) => request(app).get(`/groups/${id}/summary`)
async function pay(app: App, eventId: string, from: string, to: string, amount: number) {
  const raw = JSON.stringify({ eventId, from, to, amount })
  const sig = createHmac('sha256', SECRET).update(raw).digest('hex')
  return request(app).post('/webhooks/wallet').set('Content-Type', 'application/json').set('X-Signature', sig).send(raw)
}

describe('R22: tạo nhóm', () => {
  it('R22: tạo nhóm hợp lệ → 201 có id, mỗi nhóm một id khác nhau', async () => {
    const app = createApp()
    const a = await createGroup(app, { members: ['An', 'Binh'] })
    const b = await createGroup(app, { members: ['An', 'Binh'] })
    expect(a.status).toBe(201)
    expect(typeof a.body.id).toBe('string')
    expect(a.body.id).not.toBe(b.body.id)
  })

  it.each([
    ['members rỗng', { members: [] }],
    ['members trùng tên', { members: ['An', 'An'] }],
    ['members không phải mảng chuỗi', { members: [1] }],
    ['cashOnly sai kiểu', { members: ['An'], cashOnly: 'An' }],
    ['cashOnly trùng tên', { members: ['An', 'Binh'], cashOnly: ['An', 'An'], treasurer: 'Binh' }],
    ['treasurer sai kiểu', { members: ['An'], treasurer: 5 }],
    ['cashOnly không rỗng mà thiếu treasurer', { members: ['An', 'Binh'], cashOnly: ['An'] }],
    ['treasurer nằm trong cashOnly', { members: ['An', 'Binh'], cashOnly: ['An'], treasurer: 'An' }],
  ])('R22: %s → 400 INVALID_REQUEST', async (_t, body) => {
    const res = await createGroup(createApp(), body)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('R22: cashOnly hoặc treasurer ngoài members → 400 UNKNOWN_MEMBER', async () => {
    const app = createApp()
    const a = await createGroup(app, { members: ['An', 'Binh'], cashOnly: ['Zed'], treasurer: 'Binh' })
    const b = await createGroup(app, { members: ['An', 'Binh'], cashOnly: ['An'], treasurer: 'Zed' })
    expect(a.body).toEqual({ error: 'UNKNOWN_MEMBER' })
    expect(b.body).toEqual({ error: 'UNKNOWN_MEMBER' })
  })

  it('R22: treasurer có mà cashOnly rỗng vẫn hợp lệ', async () => {
    const res = await createGroup(createApp(), { members: ['An', 'Binh'], treasurer: 'An' })
    expect(res.status).toBe(201)
  })

  it('R22: mỗi lần createApp() là một kho nhóm mới', async () => {
    const id = await newGroup(createApp(), { members: ['An'] })
    const res = await summary(createApp(), id)
    expect(res.status).toBe(400)
  })
})

describe('R23: thêm khoản chi vào nhóm', () => {
  it('R23: khoản chi hợp lệ → 201 recorded và xuất hiện trong summary', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh', 'Chi'] })
    const res = await addExpense(app, id, { payer: 'Binh', amount: 100000, split: 'equal' })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ status: 'recorded' })
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: -33000, Binh: 66000, Chi: -33000 })
  })

  it('R23: nhóm không tồn tại → 400 INVALID_REQUEST, kiểm trước body', async () => {
    const app = createApp()
    const res = await addExpense(app, 'khong-co', { rác: true })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('R23: dùng lại R15 (ngoại tệ) và R10 (UNKNOWN_MEMBER) trong nhóm', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh'] })
    const usd = await addExpense(app, id, { payer: 'An', amount: 19.99, currency: 'USD', split: 'exact', exact: { Binh: 19.99 } })
    expect(usd.status).toBe(201)
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: 508746, Binh: -508746 })
    const bad = await addExpense(app, id, { payer: 'Zed', amount: 1000, split: 'equal' })
    expect(bad.body).toEqual({ error: 'UNKNOWN_MEMBER' })
    const cur = await addExpense(app, id, { payer: 'An', amount: 1000, split: 'equal', currency: 'usd' })
    expect(cur.body).toEqual({ error: 'UNSUPPORTED_CURRENCY' })
  })

  it('R23: khoản chi lỗi không được ghi', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh'] })
    await addExpense(app, id, { payer: 'An', amount: -5, split: 'equal' })
    const s = await summary(app, id)
    expect(s.body).toEqual({ balances: { An: 0, Binh: 0 }, transfers: [] })
  })
})

describe('R24: hoá đơn nhà hàng', () => {
  const members = ['An', 'Binh', 'Chi']

  it('R24: giảm giá + phí 5% phân bổ theo tỷ lệ món', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    // tổng món 150.000, giảm 30.000 → 120.000, phí 6.000 → 126.000
    const res = await addExpense(app, id, {
      type: 'restaurant',
      payer: 'Chi',
      discount: 30000,
      items: [
        { name: 'lẩu', price: 60000, person: 'An' },
        { name: 'bia', price: 40000, person: 'An' },
        { name: 'cơm', price: 50000, person: 'Binh' },
      ],
    })
    expect(res.status).toBe(201)
    const s = await summary(app, id)
    // An 84.000, Binh 42.000, Chi trả 126.000
    expect(s.body.balances).toEqual({ An: -84000, Binh: -42000, Chi: 126000 })
    expect(s.body.transfers).toEqual([
      { from: 'An', to: 'Chi', amount: 84000 },
      { from: 'Binh', to: 'Chi', amount: 42000 },
    ])
  })

  it('R24: phần dư làm tròn theo R6 về người tỷ lệ lớn nhất, hoà thì A→Z, payer không được ưu tiên', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    // 30.000 + phí 1.500 = 31.500; mỗi người 10.000, dư 1.500 → An (hoà, A→Z)
    await addExpense(app, id, {
      type: 'restaurant',
      payer: 'Binh',
      items: [
        { name: 'a', price: 10000, person: 'An' },
        { name: 'b', price: 10000, person: 'Binh' },
        { name: 'c', price: 10000, person: 'Chi' },
      ],
    })
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: -11500, Binh: 21500, Chi: -10000 })
  })

  it('R24: phí dịch vụ làm tròn 1đ, ,5 làm tròn lên', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An'] })
    // 10.010 × 5% = 500,5 → 501; amount 10.511; An tự trả nên số dư 0
    await addExpense(app, id, { type: 'restaurant', payer: 'An', items: [{ name: 'a', price: 10010, person: 'An' }] })
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: 0 })
  })

  it('R24: phí tính sau giảm giá, giảm hết tiền → INVALID_AMOUNT (amount = 0)', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    const res = await addExpense(app, id, {
      type: 'restaurant',
      payer: 'An',
      discount: 10000,
      items: [{ name: 'a', price: 10000, person: 'An' }],
    })
    expect(res.body).toEqual({ error: 'INVALID_AMOUNT' })
  })

  it.each([
    ['items thiếu', { type: 'restaurant', payer: 'An' }],
    ['items rỗng', { type: 'restaurant', payer: 'An', items: [] }],
    ['payer sai kiểu', { type: 'restaurant', payer: 1, items: [{ name: 'a', price: 1000, person: 'An' }] }],
    ['tên món rỗng', { type: 'restaurant', payer: 'An', items: [{ name: '', price: 1000, person: 'An' }] }],
    ['person sai kiểu', { type: 'restaurant', payer: 'An', items: [{ name: 'a', price: 1000, person: 3 }] }],
  ])('R24: %s → 400 INVALID_REQUEST', async (_t, body) => {
    const app = createApp()
    const id = await newGroup(app, { members })
    const res = await addExpense(app, id, body)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it.each([
    ['giá bằng 0', { items: [{ name: 'a', price: 0, person: 'An' }] }],
    ['giá thập phân', { items: [{ name: 'a', price: 10.5, person: 'An' }] }],
    ['giá thiếu', { items: [{ name: 'a', person: 'An' }] }],
    ['discount âm', { discount: -1, items: [{ name: 'a', price: 1000, person: 'An' }] }],
    ['discount thập phân', { discount: 0.5, items: [{ name: 'a', price: 1000, person: 'An' }] }],
    ['discount lớn hơn tổng món', { discount: 2000, items: [{ name: 'a', price: 1000, person: 'An' }] }],
  ])('R24: %s → 400 INVALID_AMOUNT', async (_t, extra) => {
    const app = createApp()
    const id = await newGroup(app, { members })
    const res = await addExpense(app, id, { type: 'restaurant', payer: 'An', ...extra })
    expect(res.body).toEqual({ error: 'INVALID_AMOUNT' })
  })

  it('R24: currency khác VND → 400 UNSUPPORTED_CURRENCY, kiểm trước số tiền', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    const res = await addExpense(app, id, {
      type: 'restaurant',
      payer: 'An',
      currency: 'USD',
      items: [{ name: 'a', price: -5, person: 'An' }],
    })
    expect(res.body).toEqual({ error: 'UNSUPPORTED_CURRENCY' })
  })

  it('R24: payer hoặc person ngoài nhóm → 400 UNKNOWN_MEMBER', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    const a = await addExpense(app, id, { type: 'restaurant', payer: 'Zed', items: [{ name: 'a', price: 1000, person: 'An' }] })
    const b = await addExpense(app, id, { type: 'restaurant', payer: 'An', items: [{ name: 'a', price: 1000, person: 'Zed' }] })
    expect(a.body).toEqual({ error: 'UNKNOWN_MEMBER' })
    expect(b.body).toEqual({ error: 'UNKNOWN_MEMBER' })
  })
})

describe('R25: tổng kết nhóm', () => {
  it('R25: nhóm mới → mọi số dư 0, transfers rỗng', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh'] })
    const s = await summary(app, id)
    expect(s.status).toBe(200)
    expect(s.body).toEqual({ balances: { An: 0, Binh: 0 }, transfers: [] })
  })

  it('R25: nhóm không tồn tại → 400 INVALID_REQUEST', async () => {
    const res = await summary(createApp(), 'khong-co')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('R25: các lần chuyển M2 giữa hai thành viên được trừ vào số dư', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh', 'Chi'] })
    await addExpense(app, id, { payer: 'Binh', amount: 30000, split: 'equal' })
    // An nợ Binh 10.000, Chi nợ Binh 10.000
    await pay(app, 'e1', 'An', 'Binh', 10000)
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: 0, Binh: 10000, Chi: -10000 })
    expect(s.body.transfers).toEqual([{ from: 'Chi', to: 'Binh', amount: 10000 }])
  })

  it('R25: payment trùng eventId chỉ trừ một lần; payment ngoài nhóm bị bỏ qua', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh'] })
    await addExpense(app, id, { payer: 'Binh', amount: 20000, split: 'equal' })
    await pay(app, 'e1', 'An', 'Binh', 4000)
    await pay(app, 'e1', 'An', 'Binh', 4000)
    await pay(app, 'e2', 'An', 'Zed', 5000)
    await pay(app, 'e3', 'Zed', 'Binh', 5000)
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: -6000, Binh: 6000 })
  })

  it('R25: trả dư làm đảo chiều số dư', async () => {
    const app = createApp()
    const id = await newGroup(app, { members: ['An', 'Binh'] })
    await addExpense(app, id, { payer: 'Binh', amount: 20000, split: 'equal' })
    await pay(app, 'e1', 'An', 'Binh', 15000)
    const s = await summary(app, id)
    expect(s.body.balances).toEqual({ An: 5000, Binh: -5000 })
    expect(s.body.transfers).toEqual([{ from: 'Binh', to: 'An', amount: 5000 }])
  })
})

describe('R26: người chỉ dùng tiền mặt qua thủ quỹ', () => {
  const members = ['An', 'Binh', 'Chi', 'Dung']
  const exactDebt = (payer: string, debtor: string) => ({ payer, amount: 30000, split: 'exact', exact: { [debtor]: 30000 } })

  it('R26: không có cashOnly → transfers giống R9', async () => {
    const app = createApp()
    const id = await newGroup(app, { members })
    await addExpense(app, id, exactDebt('Binh', 'Chi'))
    const s = await summary(app, id)
    expect(s.body.transfers).toEqual([{ from: 'Chi', to: 'Binh', amount: 30000 }])
  })

  it('R26: người nợ là tiền mặt → from→thủ quỹ rồi thủ quỹ→to', async () => {
    const app = createApp()
    const id = await newGroup(app, { members, cashOnly: ['Chi'], treasurer: 'Dung' })
    await addExpense(app, id, exactDebt('Binh', 'Chi'))
    const s = await summary(app, id)
    expect(s.body.transfers).toEqual([
      { from: 'Chi', to: 'Dung', amount: 30000 },
      { from: 'Dung', to: 'Binh', amount: 30000 },
    ])
    expect(s.body.balances).toEqual({ An: 0, Binh: 30000, Chi: -30000, Dung: 0 })
  })

  it('R26: người nhận là tiền mặt → from→thủ quỹ rồi thủ quỹ→to', async () => {
    const app = createApp()
    const id = await newGroup(app, { members, cashOnly: ['Binh'], treasurer: 'Dung' })
    await addExpense(app, id, exactDebt('Binh', 'Chi'))
    const s = await summary(app, id)
    expect(s.body.transfers).toEqual([
      { from: 'Chi', to: 'Dung', amount: 30000 },
      { from: 'Dung', to: 'Binh', amount: 30000 },
    ])
  })

  it('R26: thủ quỹ là một đầu của giao dịch → chỉ còn một chặng', async () => {
    const app = createApp()
    const id = await newGroup(app, { members, cashOnly: ['Chi'], treasurer: 'Dung' })
    await addExpense(app, id, exactDebt('Dung', 'Chi'))
    const s = await summary(app, id)
    expect(s.body.transfers).toEqual([{ from: 'Chi', to: 'Dung', amount: 30000 }])
  })

  it('R26: giao dịch không liên quan người tiền mặt giữ nguyên; hai chặng liền nhau, giữ thứ tự', async () => {
    const app = createApp()
    const id = await newGroup(app, { members, cashOnly: ['Chi'], treasurer: 'Dung' })
    await addExpense(app, id, exactDebt('Binh', 'Chi'))
    await addExpense(app, id, { payer: 'Binh', amount: 10000, split: 'exact', exact: { An: 10000 } })
    const s = await summary(app, id)
    // R9: Chi (-30.000) → Binh (40.000) trước, rồi An (-10.000) → Binh
    expect(s.body.transfers).toEqual([
      { from: 'Chi', to: 'Dung', amount: 30000 },
      { from: 'Dung', to: 'Binh', amount: 30000 },
      { from: 'An', to: 'Binh', amount: 10000 },
    ])
  })

  it('R26: POST /split (M1) vẫn dùng R9 nguyên bản', async () => {
    const res = await request(createApp())
      .post('/split')
      .send({ members: ['Binh', 'Chi'], expenses: [exactDebt('Binh', 'Chi')] })
    expect(res.body.transfers).toEqual([{ from: 'Chi', to: 'Binh', amount: 30000 }])
  })
})
