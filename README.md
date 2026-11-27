# StreamDesk trên điện thoại

## Build và chạy ứng dụng Android bằng USB

1. Cài Android Studio, Android SDK Platform-Tools, Android SDK Platform (API 35), và JDK 17.
2. Trên điện thoại, bật Developer options và USB debugging, cắm cáp USB, rồi chấp nhận hộp thoại cho phép USB debugging.
3. Trong thư mục dự án, chạy `npm install`.
4. Mở một PowerShell và chạy `npm start`. Giữ cửa sổ này mở để xem mã ghép nối.
5. Mở PowerShell thứ hai và chạy `npm run android:usb`. Lệnh sẽ tạo `adb reverse`, build, cài và mở app trên điện thoại.
6. Nhập mã ghép nối được in trong cửa sổ server.

Ứng dụng Android kết nối tới server của PC qua `127.0.0.1:8787` trên đường USB. Để dừng, đóng ứng dụng và nhấn `Ctrl+C` ở cửa sổ server. Chạy `npm run android:open` để mở project Android trong Android Studio.

## Chạy trên PC Windows và điện thoại qua Wi-Fi

1. Cài Node.js nếu máy chưa có.
2. Mở PowerShell trong thư mục dự án và chạy `npm install`.
3. Chạy `npm start`.
4. Cho phép Node.js qua Windows Firewall trên mạng Private nếu được hỏi.
5. Đảm bảo PC và điện thoại cùng mạng Wi-Fi. Trên điện thoại, mở địa chỉ Wi-Fi/LAN được in trong cửa sổ server.
6. Nhập mã ghép nối `vimass6868`.

Giữ cửa sổ server mở khi sử dụng. Dừng server bằng `Ctrl+C`. Server lắng nghe trên mạng LAN để điện thoại kết nối; chỉ sử dụng trên Wi-Fi đáng tin cậy và không chuyển tiếp cổng này ra Internet. Mã ghép nối mặc định là `vimass6868`; có thể đặt `PAIRING_CODE` trước khi chạy server để dùng mã khác.

Mở file HTML trực tiếp sẽ chạy chế độ Preview; để điều khiển PC thật, hãy truy cập địa chỉ HTTP của server.

## Giao diện web

- Mở **Tùy chỉnh** để đổi tên, biểu tượng, màu, hành động và URL của các nút nhanh. Cấu hình được lưu trong trình duyệt đang dùng.
- Thẻ thời tiết dùng Open-Meteo. Có thể nhập thành phố; nút vị trí hiện tại cần quyền định vị và HTTPS, nên khi truy cập server bằng địa chỉ HTTP trong mạng LAN hãy dùng ô thành phố nếu trình duyệt chặn GPS.
- Mục **Thiết bị** hiển thị các thiết bị mạng đã có trong bảng láng giềng Windows và thiết bị Bluetooth Windows nhận diện. Đây là thông tin có sẵn trên PC, không phải danh sách đầy đủ client của router; trạng thái Bluetooth cũng không đảm bảo thiết bị đang kết nối.
- Hai nút media mặc định được gộp thành mini-player. Để đọc tiêu đề và kênh YouTube, cài extension nội bộ theo hướng dẫn bên dưới; nếu chưa cài, mini-player sẽ hiện trạng thái chưa có nhạc.

### Cài extension YouTube Now Playing

1. Mở `chrome://extensions` trên Chrome hoặc `edge://extensions` trên Edge, bật **Developer mode**.
2. Chọn **Load unpacked** và mở thư mục `browser-extension` trong dự án.
3. Mở trang **Extension options**, nhập mã ghép nối đang hiển thị trong cửa sổ `npm start`, rồi lưu.
4. Mở hoặc tải lại tab YouTube trên PC. Mini-player trên StreamDesk sẽ hiển thị bài đang phát, kênh, ảnh thu nhỏ và tiến trình.

Extension chỉ đọc metadata trong tab YouTube/YouTube Music và gửi qua WebSocket nội bộ đã ghép nối; không gửi metadata tới dịch vụ bên ngoài. Khi server khởi động lại và mã ghép nối đổi, cập nhật mã trong Extension options.
