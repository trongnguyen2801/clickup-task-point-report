# Sản lượng Task Point — bản web (Cloudflare Workers)

Dashboard sản lượng Task Point của space **Funlabs Team**, chạy hoàn toàn trên trình duyệt.

- Gọi thẳng ClickUp API từ trình duyệt (ClickUp cho phép CORS), **không cần server**.
- Việc tải và xử lý dữ liệu chạy trong **Web Worker** (luồng riêng): các trang task được tải **song song**
  (mặc định 6 request cùng lúc, tự chờ khi ClickUp báo giới hạn tốc độ), giao diện không bị đứng.
- Dữ liệu được **lưu trong trình duyệt (IndexedDB)**: mở lại trang hiện số liệu ngay lập tức, rồi làm mới ngầm.
- **Tự phát hiện tháng mới**: mỗi lần làm mới, tool đọc lại các folder `Qx-YYYY` → list `Tháng N`.
  Tháng mới xuất hiện tự động (có nhãn "mới"). Tự làm mới mỗi 10 phút khi tab đang mở.
- Chỉ lấy các tháng **từ 09/2026** (bỏ qua 08/2026 trở về trước) — đổi trong `public/config.js` (`minMonth`).

## Cấu trúc

```
public/            ← trang web tĩnh (index.html, style.css, app.js, data-worker.js, config.js, _headers)
worker.js          ← Cloudflare Worker: phục vụ ./public + (tuỳ chọn) proxy /api/clickup dùng token chung
wrangler.toml      ← cấu hình Worker (name phải trùng tên Worker trên Cloudflare)
```

## Deploy (Cloudflare Workers + Static Assets)

### Qua GitHub (khuyên dùng — push là tự deploy)
1. Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → chọn `clickup-task-point-report`.
2. Đặt **Project name** = `clickup-task-point-report` (trùng `name` trong `wrangler.toml`).
   Build command: *để trống* · Deploy command: `npx wrangler deploy` (mặc định).
3. **Deploy** → mở link `https://clickup-task-point-report.<tài-khoản>.workers.dev` → **⚙︎ Token** → dán ClickUp token.

Mỗi lần push lên `main`, Cloudflare tự build và deploy lại.

### Bằng dòng lệnh
```bash
npx wrangler login
npx wrangler deploy
```

### (Tuỳ chọn) Token chung — người xem không cần nhập token
1. Worker → **Settings → Variables and Secrets** → **Add** → kiểu **Secret**, tên `CLICKUP_TOKEN`, dán token tài khoản dùng chung.
2. ⚠️ **Bắt buộc** bật **Cloudflare Access**: Worker → Settings → Domains & Routes → bật Access cho `workers.dev`
   (hoặc Zero Trust → Access → Applications), chỉ cho phép email công ty. Nếu không, ai có link cũng xem được dữ liệu.

Proxy chỉ cho phép đọc 4 loại endpoint tool cần và cache tại edge 60 giây khi chạy trên domain riêng
(biến `EDGE_CACHE_SECONDS`). Chỉ request `/api/*` mới chạy Worker; file tĩnh được phục vụ trực tiếp, miễn phí.

## Cách tính
- **Tháng** = list "Tháng N" trong folder "Qx-YYYY". **Version** = task cấp cao nhất trong list.
- **Funlabs_Project ID**: subtask để trống thì lấy theo task cha gần nhất.
- **Sản lượng** = tổng Task Point của task giao cho người đó. Mặc định: mọi trạng thái, bỏ Canceled/Rejected,
  task nhiều người thì mỗi người nhận đủ điểm (có công tắc "Chỉ task Done", "Chia đều khi nhiều người", "Tính cả Canceled/Rejected").
- **Task không có điểm**: chưa điền Task Point (không tính task version và task cha chỉ để nhóm).
- **Cảnh báo**: task cha có điểm trong khi task con cũng có điểm (cả hai đều đang được cộng).

## Dùng
- Bấm chip tháng để bật/tắt tháng; bấm một cột ở biểu đồ "Sản lượng theo tháng" để xem riêng tháng đó (bấm lại để trở về).
- Bấm tên người / Project ID / version ở bất kỳ biểu đồ nào để lọc; bấm lại để bỏ lọc.
- **⤓ CSV**: xuất danh sách task đang lọc (mở được bằng Excel / Google Sheets).
- **Xoá token & dữ liệu đã lưu** trong hộp thoại Token khi dùng máy chung.
