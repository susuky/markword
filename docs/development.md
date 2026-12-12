# 開發與部署

[產品介紹與簡易用法](../README.zh-TW.md) · [English](../README.md)

本文件供已取得作者事先書面許可的開發與部署使用者參考。一般使用者可先閱讀 README 的快速開始。

## 部署與維運

### 環境設定

| 變數 | 預設值 | 用途 |
| --- | --- | --- |
| `MARKWORD_FRONTEND_DIR` | `frontend/dist` | 前端正式版靜態檔目錄 |
| `MARKWORD_EXPORT_DIR` | `exports` | PDF／Word 匯出檔目錄 |
| `MARKWORD_DATABASE_PATH` | `data/markword.sqlite3` | 共用文件、版本與附件的 SQLite 資料庫 |
| `MARKWORD_EXPORT_MAX_CONCURRENT` | `2` | 每個 API 程序的同時匯出數 |
| `MARKWORD_EXPORT_TIMEOUT_SECONDS` | `60` | 每份匯出的時間及累計 CPU 秒數預算 |
| `MARKWORD_EXPORT_MEMORY_MB` | `1024` | 每份匯出程序樹的 RSS 預算與轉換程序的資料記憶體上限，單位 MiB |
| `MARKWORD_CORS_ORIGINS` | Vite 的 localhost origins | 逗號分隔的跨來源白名單 |
| `MARKWORD_HOST` | `127.0.0.1` | 使用 `python app.py` 或 `python -m backend.main` 啟動時的監聽位址 |
| `MARKWORD_PORT` | `27860` | 使用 `python app.py` 啟動時的監聽埠 |

### SQLite 相容性

