# GIF Hub

收藏好笑動圖的個人圖庫。用 tag 分類，點一下就能複製貼到 Teams。

網站是純靜態網頁，透過 GitHub Pages 發佈。動圖放在 `gifs/`，tag 清單在 `data/gifs.json`，全部都在這個 repo 裡，沒有伺服器或資料庫。

## 使用方式

- **瀏覽**：點最上方的 tag 只看那個主題，一次選一個；再點一次或點「全部」就回到全部。
- **複製**：點圖片就會複製整個 GIF 檔，到 Teams 按 Ctrl+V，等一兩秒動圖就會出現。Teams 只會把 GIF 貼成動圖，所以影片和 WebP / AVIF 都會轉成 GIF 再存（見下方）。
- **管理**：上傳、改 tag、刪除都要先在「設定」貼上 GitHub token，下面有建立步驟。

## 建立 GitHub token（只需要做一次，每台電腦貼一次）

1. 到 GitHub 右上角頭像 → **Settings** → 左側最下面 **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. 填寫：
   - **Token name**：`gif-hub`
   - **Expiration**：選 **Custom**，設一年後的日期
   - **Repository access**：選 **Only select repositories**，只勾 `gif-hub`（原名 gif-library，改名前建立的 token 不用重建）
   - **Permissions** → **Repository permissions** → **Contents**：選 **Read and write**（其他都不用開）
3. 按 **Generate token**，複製以 `github_pat_` 開頭的那串字。這個頁面關掉後就看不到了。
4. 打開網站 → 右上角 **設定** → 貼上 → **驗證並儲存**。

token 只存在你貼上的那個瀏覽器裡，不會出現在這個 repo。token 過期時，網站會提示你更新，照上面的步驟重建一組就好。在別人的電腦上用完，記得到設定頁按「清除 token」。

## 上傳說明

- 可以選擇或拖曳本機檔案，也可以在上傳視窗按 Ctrl+V 貼上圖片。單檔上限 15MB。
- **影片、WebP、AVIF 會自動轉成 GIF**：選好檔案後，瀏覽器會先轉換（寬度最多 480px、每秒 12 格；太大會自動縮小），預覽沒問題再上傳。影片最多取前 30 秒，轉換前的檔案上限是 60MB。
- 以前上傳的影片，可以到「設定」→「把現有影片轉成 GIF」一次轉完，tag 會保留。
- **Giphy**：直接貼分享網址就可以。
- **Tenor**：在圖上按右鍵 →「複製圖片網址」，貼上 `media.tenor.com/...` 開頭的網址。
- 同一張圖不會存兩次。網站會提示「這張已經有了」，可以順便把新的 tag 加上去。
- 上傳後大約 1 到 2 分鐘，其他電腦才看得到。等待期間，你的畫面會標示「發佈中」。
- 每次上傳、改 tag、刪除都會留下一筆 commit，刪錯了可以從 git 紀錄救回來。

## 開發

```bash
npm install
npm test
npm run typecheck
```

本機預覽：`python -m http.server 8765`，然後打開 http://localhost:8765 。

程式結構：

- `js/library.js`：資料層。負責篩選、tag 統計、上傳、重複偵測、改 tag、刪除，以及來源網址解析。
- `js/repo-backend.js`：RepoBackend 介面，加上訪客用的唯讀 Pages 版本。
- `js/github-backend.js`：GitHub Contents API 版本，有 token 時使用。
- `js/memory-backend.js`：測試用的記憶體版本。
- `js/app.js`、`js/tag-editor.js`、`js/clipboard.js`：介面。

規格見 [SPEC.md](SPEC.md)。
