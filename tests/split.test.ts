import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

const post = (body: unknown) => request(createApp()).post('/split').send(body as object)
const err = (code: string) => ({ error: code })

describe('POST /split – thành công', () => {
  it('ví dụ của ticket', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [
        { payer: 'An', amount: 90000, split: 'equal', participants: ['An', 'Binh', 'Chi'] },
        { payer: 'Binh', amount: 60000, split: 'shares', shares: { An: 1, Binh: 2 } },
        { payer: 'Chi', amount: 50000, split: 'exact', exact: { An: 20000, Chi: 30000 } },
      ],
    })
    expect(res.status).toBe(200)
    // An: +90000 -30000 -20000 -20000 = 20000; Binh: +60000 -30000 -40000 = -10000; Chi: +50000 -30000 -30000 = -10000
    expect(res.body.balances).toEqual({ An: 20000, Binh: -10000, Chi: -10000 })
    expect(res.body.transfers).toEqual([
      { from: 'Binh', to: 'An', amount: 10000 },
      { from: 'Chi', to: 'An', amount: 10000 },
    ])
  })

  it('R3/R4: dư về người trả', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [{ payer: 'Binh', amount: 100000, split: 'equal', participants: ['An', 'Binh', 'Chi'] }],
    })
    expect(res.body.balances).toEqual({ An: -33000, Binh: 66000, Chi: -33000 })
    expect(res.body.transfers).toEqual([
      { from: 'An', to: 'Binh', amount: 33000 },
      { from: 'Chi', to: 'Binh', amount: 33000 },
    ])
  })

  it('R4: dư cho tên đứng đầu A→Z khi payer không tham gia', async () => {
    const r2 = await post({
      members: ['A', 'B', 'C', 'D'],
      expenses: [{ payer: 'D', amount: 100000, split: 'equal', participants: ['C', 'B', 'A'] }],
    })
    expect(r2.body.balances).toEqual({ A: -34000, B: -33000, C: -33000, D: 100000 })
  })

  it('R5: bỏ trống participants → tất cả members', async () => {
    const a = await post({ members: ['An', 'Binh'], expenses: [{ payer: 'An', amount: 10000, split: 'equal' }] })
    const b = await post({ members: ['An', 'Binh'], expenses: [{ payer: 'An', amount: 10000, split: 'equal', participants: [] }] })
    expect(a.body.balances).toEqual({ An: 5000, Binh: -5000 })
    expect(b.body).toEqual(a.body)
  })

  it('R6: dư về tỷ lệ lớn nhất, bằng nhau lấy A→Z', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [{ payer: 'Chi', amount: 100000, split: 'shares', shares: { Binh: 1, An: 1, Chi: 1 } }],
    })
    // mỗi phần 33000, dư 1000 → An
    expect(res.body.balances).toEqual({ An: -34000, Binh: -33000, Chi: 67000 })
  })

  it('R8/R9: không có khoản chi', async () => {
    const res = await post({ members: ['An', 'Binh'], expenses: [] })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ balances: { An: 0, Binh: 0 }, transfers: [] })
  })

  it('R9: nợ nhiều nhất trả cho người nhận nhiều nhất, hoà thì A→Z', async () => {
    const res = await post({
      members: ['A', 'B', 'C', 'D'],
      expenses: [
        { payer: 'A', amount: 30000, split: 'exact', exact: { B: 20000, C: 10000 } },
        { payer: 'D', amount: 10000, split: 'exact', exact: { B: 10000 } },
      ],
    })
    expect(res.body.balances).toEqual({ A: 30000, B: -30000, C: -10000, D: 10000 })
    expect(res.body.transfers).toEqual([
      { from: 'B', to: 'A', amount: 30000 },
      { from: 'C', to: 'D', amount: 10000 },
    ])
  })
})

describe('POST /split – lỗi', () => {
  const ok = { payer: 'An', amount: 1000, split: 'equal' }
  it.each([
    ['members thiếu', {}],
    ['members rỗng', { members: [], expenses: [] }],
    ['members trùng', { members: ['An', 'An'], expenses: [] }],
    ['members không phải chuỗi', { members: ['An', 1], expenses: [] }],
    ['expenses không phải mảng', { members: ['An'], expenses: {} }],
    ['payer không phải chuỗi', { members: ['An'], expenses: [{ ...ok, payer: 1 }] }],
    ['split sai', { members: ['An'], expenses: [{ ...ok, split: 'x' }] }],
    ['participants trùng', { members: ['An', 'Binh'], expenses: [{ ...ok, participants: ['An', 'An'] }] }],
    ['participants sai kiểu', { members: ['An'], expenses: [{ ...ok, participants: 'An' }] }],
    ['shares thiếu', { members: ['An'], expenses: [{ ...ok, split: 'shares' }] }],
    ['shares rỗng', { members: ['An'], expenses: [{ ...ok, split: 'shares', shares: {} }] }],
    ['shares tỷ lệ 0', { members: ['An'], expenses: [{ ...ok, split: 'shares', shares: { An: 0 } }] }],
    ['shares tỷ lệ lẻ', { members: ['An'], expenses: [{ ...ok, split: 'shares', shares: { An: 1.5 } }] }],
    ['exact thiếu', { members: ['An'], expenses: [{ ...ok, split: 'exact' }] }],
    ['exact âm', { members: ['An'], expenses: [{ ...ok, split: 'exact', exact: { An: -1 } }] }],
    ['exact lẻ', { members: ['An'], expenses: [{ ...ok, split: 'exact', exact: { An: 0.5 } }] }],
  ])('INVALID_REQUEST: %s', async (_n, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('INVALID_REQUEST'))
  })

  it.each([undefined, '1000', 0, -5, 10.5, null])('INVALID_AMOUNT: %s', async (amount) => {
    const res = await post({ members: ['An'], expenses: [{ ...ok, amount }] })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('INVALID_AMOUNT'))
  })

  it('UNKNOWN_MEMBER: payer / participants / shares / exact', async () => {
    for (const e of [
      { ...ok, payer: 'X' },
      { ...ok, participants: ['X'] },
      { ...ok, split: 'shares', shares: { X: 1 } },
      { ...ok, split: 'exact', exact: { X: 1000 } },
    ]) {
      const res = await post({ members: ['An'], expenses: [e] })
      expect(res.status).toBe(400)
      expect(res.body).toEqual(err('UNKNOWN_MEMBER'))
    }
  })

  it('EXACT_MISMATCH', async () => {
    const res = await post({ members: ['An'], expenses: [{ ...ok, split: 'exact', exact: { An: 999 } }] })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('EXACT_MISMATCH'))
  })

  it('R10: hình dạng → số tiền → thành viên → tổng; lỗi đầu tiên theo thứ tự khoản chi', async () => {
    const bad = { payer: 'X', amount: -1, split: 'exact', exact: { An: 1 } }
    expect((await post({ members: ['An'], expenses: [bad] })).body).toEqual(err('INVALID_AMOUNT'))
    expect((await post({ members: ['An'], expenses: [{ ...bad, amount: 5 }] })).body).toEqual(err('UNKNOWN_MEMBER'))
    expect((await post({ members: ['An'], expenses: [{ ...bad, amount: 5, payer: 'An' }] })).body).toEqual(err('EXACT_MISMATCH'))
    expect((await post({ members: ['An'], expenses: [{ ...bad, split: 'zzz' }] })).body).toEqual(err('INVALID_REQUEST'))
    expect(
      (await post({ members: ['An'], expenses: [{ ...ok, amount: 0 }, { ...ok, split: 'zzz' }] })).body,
    ).toEqual(err('INVALID_AMOUNT'))
  })
})
