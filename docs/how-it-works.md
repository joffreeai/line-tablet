# How it works

LINE has no API for reading and answering a person's own chats. So this program uses LINE the way a person does: it looks at LINE's screen, taps and types. LINE is its own Android app, as it is, on a virtual tablet.

```
your agent      this computer                                                LINE
command   ──▶  line-tablet
                 turns the tablet on, if it is off
                 looks at the screen, taps, looks again  ──▶  LINE's app  ◀──▶  LINE's servers
JSON      ◀──    says what it read, or what was sent
```

- **The tablet is Google's Android emulator,** which developers use for testing apps. It runs without a window, so it needs neither the screen nor the mouse.
- **LINE is signed in as an extra device** (LINE calls it a sub device), alongside the phone. The phone stays the main device.
- **No unofficial client:** nothing here speaks LINE's network protocol, changes the app, or reads its files.

## The parts

| File | Does |
|---|---|
| `bin/line-tablet` | Starts the program |
| `lib/android/cli.js` | Reads the command line. One command at a time holds the lock |
| `lib/android/commands.js` | The commands that work in LINE. Each checks its arguments and the send log first, so a mistake never starts the tablet |
| `lib/android/line.js` | Operates LINE's screens: searches, opens a chat, types, sends |
| `lib/android/rows.js` | Reads chats and messages from the screen, and puts the pages of a long list together |
| `lib/android/layout.js` | Finds something on the screen by its text or its name |
| `lib/android/device.js` | The tablet: on, off, look, tap, type |
| `lib/android/setup.js` | Makes the tablet, and checks and installs LINE |
| `lib/android/sign-in.js`, `lib/android/sign-in-page.js` | Sign LINE in, and show the page with LINE's code |
| `lib/android/host.js` | All that differs between macOS, Windows and Linux |
| `lib/sendlog.js`, `lib/logdir.js` | The log that keeps a message from going out twice, and the folder where it goes |
| `lib/errors.js` | Every error, with what to do about it |

