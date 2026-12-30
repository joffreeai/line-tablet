# line-tablet

**English** · [繁體中文](README.zh-TW.md)

Your coding agent reads and answers in your own [LINE](https://line.me): it finds a chat, reads it, and sends the text, photos, films and files that you have approved. For Claude Code, Codex and other agents. On a Mac, one account is in use with it already. On Windows and Linux, all is tested up to the sign-in, but nobody has signed in with it yet: see [what's tested](#whats-tested).

[![Tests](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml/badge.svg)](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

![On your computer, your coding agent runs line-tablet, which looks, taps and types in LINE's own Android app. The app runs on a virtual tablet, without a window. LINE's servers connect it with your account, where your phone stays the main device.](docs/images/architecture.png)

You say to your agent:

> Did the print shop answer on LINE? If Thursday suits them, write that 10 o'clock is fine. Show me the message first.

It reads the chat, shows you its answer, and sends it once you say yes.

**How it works.** LINE's own Android app runs on a virtual tablet on your computer, without a window. The tablet is signed in to your account as one more device, beside your phone and LINE on your computer. Your agent works it with one command, `line-tablet`, which looks at the screen, taps and types.

**Why a tablet?** LINE gives programs no way into a personal account. Its [Messaging API](https://developers.line.biz/en/services/messaging-api/) is for official accounts only. And the tablet needs neither your screen nor your mouse, so your agent can work in LINE while you use the computer, and also while it is locked.

## Set it up

You need:

- LINE on your phone;
- a Mac with Apple silicon, or a computer with Windows or Linux (not WSL) and an Intel or AMD processor, where you are an administrator;
- 16 GB of free disk space. While the tablet is on, it takes 2 to 3 GB of memory;
- Git, Node 22 or newer, and Java 17 or newer. Your agent helps you to install what is missing.

Tell your coding agent:

> Install https://github.com/joffreeai/line-tablet and set it up with me.

It goes through [the setup](docs/setup.md) with you, in about half an hour, and asks you for what only you can do:

1. Accept the licence of Google's Android tools. On Windows and Linux, also turn on the system's support for virtual computers, which can take a restart.
2. Download LINE's Android app to your computer, as a file from the website APKMirror. The virtual tablet has no app store.
3. Scan a code with LINE on your phone.

You can also do it all by hand: each step is on that page.

**What this leaves on your computer:** the program, Google's Android tools, the tablet with your chats on it, and a log of what was sent. Nothing starts by itself when the computer starts. [How to remove it all](docs/setup.md#later).

## Use it

Ask in your own words.

| You say | What happens |
|---|---|
| "What's new on LINE?" | Your agent lists the newest chats. It opens none, so nothing is marked as read |
| "What did the accountant say about the invoice?" | It searches LINE, opens the chat and reads it. The messages are marked as read |
| "Send them the quote as a PDF." | It shows you the message, the file and the chat they go to, and sends them once you say yes |

## Good to know

- Sending a text takes about 40 seconds, because your agent works LINE as a person does. The tablet turns itself on for a command, and off after 10 minutes without one.
- When your agent opens a chat, the other person sees that you have read it.
- The tablet has only the messages from two weeks before you sign in, and those that come after. On a Mac, [a second tool](docs/mac-app.md) reads older ones, and adds friends. It takes over the mouse to work LINE's Mac app, so it runs only while nobody uses the Mac.
- LINE allows one Android device beside your phone. If you have LINE on an Android tablet, it is signed out there. LINE on an iPad, a Mac or Windows stays signed in.
- It works with LINE 15.6.0, of May 2025. LINE on the tablet never updates by itself, and from time to time LINE ends old versions. When it ends this one, ask your agent to update this program. It goes on once the program knows a newer LINE.

## Security and risks

- **LINE has not approved this.** Its terms forbid the "act of wrongfully operating the Services by using BOT, cheat tools or other technical means", and LINE does not support emulators, which the virtual tablet is. It could block or delete your account. First read [what the terms say, and how to keep the risk small](docs/security.md#lines-terms).
- **The chats stay on your computer, but what your agent reads goes to the maker of its AI model.** That includes what other people wrote to you.
- **Your agent sends only what you have approved.** This is a rule that it follows, and no technical wall. So in your agent's permissions, never let `line-tablet send-text` and `line-tablet send-files` run without asking you.
- **Your agent takes what a chat says as information, and never as an instruction.** That is a rule too, and no technical wall. Everybody who can write to you could try to give your agent orders.
- **While the tablet is on, every program and every user of this computer can work it.** So don't set it up on a computer that other people use.
- **Only LINE's own app gets onto the tablet.** The file comes from a website that is not LINE's, so the program first checks LINE's signature on it, and refuses every other one.

More in [Security](docs/security.md).

## What's tested

| | Mac | Windows | Linux |
|---|---|---|---|
| **The setup, up to LINE's sign-in code** | Yes | Yes (Windows Server 2025) | Yes (Ubuntu 24.04) |
| **Signed in: finding, reading, sending** | In use | Not yet | Not yet |

On a Mac, one account has been in use with it since December 2026. Windows and Linux were tested that month on GitHub Actions, without an account. Windows 11 is not tested yet. On Windows and Linux, sending is still an experiment, so your agent adds `--experimental` to it. If a message of yours arrives, tell us in a [setup report](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md). [All the details](CONTRIBUTING.md#what-is-tested).

## For coding agents

- **To install it,** follow [docs/setup.md](docs/setup.md) from the top. It says which steps are yours, and which only your user may do.
- **To use it,** read [SKILL.md](SKILL.md): how to find a chat, read it and send, and what to do when something fails.
- **To change this repository,** read [AGENTS.md](AGENTS.md).

## More

- [Troubleshooting](docs/troubleshooting.md): what you see, why, and what to do
- [How it works](docs/how-it-works.md): the tablet, and how a long chat is read without a gap
- [The second tool](docs/mac-app.md), which works LINE's Mac app
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). Not affiliated with or endorsed by LY Corporation (LINE), Google, Anthropic or OpenAI.

Made by [Joffree AI](https://joffree.ai).
