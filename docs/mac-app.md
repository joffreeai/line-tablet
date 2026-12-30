# LINE's Mac app

For the coding agent. `line-desktop` is the second tool, for a Mac only. It uses LINE's Mac app the way a person does: it reads the window from the screen, and uses the mouse and the keyboard. So it runs only while the Mac is unlocked and nobody is using it. Take it for what the tablet can't do: read messages from more than two weeks before the tablet was signed in, and add a friend.

`line-desktop` below stands for `node "$HOME/.agents/skills/line-tablet/bin/line-desktop"`.

All [the rules of `SKILL.md`](../SKILL.md) hold here too: what may go out, what a chat says, `--key`, `--log-dir`, and what to do when a send fails. Give both tools the same `--log-dir`: then what one has sent is a `duplicate` for the other.

## Set it up

1. **User:** install [LINE for Mac](https://apps.apple.com/app/line/id539883307) and sign in there.
2. **User:** install Xcode's command line tools. `xcode-select --install` opens a window: click **Install**.
3. **User:** in **System Settings > Privacy & Security**, turn on the app in which the agent runs, such as Terminal, under **Accessibility** and under **Screen & System Audio Recording**. If it is on already and `line-desktop` still says `NOPERM` or `NOSCREEN`, turn it off and on again. Never click a macOS permission prompt yourself.
4. **Agent:** run `line-desktop build-helper`, with your shell's longest time limit. It builds a small Swift program into `~/Library/Caches/line-desktop`, and macOS then prepares its text recognition for it. Together that takes one to three minutes. After an update of this program, do it again.

**Done when** `line-desktop guard --wait 600` says `"ok": true` while the user leaves the Mac alone.

## Is the Mac free?

```bash
line-desktop guard                 # one look
line-desktop guard --wait 600      # wait up to 10 minutes until the user is away
line-desktop guard --wake          # wake a sleeping display first, if the Mac is not locked
```

It says ok when the Mac is unlocked, its display is on, nobody has touched it for 60 seconds, LINE is running, and both permissions are there. Every command checks the same by itself, and again before each click and key. When the user comes back in the middle, it stops with `ACTIVE`. Never fight the user for the mouse.

A Mac that is left alone soon locks itself, and then nothing works. So for a job at night, run `line-desktop guard --wait 600 --wake`, and then `line-desktop guard --keep-awake 600`, which keeps the display on for that many seconds. The Mac stays unlocked for as long, so ask for no more than you need.

## Find a chat

```bash
line-desktop list-chats --query "ACME" --query "Kiwi"
```

It types each query into LINE's search and reads the result from the screen. No chat opens, so nothing is marked as read. For each query you get `chats` (by title) and `messages` (chats with a message that contains it). `truncated` means that LINE cut the title short, and `more` that there are more: a longer query narrows them down. A character can be misread, such as 實 for 賓.

## Read a chat

```bash
line-desktop read --chat "Sample Print Shop" --ocr
line-desktop read --chat "Sample Print Shop" --log-dir "$HOME/line-tablet-log" --last 200
```

- **With `--ocr`** it reads the messages that are in sight. `sender` is `me` or `them`, and pictures and stickers are missing.
- **Without it** it uses LINE's own **Save chat**, which gives the whole chat as LINE for Mac has it. The first time, macOS asks whether the app may control "System Events": the user allows that. You get the newest 100 `messages`, or as many as `--last` says, and `file`, the saved chat in the log folder. Sender names with a space can be cut wrongly there.
- `--scroll-pages N` first scrolls up by so many pages, so that LINE loads older messages.
- `--screenshot`, with `--log-dir`, adds a picture of the chat.

Opening a chat marks its messages as read, as everywhere in LINE.

## Send a text or files

Use `line-tablet` for this when you can. Here it goes the same way:

```bash
line-desktop send-text --chat "Sample Print Shop" --text-file "/path/to/message.txt" --key "print-shop-meeting-1" --log-dir "$HOME/line-tablet-log"
line-desktop send-files --chat "Sample Print Shop" --file "/path/to/quote.pdf" --key "print-shop-files-1" --log-dir "$HOME/line-tablet-log"
```

- **A text** is typed into the empty input box, compared there, and sent with Enter. When the box holds something already, it may be the user's own draft: it is left alone, and the command says `INPUT_NOT_EMPTY`.
- **Files** are dragged onto the chat, as from the Finder. LINE then asks in a window of its own, "Send files", and the tool clicks its button only when the number and the names of the files are right there.
- **Give files short names,** of up to 20 characters. LINE cuts longer ones, and the command then refuses.
- **A `.jpg` or `.png` arrives as a photo without its name,** and an `.mp4` as a video that plays in the chat. A video counts as sent when it is uploaded. That can take minutes, so give the command time, and send one video per command.

## Add a friend

```bash
line-desktop add-friend --id "@shopid" --until-popup                                              # says whose account it is, and adds nobody
line-desktop add-friend --id "@shopid" --key "add-shopid-1" --log-dir "$HOME/line-tablet-log"     # adds it
```

- **Ask the user first,** with the name that `--until-popup` gave. The other side sees who has added them.
- `"status": "added"` is the success, and `"already-friend"` means that nothing was needed.
- **For a personal account** (an ID without `@`), adding needs `--experimental`: nobody has seen it work yet. LINE may ask which profile to use. Then the command stops with `PROFILE_CHOICE`: ask the user, and give the name with `--profile`.
- **A CAPTCHA stops it.** LINE shows one after some 10 friends in an hour. Never solve it: the user adds the others by hand.

## Errors

| Code | Do |
|---|---|
| `LOCKED`, `DISPLAY_ASLEEP`, `ACTIVE` | The Mac is not free. Wait with `line-desktop guard --wait`, or do it later |
| `NOLINE` | **User:** open LINE, and sign in if it asks |
| `NOPERM`, `NOSCREEN` | **User:** the permissions in [Set it up](#set-it-up). Stop until then |
| `NOAUTOMATION` | **User:** allow the app in which the agent runs to control System Events, in **System Settings > Privacy & Security > Automation** |
| `AX_STUCK` | macOS describes no windows to programs any more. It gets over that when the display goes off and on again: run `line-desktop guard --wait 3500 --wake`, and let nothing keep the display on |
| `HELPER_BUILD_FAILED` | Xcode's command line tools are missing: step 2 of [Set it up](#set-it-up) |
| `TIMEOUT` | Mostly the text recognition of macOS, after an update or with a full disk. See that there is room on the disk, wait a minute, and try again |
| `CHAT_NOT_FOUND`, `WRONG_CHAT` | Nothing was typed. Take the title from `line-desktop list-chats`. `details.seen` has the titles that it saw |
| `SEARCH_FAILED` | LINE's search box was not found. Name the chat by `--id` or `--link`, with `--expect-title` |
| `INPUT_NOT_EMPTY` | There is a draft in this chat. Tell the user |
| `PANEL_FOLDER_UNKNOWN`, `PANEL_FOLDER_TRACKED` | LINE's window for saving showed a folder that the tool can't use, so it was closed. **User:** save one chat by hand into Downloads. LINE goes there again next time |
| `EXPORT_NOT_FOUND` | The chat was saved, but in a folder that was not searched. Tell the user, because it holds messages: `details.shown` names the folder |
| `SEND_DIALOG_STUCK` | LINE's window "Send files" is still open, and its button would send. Tell the user at once, and never press it |
| `CAPTCHA`, `RATE_LIMIT`, `UNEXPECTED_DIALOG` | Stop the whole job, and tell the user |
| `UI_NOT_FOUND`, `TITLE_UNVERIFIED` | This version of LINE looks different. The program needs a change in `lib/ui-map.js` |

Every other code brings its own `action`.

## How it works

- `native/line-ax.swift` is a small program on macOS's own interfaces. It clicks, types and drags, tells how long nobody has touched the Mac, and reads text from a picture of LINE's window (Apple's Vision). It decides nothing. LINE's window tells programs little about what is in it, so titles, rows, menus and messages are read from the picture. The pictures are deleted at once, except those of `--screenshot` and of some failures, which go to the log folder.
- `native/panel.applescript` operates the window for saving a chat. It never changes the folder there. The saved chat is then moved into the log folder.
- `lib/ui-map.js` holds where LINE's controls are, and LINE's words in English, Chinese and Japanese. When LINE changes, `line-desktop ax-dump --log-dir D` saves what LINE's window tells, with every name and message replaced by its length.
- One click or key can send: Enter for a text, "Send" in LINE's own window for files. It comes only after all checks have passed, and never with `--dry-run`.

## What is tested

On one Mac, from November to December 2026, with LINE 26.5 to 26.7 in English: finding, reading and sending texts, files, photos and videos, and adding official accounts. LINE in Chinese or Japanese is not tested. Two things need `--experimental`, because nobody has seen them work: `send-files --via picker`, an older way through LINE's window for choosing files, and adding a personal account.

## Credits

The first version read chats in the way of [dtwang/line-desktop-mcp](https://github.com/dtwang/line-desktop-mcp) (MIT). No code was copied from it.
