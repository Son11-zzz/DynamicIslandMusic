# Xs – Dynamic Island nhạc cho Windows (v2.0.3)

App Electron chạy local, hiển thị nhạc đang phát (YouTube, Spotify, YouTube Music, SoundCloud, Apple Music…) kiểu Dynamic Island, kèm nhân vật pixel đeo tai nghe.

## Chạy & đóng gói
```
npm install        # nếu thiếu node_modules
npm start          # chạy app
npm run demo       # chạy chế độ demo (nhạc & lời giả)
npm test           # chạy test (engine Itachi, lời bài hát, cú pháp các file .js)
npm run build:media # biên dịch lại media.exe từ media.cs
npm run dist       # đóng gói bộ cài NSIS (.exe) vào dist\
```
Shortcut: `Desktop\Xs.lnk` (icon `assets\xs.ico`). Tắt bản đang chạy trước khi chạy lại; mở lần thứ hai sẽ bật cửa sổ Cài đặt.

## Kiến trúc
Ba cửa sổ Electron (`focusable:false` cho đảo và nhân vật):
- **Cửa sổ đảo** 440×230 ở `scale = 1` (`main.js`, `index.html`, `renderer.js`, `style.css`, `preload.js` → `window.musicApi`), co giãn từ `70%` đến `150%`. Đảo nằm ở `top: 6px` trong `#stage`.
- **Cửa sổ nhân vật** ~88×82 (`mascot-main.js`, `mascot.html/js/css`, `mascot-preload.js` → `window.mascotApi`). Main process tự di chuyển cửa sổ này theo màn hình chứa đảo. Có thể bật/tắt trong Cài đặt.
- **Cửa sổ cài đặt** (`settings.html/js/css`, `settings-preload.js` → `window.settingsApi`): chủ đề (`dark` / `light` / `accent`), kích thước (`70%–150%`), bật/tắt nhân vật pixel, bật/tắt lời bài hát, chọn màn hình, luôn hiện viên thuốc, khởi động cùng Windows, và quản lý danh sách bài đã thích.

Click-through: `setIgnoreMouseEvents(true,{forward:true})`, bật/tắt theo hit-test trong `mousemove` của renderer. Khi đang kéo thì KHÔNG được bật click-through, nếu không sẽ mất sự kiện nhả chuột.

