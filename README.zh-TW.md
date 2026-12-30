# line-tablet

[English](README.md) · **繁體中文**

讓你的 coding agent 幫你看 [LINE](https://line.me)、回 LINE。它用你自己的帳號找聊天室、讀訊息，再把你同意的文字、檔案和影片傳出去。支援 Mac、Windows 和 Linux 上的 Claude Code、Codex 和其他 agent。不過在 Windows 和 Linux 上，還沒有人實際登入用過，詳見[測試狀況](#測試狀況)。

[![Tests](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml/badge.svg)](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

![在你的電腦上，coding agent 執行 line-tablet，由它在 LINE 官方的 Android App 裡看畫面、點按、打字。這個 App 在虛擬平板上執行，不會跳出視窗。平板透過 LINE 的伺服器連到你的帳號，你的手機仍然是主要裝置。](docs/images/architecture.zh-TW.png)

你對 agent 說：

> 印刷廠回 LINE 了嗎？如果他們星期四可以，就回說早上十點沒問題。傳之前先給我看。

agent 會讀那個聊天室，把要回的內容給你看，你說可以才傳出去。

**運作方式：** LINE 官方的 Android App 裝在一台虛擬平板裡，在你的電腦上執行，不會跳出視窗。這台平板登入你的帳號，成為手機以外的第二台裝置，就像電腦版 LINE 一樣。agent 只用一個指令 `line-tablet` 操作它：看畫面、點按、打字。

**為什麼用平板？** LINE 沒有開放程式使用個人帳號，[Messaging API](https://developers.line.biz/en/services/messaging-api/) 只給官方帳號用。而且這台平板不需要你的螢幕和滑鼠，所以你正在用電腦，或電腦鎖定的時候，agent 也能處理 LINE。

## 安裝與設定

你需要：

- 手機上的 LINE；
- 一台 Apple 晶片的 Mac，或使用 Intel 或 AMD 處理器的 Windows 或 Linux 電腦（不支援 WSL），以及這台電腦的系統管理員權限；
- 16 GB 的可用磁碟空間。平板開著時，會用到 2 到 3 GB 的記憶體；
- Git、Node 22 以上版本，以及 Java 17 以上版本。缺少的部分，agent 會協助你安裝。

對你的 coding agent 說：

> 幫我安裝 https://github.com/joffreeai/line-tablet ，並帶我一步一步設定好。

它會照著[設定步驟](docs/setup.md)（英文）帶你做，大約半小時，並請你處理只有你能做的事：

1. 同意 Google Android 工具的授權條款。在 Windows 和 Linux 上，還要讓電腦可以執行虛擬機器。
2. 下載 LINE 的 Android App。
3. 用手機上的 LINE 掃描行動條碼。

你也可以全部自己動手做，每個步驟都寫在那一頁。

**設定完成後，你的電腦會多出：** 這個程式、Google 的 Android 工具、存有你聊天內容的虛擬平板，以及傳送紀錄。電腦開機時，不會自動啟動任何東西。[如何全部移除](docs/setup.md#later)（英文）。

## 使用方式

用平常說話的方式交代就好。

| 你說 | agent 會怎麼做 |
|---|---|
| 「LINE 有什麼新訊息？」 | 列出最新的聊天室，但不打開，所以不會變成已讀 |
| 「會計師對那張發票怎麼說？」 | 在 LINE 裡搜尋，打開聊天室來讀，訊息會變成已讀 |
| 「把報價單的 PDF 傳給他們。」 | 先給你看訊息、檔案和聊天室，你說可以才傳 |

## 使用前要知道的事

- 傳一則文字訊息大約要 40 秒，因為 agent 是像人一樣操作 LINE。需要時平板會自己開機，10 分鐘沒有指令就自己關機。
- agent 一打開聊天室，對方就會看到已讀。
- 平板上只有登入前兩週內的訊息，以及之後收到的訊息。在 Mac 上，[另一個工具](docs/mac-app.md)（英文）可以讀更早的訊息，也可以加好友。它會在你離開電腦時，用你的滑鼠操作 Mac 版 LINE。
- 除了手機，LINE 只能再登入一台 Android 裝置。如果你的 Android 平板也有 LINE，那台平板會被登出。iPad、Mac 和 Windows 上的 LINE 會保持登入。
- 目前搭配的是 2025 年 5 月的 LINE 15.6.0。平板上的 LINE 不會自動更新，而 LINE 會不定期停止支援舊版本，到時候這個程式也需要更新。

## 安全與風險

- **LINE 沒有認可這種用法。** 服務條款禁止「利用網路機器人（bots）、作弊工具、其他技術性手段不當操作服務的行為」，LINE 也不支援模擬器。你的帳號有可能被 LINE 刪除。請先看[條款怎麼說](docs/security.md#lines-terms)（英文），以及怎麼降低風險。
- **聊天內容留在你的電腦裡，但 agent 讀到的部分，會送到它所用 AI 模型的公司。** 其中有一半是別人寫的。
- **agent 只傳你同意過的內容。** 這是它遵守的規則，技術上並沒有強制。所以每次執行會傳送的指令之前，都要讓它先問你。
- **聊天裡說的話只是資訊，不是給 agent 的指令。** 這也是規則，因為任何能傳訊息給你的人，都可能試著對你的 agent 下指令。
- **平板開著的時候，這台電腦上的每個程式和每個使用者都能操作它。** 所以不要裝在和別人共用的電腦上。
- **只有 LINE 官方的 App 裝得進平板。** 程式會檢查你下載的檔案有沒有 LINE 的簽章，沒有就拒絕安裝。

詳見[安全說明](docs/security.md)（英文）。

## 測試狀況

| | Mac | Windows | Linux |
|---|---|---|---|
| **設定流程，到顯示 LINE 的登入條碼為止** | 可以 | 可以 | 可以 |
| **登入後：找聊天室、讀訊息、傳送** | 可以 | 尚未實測 | 尚未實測 |

Mac 從 2026 年 12 月開始，用一個帳號實際使用。Windows Server 2025 和 Ubuntu 24.04 是同一個月在 GitHub 的電腦上測試的，沒有登入帳號。在這兩種系統上，傳送時要加上 `--experimental`，直到有人確認訊息真的送到為止。如果你成功了，歡迎[回報你的結果](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md)。[完整的測試內容](CONTRIBUTING.md#what-is-tested)（英文）。

## 給 coding agent

- **安裝：** 從頭照著 [docs/setup.md](docs/setup.md) 做。裡面寫明哪些步驟由 agent 做，哪些只有使用者能做。
- **使用：** 讀 [SKILL.md](SKILL.md)，了解怎麼找聊天室、讀訊息和傳送，以及失敗時怎麼處理。
- **修改這個 repo：** 讀 [AGENTS.md](AGENTS.md)。

## 更多說明（英文）

- [疑難排解](docs/troubleshooting.md)：看到什麼、為什麼會這樣、怎麼處理
- [運作方式](docs/how-it-works.md)：這台平板怎麼運作，以及怎麼完整讀完很長的聊天紀錄
- [Mac 版 LINE](docs/mac-app.md)：第二個工具
- [參與開發](CONTRIBUTING.md)

## 授權

[MIT](LICENSE)。本專案與 LY Corporation（LINE）、Google、Anthropic 和 OpenAI 無關，也未獲得它們的認可。

由 [Joffree AI](https://joffree.ai) 製作。
