# Contributing

Pull requests and setup reports are welcome.

## Help we want

- **The first sign-in on Windows or Linux.** Do [the setup](docs/setup.md) to its end, send a text and a file to your own Keep Memo with `--experimental`, and open a [setup report](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md): what worked, and what broke. Once both have arrived from there, the option goes for everybody.
- **Other versions of LINE.** The program knows the screens of LINE 15.6.0. A report on a newer one helps, before LINE stops supporting this one.
- **Fixes** for what you find.
- **Shorter and clearer texts.** The README is there in English and in Traditional Chinese. If you can write only one of them, say so in the pull request.

## What is tested

**With the real LINE,** in December 2026, on a Mac with Apple silicon (macOS 27.2) and one account, with LINE 15.6.0:

- finding, reading and sending: texts, files, photos and videos, one or several files at once, to chats opened by title, by ID and by link;
- the whole list of chats, one long group chat, and one long chat with one person, with names, read marks, reactions, replies, stickers and photos;
- two commands at once, a command that came while the tablet turned itself off, and commands that were killed while the tablet started and while they read.

**Without an account,** in December 2026, on Ubuntu 24.04 and Windows Server 2025, with LINE 15.6.0, on GitHub's machines with 2 processors, 8 GB of memory and no graphics card:

- the setup, up to a sign-in code that reads as LINE's. On Linux also after the internet had been gone for a while;
- turning the tablet on and off;
- typing Chinese, emoji, quotation marks and 3,000 characters, and a file's way to the row that sends it.

| How long it took there | Linux | Windows |
|---|---|---|
| Android's tools (step 2) | 1 minute | 3 minutes |
| `line-tablet create` | 1 minute | 4 minutes |
| `line-tablet install` | 1 minute | 5 minutes |
| A start | half a minute | 1 to 2 minutes |

**On every change,** GitHub runs the tests on a Mac, Linux and Windows, with Node 22 and 26. On Windows Server 2025, and on Ubuntu 24.04, Ubuntu 26.04 and Debian 13 with nothing but their base system, it also goes through the setup up to step 3, with the commands as they stand in the guide, and turns the tablet on and off. LINE is not in that, because its package may not be passed on. The `winget` lines were tried once, in December 2026.

**LINE's Mac app:** [on its own page](docs/mac-app.md#what-is-tested).

**Not tested:**

- anything behind the sign-in on Linux and Windows;
- Windows 10 and 11, and a Linux or Windows with a graphics card;
- a computer with another processor, or Linux in WSL;
- LINE in another version than 15.6.0;
- two chats with the same title, a message that LINE has given up on, and a call that comes in.

## Before you open a pull request

Read [AGENTS.md](AGENTS.md): the rules for code, the real LINE, and texts. Then run the tests from the repository's folder:

```bash
npm test
```

They need Node 22 or newer and no packages. They use temporary folders, start no tablet, and connect to no other computer.
