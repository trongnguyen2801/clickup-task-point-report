// Cấu hình — sửa file này rồi deploy lại là xong.
window.SAN_LUONG_CONFIG = {
  // Tên space trong ClickUp
  space: "Funlabs Team",
  // Chỉ lấy các tháng TỪ tháng này trở đi (bỏ qua tháng 08/2026 trở về trước).
  // Tháng mới tạo trong space (list "Tháng N" trong folder "Qx-YYYY") tự hiện ra.
  minMonth: "2026-09",
  // Tên custom field
  pointsField: "Task Point",
  projectField: "Funlabs_Project ID",
  // Tự làm mới dữ liệu mỗi N phút khi tab đang mở (0 = tắt)
  autoRefreshMinutes: 10,
  // Số request ClickUp chạy song song (ClickUp giới hạn ~100 request/phút với gói thường)
  concurrency: 6,
};
