# Sản lượng Task Point — bản web (Cloudflare Pages)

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
public/                 ← toàn bộ trang web tĩnh (đây là thư mục deploy)
  index.html, style.css, app.js
  data-worker.js        ← tải + xử lý dữ liệu ClickUp (Web Worker)
  config.js             ← cấu hình: space, tháng bắt đầu, tên field, chu kỳ làm mới
  _headers              ← header bảo mật (CSP chỉ cho phép gọi api.clickup.com)
functions/api/clickup/  ← (tuỳ chọn) proxy dùng token chung, xem mục C
wrangler.toml
```

## Cách deploy

### A. Kéo-thả trên dashboard (nhanh nhất)
1. Vào https://dash.cloudflare.com → **Workers & Pages** → **Create** → tab **Pages** → **Upload assets**.
2. Đặt tên project (vd `san-luong-task-point`) → kéo **thư mục `public`** vào → **Deploy**.
3. Mở link `https://san-luong-task-point.pages.dev` → bấm **⚙︎ Token** → dán ClickUp API token → **Kết nối**.

Mỗi người dùng tự nhập token của mình; token chỉ lưu trong trình duyệt của họ và chỉ được gửi tới `api.clickup.com`.
Cập nhật bản mới: vào project → **Create deployment** → kéo lại thư mục `public`.

### B. Dùng Wrangler CLI (có máy cài Node.js)
```bash
cd san-luong-web
npx wrangler login
npx wrangler pages deploy          # lần đầu sẽ hỏi tạo project
```

### B2. Deploy tự động qua GitHub (khuyên dùng)
1. Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → chọn repo `clickup-task-point-report`.
2. Build settings: **Framework preset** = None, **Build command** = *(để trống)*, **Build output directory** = `public`.
3. **Save and Deploy**. Từ nay mỗi lần push lên nhánh `main`, Cloudflare tự deploy lại (thư mục `functions/` cũng được deploy).

### C. (Tuỳ chọn) Token chung — người xem không cần nhập token
Dùng được với cách **B** hoặc **B2** (cần Pages Function). Với B2: project → Settings → Variables and Secrets → thêm secret `CLICKUP_TOKEN`, rồi deploy lại.
```bash
npx wrangler pages secret put CLICKUP_TOKEN      # dán token của tài khoản dùng chung
npx wrangler pages deploy
```
⚠️ **Bắt buộc** bật **Cloudflare Access** (Zero Trust → Access → Applications → Add → Self-hosted,
nhập domain `*.pages.dev` của project, cho phép email `@công-ty`), nếu không ai có link cũng xem được dữ liệu.
Proxy chỉ cho phép đọc 4 loại endpoint tool cần, và cache tại edge 60 giây (đổi bằng biến `EDGE_CACHE_SECONDS`).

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
