# Xs – Dynamic Island Music cho Windows (v2.0.3)

Widget nhạc kiểu Dynamic Island chạy trên Windows (YouTube, YouTube Music, Spotify, SoundCloud, Apple Music…), hiển thị lời bài hát đồng bộ thời gian thực, điều khiển phát nhạc / âm lượng / lặp / xáo trộn / yêu thích, hình nền viên thuốc (ảnh/video), 6 vị trí đảo đặt sẵn, hỗ trợ nhiều màn hình và kèm nhân vật pixel tương tác (**Kiếm khách**, **Claude**, **Mèo**, **Itachi**).

## Cách 1: Tải bộ cài đặt (khuyên dùng)
1. Mở mục **[Releases](https://github.com/Son11-zzz/DynamicIslandMusic/releases)** bên phải.
2. Tải file `Xs-Setup-2.0.3.exe` và chạy để cài đặt.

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

## Phát hành & tự cập nhật

App tự kiểm tra bản mới từ GitHub Releases (sau 15 giây khi mở, rồi mỗi 6 giờ; hoặc chuột phải khay hệ thống → "Kiểm tra cập nhật"). Chỉ hoạt động trong bản đã cài đặt.

Phát hành bản mới:

1. Sửa `version` trong `package.json` (ví dụ `2.0.2`) và commit.
2. `git tag v2.0.2 && git push origin main --tags`
3. GitHub Actions (`.github/workflows/release.yml`) chạy `npm test`, rồi tự build `Xs-Setup-2.0.2.exe` + `latest.yml` và đăng lên Releases. Người dùng đang dùng app sẽ tự nhận bản mới.

Tag phải khớp `version`, nếu không workflow sẽ dừng. Không đổi `appId` (`com.son11zzz.xs`) sau khi đã có người dùng. Bản chưa ký số sẽ bị Windows SmartScreen cảnh báo "Unknown publisher".