### Nguồn nhạc, âm lượng & điều khiển (`media.cs` → `media.exe`)
- `media.exe` (C# .NET Framework, build qua `build-media.ps1` bằng `csc.exe`, giải nén ngoài asar) đọc Windows SMTC và Windows Core Audio (`ISimpleAudioVolume`). Đã bỏ bản dự phòng `media.ps1`.
- Mỗi tick xuất 1 dòng JSON gồm thông tin bài hát, tiến độ, `shuf`, `rep`, `vol` (âm lượng riêng của ứng dụng phát, `0–100` hoặc `-1`), và ảnh bìa base64 khi đổi.
- Nhận lệnh qua stdin: `toggle | next | prev | shuffle | repeat | seek:<ms> | vol:<0-100>`.
- Nhận diện mở rộng nguồn nhạc trong `renderer.js`: Spotify, YouTube, YouTube Music, SoundCloud, Apple Music, Deezer, Tidal, Amazon Music, VLC, Windows Media Player.
- Nút **Thích** (`Ctrl+Alt+L` hoặc nút ♥): lưu bài vào `settings.favorites` (tối đa 500 bài).

### Lời bài hát (`lyrics.js`)
- Tra cứu lời đồng bộ theo thời gian thực qua LRCLIB (`https://lrclib.net/api/`), có cache theo bài hát trong main process.
- Lỗi mạng / lỗi máy chủ không được cache như "không có lời": `get()` sẽ reject, `getWithRetry()` thử lại sau 10 s, 20 s, 40 s… khi bài đó còn đang phát.
- Hiển thị dòng lời hiện tại khi đảo ở trạng thái `expanded`.

### Đảo & Đa màn hình
- Trạng thái: `hidden / idle / compact / peek / expanded` (kích thước gốc expanded `384×208`). Hover mở rộng (110 ms), rời đi thu lại (650 ms).
- Tự thu nhỏ: main process đọc vị trí con trỏ thật mỗi 150 ms khi đang expanded, ngoài đảo >700 ms thì gửi `collapse`.
- Hỗ trợ nhiều màn hình: kéo đảo sang màn hình khác bằng chuột hoặc chọn màn hình trong Tray / Cài đặt; `clampPos()`, snap mép trên (`< 26*S`) và giữa (`< 30px`), lưu `settings.display` và `settings.islandPos`. Watchdog 1,2 s không có ping thì tự thả.
- Hover do `hoverIn/hoverOut` trong `renderer.js` chỉ kích hoạt khi rê chuột vào đảo (không mở rộng khi rê chuột vào nhân vật).
- Đảo được thiết kế dạng viên thuốc **3D trong suốt (liquid glass)** với viền kính bắt sáng, bóng vòm phản chiếu phía trên (`::before`), ánh khúc xạ phía dưới (`::after`), và 3 chủ đề `dark` / `light` / `accent`.

### Hình nền tự thêm (`bg-worker.*`)
- File nằm trong `userData/backgrounds`. Video MP4/MOV hoặc WebM > 4 MB được chuyển sang WebM (≤768px, 24fps, không tiếng, **tối đa 30 giây đầu**).
- "Tối ưu sang WebM" không bao giờ xóa file của người dùng: bản gốc được chuyển vào thư mục con `Video gốc`.
- `settings.bgConverted` (id → kích thước) đánh dấu video đã chuyển, để bản WebM còn > 4 MB không bị mời nén lại.
- Gọi `settingsApi` phải truyền mảng `File`, không truyền `FileList` (qua contextBridge sẽ thành rỗng).

### Nhân vật (`mascot-main.js`)
Chế độ: `stand | walk | drag | fall | chute | ground | rocket`. Hỗ trợ 4 nhân vật (chọn trong Cài đặt hoặc menu Tray, mặc định `samurai`):
- **Claude**: pixel art dựng bằng SVG rect từ bản đồ ASCII (16×11), màu tai nghe theo `--accent`, nhảy dù khi rơi, bay tên lửa về đảo.
- **Kiếm khách (`samurai`)**: sprite sheet `assets/samurai.png` (1024×576, 8×4 ô 128×144, scale hiển thị 38×42.75 trong khung 48×33 bằng đúng kích cỡ Claude). Khi đi bộ trong đảo thỉnh thoảng rút kiếm chém, chạm đất taskbar sẽ khuỵu gối rồi chém, và nhảy parabol về đảo thay vì tên lửa.
- **Mèo (`cat`)**: sprite sheet `assets/cat.png` (768×480, 6×5 ô 128×96, hiển thị 56×42). Có hoạt ảnh đi bộ, ngồi/liếm tay khi đứng yên, cuộn tròn ngủ kèm Zzz khi dừng nhạc, nhảy parabol về đảo và rũ lông (`shake`).
- **Itachi (`itachi`)**: hệ thống hoạt ảnh pixel-art chuyên biệt `itachi-engine.js` + `assets/atlas.png` & `assets/atlas.json` (xem `ANIMATION_README.md`), dựng từ 4 sprite sheet nền xanh trong `assets/raw/itachi_*.png` (`python tools/build_sprites.py`), cùng một tỉ lệ (`349 px` cao khi đứng (cắt 1:1 từ ảnh gốc), hard alpha `[0,255]`, render Canvas nearest-neighbor HiDPI). Trạng thái: `idle`, `walk` (8f), `run` (8f), `dash` (6f, lướt), `jump` (6f, vật lý), `fall` (8f, áo tung bay khi rơi từ đảo), `rest` (8f, ngồi nghỉ) + `getup` (đứng dậy), `cast_lightning` (7f) và `fire_breath` (10f + cầu lửa bay rời). Sấm sét giữ tư thế tụ lực (frame 3) ngẫu nhiên 1–2 s rồi cầu to ra và tung chiêu. **Chỉ ngồi nghỉ khi không có nhạc**; có nhạc thì đứng dậy ngay. Có input buffer 150 ms và không bị cắt chiêu trước `cancelWindow`.
- Đi bộ trong viên thuốc (scale `DS = 2/3`); khi mở rộng thì đứng góc dưới phải để không che nút. Watchdog 20 s ép về đảo; kéo >1,2 s không ping thì tự thả.
- Vòng lặp thích ứng: 16 ms khi đang di chuyển/chém, 100 ms khi đứng yên.
- Nốt nhạc: tối đa 2 nốt cùng lúc, 5 màu, mỗi nốt ~1,8 s.

## Tối ưu RAM/CPU (đừng bỏ)
`app.disableHardwareAcceleration()`, `in-process-gpu`, `NetworkServiceInProcess2`, `--max-old-space-size=32 --lite-mode`, `renderer-process-limit=1`, ẩn cửa sổ khi không có nhạc, dừng rAF khi không cần. Đã sửa lỗi ký tự `\n` trong comment ở `main.js` từng vô hiệu hóa `NetworkServiceInProcess2` và `disable-features`.

## Lưu ý khi sửa
- Electron 45 / electron-builder 26 (nâng cấp 12/2026). Cả 3 cửa sổ chạy `sandbox: true` – preload chỉ được `require('electron')`.
- `saveSettings()` ghi atomic (`settings.json.tmp` → rename); mở lần hai thì `process.exit(0)` ngay sau `app.quit()`.
- CSP `style-src 'self'`: không dùng thuộc tính `style=""` trong HTML; dùng CSS hoặc `el.style.x = …` trong JS.
- Id DOM `island` trùng tên nên bridge đặt là `window.musicApi` (đừng đổi lại thành `window.island`).
- CSS: `#actor svg {display:block}` từng đè `#chute{display:none}`; luôn dùng selector `#actor #chute` / `data-mode`.
- Lệnh `control` được kiểm tra bằng regex `/^(toggle|next|prev|shuffle|repeat|seek:\d+|vol:\d{1,3})$/`.
- Icon Windows bị cache: nếu đổi icon, đặt tên file icon mới (như `xs.ico`) và trỏ shortcut / build vào đó.

## Tray & phím tắt
Tray: phát/dừng (click trái), mở Cài đặt (double-click hoặc menu), tiếp, trước, thích bài này, **Gọi nhân vật về đảo**, **Đặt lại vị trí đảo**, chọn **Màn hình** (khi có >1 màn hình), thoát.
Phím tắt: `Ctrl+Alt+Space` (phát/dừng), `Ctrl+Alt+→` (tiếp), `Ctrl+Alt+←` (trước), `Ctrl+Alt+L` (thích).

## Biến môi trường để thử nghiệm
- `ISLAND_DEMO=1` – phát nhạc và lời giả, không chạy `media.exe` (`noactor` để tắt nhân vật).
- `ISLAND_TEST=<file>` – test thả nhân vật từ trên xuống, ghi log.
- `ISLAND_TEST_MOVE=<file>` – test di chuyển đảo, kiểm tra nhân vật đi theo.
- `ISLAND_GPU=1` – bật lại GPU để so sánh.
