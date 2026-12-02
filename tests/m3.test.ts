import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

// GIẢ ĐỊNH (docs chưa có R15–R20, suy ra từ bảng ví dụ M3 – cần xác nhận):
// - Tỷ giá cố định: 1 USD = 25.450đ, 1 THB = 715đ. Loại tiền khác (kể cả "usd" thường) → UNSUPPORTED_CURRENCY.
// - Quy đổi sang VND làm tròn nửa lên về đồng (19.99 USD = 508.745,5 → 508.746).
// - Chia chính xác: quy đổi từng phần và tổng riêng; phần lệch cộng/trừ vào người có phần lớn nhất, bằng nhau → A→Z.
// - Thứ tự kiểm lỗi: hình dạng → loại tiền → số tiền → thành viên → EXACT_MISMATCH.
// - Số thập phân tối đa 2 chữ số chỉ cho USD/THB; VND (không gửi currency) phải là số nguyên.
// - So khớp tổng chia chính xác theo cent, không so số thực.

const post = (body: unknown) => request(createApp()).post('/split').send(body as object)
const err = (code: string) => ({ error: code })

describe('POST /split – đa tiền tệ (M3)', () => {
  it('R3/R4: An trả 10 USD, chia đều → dư 2.500đ cho An', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [
        { payer: 'An', amount: 10, currency: 'USD', split: 'equal', participants: ['An', 'Binh', 'Chi'] },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: 168000, Binh: -84000, Chi: -84000 })
    expect(res.body.transfers).toEqual([
      { from: 'Binh', to: 'An', amount: 84000 },
      { from: 'Chi', to: 'An', amount: 84000 },
    ])
  })

  it('R18: Chi trả 19.99 USD, chia đều [Binh, An] → 508.746đ, không phải 508.745đ', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [
        { payer: 'Chi', amount: 19.99, currency: 'USD', split: 'equal', participants: ['Binh', 'An'] },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: -254746, Binh: -254000, Chi: 508746 })
    expect(res.body.transfers).toEqual([
      { from: 'An', to: 'Chi', amount: 254746 },
      { from: 'Binh', to: 'Chi', amount: 254000 },
    ])
  })

  it('R6/R19: An trả 1000 THB, tỷ lệ {An:1, Binh:2} → dư 1.000đ cho Binh', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [
        { payer: 'An', amount: 1000, currency: 'THB', split: 'shares', shares: { An: 1, Binh: 2 } },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: 477000, Binh: -477000 })
    expect(res.body.transfers).toEqual([{ from: 'Binh', to: 'An', amount: 477000 }])
  })

  it('R15: An trả 100 EUR → UNSUPPORTED_CURRENCY', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [{ payer: 'An', amount: 100, currency: 'EUR', split: 'equal' }],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('UNSUPPORTED_CURRENCY'))
  })

  it('R15: "usd" chữ thường → UNSUPPORTED_CURRENCY (phân biệt hoa thường)', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [{ payer: 'An', amount: 100, currency: 'usd', split: 'equal' }],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('UNSUPPORTED_CURRENCY'))
  })

  it('R15: 0 EUR → UNSUPPORTED_CURRENCY (kiểm loại tiền trước số tiền)', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [{ payer: 'An', amount: 0, currency: 'EUR', split: 'equal' }],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('UNSUPPORTED_CURRENCY'))
  })

  it('R17: 12.345 USD → INVALID_AMOUNT (quá 2 chữ số thập phân)', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [{ payer: 'An', amount: 12.345, currency: 'USD', split: 'equal' }],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('INVALID_AMOUNT'))
  })

  it('R1/R15: 1000.5 không gửi currency → INVALID_AMOUNT (mặc định VND phải là số nguyên)', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [{ payer: 'An', amount: 1000.5, split: 'equal' }],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('INVALID_AMOUNT'))
  })

  it('R20: 0.3 USD, chính xác {An:0.1, Binh:0.2} → coi là khớp', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [
        { payer: 'An', amount: 0.3, currency: 'USD', split: 'exact', exact: { An: 0.1, Binh: 0.2 } },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: 5090, Binh: -5090 })
    expect(res.body.transfers).toEqual([{ from: 'Binh', to: 'An', amount: 5090 }])
  })

  it('R20: 10.03 USD, chính xác {An:5.01, Binh:5.01, Chi:0.01} → lệch −1đ trừ vào An', async () => {
    const res = await post({
      members: ['An', 'Binh', 'Chi'],
      expenses: [
        {
          payer: 'Chi',
          amount: 10.03,
          currency: 'USD',
          split: 'exact',
          exact: { An: 5.01, Binh: 5.01, Chi: 0.01 },
        },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: -127504, Binh: -127505, Chi: 255009 })
    expect(res.body.transfers).toEqual([
      { from: 'Binh', to: 'Chi', amount: 127505 },
      { from: 'An', to: 'Chi', amount: 127504 },
    ])
  })

  it('R20: 100 THB, chính xác {An:50, Binh:49.99} → EXACT_MISMATCH (so theo cent)', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [
        { payer: 'An', amount: 100, currency: 'THB', split: 'exact', exact: { An: 50, Binh: 49.99 } },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual(err('EXACT_MISMATCH'))
  })

  it('R19: trộn 100.000 VND (An trả) và 2 USD (Binh trả), chia đều → dư 900đ cho Binh', async () => {
    const res = await post({
      members: ['An', 'Binh'],
      expenses: [
        { payer: 'An', amount: 100000, split: 'equal' },
        { payer: 'Binh', amount: 2, currency: 'USD', split: 'equal' },
      ],
    })
    expect(res.status).toBe(200)
    expect(res.body.balances).toEqual({ An: 25000, Binh: -25000 })
    expect(res.body.transfers).toEqual([{ from: 'Binh', to: 'An', amount: 25000 }])
  })
})
