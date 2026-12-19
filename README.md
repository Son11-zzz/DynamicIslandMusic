# Xs – Dynamic Island Music cho Windows (v2.0.1)

Widget nhạc kiểu Dynamic Island chạy trên Windows (YouTube, YouTube Music, Spotify, SoundCloud, Apple Music…), hiển thị lời bài hát đồng bộ thời gian thực, điều khiển phát nhạc / âm lượng / lặp / xáo trộn / yêu thích, hình nền viên thuốc (ảnh/video), 6 vị trí đảo đặt sẵn, hỗ trợ nhiều màn hình và kèm nhân vật pixel tương tác (**Kiếm khách**, **Claude**, **Mèo**, **Itachi**).

## Cách 1: Tải bộ cài đặt (khuyên dùng)
1. Mở mục **[Releases](https://github.com/Son11-zzz/DynamicIslandMusic/releases)** bên phải.
2. Tải file `Xs-Setup-2.0.1.exe` và chạy để cài đặt.

## Cách 2: Tải mã nguồn về chạy / chỉnh sửa
```bash
git clone https://github.com/Son11-zzz/DynamicIslandMusic.git
cd DynamicIslandMusic
npm install
npm start
```

### Đóng gói lại bộ cài `.exe`
```bash
npm run dist
```
Nếu chỉnh sửa `media.cs`, chạy lệnh biên dịch lại `media.exe`:
```bash
npm run build:media
```
