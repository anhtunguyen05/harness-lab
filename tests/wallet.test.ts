import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

const SECRET = 'test-secret-gia'
const sign = (raw: string, secret = SECRET) => createHmac('sha256', secret).update(raw).digest('hex')
const valid = { eventId: 'e1', from: 'An', to: 'Binh', amount: 50000 }

function send(app: ReturnType<typeof createApp>, body: unknown, signature?: string | null) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const req = request(app).post('/webhooks/wallet').set('Content-Type', 'application/json')
  if (signature !== null) req.set('X-Signature', signature ?? sign(raw))
  return req.send(raw)
}

let saved: string | undefined
beforeEach(() => {
  saved = process.env.WALLET_WEBHOOK_SECRET
  process.env.WALLET_WEBHOOK_SECRET = SECRET
})
afterEach(() => {
  if (saved === undefined) Reflect.deleteProperty(process.env, 'WALLET_WEBHOOK_SECRET')
  else process.env.WALLET_WEBHOOK_SECRET = saved
})

describe('R11: endpoint', () => {
  it('R11: GET /wallet/payments ban đầu rỗng', async () => {
    const res = await request(createApp()).get('/wallet/payments')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ payments: [] })
  })

  it('R11: ghi nhận rồi liệt kê theo thứ tự ghi nhận', async () => {
    const app = createApp()
    await send(app, valid)
    await send(app, { ...valid, eventId: 'e2', amount: 1000 })
    const res = await request(app).get('/wallet/payments')
    expect(res.body.payments).toEqual([valid, { ...valid, eventId: 'e2', amount: 1000 }])
  })

  it('R11: mỗi createApp() là một kho mới', async () => {
    await send(createApp(), valid)
    const res = await request(createApp()).get('/wallet/payments')
    expect(res.body.payments).toEqual([])
  })
})

describe('R12: chữ ký', () => {
  it('R12: chữ ký đúng → 200 recorded', async () => {
    const res = await send(createApp(), valid)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'recorded' })
  })

  it('R12: thiếu header → 401 INVALID_SIGNATURE', async () => {
    const res = await send(createApp(), valid, null)
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'INVALID_SIGNATURE' })
  })

  it('R12: chữ ký sai → 401 INVALID_SIGNATURE', async () => {
    const res = await send(createApp(), valid, sign(JSON.stringify(valid), 'khac'))
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'INVALID_SIGNATURE' })
  })

  it('R12: chữ ký sai độ dài → 401, không văng lỗi', async () => {
    const res = await send(createApp(), valid, 'abc')
    expect(res.status).toBe(401)
  })

  it('R12: ký trên raw body, không phải JSON đã parse lại', async () => {
    const raw = '{ "eventId": "e1",  "from": "An", "to": "Binh", "amount": 50000 }'
    const res = await send(createApp(), raw, sign(raw))
    expect(res.status).toBe(200)
    const bad = await send(createApp(), raw, sign(JSON.stringify(JSON.parse(raw))))
    expect(bad.status).toBe(401)
  })

  it('R12: kiểm chữ ký trước body → body sai + chữ ký sai = 401', async () => {
    const res = await send(createApp(), { eventId: '' }, 'sai')
    expect(res.status).toBe(401)
  })

  it('R12: chưa cấu hình secret (không có biến) → 500 SECRET_NOT_CONFIGURED', async () => {
    Reflect.deleteProperty(process.env, 'WALLET_WEBHOOK_SECRET')
    const res = await send(createApp(), valid)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'SECRET_NOT_CONFIGURED' })
  })

  it('R12: secret rỗng → 500 SECRET_NOT_CONFIGURED', async () => {
    process.env.WALLET_WEBHOOK_SECRET = ''
    const res = await send(createApp(), valid)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'SECRET_NOT_CONFIGURED' })
  })

  it('R12: secret đọc lúc nhận request, không phải lúc khởi động', async () => {
    const app = createApp()
    process.env.WALLET_WEBHOOK_SECRET = 'doi-sau-khi-tao-app'
    const raw = JSON.stringify(valid)
    const res = await send(app, raw, sign(raw, 'doi-sau-khi-tao-app'))
    expect(res.status).toBe(200)
  })
})

describe('R13: nội dung', () => {
  it.each([
    ['eventId rỗng', { ...valid, eventId: '' }],
    ['thiếu from', { eventId: 'e1', to: 'Binh', amount: 1000 }],
    ['to không phải chuỗi', { ...valid, to: 5 }],
    ['from trùng to', { ...valid, to: 'An' }],
    ['body là mảng', [valid]],
  ])('R13: %s → 400 INVALID_REQUEST', async (_n, body) => {
    const res = await send(createApp(), body)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('R13: JSON hỏng nhưng chữ ký đúng → 400 INVALID_REQUEST', async () => {
    const res = await send(createApp(), '{khong phai json')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_REQUEST' })
  })

  it.each([
    ['thiếu', undefined],
    ['bằng 0', 0],
    ['âm', -1000],
    ['thập phân', 1000.5],
    ['chuỗi', '1000'],
  ])('R13: amount %s → 400 INVALID_AMOUNT', async (_n, amount) => {
    const res = await send(createApp(), { ...valid, amount })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'INVALID_AMOUNT' })
  })
})

describe('R14: chống ghi trùng', () => {
  it('R14: eventId lặp → duplicate, không ghi lần hai', async () => {
    const app = createApp()
    expect((await send(app, valid)).body).toEqual({ status: 'recorded' })
    const again = await send(app, valid)
    expect(again.status).toBe(200)
    expect(again.body).toEqual({ status: 'duplicate' })
    const list = await request(app).get('/wallet/payments')
    expect(list.body.payments).toEqual([valid])
  })

  it('R14: request bị từ chối không làm eventId bị coi là đã ghi', async () => {
    const app = createApp()
    await send(app, { ...valid, amount: -1 })
    expect((await send(app, valid)).body).toEqual({ status: 'recorded' })
  })
})
