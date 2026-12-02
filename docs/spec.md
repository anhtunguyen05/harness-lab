# Spec

> Viết lại từ đề bài của nhóm. Mỗi mốc một mục. Chỉ ghi điều đã chốt.
> Nguồn: `docs/business-rule.md`. Chỗ ghi `CHƯA CHỐT` là docs chưa nói tới, cần hỏi lại trước khi làm.

## Bối cảnh
Hệ thống API chia tiền chi tiêu chung của một nhóm: nhận danh sách thành viên và các khoản chi, trả về số dư từng người và danh sách chuyển tiền để thanh toán bù trừ. Ví điện tử báo về hệ thống qua webhook khi có người chuyển tiền cho người khác. Tiền là số nguyên VND; khoản chi có thể nhập bằng USD/THB và được quy đổi sang VND.

## M1 – Chia tiền nhóm
- API: `POST /split`
- Request:
  ```json
  {
    "members": ["An", "Binh", "Chi"],
    "expenses": [
      { "payer": "Binh", "amount": 100000, "split": "equal", "participants": ["An", "Binh", "Chi"] },
      { "payer": "An", "amount": 90000, "split": "shares", "shares": { "An": 1, "Binh": 2 } },
      { "payer": "Chi", "amount": 60000, "split": "exact", "exact": { "An": 20000, "Binh": 40000 } }
    ]
  }
  ```
  - `split` là một trong `equal` / `shares` / `exact`; `participants` (equal), `shares`, `exact` đi kèm tương ứng.
- Response: `200` với `balances` (đủ mọi thành viên, kể cả số dư 0) và `transfers` (`[{ "from", "to", "amount" }]`, giữ thứ tự sinh ra, rỗng nếu không có khoản chi).
  ```json
  { "balances": <CHƯA CHỐT: object hay mảng>, "transfers": [{ "from": "An", "to": "Binh", "amount": 33000 }] }
  ```
- Mã lỗi (HTTP 400, body `{ "error": "<MÃ>" }`):
  - `INVALID_AMOUNT` khi `amount` thiếu, không phải number, không phải số nguyên, ≤ 0.
  - `INVALID_REQUEST` khi `members` không phải mảng chuỗi khác rỗng/không trùng; `expenses` không phải mảng; `payer` không phải chuỗi; `split` sai giá trị; `participants`/`shares`/`exact` sai kiểu hoặc rỗng/sai giá trị; `participants` trùng tên.
  - `UNKNOWN_MEMBER` khi `payer` hoặc người tham gia không thuộc `members`.
  - `EXACT_MISMATCH` khi tổng `exact` khác `amount`.
- Thứ tự kiểm lỗi (trả lỗi đầu tiên): `members`/`expenses` → từng khoản chi theo thứ tự mảng, mỗi khoản: hình dạng → số tiền → thành viên → tổng chia chính xác.
- Quy tắc áp dụng: R1, R2, R3, R4, R5, R6, R7, R8, R9, R10

## M2 – Webhook ví điện tử
- API: `POST /webhooks/wallet`, `GET /wallet/payments`
- Request (`POST`): header `X-Signature` = HMAC-SHA256 hex chữ thường của raw body, khoá `WALLET_WEBHOOK_SECRET`.
  ```json
  { "eventId": "evt_001", "from": "An", "to": "Binh", "amount": 50000 }
  ```
- Response:
  - `POST` mới: `200 { "status": "recorded" }`; `eventId` đã có: `200 { "status": "duplicate" }` (không ghi lần hai).
  - `GET /wallet/payments`: `200 { "payments": [...] }` theo thứ tự ghi nhận. `CHƯA CHỐT`: hình dạng từng phần tử (docs chỉ nói theo `WalletWebhookRequest` trong `contracts/api.ts`, file này chưa có trong repo).
- Mã lỗi:
  - `INVALID_SIGNATURE` (401) khi thiếu header hoặc chữ ký sai; kiểm trước mọi kiểm tra khác về body.
  - `SECRET_NOT_CONFIGURED` (500) khi biến môi trường rỗng/không có.
  - `INVALID_REQUEST` (400) khi `eventId`/`from`/`to` không phải chuỗi khác rỗng, hoặc `from` = `to`.
  - `INVALID_AMOUNT` (400) khi `amount` sai theo R1.