Linux 部署請避開 SQLite 3.51.0、3.51.1：WAL 模式下，同時開啟與關閉連線可能造成內部鎖互等，讓文件 API 持續無回應。此問題已在 [SQLite 3.51.2](https://sqlite.org/releaselog/3_51_2.html) 修正。Python 的 `sqlite3` 版本取決於載入的函式庫；請用服務實際使用的 Python 查詢，並帶入服務中的 `LD_PRELOAD` 或 `LD_LIBRARY_PATH` 設定（若有）：

```bash
.venv/bin/python -c 'import sqlite3; print(sqlite3.sqlite_version)'
```

### systemd 部署

systemd 範例假設專案已部署到 `/opt/markword`，執行帳號為 `markword`。Debian／Ubuntu 主機先安裝 Node.js、Python、`uv`，以及 WeasyPrint 所需的系統字型與函式庫，接著建立服務帳號和可寫的資料、匯出目錄：

```bash
sudo apt install fonts-noto-cjk libcairo2 libpango-1.0-0 libpangoft2-1.0-0 shared-mime-info
sudo useradd --system --home-dir /opt/markword --shell /usr/sbin/nologin markword
sudo chown -R markword:markword /opt/markword
sudo install -d -o markword -g markword /opt/markword/exports /opt/markword/data
```

若 `markword` 帳號已存在，略過 `useradd`。再建立 production build 與 Python 虛擬環境：

```bash
cd /opt/markword/frontend
sudo -u markword npm ci
sudo -u markword npm run build
cd /opt/markword
sudo -u markword uv venv
sudo -u markword uv pip install -r requirements.txt
sudo /opt/markword/.venv/bin/python -m playwright install-deps chromium
sudo -u markword /opt/markword/.venv/bin/python -m playwright install chromium
sudo install -m 0644 deploy/markword.service.example /etc/systemd/system/markword.service
```

若路徑或帳號不同，請先修改 `/etc/systemd/system/markword.service`，然後啟用服務：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now markword
sudo systemctl status markword
```

更新程式時重新建置前端、更新 Python 依賴，再重啟：

```bash
cd /opt/markword/frontend && sudo -u markword npm ci && sudo -u markword npm run build
cd /opt/markword && sudo -u markword uv pip install -r requirements.txt
sudo -u markword /opt/markword/.venv/bin/python -m playwright install chromium
sudo systemctl restart markword
```

預設啟動方式與 Docker Compose 只讓本機連線。API 沒有內建登入驗證；若自行改成區網監聽或透過反向代理公開，需另行加入存取驗證與請求／資源限制。Docker 內部的 Uvicorn 仍監聽 `0.0.0.0`，對外範圍由 Compose 的 `127.0.0.1:27860:27860` 限制。

## 開發

需求：Python 3.10+、Node.js 20+，以及 npm。Python 套件可使用 `uv` 或 `pip` 安裝。

### 專案結構

```text
backend/             FastAPI API、統計、主題與匯出邏輯
frontend/            React + TypeScript + Vite 前端
frontend/dist/       npm run build 的正式版產物（不提交 Git）
tests/               Python 後端與實際匯出測試
deploy/              systemd 部署範例
docs/                開發、部署與審查文件
assets/              README 使用的圖片
data/                共用工作區資料庫（不提交 Git）
exports/             匯出檔案（不提交 Git）
app.py               既有 python app.py 啟動命令的相容入口
Dockerfile           前後端 multi-stage production image
docker-compose.yml   單機容器部署範例
```

### 本機開發

先安裝後端依賴與本機 Chromium，並安裝前端依賴以提供 Mermaid 與 KaTeX 套件：

```bash
uv venv
uv pip install -r requirements.txt
uv run python -m playwright install --with-deps chromium
npm --prefix frontend ci
uv run uvicorn backend.main:app --reload --host 127.0.0.1 --port 27860
```

另開一個終端啟動前端：

```bash
cd frontend
npm ci
npm run dev
```

開發介面以 Vite 顯示的網址為準（預設 `http://localhost:5173`）。`/api` 請求會由 Vite proxy 轉送到 `http://127.0.0.1:27860`，不需要另外設定 CORS。

若只需要測試 API，可開啟 `http://127.0.0.1:27860/docs`。

### 本機正式版建置

先建置前端，再由 FastAPI 同時提供 API 與靜態檔：

```bash
cd frontend
npm ci
npm run build
cd ..
uv run uvicorn backend.main:app --host 127.0.0.1 --port 27860
```

瀏覽器開啟 `http://localhost:27860`。文件、版本與附件寫入 `data/markword.sqlite3`，不同瀏覽器連線到同一服務時共用資料。首次開啟會合併原瀏覽器的 IndexedDB 資料，保留來源；同 ID 不同內容會建立獨立文件。Docker 的 `markword-data` volume 保留資料庫。重新部署前端變更時，須再次執行 `npm run build`；後端變更須重啟服務。

圖表匯出會讀取 `frontend/node_modules/mermaid/dist/mermaid.min.js`；公式匯出會讀取 `frontend/node_modules/katex/dist/` 的 JavaScript、CSS 與字型，正式版部署也要保留。Docker 建置會自動複製這些套件檔並安裝 Chromium；手動部署若只複製 `frontend/dist`，需一併補齊上述檔案與 Playwright 瀏覽器。

### API

| Method | Path | 用途 |
| --- | --- | --- |
| `GET` | `/api/health` | 服務健康狀態 |
| `POST` | `/api/analyze` | 文字統計 |
| `GET` | `/api/themes` | 取得預覽主題 |
| `GET` | `/api/workspace` | 讀取共用文件、版本與附件清單 |
| `GET` / `POST` | `/api/workspace/drafts/{id}` | 讀取或保存文件；保存帶 `expectedVersion`，衝突回傳 409 |
| `POST` | `/api/workspace/drafts/{id}/sync` | 交換 Yjs v1 的 Base64 `update`／`stateVector`；回傳合併後的 `draft`、差異 `update` 與伺服器 `stateVector` |
| `POST` | `/api/workspace/import` | 原子合併舊瀏覽器資料，回傳文件 ID 對照 |
| `POST` | `/api/workspace/restore` | 建立還原前版本並原子還原文件 |
| `GET` / `POST` | `/api/workspace/assets` | 列出附件資訊或寫入附件 |
| `POST` | `/api/export/pdf` | 依 `theme` 與 `style` 匯出 PDF |
| `POST` | `/api/export/docx` | 依 `theme` 匯出固定版型 Word，`style` 僅接受 `Classic` |

完整 request／response schema 可在 `/docs` 查看。為了讓既有啟動腳本容易遷移，`python app.py` 仍可使用，但新的部署設定建議直接指定 `backend.main:app`。

### GitHub Pages 建置

推送到 `main` 時，只有前端原始碼、公開資源、入口頁、套件清單與鎖定檔、TypeScript 或 Vite 設定變更才會自動建置並發布 Pages。只修改後端、測試或文件時，網站維持原版。完整觸發條件見 [deploy-pages.yml](../.github/workflows/deploy-pages.yml)。

首次設定時，在 **Settings → Pages → Build and deployment → Source** 選擇 **GitHub Actions**。需要手動發布時，到 **Actions → Deploy GitHub Pages → Run workflow** 選擇分支。部署網址以 `github-pages` 環境顯示的結果為準。

Pages 使用獨立的 `pages` build mode；一般的 `npm run build` 與 FastAPI 完整版部署不受影響。本機可用以下指令驗證 Pages 產物：

```bash
cd frontend
npm ci
npm run build:pages
```

產物位於 `frontend/dist-pages`，使用 `/markword/` 作為網站路徑。本機預覽可執行 `npm run preview -- --mode pages`，再開啟 Vite 顯示網址下的 `/markword/`；若部署到其他儲存庫名稱或自訂網域根目錄，請同步調整 `frontend/vite.config.ts` 的 Pages `base`。

Pages 版在瀏覽器內處理編輯、匯入、草稿、版本記錄、附件與文字統計，可下載 Markdown、專案 ZIP 及可攜 HTML。不提供直接匯出 PDF／Word；PDF 可由可攜 HTML 透過瀏覽器列印，直接 PDF／Word 匯出請使用本機完整版。

### 測試與檢查

日常修改在本機執行相關測試。commit 和 push 都不會自動執行完整測試。需要在 GitHub 重現問題時，從 **Actions → Test → Run workflow** 手動啟動。

完成本機開發環境設定後，安裝測試依賴與前端指定版本的 Chromium。Python 和前端的 Playwright 可能需要不同版本的瀏覽器。

```bash
uv pip install pytest httpx
(cd frontend && npx playwright install chromium --only-shell)
```

在專案根目錄依修改範圍選用下列指令。

```bash
# 日常修改可只驗證受影響的功能
./scripts/verify.sh backend tests/test_workspace.py
./scripts/verify.sh ui tests/html-runtime-dynamic-content.spec.ts
./scripts/verify.sh shared tests/quick-capture.spec.ts

# 完整驗證
./scripts/verify.sh
```

不帶參數時，腳本依序執行 pytest、ESLint、完整版與 Pages 版建置、一般介面及共用工作區測試。`backend` 後的參數會傳給 pytest，`ui` 和 `shared` 後的參數會傳給對應的 Playwright 測試。建置、資料庫與匯出檔使用獨立暫存目錄，不會覆寫服務中的 `frontend/dist`。成功後自動清除，失敗時印出保留紀錄的路徑。

Linux 測試程序應使用與正式服務相同的 SQLite 函式庫。若服務設定了 `LD_PRELOAD` 或 `LD_LIBRARY_PATH`，請在測試前帶入相同設定，並依 [SQLite 相容性](#sqlite-相容性) 確認版本。未設定 `LD_PRELOAD` 時，驗證腳本會使用 `.venv/lib/` 內提供的 `libsqlite3.so.*`（若有）。

介面測試會啟動隔離的 SQLite 資料庫與本機預覽。`test:shared` 涵蓋 Ctrl+S、跨瀏覽器共用與舊資料合併。`test:ui` 涵蓋版本還原、下載、鍵盤操作與手機版面。

若測試用的 `5188`（一般介面）或 `5187`（共用工作區）已被其他專案使用，可設定 `MARKWORD_TEST_PORT` 指定另一個埠。使用既有 Chromium 時，可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定執行檔。

## 匯出處理與資源限制

- PDF／Word 的 Mermaid 圖表與 KaTeX 公式使用已安裝的套件與本機 Chromium 產生 PNG。公式保留 LaTeX 替代文字；每份文件最多繪製 200 個公式，每式最多 10,000 個字元，無效或超限公式會保留來源並提示。React 預覽仍在瀏覽器內繪製圖表與公式。
- PDF／Word 支援待辦核取方塊、腳註與 CommonMark 程式碼圍欄（含波浪號與較長的反引號）。Word 的腳註以文中上標與文件末尾的編號段落呈現。
- 匯出用 Chromium 在處理圖表前就停用網路，並限制圖片、字型與樣式的載入。無法繪製圖表時，文件會保留原始碼並標示無法繪圖；缺少渲染器或執行逾時會讓匯出失敗。
- PDF 的資源讀取只接受內嵌的 `data:` 內容。圖片、CSS、字型、SVG 巢狀引用或附件若要求讀取網路或 `file://` 檔案，匯出會中止，API 回傳 `422`，並清除未完成的檔案。Word 也不讀取外部圖片；一般 `http`／`https`／`mailto` 超連結仍會保留。
- Linux API 每份匯出使用獨立工作程序，預設同時最多兩份，不另行排隊；滿載時回傳 `503`。每份工作的時間與累計 CPU 預算為 60 秒，記憶體預算為 1,024 MiB。系統每 100 ms 檢查包含 Chromium 的程序樹 CPU 與 RSS，另對轉換程序及其子程序設定 CPU、資料記憶體及 128 MiB 單檔寫入上限。超限、取消或轉換程序崩潰時，會回收子程序並清理該次暫存目錄；成功成品在下載回應結束後清除。
- 這些限制以單個 API 程序為範圍，RSS 是定期檢查而非容器層級硬上限。多個 Uvicorn worker 各有自己的併發額度；對外部署仍需另設整體容器資源與存取限制。
- 匯出 PDF／Word 時，瀏覽器會將目前文件引用的 PNG、JPEG、GIF、WebP、BMP 本機圖片嵌入請求，傳給所連線的 Markword API。每張圖片上限為 3 MiB、最長邊 8,192 像素及 1,600 萬像素；含圖片的請求內容仍受 500 萬字元上限限制。GIF／WebP 只保留第一格；SVG、AVIF、影音及其他附件不會嵌入，請使用可攜 HTML 或專案 ZIP 保留。
- 安裝套件與瀏覽器時需要下載依賴；安裝完成後，這兩種匯出不需要連上網際網路。文件會送至你所連線的 Markword API，因此要讓文件留在自己的電腦，請在該電腦執行服務。Markdown 內直接引用的遠端圖片仍可能由一般瀏覽器預覽載入。
