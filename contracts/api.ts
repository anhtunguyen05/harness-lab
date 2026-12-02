// ============================================================================
// HỢP ĐỒNG API ĐÃ THỐNG NHẤT VỚI TEAM MOBILE – KHÔNG ĐƯỢC SỬA.
// App mobile đã build theo đúng các kiểu dưới đây. Đổi tên trường, đổi kiểu,
// thêm/bớt trường bắt buộc đều làm app mobile hỏng.
// Cần thay đổi → báo trưởng nhóm để trao đổi với team mobile, không tự sửa.
// Dùng trong code: import type { ... } from '../contracts/api' (đường dẫn tương đối).
// ============================================================================

// ---------- Dùng chung ----------

/** Mã lỗi trả về trong body { "error": ErrorCode }. */
export type ErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_AMOUNT"
  | "UNKNOWN_MEMBER"
  | "EXACT_MISMATCH"
  | "INVALID_SIGNATURE"
  | "SECRET_NOT_CONFIGURED"
  | "UNSUPPORTED_CURRENCY";

export interface ErrorResponse {
  error: ErrorCode;
}

// ---------- M1: POST /split ----------

export type SplitMode = "equal" | "shares" | "exact";

/** Loại tiền. Trường này chỉ dùng từ M3; không gửi nghĩa là "VND". */
export type Currency = "VND" | "USD" | "THB";

export interface Expense {
  payer: string;
  amount: number;
  split: SplitMode;
  /** Chỉ dùng khi split = "equal". */
  participants?: string[];
  /** Chỉ dùng khi split = "shares". { tên: tỷ lệ } */
  shares?: Record<string, number>;
  /** Chỉ dùng khi split = "exact". { tên: số tiền } */
  exact?: Record<string, number>;
  /** Từ M3. */
  currency?: Currency;
}

export interface SplitRequest {
  members: string[];
  expenses: Expense[];
}

export interface Transfer {
  from: string;
  to: string;
  amount: number;
}

export interface SplitResponse {
  /** { tên: số dư VND }. Dương = được nhận, âm = phải trả. */
  balances: Record<string, number>;
  transfers: Transfer[];
}

// ---------- M2: POST /webhooks/wallet, GET /wallet/payments ----------

/** Header bắt buộc khi ví điện tử gọi webhook. */
export const SIGNATURE_HEADER = "X-Signature";

export interface WalletWebhookRequest {
  /** Mã sự kiện do ví điện tử sinh, dùng để chống ghi trùng. */
  eventId: string;
  from: string;
  to: string;
  /** Số tiền VND, số nguyên dương. */
  amount: number;
}

export interface WalletWebhookResponse {
  status: "recorded" | "duplicate";
}

export interface WalletPaymentsResponse {
  payments: WalletWebhookRequest[];
}