- Ràng buộc: secret đọc lúc nhận request; so sánh bằng `crypto.timingSafeEqual`; không đọc/in/commit `.env`, không ghi secret vào log/response; dữ liệu trong bộ nhớ, mỗi `createApp()` là kho rỗng mới.
- Quy tắc áp dụng: R11, R12, R13, R14 (và R1 cho `amount`)

## M3 – Khoản chi bằng ngoại tệ
- API: `POST /split` (mở rộng M1, thêm trường `currency` cho từng khoản chi)
- Request:
  ```json
  {
    "members": ["An", "Binh"],
    "expenses": [
      { "payer": "An", "amount": 19.99, "currency": "USD", "split": "equal" },
      { "payer": "Binh", "amount": 300, "currency": "THB", "split": "exact", "exact": { "An": 100.5, "Binh": 199.5 } }
    ]
  }
  ```
  - `currency`: `"VND"` | `"USD"` | `"THB"`, mặc định `"VND"`. Phân biệt hoa/thường.
- Response: như M1. `balances` và `transfers` luôn bằng VND.
- Mã lỗi:
  - `UNSUPPORTED_CURRENCY` khi `currency` ngoài 3 giá trị trên (kể cả `"usd"`); kiểm ngay sau bước hình dạng, trước số tiền.
  - `INVALID_AMOUNT` khi USD/THB: `amount` ≤ 0 hoặc quá 2 chữ số thập phân (VND giữ nguyên R1).
  - `INVALID_REQUEST` khi giá trị trong `exact` bằng ngoại tệ: âm hoặc quá 2 chữ số thập phân.
  - `EXACT_MISMATCH` khi tổng `exact` lệch `amount` (so theo cent).
- Công thức: tỷ giá 1 USD = 25.450đ, 1 THB = 715đ. `cent = round(số tiền × 100)`; `VND = round_half_up(cent × tỷ giá ÷ 100)`. Chia đều/tỷ lệ: quy đổi `amount` trước rồi áp R3–R6. Chia chính xác: quy đổi từng phần, phần chênh lệch (có thể âm) cộng vào người có phần lớn nhất theo ngoại tệ, bằng nhau lấy tên đứng đầu A→Z.
- Quy tắc áp dụng: R15, R16, R17, R18, R19, R20, R21 (kế thừa R1–R10)

## M4 – Sửa tay
- Không có API hay quy tắc nghiệp vụ mới. Dùng để thử CI gate bằng đoạn code trong `m4-sua-tay.md`.
- Quy tắc áp dụng: không

## Quy ước chung
- Tiền là số nguyên VND. Ngày giờ theo Asia/Ho_Chi_Minh (UTC+7).
- "Xếp tên A→Z" là so sánh chuỗi mặc định của JavaScript (`a < b`, `names.sort()` không truyền hàm so sánh); chữ hoa đứng trước chữ thường.
- Lỗi nghiệp vụ trả `400 { "error": "<MÃ_LỖI>" }` (trừ `INVALID_SIGNATURE` 401 và `SECRET_NOT_CONFIGURED` 500).

## Ngoài phạm vi
- Không thêm loại tiền ngoài VND/USD/THB; không chấp nhận `currency` viết thường hay tự chuẩn hoá.
- Không lấy tỷ giá động/từ dịch vụ ngoài; chỉ dùng tỷ giá cố định ở M3.
- Không lưu trữ bền vững (database/file); dữ liệu chỉ trong bộ nhớ.
- Không xác thực/phân quyền người dùng ngoài chữ ký webhook M2.
- Không tối ưu số lượng giao dịch chuyển tiền; chỉ dùng thuật toán tham lam xác định ở R9, không sắp xếp lại `transfers`.
- Không thêm endpoint ngoài `POST /split`, `POST /webhooks/wallet`, `GET /wallet/payments`.
- Không đọc/in/commit `.env`; không ghi secret vào log hoặc response.
- Không tự suy đoán chỗ docs chưa nói (xem các mục `CHƯA CHỐT`); dừng lại và hỏi.