`bin/line-desktop` and the other files belong to the second tool, which controls [LINE's Mac app](mac-app.md).

Google's programs are started only by `device.js` and `setup.js`: `adb`, `emulator`, `android`, `apksigner` and `aapt`, and with them what the system has for unpacking a file or ending a process. That is why the tests need neither a tablet nor LINE.

## The tablet

- **The Android on it** is made for the processor of the computer, or it would crawl. LINE's package holds code for ARM processors only. On a Mac, that is what the tablet has. For Intel and AMD, one of Google's Androids (`google_apis`) translates this code. It comes with Google's apps, so the tablet gets 2 GB of memory there, and 1.5 GB on a Mac.
- **On and off.** A command that needs LINE starts the tablet. On a Mac that is not busy, Android is ready after some 20 seconds, and LINE after 45. A start that is not over after 8 minutes is ended, and the next command begins anew.
- **The internet.** Before it opens LINE, a command waits until the tablet reaches `line.me`. In some starts, Android loses IPv4 on the tablet's Wi-Fi, and doesn't mend it, because it still finds the internet over IPv6. So after 30 seconds without an answer, the program turns the Wi-Fi off and on, once. After 2 minutes it gives up, with `TABLET_OFFLINE`.
- **It watches itself.** Every command ends with no chat open, and with LINE in the background. For a command that was cut off, a small script in the tablet does this: after 3 minutes without a sign of life it puts LINE in the background, so that new messages no longer count as read. After 10 minutes it turns the tablet off. A command gives a sign of life once a minute.
- **Where things are.** The tablet is in `~/.android/avd/line-tablet.avd`, with LINE's data. The lock, and what the emulator says, are in the folder `line-tablet` in the system's temporary folder, or on Linux in `~/.local/state`.

These variables change where the program looks: `ANDROID_HOME` for Android's tools, `ANDROID_AVD_HOME` for the tablet, `JAVA_HOME` for Java, and `LINE_TABLET_STATE_DIR` for the lock.

## In LINE

- **Looking.** Google's `android layout` gives the screen as a tree of texts and buttons, in 1 to 4 seconds when the computer is not busy, and in up to 15 when it is. Every step looks, taps what leads on, and looks again until the screen shows what should have come of it, for at least 40 seconds and 15 looks. On a screen that it does not know, it stops with `TABLET_SCREEN`.
- **The tablet is held upright:** the chat list is on the left, and the open chat on the right. Each look checks that, because the layout tool lets go of the rotation when it starts or ends. It also closes the box that Android puts over LINE on a busy computer ("… isn't responding").
- **Searching.** Each search starts on a new search page, because an open one goes on showing the word before. Its rows count once two looks agree. That it found nothing counts once four do.
- **Opening a chat by its title** works only when it is the only one with that title among the chats, and among the friends and groups. A chat and a friend with the same title can be two people: somebody who is no friend, and a friend without a chat. So the chat is opened from the friend's page. When it is empty, the title is searched for again, because then both have a chat. The open chat's own header has to say the title too, and nothing is sent once it says another one. A tap on a search result is never repeated, because a second one could land on something in the open chat, such as a call.
- **Sending.** A message counts as sent once LINE shows a new one of the user's with a time since the tap: the same text or file name, or for a video the same length. Each command first sets the tablet's clock by the computer's.
- **Videos and photos.** A video goes through LINE's gallery, and so does a photo with `--inline`. The gallery names no files, so the one to send is the only one on the tablet, and a video must have the right length there.
- **Never twice.** Before the tap that sends, the program writes the message's key into the send log, and after it, what came of it. When it can't tell, the key is `uncertain`, and no command sends it again until somebody has looked at the chat. Each of several files has a key of its own (`KEY#1`, `KEY#2`), so a second try goes on after the last one that went out.

## How a long list is read

A list is read page by page, and a page is added only where its place is certain. Otherwise messages could be missing without a word: a message with a link grows when its preview loads and pushes the others out of sight, a drag comes late or gets lost on a busy computer, and equal messages ("OK", a photo, the same reminder every morning) don't show where they stand.

- **After a drag,** the page is laid over the one before, in every way in which all the rows that both have agree. Its place is certain when exactly one of these ways also has each edge that both pages show where the drag has put it, to within 12 pixels (`placeAfter`). LINE's lists move by 8 to 18 pixels less than the drag. When some of the ways share words that tell something, only those count: the title of a chat, or more than 20 characters of words and times. The label of a day proves the place without the pixels, and so do two titles.
- **When it is not certain,** the reading turns back by half a page at a time, and all that it reads on the way is its trail (`follow`). It knows its place again once the whole page lies among the rows from before, with words that tell something, in one place only, and the whole trail fits there too (`placeAmong`). At the latest, it knows its place where it began (`placeFirst`). By then, what grows has grown, and the reading goes on in smaller steps (`pages`).
- **A place is in doubt** where the drag would have moved the list by less than it should (`doubtful`). The page doesn't count as being there, but another place isn't certain because of that either: a shorter drag from before can have come late. The doubt ends once the page shows none of the rows with which the trail began.
- **A page that disagrees with the rows known so far** shows that an earlier place was wrong. So its own is not certain either (`canStand`).
- **A tall message** is passed in smaller steps, so that one of its edges stays in sight. One that is higher than the screen is passed in half steps, so that two drags at once don't skip what comes next (`stepOf`).
- **The end of a list** is where two drags in a row change nothing, and in a chat four. While its edge cuts something off, a list does go on, so when no drag moves it there, that is an error (`turn`).
- **`read` gives what it has** when it can't go on, with the reason in `stopped`, because opening the chat has marked its messages as read. It also stops after 5 minutes of reading back.
- **The date** of a message comes from the label of its day. When the messages asked for begin in the middle of a day, up to 10 more pages are read to find it (`MORE_PAGES`).
- **What is left:** of 3,000 invented chats, all were read whole when every drag took effect at once. With one drag in ten lost and one in ten late, 38 stopped early, and 1 was read wrongly: a chat in which every day begins with the same messages (December 2026).

## What LINE does there

Seen on a Mac in December 2026, with LINE 15.6.0:

- The tablet got only the messages of the last two weeks before it was signed in. An older chat is found under Friends, and opens empty.
- After a start, LINE fetches by itself what came in meanwhile. After 7 hours off, all of it was in the first chat list that a command read.
- Every message has a time on the screen. One without is cut off by the edge of the list, or it is the user's and still on its way. The sender's name stands only at the first of the messages that somebody sends within a minute.
- LINE takes no video of more than 5 minutes into a chat. It says so in a message that the layout does not show. So `send-files` sends such a video as a file.
- An upright video arrives as 720×1280. From LINE for Mac, it arrives as 404×720.
- LINE signs out such a device when it is not used for some time. How long, it does not say.
- LINE's search finds no messages for a word of one letter.
