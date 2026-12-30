# Rules for changing this repository

They apply to everyone, person or agent, who changes `line-tablet`. If your user asked you to install it, follow [docs/setup.md](docs/setup.md) instead, and to use it, [SKILL.md](SKILL.md). How the program works is in [docs/how-it-works.md](docs/how-it-works.md): read it before you change something in `lib/android/`.

## Pull requests and tests

- Every change goes through a pull request, and CI must pass before the merge.
- Run `npm test` from the repository's folder before that. It needs Node 22 or newer, and no packages.
- No test starts a tablet, a browser or LINE, writes outside a temporary folder, or connects to another computer. `test/helpers/fake-tablet.js` stands for the tablet, and `test/helpers/fake-line.js` for LINE on it.
- CI also goes through [the setup](docs/setup.md) on Linux and Windows, up to the tablet without LINE, with the commands as they stand in the guide. `test/live/container.sh` and `test/live/setup-guide.js` find them by their first words and by their order, so keep these in step with the guide, and keep each block whole in itself. These jobs download from Google and others, so GitHub does not hold up a merge for them. When one fails, find out why: run it again if a download failed, and repair the guide if it no longer works.
- After a change to how a long list is read (`lib/android/rows.js`, `lib/android/line.js`), read a thousand invented chats: `RANDOM_CHATS=1000 node --test --test-name-pattern "of any chat" test/android/line.test.js`.
- After a change to `native/line-ax.swift`, run the tests on a Mac with `LINE_DESKTOP_NATIVE_TESTS=1`, as CI does. For a moment that puts two windows on the screen that can hardly be seen.

## Code

- **Plain JavaScript for Node 22, without packages.** It runs on macOS, Linux and Windows.
- **Keep the seam.** Google's programs are started only by `lib/android/device.js` and `lib/android/setup.js`. All that differs between macOS, Linux and Windows is in `lib/android/host.js`. For the Mac app, only `native/` and `lib/macos/` touch macOS.
- **LINE's own app, as it is.** No unofficial client, no root, and nothing read from LINE's files.
- **Only what LINE has signed.** `LINE_CERTIFICATES` in `lib/android/setup.js` changes only when [LINE publishes other ones](https://line.me/.well-known/assetlinks.json).
- **Second device only.** The program never signs in as the main device, never types a phone number, an email or a password, and never makes an account.
- **Never twice.** Each way to send writes `started` into the log before it acts, and `committing` right before the step that can't be taken back. Add no second try that could repeat that step.
- **What nobody has seen work is gated.** It stands in `lib/experimental.js` and refuses without `--experimental`. When somebody has seen it work in the real LINE, the entry, its check, and what the guides say about it go in one pull request.
- **The program does not judge** whether a message may go out. `SKILL.md` has the agent ask its user.
- **Every error says what to do.** Its `action` in `lib/errors.js` is for an agent that knows only `SKILL.md`. When it names a step of the setup, that step exists.

## With the real LINE

- Send only to your own Keep Memo. Read only the chats that their owner has named, and add no friend.
- **Never past the sign-in on a second computer** with an account that is in use: LINE allows one Android device besides the phone, so the first tablet would lose the account.
- Other agents may use the same tablet at any time. The commands of `line-tablet` take turns by themselves. Before you use `adb` by hand, look whether one is at work: `tablet/ui.lock`, in the folder that `stateDir` in `lib/state.js` names.
- Turn the tablet off with `line-tablet stop`. Never kill the emulator: LINE's newest data would be lost.
- Never send again after `SEND_UNCONFIRMED`. A message without a time beside it is still on its way, and LINE sends it by itself, even hours later.
- Screens stay private. A picture, a layout or a log goes into a folder outside this repository, and never into an issue or a pull request.

## The Mac app's tool

LINE's Mac app tells programs little about its window, so this tool works from the picture. These rules come from live runs that went wrong:

- **Loose on the row, strict on the open chat.** A name in the list of results is read from the screen and may be misread by a character or two. What keeps a message out of the wrong chat is the title of the open chat, which must be right to the letter. Never loosen that one.
- **Never press Escape in LINE.** With a menu open, it closes the chat. Click into the input box instead. The one exception is a dialog that a drop has opened, after its X was tried and while it is still on the screen.
- **Never change the folder in a file window.** That hung, or failed. Work in the folder that it shows.
- **Drag files, never paste them.** For a pasted file, LINE offers only its name or a picture.
- **The Swift program decides nothing.** It reports and acts. The one exception is `enter-if-value`, which compares the input box once more and presses Enter in the same call, so that nothing can change in between.
- **Where a click lands is for macOS's window server to say** (`windowHit`), and not the list of windows: other programs keep invisible windows on top.
- **Check what a path found.** LINE moves its controls around, so a control found by its place must also have the right role.
- **A video's bubble shows its length, and a photo's only its time,** never the name of the file. `lib/file-bubble.js` goes by these.
- **Build a changed `native/line-ax.swift` into a file of its own:** `xcrun swiftc -O -o FILE native/line-ax.swift`, and run `line-desktop` with `LINE_DESKTOP_HELPER=FILE`. Otherwise it takes the place of the one that is in use, and the next command has to wait for a new build.
- When LINE looks different, run `line-desktop ax-dump --log-dir D`, compare, and change `lib/ui-map.js`. Never commit a dump.

## Texts

- **Keep them true.** A new command, option, error or limit goes into `help`, and where an agent needs it, also into `SKILL.md` or the file in `docs/`, in the same pull request. `test/docs.test.js` checks names, links, steps and numbers.
- The README is there in English and in Traditional Chinese, for Taiwan. A change to `README.md` changes `README.zh-TW.md` too, and the other way round: a test compares their parts, links, code and numbers. Write the Chinese one as a Taiwanese developer would say it, not word for word. Both pictures come from `docs/images/architecture.html`.
- `docs/setup.md` and `SKILL.md` are for agents. Each step of the setup ends with a **Done when** that the agent can check.
- **Nothing personal in any file:** no name, no text or picture from a chat, no LINE ID, phone number or email address, no path of a home folder, no issue key and no thread id. `test/docs.test.js` looks in every file for those that a program can recognize. For private words of your own, put one regular expression a line into `.private-names`, which git ignores.
- What the tests and guides show is made up.
- Quote LINE's terms only after you have read the current ones, and give the date.
