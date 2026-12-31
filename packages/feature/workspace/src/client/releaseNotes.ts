/**
 * THE CHANGELOG. This file is the content, and it is meant to be edited by hand
 * at release time — one new `## <version>` block at the top, two languages, a
 * few lines each. Nothing generates it and nothing else needs updating.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY A STRING IN A SOURCE FILE RATHER THAN A FILE ON DISK
 *
 * Three properties were required and this is the only shape that has all three.
 *
 *   1. IT WORKS WITH NO NETWORK. Fetching release notes from GitHub means the
 *      popup is sometimes an empty box — worse than not shipping it. (The
 *      GitHub releases for this repo have empty bodies anyway; the hand-written
 *      summary lives in the version-bump commit.)
 *   2. IT CANNOT BE LOST BY PACKAGING. A markdown file read at runtime needs a
 *      path resolved inside an asar, and this project has a whole spec about
 *      getting that wrong (specs/packaging-path-resolution.md) plus a rule that
 *      such bugs are NOT reproducible on the build machine. A string in a
 *      module is compiled into the renderer bundle: there is no path to
 *      resolve, no read to fail and nothing to add to electron-builder's file
 *      list.
 *   3. IT IS BILINGUAL WITHOUT DUPLICATING THE VERSION. The app ships en and
 *      ko, so the notes must too, and the version and date should be stated
 *      once rather than in two files that drift.
 *
 * The notes are NOT in the i18n dictionaries, deliberately. Those are UI copy —
 * short labels reused across screens — and appending a growing archive of prose
 * to both of them would put the changelog on the critical path of every
 * translation edit while breaking the "same keys in both files" property the
 * moment a release documents one language first.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE FORMAT, in full
 *
 *     ## <version> — <date>        one block per release, NEWEST FIRST
 *     ### en                       the body for that language, as markdown
 *     ### ko
 *
 * `parseReleaseNotes` (releaseNotesOps.ts) is the only reader. It is total: a
 * block with an unparseable version, a missing language or a stray heading is
 * dropped rather than thrown, because this file is on the app's startup path
 * and a typo in a changelog must never be able to stop the app from opening.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHAT TO WRITE
 *
 * For the user, not for the diff. The reader is someone who just watched the
 * app restart and wants to know what is different for THEM: what they can now
 * do, or what stopped being broken. The version-bump commit for each release
 * already says exactly that in its subject and first paragraph (`git log`
 * v1.2x.0) — that sentence is the raw material, and turning it into an entry
 * here is meant to be a copy-and-trim, not a writing exercise.
 *
 * THE SHAPE OF AN ENTRY, which every block below follows:
 *
 *     <one lead line — what this release is ABOUT, in a sentence>
 *
 *     **New**            only the groups this release actually has. A release
 *     - …                with one fix is one **Fixed** group, not three
 *                        headings with one line each.
 *     **Improved**
 *     - …                order is always New → Improved → Fixed, so a reader
 *                        who skips to the bottom always lands on the fixes.
 *     **Fixed**
 *     - …                a detail that qualifies an item is a NESTED bullet
 *       - …              under it, not a second item competing with it.
 *
 * Groups are BOLD LINES, not `###` headings, and that is load-bearing rather
 * than taste: `###` is how the parser finds a language section
 * (releaseNotesOps.ts `LANG_HEADING`), so `### New` inside a body would be read
 * as a language called "new" and quietly swallow every line under it.
 *
 * NO TRIPLE BACKTICKS in a body, for the same class of reason — one inside a
 * bullet opens a code fence that eats the rest of the entry. Name the thing
 * instead (`a mermaid code block`).
 *
 * KOREAN IS `~해요`, NOT `~한다`. This is UI copy someone reads in a popup, not
 * a design document — the `~한다` register the project's specs mandate reads as
 * a spec talking AT the user here. It stays polite and plain, matching the
 * dictionaries' voice; the short labels around the popup live in those
 * dictionaries and keep their own.
 *
 * OLD ENTRIES CAN BE DELETED once nobody could plausibly be upgrading from that
 * far back — a user who skips versions is shown every entry in the range, so
 * the list is as long as this file lets it be.
 */
export const RELEASE_NOTES_MARKDOWN = `
## 1.59.9 — 2026-12-31

### en

naby gives back about 500MB while it rests, even with Teams connected.

**Fixed**

- **The search model no longer stays loaded all day.** With semantic search on and Teams connected, the regular Teams check woke the search model every time, even with nothing new, so it was never unloaded. It is now loaded only when there are new messages to index or something to search.

### ko

Teams를 연결해 두어도 쉬는 동안 약 500MB를 돌려줘요.

**고친 것**

- **검색 모델이 하루 종일 올라와 있지 않아요.** 의미 검색을 켜고 Teams를 연결하면, 새 메시지가 없어도 Teams를 확인할 때마다 검색 모델을 깨워서 모델이 내려가지 못했어요. 이제 새로 정리할 메시지가 있거나 검색할 때만 올려요.

## 1.59.8 — 2026-12-30

### en

naby no longer keeps growing in memory as you move between projects.

**New**

- **Save Memory Report.** View → Save Memory Report… writes what naby's memory is made of to the logs folder on this computer. It is for finding out why a naby left running for a long time uses a lot of memory. naby freezes while it saves and uses more memory afterwards, so restart it when it is done. The file can contain your conversations and keys, so do not send it to anyone.

**Improved**

- **Memory stays level across projects.** naby keeps the 5 most recent projects open in the background and closes the rest; a project with a run in progress is never closed. Going back to a closed project loads it again on the session you were in, with your draft in place. In our measurement, memory leveled off after 5 projects instead of growing by about 26MB with each one.

**Fixed**

- **Closed project screens now give their memory back.** Voice input and menu listeners held on to a screen after it was gone.

### ko

프로젝트를 오가도 메모리가 계속 늘지 않아요.

**새로 생긴 것**

- **메모리 보고서 저장.** 메뉴의 View → Save Memory Report…를 누르면 나비가 메모리를 어디에 쓰고 있는지 이 컴퓨터의 logs 폴더에 저장해요. 오래 켜 둔 나비가 메모리를 많이 쓰는 원인을 찾을 때 써요. 저장하는 동안 나비가 멈추고, 저장한 뒤에는 메모리를 더 쓰니 나비를 다시 켜 주세요. 파일에 대화 내용과 키가 들어 있을 수 있으니 다른 사람에게 보내지 마세요.

**나아진 것**

- **프로젝트를 많이 열어도 메모리가 일정해요.** 최근에 본 프로젝트 5개만 뒤에 열어 두고 나머지는 닫아요. 작업이 실행 중인 프로젝트는 닫지 않아요. 닫힌 프로젝트로 돌아가면 보던 세션을 다시 불러오고, 쓰던 글도 그대로 있어요. 측정해 보니 전에는 프로젝트를 하나 열 때마다 약 26MB씩 늘었는데, 이제 5개부터는 거의 늘지 않아요.

**고친 것**

- **닫힌 프로젝트 화면이 메모리를 돌려줘요.** 음성 입력과 메뉴가 이미 사라진 화면을 붙잡고 있었어요.

## 1.59.7 — 2026-12-30

### en

naby is lighter and quieter while it works, and starts faster.

**Improved**

- **Less CPU while waiting for an answer.** The speaking avatars and the running dots now blink on one slow shared beat instead of animating every frame. CPU use while waiting dropped from about 49% to about 5% in our measurement. The indicators blink rather than glow.
- **Less memory with semantic search on.** The search model now runs on its own thread and is unloaded after 5 minutes without use, returning about 500MB. The first search after a long pause takes about 0.7 seconds longer while it loads again.
- **Faster start.** Compiled server code is kept on disk, so the app opens about 13% faster from the second launch on.
- **Smaller install.** A compiler the app never runs is no longer shipped, saving about 130MB.
- **Fewer disk writes.** Saving a setting to the value it already has no longer writes to the database or the activity log.
- **Spell check is off.** The red underlines in input fields are gone, and typing no longer runs the system spell checker.

### ko

일할 때 더 가볍고 조용해졌고, 더 빨리 켜져요.

**나아진 것**

- **답을 기다리는 동안 CPU를 덜 써요.** 말하는 아바타와 실행 중 점이 매 프레임 움직이지 않고, 느린 박자 하나에 맞춰 깜빡여요. 측정해 보니 기다리는 동안 CPU 사용이 약 49%에서 약 5%로 줄었어요. 표시는 부드럽게 빛나는 대신 깜빡여요.
- **의미 검색을 켜도 메모리를 덜 써요.** 검색 모델이 별도 스레드에서 돌고, 5분 동안 쓰지 않으면 내려가서 약 500MB를 돌려줘요. 오래 쉬고 난 뒤 첫 검색은 모델을 다시 올리느라 0.7초쯤 더 걸려요.
- **더 빨리 켜져요.** 컴파일한 서버 코드를 디스크에 남겨 두어서, 두 번째 실행부터 약 13% 빨리 열려요.
- **설치 용량이 줄었어요.** 앱이 실행할 때 쓰지 않는 컴파일러를 빼서 약 130MB 줄었어요.
- **디스크에 덜 써요.** 설정을 이미 같은 값으로 저장하면 데이터베이스와 활동 기록에 다시 쓰지 않아요.
- **맞춤법 검사를 껐어요.** 입력창의 빨간 밑줄이 사라지고, 입력할 때 시스템 맞춤법 검사기가 돌지 않아요.

## 1.59.6 — 2026-12-28

### en

Notifications now tell you which project and what was done.

**Improved**

- **Notifications by project.** A finished run now shows "naby", the project name, and the first sentence of what naby did, for example "job-manager — deployed the lead selection feature". Runs finishing in the same project update one notification with a count, and each project gets its own. It used to show one banner for everything, named after the conversation's first message.

### ko

알림이 어느 프로젝트에서 무엇을 했는지 알려 줘요.

**나아진 것**

- **프로젝트별로 알려요.** 작업이 끝나면 "나비 알림" 아래에 프로젝트 이름과 나비가 한 일의 첫 문장이 나와요. 예를 들면 job-manager 아래에 그 작업의 결과가 한 줄로 나와요. 같은 프로젝트에서 끝난 작업은 알림 하나로 묶어 개수를 세고, 프로젝트가 다르면 따로 알려요. 전에는 모든 작업을 알림 하나에 모았고, 대화의 첫 메시지를 이름으로 썼어요.

## 1.59.5 — 2026-12-24

### en

YouTube links are read in seconds now, instead of being watched in a browser.

**Improved**

- **YouTube videos in seconds.** Give naby a YouTube link and it reads the video's title, description, chapters and full timed transcript straight away, the way other Claude apps do. It used to hand the video to Aside, which played it and screenshotted it frame by frame, often taking many minutes.
- **Just the frames you need.** When the picture matters, like a slide, a demo or a figure for a document, naby takes sharp stills (up to 1080p) at the moments it picks, about a second each, inside the app.

### ko

이제 YouTube 링크를 브라우저로 돌려 보지 않고 몇 초 만에 읽어요.

**나아진 것**

- **YouTube 영상을 몇 초 만에 읽어요.** YouTube 링크를 주면 나비가 제목, 설명, 챕터, 시간이 붙은 자막 전체를 바로 읽어요. 다른 Claude 앱과 같은 방식이에요. 전에는 Aside에 영상을 넘겨, 영상을 재생하며 장면을 하나씩 캡처하느라 몇 분씩 걸렸어요.
- **필요한 장면만 뽑아요.** 슬라이드, 시연, 문서에 넣을 그림처럼 화면이 중요할 때는 나비가 고른 시각의 장면만 앱 안에서 선명하게(최대 1080p) 뽑아요. 한 장에 1초 정도 걸려요.

## 1.59.4 — 2026-12-23

### en

When background work finishes while naby is busy, naby still tells you.

**Fixed**

- **Reports from background work are no longer lost.** If a background task finished while naby was in the middle of a long reply, its report was dropped after a few minutes of waiting, and naby could go on to say the work was still running. The report now waits for that reply to end and then comes in. Several finished at once arrive as one report, and a report still waiting when you quit the app is delivered the next time it starts.

### ko

나비가 바쁠 때 끝난 백그라운드 작업도 이제 빠짐없이 보고해요.

**고친 것**

- **백그라운드 작업 보고가 사라지지 않아요.** 나비가 긴 답을 쓰는 동안 백그라운드 작업이 끝나면, 몇 분 기다리다 보고를 버렸어요. 그래서 나비가 끝난 작업을 아직 진행 중이라고 말하기도 했어요. 이제는 보고가 그 답이 끝날 때까지 기다렸다가 들어와요. 여러 작업이 함께 끝나면 한 번에 보고하고, 보고를 기다리는 중에 앱을 껐다면 다음에 켤 때 보고해요.

## 1.59.3 — 2026-12-23

### en

Work naby hands to a participant after a background job now actually gets done.

**Fixed**

- **Hand-offs after a background job run.** When a job such as a deploy finished and naby, reporting on it, asked a participant like @aside to take the next step, nobody picked it up and you had to ask again. In a conversation with participants, that hand-off now opens the participant's turn right away.

### ko

백그라운드 작업이 끝난 뒤 나비가 참가자에게 넘긴 일이 이제 실제로 처리돼요.

**고친 것**

- **백그라운드 작업 뒤 넘긴 일이 실행돼요.** 배포 같은 작업이 끝나 나비가 결과를 보고하면서 @aside 같은 참가자에게 다음 일을 부탁해도, 아무도 받지 않아 다시 시켜야 했어요. 참가자가 있는 대화에서는 이제 그 부탁이 바로 참가자 차례로 이어져요.

## 1.59.2 — 2026-12-22

### en

Claude Opus 5.6 and Sonnet 5.6 are here, and an outdated Aside CLI now tells you what to do.

**New**

- **Claude Opus 5.6 and Sonnet 5.6.** The Claude sign-in now runs on the newest models: Opus and Default use Opus 5.6, Sonnet uses Sonnet 5.6, both with a 1M context window. Usage stats price them too.

**Fixed**

- **An old Aside CLI no longer looks like a broken browser.** When the Aside CLI on this computer is too old for the way naby runs it, naby now says so and asks you to run \`aside update\`, instead of reporting that the browser could not be reached.
- **Auto mode uses Fable 5.2.** When auto mode picked Fable, it sent Fable 5.1; it now sends the newest Fable your sign-in offers.

### ko

Claude Opus 5.6와 Sonnet 5.6을 쓸 수 있고, Aside CLI가 오래됐으면 어떻게 하면 되는지 알려 줘요.

**새로 생긴 것**

- **Claude Opus 5.6과 Sonnet 5.6.** Claude 로그인으로 최신 모델을 써요. Opus와 기본값은 Opus 5.6, Sonnet은 Sonnet 5.6이고, 둘 다 컨텍스트 창이 1M이에요. 사용량 통계에도 요금이 잡혀요.

**고친 것**

- **오래된 Aside CLI를 브라우저 고장으로 알리지 않아요.** 이 컴퓨터의 Aside CLI가 naby가 실행하는 방식보다 오래됐으면, 브라우저에 접근할 수 없다고 하는 대신 \`aside update\`를 실행하라고 알려 줘요.
- **자동 모드가 Fable 5.2를 써요.** 자동 모드가 Fable을 고르면 Fable 5.1로 보내던 문제를 고쳤어요. 이제 로그인에서 쓸 수 있는 가장 새 Fable로 보내요.

## 1.59.0 — 2026-12-19

### en

Projects from your other devices are ready to use here, and git projects bring their code along.

**New**

- **Git projects follow you.** A git project synced from another device is cloned onto this PC by itself (into your default project folder) and linked, on the branch you were using. New commits are taken in when this PC has nothing uncommitted and no commits of its own, and never while a turn is running there.
- **Code that has not left this device is shown.** When a git project has uncommitted changes or unpushed commits, the sync line and Settings › Account and sync say so. Code travels through your git remote, so commit and push to get it to your other devices.

**Changed**

- **A project with no folder on this PC can be continued.** The composer is open, with a note that the files from the other device are not here; your first message asks you to pick a folder on this PC, and what you wrote stays in the composer.

### ko

다른 기기의 프로젝트를 이 PC에서 바로 이어 쓰고, Git 프로젝트는 코드까지 따라와요.

**새로 생긴 것**

- **Git 프로젝트가 따라와요.** 다른 기기에서 받은 Git 프로젝트를 이 PC의 기본 프로젝트 폴더에 저절로 클론하고 연결해요. 쓰던 브랜치로 받아요. 이 PC에 커밋하지 않은 변경도, 이 PC에만 있는 커밋도 없을 때만 새 커밋을 받고, 그 프로젝트에서 대화가 실행 중일 때는 기다려요.
- **아직 올리지 않은 코드를 알려 줘요.** Git 프로젝트에 커밋하지 않은 변경이나 푸시하지 않은 커밋이 있으면 동기화 줄과 설정 › 계정과 동기화에 보여요. 코드는 Git 원격 저장소로 옮겨지니, 다른 기기에서 받으려면 커밋하고 푸시해 주세요.

**바뀐 것**

- **폴더가 없는 프로젝트도 이어 쓸 수 있어요.** 입력창이 열려 있고, 다른 기기의 파일은 이 PC에 없다고 알려 줘요. 첫 메시지를 보내면 이 PC에서 쓸 폴더를 고르게 하고, 쓴 글은 입력창에 남아요.

## 1.58.1 — 2026-12-18

### en

Scheduled tasks get their own page in Settings, and remote access comes back by itself after a reboot.

**New**

- **Settings › Scheduled tasks.** Every task in one place: select one to see what it sends, its schedule in words, the next and last run, how missed runs are handled and when it ends, with run now, edit, pause, open conversation and delete. Selecting a task in the sidebar list now opens it here.

**Fixed**

- **Remote access after a reboot.** When naby started before Tailscale had connected, phones could not reach the PC until Settings was opened. naby now keeps retrying until Tailscale is ready, and checks the connection every few minutes.
- **Dates in the scheduled tasks list** are written in your language instead of Chinese.

### ko

예약 작업을 설정에서 관리할 수 있고, 재부팅 뒤 원격 접속이 저절로 다시 연결돼요.

**새로 생긴 것**

- **설정 › 예약 작업.** 모든 예약 작업을 한곳에서 봐요. 항목을 누르면 보내는 메시지, 말로 풀어 쓴 일정, 다음·마지막 실행, 놓친 실행 처리, 끝나는 조건이 나오고, 지금 실행·편집·일시정지·대화 열기·삭제를 할 수 있어요. 사이드바 예약 작업 목록에서 항목을 누르면 이 화면으로 열려요.

**고친 것**

- **재부팅 뒤 원격 접속.** 나비가 Tailscale보다 먼저 켜지면, 설정 화면을 열기 전까지 폰에서 접속이 안 됐어요. 이제 Tailscale이 준비될 때까지 스스로 다시 시도하고, 몇 분마다 연결을 확인해요.
- **예약 작업 목록의 날짜**가 중국어 형식("12月21日") 대신 화면 언어로 나와요.

## 1.58.0 — 2026-12-18

### en

A harness map you can edit, scheduled work you can ask for in chat, and naby now checks a participant's answer against what you asked.

**New**

- **Harness map.** A new icon in the top bar draws your participants, skills and tools (MCP servers and Aside) as connected columns — who, how, with what. Select one to see what it is for and what it is linked to. Press ＋ beside it to connect it, press ✕ on a link to disconnect, and turn things off or delete them. Before turning off or deleting, naby shows what depends on it.
- **Scheduled tasks from a conversation.** Ask "every Monday at 9, summarise last week" and naby proposes the task on an approval card. Tasks can end by themselves when a condition you gave is met.
- **naby checks a participant's answer.** Before a round ends on a participant's answer, naby checks it against a short checklist made from your request on a small model. If something is missing, naby sends it back with what to add, up to twice. Switch it off in Settings › naby › Participants.

**Changed**

- **Aside runs by exec only.** naby hands browser work to the Aside agent through its CLI instead of an MCP server. Your participants keep their Aside link; the old connection moves over by itself.
- **Closing a tab deletes its conversation** in the desktop app, like the × in the session list. naby asks first when the conversation has work in it.

**Fixed**

- **Scheduled tasks missed while the computer slept or was off** now run once when it is back, saying they are late, instead of being skipped or running late by the length of the sleep. A task a month away no longer runs at once, and a dropped network no longer pauses a task.
- **The usage page.** Costs are now priced from tokens: resumed Claude sessions had been counted many times over. It shows what was actually charged, uses local dates, merges model variants, and draws time without gaps.

### ko

하네스를 그림으로 보고 바꿀 수 있고, 예약 작업을 대화로 걸 수 있고, 나비가 참가자의 답을 요청 기준으로 검수해요.

**새로 생긴 것**

- **하네스 지도.** 상단의 새 아이콘을 누르면 대화 참가자, 스킬, 도구·서비스(MCP와 Aside)가 누가 → 어떻게 → 무엇으로 순서의 칸과 선으로 보여요. 항목을 누르면 무엇을 위한 것인지와 무엇에 이어졌는지 나와요. 옆의 ＋로 연결하고, 칩의 ✕로 끊고, 끄거나 삭제할 수 있어요. 끄거나 지우기 전에는 무엇이 영향을 받는지 먼저 보여 줘요.
- **대화로 예약 작업 걸기.** "매주 월요일 9시에 지난주 정리해 줘"라고 하면 나비가 승인 카드로 예약 작업을 제안해요. 정해 둔 조건이 채워지면 작업이 스스로 끝나게 할 수도 있어요.
- **참가자 답변 검수.** 라운드가 참가자 답변으로 끝나기 전에, 작은 모델이 요청에서 뽑은 확인 항목으로 답을 검사해요. 빠진 것이 있으면 나비가 보완할 점을 적어 다시 맡겨요(최대 2번). 설정 › 나비 › 참가자에서 끌 수 있어요.

**바뀐 것**

- **Aside는 exec로만 써요.** 나비가 MCP 서버 대신 CLI로 브라우저 일을 Aside 에이전트에게 맡겨요. 참가자의 Aside 연결은 그대로이고, 예전 연결은 저절로 옮겨져요.
- **탭을 닫으면 대화가 삭제돼요.** 데스크톱 앱에서 탭의 ×는 세션 목록의 ×와 같아요. 작업한 내역이 있으면 먼저 물어봐요.

**고친 것**

- **PC가 잠들거나 꺼져 있던 동안 놓친 예약 작업**이 이제 깨어난 뒤 한 번 실행되고, 늦었다고 알려 줘요. 전에는 건너뛰거나 잠든 시간만큼 늦게 돌았어요. 한 달 뒤의 작업이 곧바로 실행되던 문제와, 네트워크가 끊기면 작업이 일시정지되던 문제도 고쳤어요.
- **사용량 페이지.** 비용을 토큰으로 다시 계산해요. 이어 쓴 Claude 세션의 비용이 여러 번 더해져 크게 부풀어 있었어요. 실제 청구액을 따로 보이고, 날짜를 이 PC 시간대로 세고, 같은 모델의 변형을 합치고, 빈 날도 축에 그려요.

## 1.57.3 — 2026-12-18

### en

See and control naby's system notifications in Settings.

**New**

- **System notifications in Settings > General.** It shows whether your system is showing naby's notifications, as of the last one naby sent, and when. Send a test notification to check again, open your system's notification settings in one click, or turn naby's notifications off. The sidebar badges stay either way.

### ko

나비의 시스템 알림을 설정에서 확인하고 켜고 끌 수 있어요.

**새로 생긴 것**

- **설정 > 일반 > 시스템 알림.** 나비가 마지막으로 보낸 알림을 시스템이 보여 줬는지 막았는지, 언제 확인했는지 보여요. 테스트 알림으로 다시 확인하고, 버튼 하나로 시스템 알림 설정을 열고, 나비 알림을 끌 수도 있어요. 사이드바 배지는 어느 쪽이든 그대로예요.

## 1.57.2 — 2026-12-18

### en

naby reports finished background work in your language.

**Fixed**

- When a background task finished, naby's report could come back in English even though you use naby in Korean. The report now follows Settings > Language, and if a reply still comes back in the wrong language, naby translates it before you see it.

### ko

백그라운드 작업 결과를 쓰는 언어로 알려 줘요.

**고친 것**

- 백그라운드 작업이 끝난 뒤 나비가 결과를 알려 줄 때, 한국어로 쓰고 있어도 영어로 답하는 일이 있었어요. 이제 설정 > 언어를 따르고, 그래도 다른 언어로 나오면 보여 드리기 전에 옮겨요.

## 1.57.1 — 2026-12-18

### en

Two small changes to the sidebar.

**Improved**

- **The sync line says when.** It now shows the time the last sync finished, such as "Synced (2:57 PM)", with the date once it was another day. It used to say "just now" all the time, because sync runs every minute.
- **Teams unread counts are blue.** The count beside Teams and the dot on unread chats are now blue, so they no longer look like naby's purple or the red of urgent to-dos.

### ko

사이드바 두 군데를 다듬었어요.

**나아진 것**

- **동기화 줄에 시각이 나와요.** 마지막 동기화를 마친 시각이 "동기화를 마쳤어요 (오후 2:57)"처럼 보이고, 다른 날이면 날짜도 붙어요. 동기화가 1분마다 돌아서 전에는 늘 "방금"으로만 보였어요.
- **Teams 안 읽은 표시가 파란색이에요.** Teams 옆 개수와 안 읽은 대화 점이 파란색으로 바뀌어, 나비의 보라색이나 급한 할 일의 빨간색과 헷갈리지 않아요.

## 1.57.0 — 2026-12-17

### en

A calmer, easier-to-read Settings window, and a way to free the space Teams takes.

**New**

- **Clear what Teams has stored.** Settings > Teams > Storage now shows how much space it takes, in all and per room. Clear one room, everything older than 7 to 180 days, or all of it; the space is given back at once. Your sign-in, the rooms you watch and their notes stay, and new messages keep arriving. Rooms you no longer watch but that still hold data are listed too.

**Improved**

- **Settings are grouped, with search.** The list on the left is now in groups (Agent, Connections) with an icon for each page, and a search box finds a setting by name or by what is on its page. MCP servers, Teams and Telegram each have their own page instead of sharing one long one.
- **Larger text, fewer words.** Text in Settings is a size larger, and descriptions are cut down to one sentence each.
- **The embedding model is under AI model.** The local model behind search by meaning, for both memory and Teams, now has its own section on the AI model page with its name and size. The memory page shows its state and a button that takes you there.

### ko

설정 창이 차분하고 읽기 쉬워졌고, Teams가 차지하는 공간을 비울 수 있어요.

**새로 생긴 것**

- **Teams 저장 공간 비우기.** 설정 > Teams > 저장 공간에서 전체 크기와 방별 크기를 볼 수 있어요. 방 하나, 7~180일보다 오래된 메시지, 또는 전체를 지울 수 있고, 지우면 공간이 바로 줄어요. 로그인, 감시 중인 방, 방 메모는 그대로이고 새 메시지도 계속 받아요. 감시를 끈 방에 남은 데이터도 따로 보여요.

**나아진 것**

- **설정을 묶어서 보여 주고 검색할 수 있어요.** 왼쪽 목록이 에이전트·연결 묶음으로 나뉘고 칸마다 아이콘이 붙었어요. 검색창에 설정 이름이나 그 칸에 있는 내용을 치면 찾아 줘요. MCP 서버, Teams, 텔레그램은 한 칸에 몰려 있던 것을 각자 칸으로 나눴어요.
- **글자는 크게, 설명은 짧게.** 설정 창 글자가 한 단계 커졌고, 설명은 항목마다 한 문장으로 줄였어요.
- **임베딩 모델이 AI 모델 칸으로 옮겨 왔어요.** 기억과 Teams를 뜻으로 찾을 때 쓰는 로컬 모델을 AI 모델 칸에서 이름·크기와 함께 관리해요. 기억 칸에는 상태와 그 칸으로 가는 버튼이 남아요.

## 1.56.0 — 2026-12-17

### en

See what naby is doing while it works, a tidier session list, and a first preview of device sync.

**New**

- **Device sync (preview).** Turn it on in Settings > About > Experimental. Sign in with your company account and the same conversations, projects and their order follow you to your other devices. Conversations are encrypted on your device before they leave it, so not even the server's administrators can read them. A new device joins with a code shown on one you already use, or with your recovery code. Sync runs by itself, a line under the sidebar says how it is going, and each project can be switched off. On a synced device, closing a tab keeps the conversation; deleting it from the session list removes it everywhere.

**Improved**

- **Background tasks show their steps in the conversation.** Under the call that started a task you now see its newest steps as they happen; open it for every step. It still works after naby restarts.
- **naby says what it is doing.** During a long stretch of work it now writes a short line every few steps, and a folded run of tool calls shows the one running now.
- **The session list shows only your conversations.** The sessions naby opens for delegated work (background tasks, reviews) no longer appear there.

**Fixed**

- A window that had been open for a while could remove projects added elsewhere (with their conversations) the next time it saved the sidebar. Saving the sidebar never removes a project now, and every open window picks up projects added or removed in another.

### ko

나비가 일하는 동안 무엇을 하는지 보이고, 세션 목록이 깔끔해지고, 기기 간 동기화를 미리 써 볼 수 있어요.

**새로 생긴 것**

- **기기 간 동기화 (미리보기).** 설정 > 정보 > 실험 기능에서 켤 수 있어요. 회사 계정으로 로그인하면 대화와 프로젝트, 프로젝트 순서가 다른 기기에서도 그대로 이어져요. 대화는 기기에서 암호화한 뒤 올라가므로 서버 관리자도 읽을 수 없어요. 새 기기는 쓰던 기기에 나오는 등록 코드나 복구 코드로 등록해요. 동기화는 알아서 돌고, 사이드바 아래 한 줄에서 상태를 볼 수 있고, 프로젝트마다 끌 수 있어요. 동기화를 켠 기기에서는 탭을 닫아도 대화가 남고, 세션 목록에서 삭제한 대화만 모든 기기에서 지워져요.

**나아진 것**

- **백그라운드 작업이 대화 안에서 보여요.** 작업을 시작한 자리 아래에 최근 진행 내역이 바로 나타나고, 펼치면 전체 내역을 볼 수 있어요. 나비를 다시 시작해도 그대로 보여요.
- **나비가 하는 일을 말해요.** 오래 걸리는 작업 중에는 몇 단계마다 짧게 진행 상황을 알려 주고, 접힌 도구 호출 묶음에도 지금 실행 중인 호출이 보여요.
- **세션 목록에는 내 대화만 보여요.** 나비가 위임 작업(백그라운드 작업, 검토)을 위해 여는 세션은 더 이상 목록에 나오지 않아요.

**고친 것**

- 오래 열어 둔 창이 사이드바를 저장할 때, 다른 곳에서 추가된 프로젝트를 대화와 함께 지울 수 있었어요. 이제 사이드바 저장은 프로젝트를 지우지 않고, 다른 창에서 추가하거나 지운 프로젝트도 열려 있는 모든 창에 바로 반영돼요.

## 1.55.2 — 2026-12-16

### en

Chat without opening a folder, see what background work is doing, and a simpler sidebar.

**New**

- **Chat-only projects.** "New project" in the sidebar now offers "Open a folder" or "Chat only". A chat-only project needs just a name — naby keeps its folder for you, and memory builds up as in any other project. It shows a chat mark in the sidebar, and no folder path or file panels.

**Improved**

- **Background work is visible.** Tasks naby runs in the background now appear in the Background jobs panel (top right). Click one to see every step it has taken; click a shell job to see its latest output.

**Changed**

- The Recent sessions and Pinned sessions shortcuts are gone from the sidebar; the project tree and "Browse all sessions" cover them.
- Notes have been removed. Notes you already wrote stay on disk as note.md files.

### ko

폴더를 열지 않고도 대화할 수 있고, 백그라운드 작업이 무엇을 하는지 보이고, 사이드바가 단순해졌어요.

**새로 생긴 것**

- **대화만 쓰는 프로젝트.** 사이드바의 "새 프로젝트"에서 "폴더 열기"와 "대화만"을 고를 수 있어요. 대화만 프로젝트는 이름만 정하면 되고, 폴더는 나비가 알아서 관리해요. 기억은 다른 프로젝트처럼 그대로 쌓여요. 사이드바에 말풍선 표시가 붙고, 폴더 경로와 파일 패널은 보이지 않아요.

**나아진 것**

- **백그라운드 작업이 보여요.** 나비가 백그라운드에서 돌리는 작업이 오른쪽 위 "백그라운드 작업" 패널에 나와요. 작업을 누르면 지금까지 한 단계가 모두 보이고, 셸 명령은 마지막 출력이 보여요.

**바뀐 것**

- 사이드바의 "최근 세션"과 "고정된 세션" 바로가기를 뺐어요. 프로젝트 목록과 "모든 세션 보기"에서 같은 걸 할 수 있어요.
- 노트 기능을 없앴어요. 이미 쓴 노트는 note.md 파일로 그대로 남아 있어요.
## 1.55.1 — 2026-12-16

### en

Teams reports now see across rooms, todos open up to show where they came from, and a remote tab recovers after an update.

**Improved**

- **One story across Teams rooms.** "Catch up" and the morning briefing go through all watched rooms together. When a matter runs across rooms — a call promised in one room and written up in another — naby reports it as one item and says where each part was said. Room notes also close each other's open items, noting which room settled them.
- **Opening a todo.** Click a todo to see its note, the Teams message it came from with three lines either side, and its history: who added it, what changed, when it was finished. Finished and dropped todos are kept under History.
- **Teams requests stay with naby.** A request tagged with a Teams room, or made in the Teams briefing session, is answered by naby with its Teams tools instead of being handed to a browser participant.

**Fixed**

- A browser or phone tab left open while naby updated showed a blank page. It now reloads itself when the app has been updated.

### ko

Teams 정리가 여러 방을 함께 보고, 할 일을 열면 출처가 보이고, 업데이트 뒤 원격 탭이 스스로 회복해요.

**나아진 것**

- **여러 Teams 방에 걸친 일을 한 번에.** "놓친 것 정리"와 아침 브리핑이 지켜보는 방 전체를 함께 훑어요. 한 방에서 통화하기로 하고 다른 방에 결과가 정리된 것처럼 여러 방에 걸친 일은 한 항목으로 묶고, 어느 방에서 무슨 얘기가 나왔는지 함께 알려 줘요. 방 노트도 다른 방에서 마무리된 항목을 어느 방에서 정리됐는지와 함께 닫아요.
- **할 일 열어 보기.** 할 일을 누르면 메모, Teams 원문 메시지와 그 앞뒤 세 줄, 그리고 누가 언제 추가하고 고치고 끝냈는지 기록이 보여요. 끝내거나 취소한 일은 "기록"에서 다시 볼 수 있어요.
- **Teams 요청은 나비가 직접 처리해요.** Teams 방 태그가 붙은 요청이나 Teams 브리핑 세션의 요청은 브라우저 참가자에게 넘기지 않고 나비가 Teams 도구로 답해요.

**고친 것**

- 나비가 업데이트되는 동안 열어 둔 브라우저나 휴대폰 탭이 하얀 화면으로 멈췄어요. 이제 앱이 업데이트되면 탭이 스스로 새로고침해요.
## 1.55.0 — 2026-12-16

### en

naby connects to Microsoft Teams, keeps a todo list, tells you when a conversation is waiting for you, and splits long delegations into short steps you can follow.

**New**

- **Microsoft Teams.** Sign in with your work account in Settings › Connections › Microsoft Teams. Star the chats and channels you want naby to follow. naby can then:
  - read and summarize a chat, draft a reply, and send a message — only after you approve the exact text on a card;
  - search the watched rooms, by words and by meaning, from the Teams panel in the sidebar or by asking;
  - keep a running note for each watched room: decisions, requests to you, your own promises, open questions and dates, each linked to its messages;
  - tell you about a message you missed, a request you have not answered, or a promise due today. People from other companies are marked, and their requests count even in group chats;
  - brief you every morning, and keep one conversation per chat when you want it.
  Watched rooms are stored on this computer for 180 days, or in full when you ask for it.
- **Todos.** A todo list in the sidebar. naby adds what you ask it to remember and the promises it finds in Teams; you tick them off.
- **"naby needs your answer" notifications.** When naby is waiting for an approval or a question, you get a desktop notification, separate from the "conversation finished" one.

**Improved**

- **Long delegations come in steps.** A subagent now stops after about 40 tool calls or 8 minutes and reports back. naby tells you in a line or two what was done and what comes next, then continues. A running subagent shows how long it has been going and what it is doing right now.

**Fixed**

- Raw labels such as "system/status" and "tool_progress" no longer appear as chips above an answer.
- A subagent run no longer shows a second "Background job · status not recorded" row.
- A request to add or remove one of your checks always asks you, whatever name it arrives under.

### ko

나비가 Microsoft Teams와 연결되고, 할 일 목록을 챙기고, 답을 기다릴 때 알려 주고, 긴 위임을 짧은 단계로 나눠 보여 줘요.

**새로 생긴 것**

- **Microsoft Teams.** 설정 › 연결 › Microsoft Teams에서 회사 계정으로 로그인하고, 나비가 챙길 대화방과 채널에 별을 표시하세요. 그러면 나비가 이런 일을 해요.
  - 대화방을 읽고 요약하고, 답장 초안을 쓰고, 메시지를 보내요. 보내기 전에는 항상 받는 방과 문장을 카드로 확인받아요.
  - 사이드바 Teams 팝오버나 대화로 지켜보는 방을 단어와 뜻으로 검색해요.
  - 지켜보는 방마다 노트를 이어서 써요. 결정, 나에게 온 요청, 내 약속, 열린 질문, 일정을 근거 메시지와 함께 정리해요.
  - 놓친 메시지, 답하지 않은 요청, 오늘 마감인 약속을 알려 줘요. 다른 회사 사람은 따로 표시하고, 그들의 요청은 단체방이어도 챙겨요.
  - 매일 아침 브리핑을 하고, 원하면 대화방마다 전용 대화를 열어 줘요.
  지켜보는 방은 이 컴퓨터에 180일 보관하고, 요청하면 처음부터 전부 보관해요.
- **할 일.** 사이드바에 할 일 목록이 생겼어요. 기억해 달라고 한 일과 Teams에서 찾은 내 약속을 나비가 넣고, 체크해서 끝내면 돼요.
- **"나비가 답을 기다려요" 알림.** 승인이나 질문에 답이 필요할 때 데스크톱 알림이 와요. "대화가 끝났어요" 알림과는 따로 떠요.

**나아진 것**

- **긴 위임을 단계로 나눠요.** 서브에이전트는 도구를 40번쯤 쓰거나 8분이 지나면 멈추고 보고해요. 나비가 무엇을 했고 다음에 무엇을 할지 한두 줄로 알려 준 뒤 이어서 해요. 진행 중인 서브에이전트에는 경과 시간과 지금 하는 일이 보여요.

**고친 것**

- 답변 위에 "system/status", "tool_progress" 같은 내부 이름이 칩으로 뜨지 않아요.
- 서브에이전트 실행에 "백그라운드 작업 · 상태가 기록되지 않았습니다" 줄이 하나 더 생기지 않아요.
- 검사를 추가하거나 지우는 요청은 어떤 이름으로 오든 항상 확인을 받아요.
## 1.54.0 — 2026-12-16

### en

naby gets going sooner, hands long work to background tasks, and closes rounds in one line.

**New**

- **Background tasks.** Long work, such as a feature across several files, now runs as a background task. Your turn ends right away and you can keep talking. When the task finishes, naby reads its report, checks it against the files, and carries on. A task can run in its own git worktree instead of a copy of the repository, and a finished task can be given more work with its context kept.
- **Drag files out to Finder or Explorer.** In the desktop app, drag a row from the file panel to Finder or Explorer to copy it. No modifier key is needed. Dragging inside the panel still moves the file, and dropping it on the message box still inserts its path.
- **Nested git repositories.** When the project folder holds other repositories, the git panel offers a picker for them, and the file panel colours changes inside them too.

**Improved**

- **Faster start for every message.** MCP servers stay connected between messages, and a server whose tool list is known connects only when one of its tools is used. Measured here: preparing a turn went from about 2 seconds to almost nothing.
- **One-line close after a participant answers.** When a participant has answered and nothing is left for naby, naby ends with one line instead of a summary, which saves about 20 seconds. You can switch this off in Settings › naby › Participants.
- **The file panel's refresh** re-reads every open folder and keeps the tree expanded.
- **The background-work badge** counts only this project's work. Work in other projects is one line at the bottom of the list.

**Fixed**

- The refresh button in the top bar reloaded the whole window and cut off an answer in progress. It is gone; the file and git panels have their own refresh buttons.

### ko

나비가 더 빨리 시작하고, 긴 일은 백그라운드 작업으로 맡기고, 다른 에이전트의 답 뒤에는 한 줄로 마무리해요.

**새로 생긴 것**

- **백그라운드 작업.** 여러 파일에 걸친 기능 구현 같은 긴 일은 이제 백그라운드 작업으로 돌아요. 맡기는 즉시 턴이 끝나서 계속 대화할 수 있어요. 작업이 끝나면 나비가 보고를 읽고 파일과 대조한 뒤 이어서 처리해요. 저장소를 복사하지 않고 별도 git worktree에서 돌릴 수 있고, 끝난 작업에 맥락을 유지한 채 일을 더 맡길 수도 있어요.
- **Finder·탐색기로 끌어서 복사.** 데스크톱 앱에서 파일 패널의 항목을 Finder나 탐색기로 끌어 놓으면 복사돼요. 보조 키를 누를 필요가 없어요. 패널 안에서 끌면 지금처럼 이동하고, 입력창에 놓으면 경로가 들어가요.
- **하위 폴더의 git 저장소.** 프로젝트 폴더 안에 다른 저장소가 있으면 Git 패널에서 저장소를 골라 볼 수 있어요. 파일 패널도 그 안의 변경을 색으로 표시해요.

**나아진 것**

- **메시지마다 시작이 빨라졌어요.** MCP 서버 연결을 메시지마다 새로 맺지 않고 계속 쓰고, 도구 목록을 아는 서버는 그 도구를 실제로 쓸 때 연결해요. 측정해 보니 턴 준비 시간이 약 2초에서 거의 0초가 됐어요.
- **다른 에이전트 답변 뒤 한 줄 마무리.** 다른 에이전트가 답을 끝냈고 나비가 더할 일이 없으면 요약 대신 한 줄로 마쳐요. 약 20초가 줄어요. 설정 › 나비 › 참가자에서 끌 수 있어요.
- **파일 패널의 새로고침**은 열려 있는 폴더를 모두 다시 읽고, 펼쳐 둔 상태를 그대로 둬요.
- **백그라운드 작업 표시**는 이 프로젝트의 작업만 세요. 다른 프로젝트의 작업은 목록 아래 한 줄로 알려 줘요.

**고친 것**

- 상단의 새로고침 버튼이 창 전체를 다시 불러와 진행 중인 답변이 끊겼어요. 버튼을 없앴어요. 파일 패널과 Git 패널에는 각자 새로고침 버튼이 있어요.
## 1.53.0 — 2026-12-15

### en

naby checks big changes with a second pair of eyes, turns repeated corrections into rules, and reports on how it works.

**New**

- **An independent check for big changes.** When a run changes five or more files, a separate read-only checker re-runs the project's checks in the background and judges the change against its completion criteria. The result comes back as a report; if something failed, naby fixes what is within your request once. Settings: \`independentCheck.minFiles\` (0 turns it off) and \`independentCheck.model\`.
- **Completion criteria first.** Before work that changes several files or ships something, naby records 3 to 6 criteria you can see, and its final report goes through them one by one.
- **Repeated corrections become checks.** When you correct the same mechanical mistake again, naby can propose a check. You approve it on the usual approval card, and from then on the gate refuses matching tool calls for naby, its subagents and participants. Adding or removing a check always asks you.
- **A process report.** Ask naby for a process report to see preparation time, waiting, re-asks and checks from the activity log, with the places worth fixing.

**Updated**

- Claude Agent SDK 0.3.346 (Claude Code 2.1.346). In the model list, "Default" now means Opus 5.5.

### ko

큰 변경은 다른 눈으로 한 번 더 확인하고, 반복된 교정은 규칙으로 바꾸고, 일하는 방식을 보고해요.

**새로 생긴 것**

- **큰 변경은 독립 검사를 거쳐요.** 한 번의 실행에서 파일을 5개 이상 바꾸면, 읽기만 하는 검사자가 백그라운드에서 프로젝트 검사를 다시 돌리고 완료 기준별로 판정해요. 결과는 보고로 오고, 실패한 부분 중 요청 범위 안의 것은 나비가 한 번 고쳐요. 설정: \`independentCheck.minFiles\`(0이면 꺼짐), \`independentCheck.model\`.
- **완료 기준을 먼저 적어요.** 여러 파일을 바꾸거나 무언가를 내보내는 일은 시작하기 전에 기준 3~6개를 기록해 보여 주고, 마지막 보고를 그 기준별로 해요.
- **같은 교정이 반복되면 규칙이 돼요.** 같은 실수를 다시 지적하면 나비가 검사 규칙을 제안해요. 평소 쓰던 승인 카드에서 승인하면, 그때부터 게이트가 나비, 서브에이전트, 참가자의 해당 도구 호출을 막아요. 규칙을 더하거나 뺄 때는 항상 물어봐요.
- **공정 보고를 볼 수 있어요.** "공정 보고 보여줘"라고 하면 활동 로그에서 준비 시간, 대기, 다시 요청한 횟수, 검사 결과를 모아 보여 주고 고칠 곳을 짚어 줘요.

**업데이트**

- Claude Agent SDK 0.3.346(Claude Code 2.1.346). 모델 목록의 "기본값"이 이제 Opus 5.5예요.

## 1.52.0 — 2026-12-15

### en

A download for Intel Macs, and less waiting on simple work.

**New**

- **naby runs on Intel Macs.** Each release now has an Intel build next to the Apple Silicon one, signed and notarised the same way, and auto-update gives each Mac its own. On Intel, voice input runs on the CPU only, so transcription is slower than on Apple Silicon.

**Improved**

- **Long waits no longer hold up the conversation.** When naby has to wait for a deploy, a rollout or a long test, it now runs the wait as a background job and reports when it ends, instead of sitting on a timer in the foreground while you cannot talk to it. The check itself still happens.
- **Faster replies in conversations with participants.** The decision about who answers now starts as soon as your message arrives, alongside naby's other preparation, instead of after it. The decision is made on exactly the same information as before.

### ko

인텔 맥에서도 설치할 수 있고, 간단한 일에 기다리는 시간이 줄었어요.

**새로 생긴 것**

- **인텔 맥에서도 나비를 쓸 수 있어요.** 릴리스마다 애플 실리콘용과 함께 인텔용 설치 파일이 올라가요. 서명과 공증도 똑같이 거쳤고, 자동 업데이트는 맥마다 맞는 쪽을 받아요. 인텔 맥에서는 음성 입력이 CPU로만 돌아서, 받아쓰기가 애플 실리콘보다 느려요.

**나아진 것**

- **오래 기다리는 동안에도 대화가 막히지 않아요.** 배포, 반영, 긴 테스트를 기다려야 할 때 나비가 화면 앞에서 타이머를 돌리며 붙잡혀 있지 않고, 기다리는 일을 백그라운드 작업으로 돌린 뒤 끝나면 알려 줘요. 확인은 그대로 해요.
- **참가자가 있는 대화에서 답이 더 빨리 시작돼요.** 누가 답할지 정하는 판단을 메시지가 도착하자마자 다른 준비와 함께 시작해요. 판단에 쓰는 정보는 전과 똑같아요.

## 1.51.2 — 2026-12-15

### en

Fewer "background job" rows, and background reports in your language.

**Fixed**

- **Ordinary commands no longer show as background jobs.** Commands naby waited on, such as a check or a commit, were each drawn as a separate "Background job" row, so a small fix looked like a dozen jobs had been started. Only work that really runs in the background gets a row now.
- **No phantom row when a background start is turned down.** A start naby refused, and then retried the right way, no longer leaves a row saying its outcome was not recorded.
- **Background jobs start on the first try.** naby now sees its background-job tools from the start, instead of trying another way first, being refused and then searching for them.
- **Reports come back in your language.** When a background job or a review loop finishes, naby reports in the language you have been using, not in English.

### ko

"백그라운드 작업" 줄이 줄고, 작업이 끝났다는 보고도 쓰던 언어로 와요.

**고친 것**

- **평범한 명령이 백그라운드 작업으로 보이지 않아요.** 검사나 커밋처럼 나비가 끝나기를 기다린 명령도 하나하나 "백그라운드 작업" 줄로 보여서, 작은 수정 하나에도 작업이 열 개 넘게 뜬 것처럼 보였어요. 이제 정말 뒤에서 도는 작업만 줄로 보여요.
- **거절된 시작이 빈 줄로 남지 않아요.** 나비가 거절한 백그라운드 시작을 올바른 방법으로 다시 시작했을 때, "상태가 기록되지 않았습니다" 줄이 따로 남던 문제를 고쳤어요.
- **백그라운드 작업이 한 번에 시작돼요.** 나비가 백그라운드 작업 도구를 처음부터 보도록 바꿨어요. 다른 방법을 먼저 시도했다가 거절당하고 도구를 찾던 단계가 없어졌어요.
- **끝났다는 보고가 쓰던 언어로 와요.** 백그라운드 작업이나 검토 루프가 끝나면, 영어가 아니라 대화에서 쓰던 언어로 알려 줘요.

## 1.51.1 — 2026-12-11

### en

More room on the folded foldable iPhone.

**Improved**

- **The project list uses the whole width when folded.** The column of buttons on the right is gone from the list; new conversation, theme, settings and desktop now sit in the Projects title row. Each project's + is no longer covered.

### ko

접은 폴더블 아이폰에서 목록이 넓어졌어요.

**나아진 것**

- **접은 화면의 프로젝트 목록이 폭을 다 써요.** 목록 오른쪽의 버튼 세로 줄을 없애고, 새 대화·테마·설정·데스크톱 버튼을 "프로젝트" 제목 줄로 옮겼어요. 프로젝트 줄의 +도 이제 가려지지 않아요.

## 1.51.0 — 2026-12-11

### en

A screen made for the phone. Open naby from your phone over remote access and you get a layout built for touch, including the foldable iPhone, folded and unfolded.

**New**

- **Projects first.** The phone's home list is your projects, most recently used first. Tap one to see its conversations beneath it; running and finished ones are marked. The + on a project starts a new conversation there.
- **New conversation from the phone.** Pick a project (search included) and start typing; the conversation is created with your first message.
- **The chat does what the desktop does.** Participants (add with @), model choice, a stop button while naby works, messages queued while it is busy, and attachments: take a photo, pick photos or any file.
- **Settings on the phone.** A section list first, then the section full screen.
- **Foldable iPhone.** Unfolded, the list and the conversation sit side by side. Folded, the outer screen's controls move to a column on the right, next to the camera, as Apple recommends. Folding and unfolding keeps your place.

**Fixed**

- **The phone got the desktop screen.** When this app served the page, the script that sends phones to the mobile screen was never included. Phones now land on the mobile screen.
- **Participants could not be scrolled** in a conversation's top bar on a narrow screen.

### ko

휴대폰에 맞춘 화면이 생겼어요. 원격 접속으로 폰에서 나비를 열면 터치에 맞춘 화면이 나오고, 폴더블 아이폰은 접었을 때와 펼쳤을 때 모두 맞춰 보여 줘요.

**새로 생긴 것**

- **프로젝트 중심 목록.** 폰의 첫 화면은 프로젝트 목록이고, 최근에 쓴 순서로 보여요. 프로젝트를 누르면 그 아래에 대화가 펼쳐지고, 실행 중인 대화와 끝난 대화에 표시가 붙어요. 프로젝트 줄의 +를 누르면 그 프로젝트에서 바로 새 대화를 열어요.
- **폰에서 새 대화.** 프로젝트를 고르고(검색도 돼요) 바로 입력하면 돼요. 대화는 첫 메시지를 보낼 때 만들어져요.
- **데스크톱과 같은 대화 기능.** 참가자(@로 부르기), 모델 고르기, 나비가 일하는 동안 멈춤 버튼, 일하는 중에 보낸 메시지 대기열, 첨부(사진 찍기, 사진 고르기, 파일 고르기)를 쓸 수 있어요.
- **폰에서 설정.** 섹션 목록이 먼저 나오고, 섹션을 누르면 전체 화면으로 열려요.
- **폴더블 아이폰.** 펼치면 목록과 대화가 나란히 보여요. 접으면 바깥 화면의 버튼이 Apple 권장대로 카메라 옆 오른쪽 세로 줄로 옮겨 가요. 접고 펴도 보던 화면이 그대로 남아요.

**고친 것**

- **폰에 데스크톱 화면이 나오던 문제.** 이 앱이 페이지를 내줄 때, 폰을 모바일 화면으로 보내는 스크립트가 빠져 있었어요. 이제 폰은 모바일 화면으로 열려요.
- **좁은 화면에서 대화 머리줄의 참가자를 옆으로 넘겨 볼 수 없던 문제.**

## 1.50.0 — 2026-12-10

### en

Talk to naby. Speech is transcribed on this computer, and Haiku fixes what the recognizer got wrong before your message is sent.

**New**

- **Voice input.** Press the mic beside the send button and speak; the words appear in the message box as you talk. Transcription runs on this computer (a one-time 751 MB model download), and the audio never leaves it. A pause, the stop button or Enter ends the recording; the text waits in the box for you to check and send.
- **Corrected before sending.** Haiku fixes recognition errors only, such as product names and acronyms written as sounds (콘플루언스 → Confluence, 에스 에스 오 티 → SSOT). Your bubble shows the corrected text, which words changed, and the original. It needs a Claude sign-in or an Anthropic API key; without one, the text is sent as transcribed.
- **Voice from your phone and browser.** Over remote access (Tailscale) or a browser on this PC, the phone records and this PC transcribes.
- **Settings → Voice input.** Turn it on or off, manage the model, choose the microphone, set how long a pause ends a recording, send as soon as a recording ends, turn correction on or off, and keep a glossary of names the recognizer gets wrong.

**Improved**

- **Claude Agent SDK 0.3.337.**

**Fixed**

- **Memory filing used a provider you no longer use.** With the Claude subscription as your engine, organizing memory pages and writing the journal could go to the first API-key provider you had ever added, and fail if it was gone. They now use the provider you chose.

### ko

나비에게 말로 시킬 수 있어요. 음성은 이 컴퓨터에서 받아쓰고, 보내기 전에 Haiku가 잘못 알아들은 곳을 고쳐요.

**새로 생긴 것**

- **음성 입력.** 보내기 버튼 옆 마이크를 누르고 말하면, 말하는 대로 입력창에 글자가 나타나요. 받아쓰기는 이 컴퓨터에서 하고(처음 한 번 751MB 모델을 내려받아요), 음성은 밖으로 나가지 않아요. 잠시 말을 멈추거나 멈춤 버튼이나 Enter를 누르면 녹음이 끝나고, 받아쓴 글은 입력창에 남아 확인한 뒤 보내면 돼요.
- **보내기 전에 교정해요.** Haiku가 인식 오류만 고쳐요. 소리 나는 대로 적힌 제품 이름과 약어(콘플루언스 → Confluence, 에스 에스 오 티 → SSOT) 같은 것들이에요. 말풍선에는 고친 문장과 바뀐 단어, 원문이 함께 보여요. Claude 로그인이나 Anthropic API 키가 있어야 하고, 없으면 받아쓴 그대로 보내요.
- **휴대폰과 브라우저에서도 말로 입력해요.** 원격 접속(Tailscale)이나 이 PC의 브라우저에서 쓰면, 휴대폰이 녹음하고 이 PC가 받아써요.
- **설정 → 음성 입력.** 켜고 끄기, 모델 관리, 마이크 선택, 몇 초 조용하면 녹음을 끝낼지, 녹음이 끝나면 바로 보낼지, 교정 켜기, 자주 틀리는 이름을 적어 두는 교정 용어 사전을 정할 수 있어요.

**나아진 것**

- **Claude Agent SDK 0.3.337로 올렸어요.**

**고친 것**

- **기억 정리가 더 쓰지 않는 프로바이더로 가던 문제.** Claude 구독을 엔진으로 쓸 때도, 기억 문서 정리와 일지 작성이 예전에 추가한 첫 번째 API 키 프로바이더로 가서, 그 프로바이더가 없어졌으면 실패했어요. 이제 사용자가 고른 프로바이더를 써요.

## 1.49.4 — 2026-12-09

### en

Conversation participants can now split their work across subagents and run them in parallel.

**New**

- **Participants can use subagents.** A participant such as @aside can hand independent pieces of its work, like reading several documents, to subagents that run at the same time, then answer with the combined result. Subagents use the same tools and permissions as the participant, at most 6 per answer.

**Fixed**

- **A refused call no longer looks like a background job.** A call that never ran showed as "Background job · status was not recorded"; it now shows as an ordinary refused call.

### ko

대화 참가자도 서브에이전트로 일을 나눠 동시에 처리할 수 있어요.

**새로 생긴 것**

- **참가자도 서브에이전트를 써요.** @aside 같은 참가자가 여러 문서 읽기처럼 서로 독립된 일을 서브에이전트에게 나눠 동시에 돌리고, 결과를 모아 답해요. 서브에이전트는 참가자와 같은 도구와 권한을 쓰고, 답 하나에 6개까지 띄울 수 있어요.

**고친 것**

- **거부된 호출이 백그라운드 작업처럼 보이지 않아요.** 실행되지도 않은 호출이 "백그라운드 작업 · 상태가 기록되지 않았습니다"로 보였어요. 이제 일반 도구 호출(거부됨)로 보여요.

## 1.49.3 — 2026-12-09

### en

naby no longer freezes for a few seconds each time you send a message.

**Fixed**

- **Sending a message no longer freezes the window.** Before every turn, naby picks which memories to bring along and sets aside near-duplicates. That step compared every memory with every other one, so the more naby remembered, the longer the window froze: about 5 seconds with 2,000 memories. It now finishes in a few hundredths of a second and picks exactly the same memories.

### ko

메시지를 보낼 때마다 나비가 몇 초씩 멈추던 문제를 고쳤어요.

**고친 것**

- **메시지를 보내도 창이 멈추지 않아요.** 나비는 매 턴마다 함께 쓸 기억을 고르면서 거의 같은 기억은 뒤로 미뤄요. 이때 모든 기억을 서로 하나하나 비교하고 있어서, 기억이 많을수록 창이 오래 멈췄어요(기억 2,000개에서 약 5초). 이제 0.1초도 안 걸리고, 고르는 기억은 전과 똑같아요.

## 1.49.2 — 2026-12-08

### en

Remote access recognizes Tailscale again when naby was opened from the Dock or Finder.

**Fixed**

- **Tailscale shows as connected.** On a Mac, naby could report "Tailscale is not running" with every check failed even though Tailscale was connected. naby now always asks Tailscale for its status the way a terminal does, so the checks and the remote address show correctly.

### ko

Dock이나 Finder에서 연 나비도 Tailscale을 다시 제대로 알아봐요.

**고친 것**

- **연결된 Tailscale을 연결됨으로 보여줘요.** Mac에서 Tailscale이 연결돼 있는데도 "Tailscale이 실행되고 있지 않습니다"가 뜨고 모든 확인 항목이 실패로 나올 수 있었어요. 이제 터미널에서 묻는 것과 같은 방식으로 Tailscale 상태를 물어서, 확인 항목과 접속 주소가 제대로 보여요.

## 1.49.1 — 2026-12-08

### en

naby no longer freezes for a moment while you type or click into the window.

**Fixed**

- **Typing and clicking stay responsive.** The recent-sessions list was rebuilt from every message of your recent conversations on every save, once per open screen. It now reads only what you typed, once, and is 10–25 times faster.
- **Clicking into the window no longer stalls.** Every open tab reloaded its "/" command list at once; now only the tab you are using does, and the list loads about 8 times faster.
- **Long conversations start turns faster.** A turn no longer re-reads the whole conversation several times.
- **Background checks are lighter.** The running-jobs indicator and the account status stop re-reading files that have not changed.

### ko

입력하거나 창을 클릭할 때 나비가 잠깐씩 멈추던 문제를 고쳤어요.

**고친 것**

- **입력과 클릭이 끊기지 않아요.** 최근 세션 목록을 만들 때 최근 대화의 모든 메시지를 저장할 때마다, 열린 화면 수만큼 다시 읽고 있었어요. 이제 입력한 글만 한 번 읽어서 10~25배 빨라졌어요.
- **창을 클릭해도 멈추지 않아요.** 열린 탭이 모두 한꺼번에 "/" 명령 목록을 다시 불러오던 것을, 지금 쓰는 탭만 불러오게 했어요. 목록도 약 8배 빨리 불러와요.
- **긴 대화에서 응답이 더 빨리 시작돼요.** 한 턴에 대화 전체를 여러 번 다시 읽지 않아요.
- **백그라운드 확인이 가벼워졌어요.** 실행 중인 작업 표시와 계정 상태가 바뀌지 않은 파일을 다시 읽지 않아요.

## 1.49.0 — 2026-12-08

### en

Use the naby on your office PC from home, from a laptop, or from your phone. Your data stays on the office PC; other devices only show its screen.

**New**

- **Open naby in a browser.** Settings → Remote access → Browser support opens this naby in your PC's browser. Run-finished notifications appear on whichever screen you are looking at, and only there.
- **Remote access over Tailscale.** With Tailscale on the office PC and your other devices (same account), turn on Settings → Remote access. naby shows each check (Tailscale, MagicDNS, HTTPS, power) and what to fix, and it keeps the PC from sleeping on its own while remote access is on.
- **Connect devices.** Scan the QR code with a phone, or type the 8-character code on a device that cannot scan. An already connected phone can create a code too, so you can connect your home PC after hours. A device stays connected for 30 days after its last use, and you can disconnect any device from any connected screen.
- **Phone screen.** Session list, chat, input and tool approvals fit a phone. If Telegram is off, the phone suggests turning it on for notifications while you are away.
- **Pick up where you left off.** A draft you were typing follows the session to your other screens. Reading a session on one screen clears its "new reply" mark everywhere. Closing a tab on a phone or browser closes it only there.

**Improved**

- **Remote access has its own settings tab.** Connections now holds only MCP servers and Telegram.

### ko

사무실 PC의 나비를 집 PC, 노트북, 폰에서 쓸 수 있어요. 데이터는 사무실 PC에만 있고, 다른 기기는 화면만 보여 줘요.

**새로 생긴 것**

- **브라우저에서 나비 열기.** 설정 → 원격 접속 → 브라우저 지원에서 이 PC의 브라우저로 나비를 열 수 있어요. 실행이 끝났다는 알림은 지금 보고 있는 화면 한 곳에만 떠요.
- **Tailscale 원격 접속.** 사무실 PC와 다른 기기에 같은 계정으로 Tailscale을 설치하고 설정 → 원격 접속을 켜세요. Tailscale, MagicDNS, HTTPS, 전원 상태를 하나씩 보여 주고 무엇을 고치면 되는지 알려 줘요. 원격 접속을 켜 두는 동안에는 PC가 저절로 잠들지 않아요.
- **기기 연결.** 폰은 QR을 찍고, QR을 찍을 수 없는 기기는 8자리 코드를 입력해요. 이미 연결된 폰에서도 코드를 만들 수 있어서, 퇴근한 뒤에 집 PC를 연결할 수 있어요. 연결은 마지막으로 쓴 날부터 30일 동안 유지되고, 연결된 어느 화면에서든 기기를 끊을 수 있어요.
- **폰 화면.** 세션 목록, 대화, 입력, 도구 승인을 폰 폭에 맞췄어요. 텔레그램이 꺼져 있으면 자리에 없을 때 알림을 받도록 켜라고 알려 줘요.
- **하던 일 이어 쓰기.** 입력하다 만 글이 다른 화면의 같은 세션에도 나타나요. 한 화면에서 읽은 세션은 모든 화면에서 "새 응답" 표시가 사라져요. 폰이나 브라우저에서 탭을 닫으면 그 화면에서만 닫혀요.

**나아진 것**

- **원격 접속 설정을 별도 탭으로 옮겼어요.** 연결 탭에는 MCP 서버와 텔레그램만 남았어요.

## 1.48.39 — 2026-12-04

### en

naby's memory is now a set of pages you can read and manage, like a small wiki about you, with a history you can undo.

**New**

- **Memory pages.** Settings → Memory → Memory pages shows what naby remembers, grouped into pages: User, How naby works, one page per project, and subject pages. Each page shows its memories (pinned first), a note you can write for naby, and a history of every change. Any change can be undone from the history; a change made together with others asks before undoing the whole group.
- **The summary read every turn.** "Summary read every turn" shows exactly which memories naby reads in every conversation, up to a limit you can change (2,000 tokens per summary by default). Everything else is looked up when a conversation needs it.
- **Bring in Aside's memory.** If Aside is on this computer, naby asks once whether to import its memory, and Settings → Memory → Learning can do it any time later. What Aside knows becomes naby's memory right away: USER.md joins User, MEMORY.md joins How naby works, a project page joins its project, and the other pages become subject pages. Overlaps with what naby already knew are merged in the background; where both say the same thing, your own words stay.
- **Semantic search (optional).** Turn it on in Settings → Memory → Learning to find memories by meaning, not just by words. It downloads a small model once (about 165 MB) and runs only on this computer. Its state — off, downloading, ready, or a problem — is always shown.
- **Export and import as Markdown.** Download your memory as a zip of Markdown files, edit them anywhere, and import the zip back. Before anything changes, you see every change and pick which ones to apply; deletions start unchecked.
- **Pin a conversation participant.** A pin in the session's "+" list or in Settings → naby → Conversation participants adds that participant to every session, including ones you reopen. The two pins are the same setting.

**Improved**

- **The Memory tab is reorganized.** Four cards at the top (to check, memories, pages, semantic search) and five tabs under them: Overview, To check, Memory pages, Learning, Style. It opens on "To check" when something is waiting for you.
- **Memories are easier to read.** A long memory is shown as a lead sentence with the rest as a short list; paths, addresses and settings names are set in code type, dates are muted, and bold text is shown as bold rather than with asterisks.
- **Participant recommendations follow your app language** and focus on the repetitive work you ask for most.

**Fixed**

- **Start-up catch-up now runs in the desktop app.** Work meant to happen when naby starts — settling jobs a crash left running, resuming semantic search, refreshing the org's memory pages — only ran when naby was started as a server, never in the desktop app. It now runs on every start.

### ko

나비의 기억을 이제 문서처럼 읽고 관리할 수 있어요. 나에 대한 작은 위키처럼 정리되고, 바뀐 것은 이력에서 되돌릴 수 있어요.

**새로 생긴 것**

- **기억 문서.** 설정 → 기억 → 기억 문서에서 나비가 기억하는 것을 문서별로 볼 수 있어요. 사용자, 나비 작업 방식, 프로젝트마다 한 문서, 그리고 주제 문서가 있어요. 문서마다 기억(고정한 것이 먼저), 나비에게 남기는 메모, 모든 변경 이력이 보여요. 이력에서 어떤 변경이든 되돌릴 수 있고, 여러 건이 함께 바뀐 변경은 묶음 전체를 되돌리기 전에 한 번 더 물어봐요.
- **매번 읽는 요약.** 나비가 모든 대화에서 읽는 기억이 무엇인지 그대로 보여 줘요. 상한은 바꿀 수 있어요(기본은 요약 하나에 2,000토큰). 나머지 기억은 대화에 필요할 때 찾아서 써요.
- **Aside 기억 가져오기.** 이 컴퓨터에 Aside가 있으면 기억을 가져올지 한 번 물어보고, 나중에도 설정 → 기억 → 학습 설정에서 언제든 가져올 수 있어요. Aside가 아는 것은 바로 나비의 기억이 돼요. USER.md는 사용자에, MEMORY.md는 나비 작업 방식에, 프로젝트 문서는 그 프로젝트에 합쳐지고, 나머지는 주제 문서가 돼요. 나비가 이미 알던 것과 겹치는 내용은 백그라운드에서 합치고, 같은 내용이면 직접 하신 말이 남아요.
- **의미 검색(선택).** 설정 → 기억 → 학습 설정에서 켜면 단어가 아니라 뜻으로 기억을 찾아요. 작은 모델을 한 번 내려받고(약 165MB) 이 컴퓨터에서만 돌아요. 꺼짐·내려받는 중·준비됨·문제 있음 상태를 항상 보여 줘요.
- **Markdown으로 내보내기·들여오기.** 기억을 Markdown 파일 묶음(zip)으로 받아 어디서든 고치고 다시 들여올 수 있어요. 바뀌기 전에 변경을 하나하나 보여 주고, 적용할 것을 고를 수 있어요. 삭제는 처음에 체크가 꺼져 있어요.
- **대화 참가자 고정.** 세션의 "+" 목록이나 설정 → 나비 → 나비 대화 참가자에서 핀을 누르면, 그 참가자가 모든 세션에 들어가요. 다시 여는 세션에도요. 두 곳의 핀은 같은 설정이에요.

**나아진 것**

- **기억 탭을 다시 정리했어요.** 맨 위에 숫자 카드 네 개(확인할 것·기억·기억 문서·의미 검색), 그 아래 탭 다섯 개(개요·확인할 것·기억 문서·학습 설정·문체)가 있어요. 확인할 것이 있으면 그 탭이 먼저 열려요.
- **기억이 읽기 쉬워졌어요.** 긴 기억은 첫 문장을 머리줄로, 나머지를 짧은 목록으로 보여 줘요. 경로·주소·설정 이름은 코드 글꼴로, 날짜는 흐리게, 굵은 글씨는 별표 없이 굵게 보여요.
- **대화 참가자 추천이 앱 언어를 따르고**, 자주 맡기는 반복 작업 위주로 추천해요.

**고친 것**

- **앱을 켤 때 할 정리가 데스크톱 앱에서도 돌아요.** 갑자기 꺼져서 "실행 중"으로 남은 작업 정리, 의미 검색 다시 켜기, 조직 기억 문서 갱신처럼 나비를 켤 때 해야 하는 일이 서버로 켰을 때만 돌고 데스크톱 앱에서는 돌지 않았어요. 이제 켤 때마다 돌아요.

## 1.48.37 — 2026-12-03

### en

A conversation participant can now run on the Antigravity CLI: connect it once in Settings, then hand a participant work with @name.

**New**

- **Antigravity CLI participants.** Settings → AI providers → External agent connects the Antigravity CLI (\`agy\`) you installed and signed in to yourself. The card shows the install commands, how to sign in, the connection status and a connection test. In a participant's editor, set "Runs on" to Antigravity CLI and pick its model; that participant then answers with agy's own tools in the session's folder. Every write, command or read outside the folder that agy asks for follows the participant's permission level, and asks you on the approval card when it is outside it. agy is never naby's main engine.
- **The participant's model is shown.** An agy participant's name line shows the model it ran on, such as "agy · gemini-4-hydrogen-high".
- **A subagent's model stays after reopening.** The block of a delegated run already showed the model it ran on while it ran; it now still shows it when you reopen the session.

**Fixed**

- **Background work no longer fails on an old API key.** With Claude (subscription) as the engine and no provider chosen, memory tidying, the reply rewrite and hand-off summaries used the first saved API key — on one machine, an Azure endpoint that no longer exists, so they failed on every turn. They now run on the Claude subscription.

### ko

이제 대화 참가자를 Antigravity CLI로 실행할 수 있어요. 설정에서 한 번 연결해 두고, @이름으로 참가자에게 일을 맡기면 돼요.

**새로 생긴 것**

- **Antigravity CLI 참가자.** 설정 → AI 프로바이더 → 외부 에이전트에서, 직접 설치하고 로그인한 Antigravity CLI(\`agy\`)를 연결해요. 카드에서 설치 명령, 로그인 방법, 연결 상태, 연결 테스트를 볼 수 있어요. 참가자 편집기에서 실행기를 Antigravity CLI로 바꾸고 모델을 고르면, 그 참가자는 세션 폴더에서 agy의 도구로 일해요. agy가 파일 쓰기, 명령 실행, 폴더 밖 읽기를 요청하면 참가자의 권한 수준을 따르고, 수준 밖이면 승인 카드로 물어봐요. agy는 나비의 기본 엔진으로는 쓰지 않아요.
- **참가자가 쓴 모델이 보여요.** agy 참가자의 이름 옆에 "agy · gemini-4-hydrogen-high"처럼 모델이 표시돼요.
- **서브에이전트의 모델이 다시 열어도 남아요.** 위임한 작업 블록은 진행 중에 쓴 모델을 보여 줬는데, 이제 세션을 다시 열어도 계속 보여요.

**고친 것**

- **보조 작업이 오래된 API 키 때문에 실패하지 않아요.** 엔진이 Claude(구독)이고 프로바이더를 따로 고르지 않았을 때, 기억 정리·응답 재가공·인계 요약이 저장된 첫 번째 API 키로 갔어요. 어떤 컴퓨터에서는 이미 없어진 Azure 주소라 매번 실패했어요. 이제 Claude 구독으로 돌아요.

## 1.48.36 — 2026-12-02

### en

You can now attach any file or folder to a message: paste it from Finder or Explorer, drag it in, or pick it with the paperclip button.

**New**

- **Attach files and folders, not just images.** Copy a file in Finder or Explorer and paste it into the message box, drag it in, or click the paperclip button. It shows above the message box with its name and size, and × takes it off. Images still attach as before. Other files are not uploaded: naby is given the file's location on your computer and reads it itself, so large files and folders work too. A file in a temporary folder (a screenshot tool's file, for example) is copied into naby's folder first, so it is still there later.
- **naby can read the files you attach with any engine.** With an API-key engine, naby could only read files inside the open project. A file you attach is now readable in that session too — reading only, never changing it.
- **Attached files show in the conversation.** A sent message shows its files under the text. Editing the message or calling it back with ↑ brings the files back into the message box.

**Fixed**

- **Dragging a file in from Finder works right after naby starts.** The chat could not reach the app in the window opened at startup, so a dropped file's location was lost until the chat was reloaded.

### ko

이제 이미지뿐 아니라 어떤 파일이나 폴더도 메시지에 첨부할 수 있어요. Finder나 탐색기에서 복사해 붙여 넣거나, 끌어다 놓거나, 클립 버튼으로 고르면 돼요.

**새로 생긴 것**

- **이미지가 아닌 파일과 폴더도 첨부돼요.** Finder나 탐색기에서 파일을 복사해 입력창에 붙여 넣거나, 끌어다 놓거나, 클립 버튼을 누르세요. 입력창 위에 이름과 크기가 보이고 ×로 뺄 수 있어요. 이미지는 지금처럼 바로 첨부돼요. 그 밖의 파일은 올리지 않고, 내 컴퓨터에 있는 위치를 나비에게 알려 주면 나비가 직접 읽어요. 그래서 큰 파일이나 폴더도 첨부할 수 있어요. 임시 폴더에 있는 파일(스크린샷 도구가 만든 파일 등)은 나중에도 남아 있도록 나비 폴더로 먼저 복사해요.
- **어떤 엔진이든 첨부한 파일을 읽어요.** API 키 엔진에서는 열린 프로젝트 안의 파일만 읽을 수 있었어요. 이제 첨부한 파일은 그 세션에서 읽을 수 있어요. 읽기만 하고 고치지는 않아요.
- **보낸 메시지에 첨부 파일이 보여요.** 보낸 메시지에는 글 아래에 파일이 표시돼요. 메시지를 편집하거나 ↑로 다시 불러오면 첨부 파일도 입력창에 함께 돌아와요.

**고친 것**

- **나비를 막 실행한 뒤에도 Finder에서 끌어다 놓은 파일이 들어가요.** 시작할 때 열린 창에서는 채팅이 앱 기능에 닿지 못해, 채팅을 새로고침하기 전까지 끌어다 놓은 파일의 위치가 사라졌어요.

## 1.48.35 — 2026-12-01

### en

Closing a tab that holds a conversation now asks first, so a stray Cmd+W does not close a session you were working in.

**Improved**

- **A warning before closing a tab with work in its session.** If the tab's session has any conversation, whether you just used it or opened a past session in it, closing the tab with Cmd+W (Ctrl+W on Windows and Linux) or its × button first asks whether to close it. Closing the tab does not delete the session; you can open it again from the session list. "Cancel" is the default, so pressing Enter or Esc keeps the tab. An unsent message in the message box still shows its own warning, as before. Only a new session with nothing in it closes right away.

### ko

대화가 있는 탭을 닫으면 먼저 물어봐요. Cmd+W를 잘못 눌러 작업하던 세션이 닫히는 일이 없어져요.

**나아진 것**

- **작업한 내역이 있는 세션 탭을 닫기 전에 물어봐요.** 방금 대화한 세션이든 지난 세션을 연 탭이든, 대화가 하나라도 있으면 Cmd+W(Windows와 Linux는 Ctrl+W)나 탭의 × 버튼으로 닫을 때 먼저 확인창이 떠요. 탭을 닫아도 세션은 지워지지 않고 세션 목록에서 다시 열 수 있어요. 기본 선택은 "취소"라서 Enter나 Esc를 누르면 탭이 그대로 남아요. 입력창에 보내지 않은 메시지가 있으면 지금처럼 그 내용을 알리는 확인창이 떠요. 아무것도 하지 않은 새 세션만 바로 닫혀요.

## 1.48.34 — 2026-12-01

### en

When naby hands work to a participant right after using a tool, the participant now takes it.

**Fixed**

- **A hand-off written after a tool call now reaches the participant.** If naby said a line, used a tool, and then started a new message with \`@name\`, the participant never got a turn, although the message on screen began with \`@name\`. naby's messages in one turn were joined without a line break before the hand-off was read, so \`@name\` was no longer at the start of a line. Each message now starts on its own line. The same fix applies when a participant asks naby back with \`@naby\` after using a tool.

### ko

naby가 도구를 쓴 뒤 대화 참가자에게 일을 넘기면 이제 참가자가 그 일을 받아요.

**고친 것**

- **도구를 쓴 뒤에 넘긴 일이 참가자에게 전달돼요.** naby가 한 줄 말하고 도구를 쓴 다음 새 메시지를 \`@이름\`으로 시작하면, 화면에는 \`@이름\`이 맨 앞에 보이는데도 그 참가자는 차례를 받지 못했어요. 한 턴의 메시지를 줄바꿈 없이 이어붙인 뒤 넘길 대상을 찾아서, \`@이름\`이 줄 맨 앞이 아니게 됐기 때문이에요. 이제 메시지마다 새 줄에서 시작해요. 참가자가 도구를 쓴 뒤 \`@naby\`로 되묻는 경우도 같이 고쳐졌어요.

## 1.48.33 — 2026-11-30

### en

Closing a tab no longer throws away a message you are still writing.

**Improved**

- **A warning before closing a tab with an unsent message.** If the message box still holds text or an image you have not sent, closing the tab with Cmd+W (Ctrl+W on Windows and Linux) or its × button first asks whether to close it. "Keep writing" is the default, so pressing Enter or Esc keeps the tab and your message. A tab with an empty message box closes right away, as before.

### ko

작성 중인 메시지가 있는 탭을 실수로 닫아 내용을 잃는 일이 없어져요.

**나아진 것**

- **보내지 않은 메시지가 있으면 탭을 닫기 전에 물어봐요.** 입력창에 아직 보내지 않은 글이나 이미지가 있을 때 Cmd+W(Windows와 Linux는 Ctrl+W)나 탭의 × 버튼으로 닫으면 먼저 확인창이 떠요. 기본 선택은 "계속 쓰기"라서 Enter나 Esc를 누르면 탭과 메시지가 그대로 남아요. 입력창이 비어 있으면 지금처럼 바로 닫혀요.

## 1.48.32 — 2026-11-27

### en

Browser work given to @aside through naby now goes to Aside's own agent, as it does when you ask in the Aside browser.

**Improved**

- **Aside does the work with its own agent.** Work handed to @aside often came out worse than the same request made in the Aside browser. The model was driving pages itself with code instead of passing the task to Aside's agent, which knows your sites and remembers your context. naby, participants and subagents are now told to hand browser work to Aside's agent by default, with a full description of the request. They control pages directly only when they need to inspect the screen.

### ko

나비를 통해 @aside에게 맡긴 브라우저 일도 이제 Aside 브라우저에서 직접 시킬 때처럼 Aside 자체 에이전트가 처리해요.

**나아진 것**

- **Aside가 자체 에이전트로 일해요.** @aside에게 맡긴 일이 Aside 브라우저에서 직접 시킨 것보다 결과가 못한 경우가 많았어요. 모델이 Aside 에이전트에게 일을 넘기지 않고 코드로 화면을 직접 조작했기 때문이에요. Aside 에이전트는 사용자의 사이트와 맥락을 기억하고 있어요. 이제 나비, 참가자, 서브에이전트는 브라우저 일을 요청 내용을 다 담아 Aside 에이전트에게 넘기는 것을 기본으로 하고, 화면을 직접 살펴야 할 때만 직접 조작해요.

## 1.48.31 — 2026-11-26

### en

Work naby hands to a participant now always gets done, and your standing instructions hold in long chats.

**Improved**

- **No turn limit in a round.** A round no longer stops at 60 speeches or when the repetition check fires. The check now tells naby what looks repetitive, and naby decides whether to carry on or stop. You can still stop a round at any time with the stop button.

**Fixed**

- **A hand-off in naby's closing message went nowhere.** When a round was about to end and naby handed work to a participant in its closing message (for example "@aside please update the two pages"), nobody received it. Now a participant that naby addresses at the start of a line always takes the next turn, whatever kind of message naby was writing.
- **Your standing instructions faded in long chats.** The instructions you set in Settings sat only at the very start of a very long context. naby now gets a one-line reminder with each message, and the full text again every eight messages.
- **Participants and subagents did not get your standing instructions.** Participants such as @aside, delegated subagents, and the review loop's reviewers and fixers now receive the same instructions.

### ko

참가자에게 넘긴 일이 이제 실제로 이어지고, 긴 대화에서도 공통 지침을 지켜요.

**나아진 것**

- **라운드에 턴 제한이 없어요.** 발언이 60번이 되거나 반복 검사에 걸려도 라운드가 멈추지 않아요. 반복으로 보이는 점은 나비에게 알려 주고, 계속할지 멈출지는 나비가 정해요. 멈춤 버튼으로는 언제든 끝낼 수 있어요.

**고친 것**

- **나비의 마무리 발언에 적은 넘김이 사라졌어요.** 라운드가 끝나려 할 때 나비가 마무리 발언에서 참가자에게 일을 넘기면("@aside 두 페이지를 고쳐 주세요" 등) 아무도 받지 않았어요. 이제는 나비가 어떤 발언을 하든 줄 맨 앞에서 부른 참가자가 다음 차례를 받아요.
- **긴 대화에서 공통 지침을 잊었어요.** 설정에 적은 지침이 아주 긴 맥락의 맨 앞에만 있었어요. 이제 메시지마다 한 줄 알림을 붙이고, 8번째 메시지마다 지침 전문을 다시 붙여요.
- **참가자와 서브에이전트는 공통 지침을 받지 못했어요.** 이제 @aside 같은 참가자, 맡긴 서브에이전트, 리뷰 루프의 검토자와 수정자도 같은 지침을 받아요.

## 1.48.30 — 2026-11-19

### en

Reading earlier in a long chat no longer jumps when naby answers.

**Fixed**

- **The view jumped to old history.** If you had scrolled up a little to read while naby was answering, the moment the answer finished the view could jump far back, near the start of the conversation. When an answer ended, the app reloaded the whole conversation and put all of its older messages above what you were reading. It now reloads only what is already on screen, and if older messages are added above, you stay at the same place.
- **Less work when an answer ends.** In long conversations the whole history was fetched again after every answer. Now only the visible part is.

### ko

긴 대화에서 위쪽을 읽는 중에 나비가 답해도 화면이 튀지 않아요.

**고친 것**

- **화면이 옛 대화로 튀던 문제.** 나비가 답하는 동안 스크롤을 살짝 올려 읽고 있으면, 답이 끝나는 순간 화면이 대화 앞부분으로 크게 올라갈 수 있었어요. 답이 끝날 때 앱이 대화 전체를 다시 불러와 예전 메시지를 읽던 곳 위에 한꺼번에 넣었기 때문이에요. 이제는 화면에 있는 부분만 다시 불러오고, 위쪽에 메시지가 더해져도 읽던 자리를 그대로 지켜요.
- **답이 끝날 때 하는 일이 줄었어요.** 긴 대화에서는 답이 끝날 때마다 대화 전체를 다시 받아 왔어요. 이제는 화면에 보이는 부분만 받아 와요.

## 1.48.29 — 2026-11-16

### en

Reviewing and fixing several documents now runs as a background loop that knows when to stop, and replies after a participant are shorter.

**New**

- **Review loop.** When several files need checking against decisions or a standard, naby now hands the work to a review loop instead of running review, fix and review rounds itself. Reviewers only read; each fixer edits only its own file. If naby or you already have the findings or decisions, the loop starts by fixing them. It stops after two fix rounds. A problem that comes back after it was fixed is not fixed again: it comes to you as a decision. When the loop ends, naby reports in the same chat: what was fixed, what each fixer changed, the decisions for you and what is still open. In a test on real design documents, a loop finished in 12 minutes with its findings going down each round (37, 16, 5).

**Improved**

- **Shorter replies after a participant.** After @aside or another participant answers, naby no longer retells what you just read. It adds only what changes for you, a decision or the next step.
- **No extra round for a thank-you.** naby used to start some replies with "@aside, thank you…", which handed the turn back to @aside and made it run again just to say "OK". naby no longer opens a line with a participant's name unless it has a new task for them.

### ko

여러 문서를 검토하고 고치는 일이 언제 멈출지 아는 백그라운드 작업으로 돌고, 참가자 다음의 답이 짧아졌어요.

**새로 생긴 것**

- **검토·수정 반복 실행.** 여러 파일을 결정이나 기준에 맞춰 확인해야 할 때, 나비가 검토와 수정을 직접 되풀이하지 않고 검토·수정 반복 작업에 맡겨요. 검토하는 쪽은 읽기만 하고, 고치는 쪽은 맡은 파일 하나만 고쳐요. 나비나 사용자가 이미 찾은 문제나 결정이 있으면 고치는 일부터 시작해요. 고치기는 두 번까지만 하고, 고친 뒤 다시 나온 문제는 또 고치지 않고 사용자가 정할 일로 넘겨요. 끝나면 나비가 같은 대화에서 고친 것, 고치면서 바꾼 내용, 정하실 것, 남은 것을 알려 드려요. 실제 설계 문서로 시험했을 때 12분 만에 끝났고, 라운드마다 찾은 문제가 37건, 16건, 5건으로 줄었어요.

**나아진 것**

- **참가자 다음의 답이 짧아졌어요.** @aside 같은 참가자가 답한 뒤 나비가 방금 읽으신 내용을 다시 정리하지 않아요. 사용자에게 바뀌는 점, 정할 것, 다음 단계만 덧붙여요.
- **인사 때문에 한 번 더 돌지 않아요.** 나비가 "@aside 감사합니다…"로 답을 시작하면, 그 줄이 @aside에게 일을 다시 넘기는 것으로 처리되어 @aside가 "알겠습니다"라고 답하려고 한 번 더 돌았어요. 이제 나비는 새로 맡길 일이 있을 때만 참가자 이름으로 줄을 시작해요.

## 1.48.28 — 2026-11-13

### en

Replies keep their formatting.

**Fixed**

- **A whole reply shown as raw text.** When a finished reply contained a single symbol such as ▲ or │ anywhere, the entire reply turned into plain text with its markdown showing (\`##\`, \`**\`). Only a part that really is a drawing — a box diagram or a folder tree — is now shown as plain text, and the rest keeps its formatting.
- **Ranges struck through.** Writing a range like "12/13~15, 16~18" crossed out the text between the two \`~\` signs. A single \`~\` now stays as written; strikethrough needs two (\`~~like this~~\`).

### ko

답의 서식이 그대로 보여요.

**고친 것**

- **답 전체가 서식 없이 나오던 문제.** 다 끝난 답 어딘가에 ▲나 │ 같은 기호가 하나만 있어도, 답 전체가 \`##\`, \`**\` 같은 기호째 그대로 보였어요. 이제 박스 그림이나 폴더 트리처럼 정말 그림인 부분만 글자 그대로 보여 주고, 나머지는 서식대로 보여요.
- **범위에 취소선이 그어지던 문제.** "12/13~15, 16~18"처럼 범위를 쓰면 두 \`~\` 사이에 줄이 그어졌어요. 이제 \`~\` 하나는 그대로 두고, 취소선은 \`~~이렇게~~\` 두 개로 감쌌을 때만 그어요.

## 1.48.27 — 2026-11-13

### en

Long conversations, and conversations with participants, use much less of your Claude plan.

**Improved**

- **Conversations with participants continue instead of starting over.** Once a participant (such as @aside) had spoken in a chat, naby started a fresh backend session for every reply and sent the whole conversation again, at the highest price. Each speaker now continues its own session and receives only what is new: your message and what the others said since its last reply. In our measurements, re-sending the conversation accounted for more than half of all usage.
- **The instructions stay the same from turn to turn.** Memory, skills, organization hook output and a round's progress are chosen anew each turn. They used to be part of the instructions at the top, so any change there made the saved copy of the whole conversation unusable. They now travel with each message, and the conversation stays saved.
- **Choosing who answers is cheaper.** Picking the next speaker now always runs on Sonnet without tools, instead of on the chat's model with the full tool list.

### ko

긴 대화와 참가자가 있는 대화에서 Claude 요금제 사용량이 크게 줄어요.

**나아진 것**

- **참가자가 있는 대화도 이어서 진행해요.** 대화에 참가자(@aside 등)가 한 번이라도 말하면, 나비는 답할 때마다 새 세션을 열고 대화 전체를 가장 비싼 방식으로 다시 보냈어요. 이제 말하는 쪽마다 자기 세션을 이어 쓰고, 지난번 답 이후에 생긴 내용(내 메시지와 다른 참가자의 말)만 받아요. 측정해 보니 대화를 다시 보내는 데 전체 사용량의 절반 넘게 쓰이고 있었어요.
- **지시문이 턴마다 바뀌지 않아요.** 기억, 스킬, 조직 훅 결과, 라운드 진행 상황은 턴마다 새로 골라요. 이것들이 맨 앞의 지시문에 들어 있어서, 조금만 바뀌어도 저장해 둔 대화 전체를 다시 쓸 수 없었어요. 이제 이 내용은 메시지와 함께 보내고, 저장된 대화는 그대로 이어서 써요.
- **다음에 답할 사람을 고르는 비용이 줄었어요.** 이 판단은 이제 대화에 고른 모델과 전체 도구 목록 대신, 항상 Sonnet으로 도구 없이 해요.

## 1.48.26 — 2026-11-12

### en

A chat no longer gets stuck "thinking" when one connected tool server stops answering.

**Improved**

- **Faster start.** MCP servers now connect at the same time instead of one by one, so a message starts sooner when several are connected.

**Fixed**

- **Stuck before answering.** Before every message, naby connects to your MCP servers (Atlassian, Figma and others) one after another, with no time limit. If one of them accepted the connection and then went quiet, the message waited forever and the answer never started. Each server now has 20 seconds (30 for local ones). A server that does not answer in time is skipped for that message, and the rest continue.

### ko

연결된 도구 서버 하나가 응답하지 않아도 대화가 "생각 중"에서 멈추지 않아요.

**나아진 것**

- **더 빨리 시작해요.** MCP 서버를 하나씩 차례로 연결하던 것을 한꺼번에 연결해요. 여러 개를 연결해 두었을 때 메시지가 더 빨리 시작돼요.

**고친 것**

- **답하기 전에 멈추던 문제.** 나비는 메시지를 보낼 때마다 MCP 서버(Atlassian, Figma 등)에 차례로 연결하는데, 시간 제한이 없었어요. 그래서 한 서버가 연결만 받고 응답하지 않으면 메시지가 끝없이 기다리고 답이 시작되지 않았어요. 이제 서버마다 20초(내 컴퓨터에서 도는 서버는 30초)를 기다리고, 그 안에 응답하지 않는 서버는 그 메시지에서만 빼고 나머지로 진행해요.

## 1.48.25 — 2026-11-12

### en

Naby uses far fewer tokens on long conversations and on work done in the background.

**Improved**

- **Conversations continue instead of starting over.** Each message used to send the whole conversation again. Naby now continues the same Claude session and sends only your new message, so most of the earlier conversation is read from cache.
- **Subagent work stays out of the main conversation.** What a subagent read and did along the way is no longer sent again on every later message. Its final result still is. Long tool results from earlier messages are shortened when they are sent again.
- **Skills are sent once.** When you start a message with a skill such as /report-writer, its full instructions go with that message only. Later messages carry just what you typed.
- **Lighter background work.** Rewrites, summaries and other background calls now run on Sonnet without tool definitions, which makes each one many times smaller. A long answer is only rewritten when something is actually off, such as the wrong language.

### ko

긴 대화와 백그라운드 작업에서 나비가 쓰는 토큰이 크게 줄었어요.

**나아진 것**

- **대화를 처음부터 다시 보내지 않아요.** 지금까지는 메시지를 보낼 때마다 대화 전체를 다시 보냈어요. 이제 같은 Claude 세션을 이어 쓰면서 새 메시지만 보내고, 앞의 대화는 대부분 캐시에서 읽어요.
- **서브에이전트 작업이 대화에 다시 실리지 않아요.** 서브에이전트가 중간에 읽고 한 일은 이후 메시지마다 다시 보내지 않아요. 최종 결과는 그대로 보내요. 앞 메시지의 긴 도구 결과도 다시 보낼 때는 줄여서 보내요.
- **스킬 본문은 한 번만 보내요.** /report-writer처럼 스킬로 시작한 메시지는 그 메시지에만 스킬 전체 지침을 붙여요. 이후 메시지에는 직접 입력한 내용만 실려요.
- **백그라운드 작업이 가벼워졌어요.** 다시 쓰기, 요약 같은 백그라운드 호출은 이제 도구 정의 없이 Sonnet으로 처리해서 한 번에 드는 양이 훨씬 적어요. 긴 답변은 언어가 다르게 나왔을 때처럼 실제로 어긋난 점이 있을 때만 다시 써요.

## 1.48.24 — 2026-11-12

### en

The usage bar keeps up with what you actually use, and each chat now keeps its own model.

**Improved**

- **Usage updates within a minute.** The 5-hour and 7-day usage used to refresh only every 15 minutes, so a heavy turn did not show up for a long time. It now refreshes within a minute, and pauses while the window is hidden.
- **Refresh usage on hover or click.** Hovering over the usage takes a quick look; clicking it fetches a fresh reading right away. The clock icon spins while it works.

**Fixed**

- **Each chat keeps its own model.** Picking a model in one chat used to change it in every chat. A model is now kept per chat. A new chat starts from the last model you picked.

### ko

사용량 표시가 실제 사용을 금방 따라오고, 대화마다 모델을 따로 고를 수 있어요.

**나아진 것**

- **사용량이 1분 안에 반영돼요.** 5시간·7일 사용량은 15분마다만 새로 고쳐져서, 많이 쓴 뒤에도 한참 동안 숫자가 그대로였어요. 이제 1분 안에 반영되고, 창이 가려져 있을 때는 쉬어요.
- **마우스를 올리거나 클릭하면 바로 갱신돼요.** 사용량에 마우스를 올리면 가볍게 다시 확인하고, 클릭하면 바로 새로 받아 와요. 받아 오는 동안 시계 아이콘이 돌아요.

**고친 것**

- **대화마다 모델이 따로 유지돼요.** 한 대화에서 모델을 바꾸면 모든 대화의 모델이 같이 바뀌었어요. 이제 대화마다 모델이 따로 유지되고, 새 대화는 마지막으로 고른 모델로 시작해요.

## 1.48.23 — 2026-11-12

### en

Instructions you write once now apply to every session, and every bubble in a reply shows its time. A new chat can also be renamed and given participants before the first message.

**New**

- **Instructions for every session.** Settings → Naby has a new box at the top. What you write there is read on every turn, in every project and every session — language, tone, how to report, what to check first. It does not lift permissions or switches you turned off.
- **A time under every bubble.** The bubbles in the middle of a reply now show the time they were written. The last bubble keeps the total time and the finish time as before. Replies from before this update have no saved time, so their middle bubbles show none.

**Fixed**

- **Renaming a new chat.** Renaming a tab that had no messages yet snapped back to the generated name. The name now sticks and is saved once the conversation starts.
- **Adding participants to a new chat.** The participant menu said to send a first message first. You can now add participants right away, and they take part from the first message.

### ko

한 번 적어 둔 지침이 모든 세션에 적용되고, 답변 중간 말풍선에도 시간이 붙어요. 새 대화에서도 첫 메시지 전에 이름을 바꾸고 참가자를 추가할 수 있어요.

**새로 생긴 것**

- **모든 세션에 적용할 지침.** 설정 → 나비 탭 맨 위에 입력 칸이 생겼어요. 여기 적은 내용은 모든 프로젝트, 모든 세션에서 나비가 매번 읽어요. 언어, 말투, 보고 방식, 먼저 확인할 것처럼 매번 반복하던 말을 적어 두면 돼요. 권한이나 꺼 둔 스위치를 풀지는 않아요.
- **말풍선마다 시간 표시.** 답변 중간의 말풍선에도 그 말풍선을 쓴 시각이 붙어요. 마지막 말풍선의 총 걸린 시간과 끝난 시각은 그대로예요. 이번 업데이트 전의 답변은 시각이 저장돼 있지 않아서 중간 말풍선에 시간이 나오지 않아요.

**고친 것**

- **새 대화 이름 바꾸기.** 아직 대화가 없는 탭의 이름을 바꾸면 원래 이름으로 돌아갔어요. 이제 바꾼 이름이 그대로 남고, 대화를 시작하면 저장돼요.
- **새 대화에 참가자 추가.** 참가자 메뉴가 "첫 메시지를 보낸 뒤에 참가자를 추가할 수 있어요"라며 막았어요. 이제 바로 추가할 수 있고, 첫 메시지부터 참가자가 함께해요.

## 1.48.22 — 2026-11-11

### en

Atlassian sign-in no longer gets stuck on "failed to retrieve client", and the old tool name warning knows about v2.

**Fixed**

- **Atlassian sign-in page error.** For some people, the Atlassian sign-in page said it could not identify the app ("failed to retrieve client"), and signing in again showed the same page. naby now registers itself again on every sign-in instead of reusing a registration Atlassian may have dropped.
- **Old Atlassian tool name warning.** After the move to v2, rules and skills that still named v1 tools (such as getConfluencePage) got no warning, and the warning gave a v1 name as the new example. It now checks against the server you are connected to and shows the v2 name where there is a direct one (getConfluencePage → getConfluenceContent).

### ko

Atlassian 로그인이 "failed to retrieve client"에서 막히지 않고, 이전 도구 이름 경고도 v2에 맞춰졌어요.

**고친 것**

- **Atlassian 로그인 화면 오류.** 일부 사용자에게 Atlassian 로그인 화면이 "액세스를 요청하는 앱을 식별할 수 없습니다(failed to retrieve client)"라고 나왔고, 다시 로그인해도 같은 화면이었어요. 이제 로그인할 때마다 나비를 새로 등록해서, Atlassian이 지운 예전 등록을 다시 쓰지 않아요.
- **Atlassian 이전 도구 이름 경고.** v2로 옮긴 뒤 규칙이나 스킬에 v1 도구 이름(getConfluencePage 등)이 남아 있어도 경고가 없었고, 경고 문구는 오히려 v1 이름을 새 이름 예로 들었어요. 이제 연결된 서버 기준으로 확인하고, 바로 바뀐 이름이 있으면 v2 이름을 함께 보여 줘요(getConfluencePage → getConfluenceContent).

## 1.48.21 — 2026-11-11

### en

Atlassian v2 sign-in now works.

**Fixed**

- **Atlassian v2 connection test.** After signing in, the test said to sign in again. naby now recognizes the v2 tool names and reads the full tool list, which v2 sends in pages.
- **Sign-in tokens kept out of the activity log.** The Atlassian sign-in record was written to the activity log as-is. It is now hidden, and lines already written are cleaned up once when naby starts.

### ko

Atlassian v2 로그인이 제대로 돼요.

**고친 것**

- **Atlassian v2 연결 테스트.** 로그인한 뒤 테스트하면 다시 로그인하라고 나왔어요. 이제 v2의 도구 이름을 알아보고, v2가 여러 번에 나눠 보내는 도구 목록을 끝까지 읽어요.
- **활동 로그에 로그인 토큰이 남지 않아요.** Atlassian 로그인 정보가 활동 로그에 그대로 적히고 있었어요. 이제 가려서 적고, 이미 적힌 줄은 나비를 시작할 때 한 번 지워요.

## 1.48.20 — 2026-11-11

### en

naby now follows the MCP addresses the org harness sets, and pinned memories no longer fill up the memory settings.

**Improved**

- **Pinned memories open in their own window.** Settings → Memory now shows a "Pinned memory (N)" button next to "View all" instead of listing every pinned memory on the page. You can still edit or unpin each one there.

**Fixed**

- **Atlassian follows the org harness.** When the org harness changes a server address (harness 0.11.1 moved Atlassian to v2), naby now switches to it too. Atlassian asks you to sign in once more after the switch.

### ko

조직 하네스가 정한 MCP 주소를 나비가 따라가요. 고정 기억도 기억 설정 화면을 가득 채우지 않아요.

**나아진 것**

- **고정 기억은 따로 열어 봐요.** 설정 → 기억에서 고정 기억을 화면에 모두 늘어놓지 않고, "전체보기" 옆 "고정 기억 보기 (N)" 버튼으로 열어요. 열린 창에서 기억마다 편집하거나 고정을 풀 수 있어요.

**고친 것**

- **Atlassian이 조직 하네스 주소를 따라가요.** 조직 하네스에서 서버 주소가 바뀌면(하네스 0.11.1에서 Atlassian이 v2로 바뀌었어요) 나비도 같은 주소로 바꿔요. 바뀐 뒤 Atlassian 로그인을 한 번 다시 해야 해요.

## 1.48.19 — 2026-11-10

### en

naby now supports Claude Fable 5.2.

**Improved**

- **Claude Fable 5.2.** The Claude Agent SDK is updated. When naby picks Fable, it now takes the newest version the model list offers, and token stats price Fable 5.2 correctly.

### ko

나비가 Claude Fable 5.2를 지원해요.

**나아진 것**

- **Claude Fable 5.2.** Claude Agent SDK를 업데이트했어요. 나비가 Fable을 고를 때 모델 목록에서 가장 새 버전을 고르고, 토큰 통계도 Fable 5.2 가격으로 계산해요.

## 1.48.18 — 2026-11-10

### en

naby now remembers like a person: recent things fade unless they come up again, and what you stress stays.

**New**

- **Short-term, long-term and pinned memories.** A new memory starts as recent. It becomes long-term when you said it yourself or it comes up again on another day. Things you stress in three different chats, or ask naby to always remember, become pinned and are used in every answer.
- **Memories have a lifespan.** Recent memories are archived after 14 days unless they come back. Long-term ones are archived after 90 days unused (up to a year for often-used ones). Archived memories can be restored for 30 days, then they are deleted. Nothing is archived for the first 30 days after this update.
- **Memory work runs on its own.** Reviewing, tidying and summarizing memories now happen in a separate background process, so they don't slow down your chats. Settings → Memory shows what it is doing.
- **Times under chat bubbles.** Each question shows when you sent it, and each answer shows how long it took and when it finished (HH:MM:SS).

### ko

나비가 사람처럼 기억해요. 다시 나오지 않는 최근 기억은 흐려지고, 강조한 것은 남아요.

**새로 생긴 것**

- **최근 기억, 기억, 고정 기억.** 새 기억은 최근 기억으로 시작해요. 직접 말했거나 다른 날 다시 나오면 기억으로 남아요. 서로 다른 대화 세 곳에서 강조했거나 "항상 기억해"라고 하면 고정 기억이 되고, 모든 답변에 쓰여요.
- **기억에 수명이 생겼어요.** 최근 기억은 14일 안에 다시 나오지 않으면 보관돼요. 기억은 90일 동안 안 쓰이면 보관되고, 자주 쓰인 기억은 최대 1년까지 가요. 보관된 기억은 30일 동안 되살릴 수 있고 그 뒤 지워져요. 업데이트 후 30일 동안은 보관하지 않아요.
- **기억 작업이 따로 돌아요.** 기억 검수, 정리, 요약을 별도 백그라운드 프로세스에서 해서 대화를 느리게 하지 않아요. 설정 → 기억에서 무슨 작업을 하는지 볼 수 있어요.
- **말풍선 아래에 시각이 보여요.** 질문에는 보낸 시각이, 답변에는 걸린 시간과 끝난 시각이 나와요(HH:MM:SS).

## 1.48.17 — 2026-11-09

### en

naby now supports Claude Sonnet 5.5 and Haiku 5.5.

**Improved**

- **New Claude models.** The Claude Agent SDK is updated, so the Sonnet and Haiku options can use Sonnet 5.5 and Haiku 5.5. Token stats and context sizes know both models.

### ko

나비가 Claude Sonnet 5.5와 Haiku 5.5를 지원해요.

**나아진 것**

- **새 Claude 모델을 쓸 수 있어요.** Claude Agent SDK를 업데이트해서 Sonnet과 Haiku 선택지에서 Sonnet 5.5와 Haiku 5.5를 쓸 수 있어요. 토큰 통계와 컨텍스트 크기도 두 모델에 맞췄어요.

## 1.48.16 — 2026-11-09

### en

Settings → Memory is easier to read.

**Improved**

- **Recently learned moved to a popup.** The long list no longer fills the Memory page. Open it with "Recently learned" next to the browse buttons when you want to check or undo something.

### ko

설정 → 기억 화면이 읽기 편해졌어요.

**나아진 것**

- **"최근 배운 것"을 팝업으로 옮겼어요.** 긴 목록이 기억 화면을 차지하지 않아요. 확인하거나 되돌리고 싶을 때 "전체 보기" 옆의 "최근 배운 것 보기"로 열어요.

## 1.48.15 — 2026-11-09

### en

Conflicting memories no longer pile up as questions, and long memories are now easy to read.

**Improved**

- **Long memories are summarized.** A memory over three lines shows as one short line in the chat and in Settings → Memory. "Show original" opens the full text in Needs your check and the memory browser.

**Changed**

- **The newer memory wins.** When two memories disagree, naby keeps the newer one without asking. Questions already waiting are settled the same way. Anything replaced stays in Settings → Memory, where you can undo it.

Memories from web pages or other outside content still wait for your confirmation, and they are not summarized.

### ko

기억 상충이 질문으로 쌓이지 않고, 긴 기억도 읽기 쉬워졌어요.

**나아진 것**

- **긴 기억은 요약해서 보여 줘요.** 3줄이 넘는 기억은 채팅과 설정 → 기억에서 한 줄 요약으로 보여요. "확인이 필요한 것"과 기억 탐색에서는 "원문 보기"로 전체를 볼 수 있어요.

**달라진 것**

- **새 기억이 옛 기억을 덮어요.** 기억 둘이 어긋나면 묻지 않고 새 기억을 남겨요. 기다리던 질문도 같은 규칙으로 정리돼요. 밀려난 기억은 설정 → 기억에 남아 있어서 되돌릴 수 있어요.

웹 페이지 같은 외부 내용에서 배운 기억은 지금처럼 확인을 받고, 요약하지 않아요.

## 1.48.14 — 2026-11-09

### en

naby now uses what it learns right away, without asking you to confirm each memory.

**New**

- **Memories apply on their own.** Tell naby to remember something and the chat shows "Remembered · Undo". After a quick background check by your session's model, it's in use from the next turn.
- **Tidies itself.** naby compares what it remembers by meaning, folds duplicates together, and replaces outdated facts. Nothing is deleted: anything it changes can be restored in Settings → Memory.
- **See it working.** Answers that drew on memory show "N memories used"; click to see which ones.
- **Asks only when it really can't tell.** If two memories truly disagree, a small panel in the corner asks which to keep, at most about once a day, and never interrupts your typing.

**Improved**

- **Settings → Memory is now a record.** "Needs your check" and "Recently learned" sit on top, each line can be undone, and you can see the words a memory came from. "Use what naby learns right away" turns all of this off.

Memories learned from web pages or other outside content still wait for your confirmation.

### ko

나비가 배운 것을 기억마다 확인받지 않고 바로 써요.

**새로 생긴 것**

- **기억이 바로 적용돼요.** 나비에게 기억하라고 하면 채팅에 "기억했어요 · 취소"가 보여요. 세션 모델이 백그라운드에서 한 번 검수한 뒤 다음 턴부터 쓰여요.
- **기억을 스스로 정리해요.** 뜻으로 비교해서 중복을 합치고 낡은 내용을 바꿔요. 지우지는 않아서 설정 → 기억에서 되돌릴 수 있어요.
- **반영되는 걸 볼 수 있어요.** 기억을 쓴 답변 아래에 "기억 N개 반영"이 나오고, 누르면 어떤 기억인지 보여요.
- **정말 애매할 때만 물어요.** 기억 둘이 실제로 어긋나면 화면 구석의 작은 패널로 어느 쪽을 남길지 물어요. 하루 한 번 정도만 뜨고, 입력을 방해하지 않아요.

**나아진 것**

- **설정 → 기억이 기록 화면이 됐어요.** 맨 위에 "확인이 필요한 것"과 "최근 배운 것"이 있고, 줄마다 되돌릴 수 있어요. 기억의 근거가 된 말도 볼 수 있어요. "배운 것을 바로 쓰기"를 끄면 예전처럼 동작해요.

웹 페이지 같은 외부 내용에서 배운 것은 지금처럼 확인을 받아요.

## 1.48.13 — 2026-11-05

### en

Ask another project by its sidebar number — "tell 3 to do this" — and naby finds the right tab, or opens a new chat there.

**New**

- **Call projects by number.** Say "3" to mean number 3 in your current group, or "RMS 3" for another group. naby resolves the number from the sidebar as you see it, and the approval card shows the number and name so you can check.
- **No open tab? naby opens a chat.** If the project has no open tab, naby starts a new chat in that project (after your approval) and sends the request there. It appears in that project's session list with a running dot, and the answer comes back to you. If the project has several tabs, naby asks which one.

**Improved**

- **Sidebar numbers start at 1 in each group.** Numbers used to jump (3, 5, 7) inside a group; now each group, and the ungrouped area, counts from 1.
- **Your sidebar order survives a restart.** The order you drag projects into is kept when the app reopens.

### ko

사이드바 번호로 다른 프로젝트에 일을 시킬 수 있어요. "3번한테 이거 해 달라고 해 줘"라고 하면 나비가 맞는 탭을 찾거나 새 대화를 열어요.

**새로 생긴 것**

- **번호로 프로젝트 부르기.** "3번"은 지금 그룹의 3번이고, 다른 그룹은 "RMS 3번"처럼 말하면 돼요. 번호는 화면에 보이는 사이드바 그대로 풀고, 승인 카드에 번호와 이름이 같이 나와서 맞는지 확인할 수 있어요.
- **열린 탭이 없으면 새 대화를 열어요.** 그 프로젝트에 열린 탭이 없으면, 승인을 받은 뒤 나비가 그 프로젝트에 새 대화를 열고 요청을 보내요. 새 대화는 그 프로젝트 세션 목록에 진행 표시와 함께 나타나고, 답은 지금 대화로 돌아와요. 탭이 여러 개면 어느 탭인지 물어봐요.

**나아진 것**

- **사이드바 번호가 그룹마다 1부터 시작해요.** 그룹 안에서 3, 5, 7처럼 건너뛰던 번호가 그룹마다, 그리고 그룹 없는 영역도 1부터 차례로 매겨져요.
- **사이드바 순서가 다시 켜도 남아요.** 끌어서 정한 프로젝트 순서를 앱을 다시 열어도 그대로 보여 줘요.

## 1.48.12 — 2026-11-03

### en

naby can now look at other projects in your sidebar — with your approval each time, or once for good.

**New**

- **Context from other projects.** In a project's chat, naby can read another project's files and git history (read-only) or ask that project's open tab a question. Projects in the same sidebar group are known to naby by name, so it can reach for them when your question needs it.
- **You approve every access.** The first time naby wants another project's content, a card asks: Allow once, Always allow, or Decline. Always allow is remembered per project pair and direction.
- **Manage permanent approvals in Settings.** Under "Look into other projects", the pairs you've always allowed are listed, and you can remove any of them. You can also turn the whole feature off there.
- **Nothing is written to another project.** Its content is labelled with where it came from and stays in the current chat; project memories stay separate.

### ko

나비가 사이드바의 다른 프로젝트를 참고할 수 있어요. 매번 승인하거나, 한 번 영구로 허용하면 돼요.

**새로 생긴 것**

- **다른 프로젝트 컨텍스트.** 프로젝트 대화에서 나비가 다른 프로젝트의 파일과 git 기록을 읽기 전용으로 보거나, 그 프로젝트의 열린 탭에 물어볼 수 있어요. 같은 사이드바 그룹의 프로젝트는 나비가 이름을 알고 있어서, 질문에 필요하면 먼저 찾아봐요.
- **접근할 때마다 승인.** 나비가 다른 프로젝트의 내용을 가져오려 하면 카드가 떠요. 이번만 허용, 항상 허용, 거절 중에서 고르면 돼요. 항상 허용은 프로젝트 쌍과 방향별로 기억해요.
- **설정에서 영구 허용 관리.** "다른 프로젝트 보기" 아래에 항상 허용한 프로젝트 쌍이 나오고, 하나씩 지울 수 있어요. 기능 전체를 끌 수도 있어요.
- **다른 프로젝트에는 쓰지 않아요.** 가져온 내용에는 출처 프로젝트가 붙고 지금 대화 안에서만 쓰여요. 프로젝트 기억도 섞이지 않아요.

## 1.48.11 — 2026-11-03

### en

Settings opens with Cmd+, and an expired Claude sign-in now tells you exactly how to sign back in.

**New**

- **Cmd+, opens Settings.** On macOS it's under the naby menu as Settings…; on Windows and Linux, Ctrl+, does the same. It works wherever you are in the app.

**Improved**

- **Expired Claude sign-in, step by step.** When a turn fails because your Claude sign-in expired, the notice lists what to do: open the Claude chip, log out, log in again in the browser, then press Send again. The Claude chip glows so you can find it, and inside its menu the item to press next is outlined. Each step gets a check mark as you finish it.

**Fixed**

- "OAuth session expired" errors are now recognised as an expired sign-in instead of showing raw English, and the error no longer appears as naby's reply.
- The failure notice no longer points to "Details" when there is no Details button.

### ko

Cmd+,로 설정을 열 수 있고, Claude 로그인이 만료되면 다시 로그인하는 방법을 차례로 알려 줘요.

**새로 생긴 것**

- **Cmd+,로 설정 열기.** macOS에서는 naby 메뉴의 Settings…에 있고, Windows와 Linux에서는 Ctrl+,로 열려요. 앱 어디에 있든 동작해요.

**나아진 것**

- **Claude 로그인 만료 안내.** Claude 로그인이 만료돼 답하지 못하면, 알림에 할 일을 순서대로 보여 줘요. Claude 칩을 누르고, 로그아웃하고, 브라우저에서 다시 로그인한 뒤, 다시 보내기를 누르면 돼요. 찾기 쉽게 Claude 칩이 반짝이고, 칩 메뉴에서는 지금 눌러야 할 항목에 테두리가 생겨요. 단계를 마칠 때마다 체크 표시가 붙어요.

**고친 것**

- "OAuth session expired" 오류를 로그인 만료로 알아봐요. 영어 원문이 그대로 나오거나 나비의 답처럼 말풍선에 남지 않아요.
- "자세히" 버튼이 없을 때 "자세히에서 볼 수 있다"는 안내가 나오지 않아요.

## 1.48.10 — 2026-11-02

### en

You can now give a project its own name in the sidebar.

**New**

- **Rename a project.** Double-click a project's name in the sidebar, or right-click it → Rename. Only the name naby shows changes; the folder on disk stays as it is, and hovering still shows the full path. Clear the name, or choose "Use folder name", to go back. Telegram messages use the new name too.

### ko

사이드바에서 프로젝트 이름을 원하는 대로 바꿀 수 있어요.

**새로 생긴 것**

- **프로젝트 이름 바꾸기.** 사이드바에서 프로젝트 이름을 더블클릭하거나, 우클릭 → 이름 변경을 누르세요. naby에 보이는 이름만 바뀌고 디스크의 폴더 이름은 그대로예요. 마우스를 올리면 전체 경로도 계속 보여요. 이름을 비우거나 "원래 이름으로"를 고르면 폴더 이름으로 돌아가요. 텔레그램 알림에도 바꾼 이름이 나와요.

## 1.48.9 — 2026-10-30

### en

Clearing a tab can now keep the gist, and renamed tabs show their new name everywhere.

**New**

- **Clear context asks first.** Right-click a tab → Clear context now offers "Keep a summary and clear" (the default) or "Clear all". Keeping a summary carries the decisions, work in progress and open questions into a fresh conversation in the same tab, like "Continue in a new tab" without the new tab.

**Fixed**

- **Renamed tabs update the sidebar.** A tab's new name now shows in the project list in the sidebar right away, not only in Recent sessions.

### ko

탭을 지울 때 요점을 남길 수 있고, 바꾼 탭 이름이 사이드바에도 바로 보여요.

**새로 생긴 것**

- **컨텍스트 지우기 전에 물어봐요.** 탭 우클릭 → 컨텍스트 지우기를 누르면 "요약 남기고 지우기"(기본)와 "모두 지우기" 중에서 고를 수 있어요. 요약을 남기면 결정, 진행 중인 일, 열린 질문을 정리해 같은 탭의 새 대화로 이어 줘요. "새 탭에서 이어가기"와 같지만 새 탭을 열지 않아요.

**고친 것**

- **바꾼 탭 이름이 사이드바에 반영돼요.** 탭 이름을 바꾸면 최근 세션뿐 아니라 사이드바의 프로젝트 목록에도 바로 보여요.

## 1.48.8 — 2026-10-30

### en

When something is blocked or fails, naby and the app now say why and what to change.

**Improved**

- **Read-only turns name the switch.** If "Plan mode" is checked or "Allow changes" is off, naby knows it from the start and tells you which one to change instead of trying and failing.
- **Clearer refusals for naby.** A blocked tool now says what blocked it and where to change it: a rule in Settings → Permissions, an approval nobody answered, a participant set to read-only, a path outside the project folder, a company harness rule, or a confirmed memory.
- **Errors you can act on.** "Request failed" and raw English errors are replaced with what happened and what to do: no AI set up, Claude sign-in expired, usage limit reached, API key rejected, the reply stopped midway.
- The "Allow changes" off state now reads just "read-only".

### ko

무언가 막히거나 실패하면, 나비와 앱이 이유와 바꿀 곳을 알려 줘요.

**나아진 것**

- **읽기 전용인 이유를 알려 줘요.** "플랜 모드"가 체크돼 있거나 "변경 허용"이 꺼져 있으면, 나비가 처음부터 알고 어떤 스위치를 바꾸면 되는지 안내해요. 고치려다 막히고 이유를 모르는 일이 없어요.
- **나비가 받는 거절 이유가 분명해졌어요.** 설정 → 권한의 규칙, 아무도 답하지 않은 승인 요청, 읽기 전용으로 설정된 참가자, 프로젝트 폴더 밖 경로, 회사 하네스 규칙, 확정된 기억처럼 무엇이 막았고 어디서 바꾸는지 알려 줘요.
- **오류에 할 일이 같이 나와요.** "요청 실패"나 영어 원문 대신, AI가 설정되지 않음, Claude 로그인 만료, 사용 한도 도달, API 키 거부, 응답이 중간에 끊김처럼 무슨 일인지와 할 일을 보여 줘요.
- "변경 허용"을 끈 상태 표시가 "읽기 전용"으로 바뀌었어요.

## 1.48.7 — 2026-10-29

### en

A queued message now shows up the moment it is sent.

**Fixed**

- **Queued messages no longer vanish.** When naby finished and sent your queued message, the message and naby's reply could stay hidden until that reply ended, with "system/status" lines in their place. They now appear right away.

### ko

대기열에 넣은 메시지가 보내지는 즉시 보여요.

**고친 것**

- **대기열 메시지가 사라지지 않아요.** 나비가 답을 마치고 넣어 둔 메시지를 보낼 때, 그 메시지와 나비의 답이 끝날 때까지 안 보이고 "system/status" 줄만 보이던 문제를 고쳤어요. 이제 바로 보여요.

## 1.48.6 — 2026-10-29

### en

naby now always has the last word in a conversation with participants.

**Improved**

- **naby closes every round.** When a participant spoke last — it finished, a repeat was detected, or its turn failed — naby adds a short wrap-up: where things stand, what is still open, and what you can do next. The wrap-up never hands the turn to anyone.
- **A cleaner composer.** The "… is speaking · speech n" strip above the input is gone. The thinking bubble already shows who is working, for how long, and the Stop button.

### ko

참가자가 있는 대화도 이제 항상 나비가 마무리해요.

**나아진 것**

- **대화의 마지막은 나비가 정리해요.** 참가자가 마지막으로 말한 채 끝나면(답을 마쳤거나, 반복이 감지됐거나, 참가자 응답이 실패한 경우) 나비가 지금 어디까지 했는지, 남은 일, 다음에 할 일을 짧게 정리해요. 이 정리 발언은 다른 참가자에게 일을 넘기지 않아요.
- **입력창 위가 깔끔해졌어요.** "○○ 말하는 중 · 발언 n" 줄을 없앴어요. 누가 얼마나 일하는지와 중단 버튼은 생각 중 말풍선에서 볼 수 있어요.

## 1.48.5 — 2026-10-29

### en

You can send your next question while naby is still thinking.

**New**

- **Queue messages while naby is thinking.** Press Enter during a reply and the message waits in a "Sending next" card above the composer, then goes out by itself when naby finishes. Several queued messages are sent together as one.
  - Each card has Edit (back into the composer) and Delete.
  - If you stop the reply or it ends with an error, nothing is sent; the queued text comes back into the composer so you can check it first.

### ko

나비가 생각하는 중에도 다음 질문을 미리 넣어 둘 수 있어요.

**새로 생긴 것**

- **생각하는 중에 보낸 메시지는 대기열에 들어가요.** 나비가 답하는 중에 Enter를 누르면 입력칸 위에 "보낼 예정" 카드로 기다렸다가, 나비가 답을 마치면 자동으로 보내져요. 여러 개를 넣으면 하나로 합쳐 한 번에 보내요.
  - 카드마다 수정(입력칸으로 되돌리기)과 삭제 버튼이 있어요.
  - 답을 중단하거나 오류로 끝나면 보내지 않고, 넣어 둔 내용을 입력칸으로 되돌려요. 확인한 뒤 직접 보내면 돼요.

## 1.48.4 — 2026-10-29

### en

naby and participants can keep working together as long as the job needs, and CIC follows the service to its new address.

**Improved**

- **No more fixed limits on how long naby and participants work together.** The 6-speech and 3-round-trip limits are gone, so a long hand-off chain (naby asks @aside, checks the result, asks for the next step) no longer stops halfway.
  - Instead naby keeps a record of each step and stops on its own only when the conversation is going in circles, for example the same request sent again or only thank-yous going back and forth. The chat says why: "Stopped automatically because the conversation was repeating."
  - As a last safety net, a single message stops at 60 speeches.
  - The two limit settings are removed from Settings.

**Fixed**

- **CIC moved to https://cic.altimedia.com.** The old address now returns an error, so CIC searches stopped working. naby now connects to the new address, and an existing CIC connection is switched over automatically when naby starts — your token stays, nothing to re-enter.
  - If you had set a different CIC address yourself, it is left as it is.
- **Korean particles after names read naturally.** Messages such as "앱스토어 심사 담당가 생각하는 중" now pick the right particle for the name ("담당이").

### ko

나비와 참가자가 일이 끝날 때까지 이어서 일하고, CIC는 새 주소로 연결돼요.

**나아진 것**

- **나비와 참가자가 함께 일하는 횟수 제한이 없어졌어요.** 발언 6회, 왕복 3회 제한을 없애서, 나비가 @aside에게 맡기고 결과를 보고 다음 단계를 다시 맡기는 긴 작업도 중간에 끊기지 않아요.
  - 대신 나비가 단계마다 기록을 남기고, 같은 부탁을 다시 보내거나 감사 인사만 오가는 것처럼 대화가 같은 자리를 돌 때만 스스로 멈춰요. 멈추면 "같은 대화가 반복돼 자동으로 멈췄습니다"라고 이유와 함께 알려 줘요.
  - 마지막 안전장치로 메시지 하나에 발언이 60회가 되면 멈춰요.
  - 설정의 두 제한 항목은 없어졌어요.

**고친 것**

- **CIC가 https://cic.altimedia.com으로 옮겨 갔어요.** 옛 주소는 이제 응답하지 않아서 CIC 검색이 멈췄어요. 이제 나비가 새 주소로 연결하고, 이미 연결해 둔 CIC도 나비를 켤 때 자동으로 새 주소로 바뀌어요. 토큰은 그대로라 다시 입력할 필요가 없어요.
  - CIC 주소를 직접 다른 값으로 바꿔 두었다면 그대로 둬요.
- **이름 뒤 조사가 자연스러워졌어요.** "앱스토어 심사 담당가 생각하는 중"처럼 어색하던 문구가 이제 이름에 맞는 조사를 골라 "담당이"로 나와요.

## 1.48.3 — 2026-10-28

### en

Participants now behave like people in the conversation: when someone calls them, they answer.

**Improved**

- **naby can hand over by calling a participant.** When naby starts a line with @name for a participant in the conversation, that participant answers right after naby finishes, and gets that paragraph as the request. A mention in the middle of a sentence doesn't hand over.
- **A participant calling @naby always gets an answer.** naby replies, or passes it on to another participant, instead of letting the conversation end.

**Fixed**

- **A blocked hand-off no longer disappears silently.** If the speech limit or the round-trip limit stops naby from handing over, the chat now says so, for example "Reached the speech limit (6) — couldn't hand this to @aside."

### ko

참가자가 대화에 들어온 사람처럼 동작해요. 부르면 대답해요.

**나아진 것**

- **나비가 참가자를 불러서 일을 넘겨요.** 나비가 줄 맨 앞에 대화 참가자를 @이름으로 쓰면, 나비가 말을 마친 뒤 그 참가자가 바로 이어서 답해요. 참가자는 그 문단을 요청으로 받아요. 문장 중간에 이름만 나온 경우는 넘기지 않아요.
- **참가자가 @naby로 부르면 나비가 꼭 대답해요.** 대화를 그냥 끝내지 않고, 나비가 직접 답하거나 다른 참가자에게 넘겨요.

**고친 것**

- **넘기지 못한 일이 조용히 사라지지 않아요.** 발언 상한이나 왕복 상한 때문에 나비가 넘기지 못하면 "발언 상한(6)에 걸려 @aside에게 넘기지 못했습니다"처럼 대화에 표시돼요.

## 1.48.2 — 2026-10-28

### en

Work naby hands to a participant actually reaches them.

**Fixed**

- **naby said it handed work to a participant, but nothing started.** naby sometimes used a leftover test tool that only pretended to send a message, so it reported "handed to @aside" while @aside never got anything. That tool is gone from real conversations; naby now hands work over in the conversation, where you can see the participant start.

### ko

나비가 참가자에게 넘긴 일이 실제로 전달돼요.

**고친 것**

- **나비가 참가자에게 일을 넘겼다고 했는데 아무 일도 시작되지 않던 문제.** 나비가 메시지를 보내는 척만 하는 테스트용 도구를 가끔 써서, @aside에게 "맡겼다"고 말해도 @aside는 아무것도 받지 못했어요. 실제 대화에서 그 도구를 뺐어요. 이제 나비는 대화 안에서 일을 넘기고, 참가자가 시작하는 것을 바로 볼 수 있어요.

## 1.48.1 — 2026-10-28

### en

A clear message when the project folder is missing.

**Fixed**

- **Missing project folder showed a misleading Claude error.** If a project lives on an external drive that isn't connected, sending a message used to fail with "Claude Code native binary … failed to launch … libc", which pointed at your Node or Claude install. naby now checks the folder first and says the project folder was not found, so you know to connect the drive.

### ko

프로젝트 폴더가 없을 때 정확하게 알려 줘요.

**고친 것**

- **프로젝트 폴더가 없을 때 엉뚱한 Claude 오류가 나던 문제.** 외장 디스크에 있는 프로젝트를 디스크 없이 열고 메시지를 보내면 "Claude Code native binary … failed to launch … libc" 오류가 나서 Node나 Claude 설치가 잘못된 것처럼 보였어요. 이제 폴더가 있는지 먼저 확인하고, 프로젝트 폴더를 찾을 수 없다고 알려 줘요. 디스크를 연결하면 바로 다시 쓸 수 있어요.

## 1.48.0 — 2026-10-22

### en

Group your projects in the sidebar.

**New**

- **Project groups.** Press + next to Projects in the left sidebar to create a group, then drag projects onto it. Drag a project below the groups to take it out again.
  - Rename a group by double-clicking its header or from its ⋯ menu. Deleting a group only removes the group; its projects move back below the groups.
  - Drag a group header above or below another to change the group order. Groups can be collapsed, and a collapsed group shows a dot when one of its projects has unread sessions.
  - With no groups, the sidebar looks exactly as before.

### ko

사이드바에서 프로젝트를 그룹으로 묶을 수 있어요.

**새로 생긴 것**

- **프로젝트 그룹.** 왼쪽 사이드바의 프로젝트 옆 +를 눌러 그룹을 만들고, 프로젝트를 끌어다 놓으면 그 그룹에 들어가요. 그룹 아래쪽으로 끌어 놓으면 다시 빠져요.
  - 그룹 제목을 더블클릭하거나 ⋯ 메뉴에서 이름을 바꿀 수 있어요. 그룹을 지워도 프로젝트는 지워지지 않고 그룹 아래로 돌아가요.
  - 그룹 제목을 다른 그룹 위나 아래로 끌어 놓으면 순서가 바뀌어요. 그룹은 접을 수 있고, 접힌 그룹 안에 읽지 않은 세션이 있으면 점이 보여요.
  - 그룹을 만들지 않으면 사이드바는 예전과 똑같아요.

## 1.47.1 — 2026-10-22

### en

Tools you install while naby is open are found without restarting it.

**Fixed**

- **Windows: a CLI installed while naby was running wasn't detected.** After installing the Aside CLI, Check again kept saying the CLI was missing until naby was restarted. naby now also reads the current PATH from Windows, so Check again finds it right away.
  - The same applies to other connections that need a command-line tool, such as uvx for Atlassian.

### ko

나비를 켜 둔 채 설치한 도구도 재시작 없이 찾아요.

**고친 것**

- **Windows: 나비 실행 중에 설치한 CLI를 못 찾던 문제.** Aside CLI를 설치해도 나비를 다시 켜기 전까지는 다시 확인을 눌러도 CLI가 없다고 나왔어요. 이제 Windows에 저장된 최신 PATH를 다시 읽어서, 다시 확인만 누르면 바로 찾아요.
  - Atlassian 연결에 쓰는 uvx처럼 명령줄 도구가 필요한 다른 연결도 똑같이 바로 찾아요.

## 1.47.0 — 2026-10-22

### en

Aside, the browser that uses your own logins, is built in and ready to connect.

**New**

- **Aside browser MCP.** Settings › Connections › System MCP now has an Aside card. With the Aside CLI installed, press Connect and naby can open pages in your signed-in Aside browser, click through them and take screenshots — "open the staging admin, go to the device list and screenshot it". It uses your existing SSO session, so no test login setup is needed.
  - Nothing is added until you press Connect, and Disconnect removes it. If the CLI isn't found, the card tells you how to install it (Aside › Settings › Developers, or the official PowerShell script on Windows) and lets you check again.
  - Aside tools ask before they act like any other connected tool. On another PC or a remote machine, run aside login there first; naby doesn't do that for you.

### ko

내 로그인을 그대로 쓰는 브라우저 Aside를 내장했어요. 연결만 하면 바로 써요.

**새로 생긴 것**

- **Aside 브라우저 MCP.** 설정 › 연결 › System MCP에 Aside 카드가 생겼어요. Aside CLI가 깔려 있으면 연결을 누르는 것만으로, 나비가 로그인된 Aside 브라우저로 페이지를 열고 클릭하고 스크린샷을 남겨요. "스테이징 관리자 웹 열어서 단말 목록까지 가서 스크린샷 남겨 줘"처럼 쓰면 돼요. 내 SSO 세션을 그대로 쓰니 테스트용 로그인 설정이 필요 없어요.
  - 연결을 누르기 전에는 아무것도 추가되지 않고, 연결 끊기를 누르면 지워져요. CLI가 없으면 카드가 설치 방법(Aside › 설정 › Developers, Windows는 공식 PowerShell 스크립트)을 알려 주고 다시 확인할 수 있어요.
  - Aside 도구도 다른 연결 도구처럼 실행 전에 확인을 거쳐요. 다른 PC나 원격 환경에서는 거기서 먼저 aside login을 해야 해요. 나비가 대신하지 않아요.

## 1.46.3 — 2026-10-21

### en

Project names on Windows look the same as on Mac.

**Fixed**

- **Folder name instead of the full path on Windows.** The sidebar showed a Windows project as its whole path (C:\\Users\\…\\naby). It now shows just the folder name, as on Mac. The same goes for recent and pinned sessions, scheduled tasks, the session monitor, the start screen, the mobile view and the "session done" notification.

### ko

Windows에서도 프로젝트 이름이 Mac처럼 보여요.

**고친 것**

- **Windows에서 전체 경로 대신 폴더 이름만 보여요.** 사이드바에 Windows 프로젝트가 전체 경로(C:\\Users\\…\\naby)로 보였어요. 이제 Mac처럼 폴더 이름만 보여요. 최근·고정 세션, 예약 작업, 세션 모니터, 시작 화면, 모바일 화면, "세션 완료" 알림도 같아요.

## 1.46.2 — 2026-10-19

### en

Hand a task to another tab and get the answer back, and give participants permissions in a few clicks.

**New**

- **Send work to another tab.** In tab 1, ask naby to have another tab of the same project do something — "have session 2 search this and bring the result back". naby sends the request and the context it needs; tab 2 shows "Request from ‹title›" and works on it where you can watch. When it finishes, the answer comes back to tab 1 as "Answer from ‹title›", and naby picks up where it left off.
  - Tab 1 is not locked while it waits. If it is busy when the answer arrives, the answer waits (up to 30 minutes) until it is free.
  - A tab working on another tab's request can't pass it on, so requests never bounce back and forth. Turn it off in Settings → naby → Participants.

**Improved**

- **Participant permissions as levels.** Instead of adding tools one by one, pick No tools, Read only, Up to writing, Important, or Everything. Each card lists the tools it includes on this machine.
  - Tools inside the level run without asking. Tools outside it ask first, naming the participant, and once you allow a tool for that participant it isn't asked again. You can revoke it in the editor.
  - "Ask me before every tool use" asks for every call, reads included, and remembers nothing. Picking tools one by one is still there under "Choose yourself (advanced)". Existing participants keep working exactly as before.

### ko

다른 탭에 일을 맡기고 답을 받아올 수 있어요. 참가자 권한도 몇 번 눌러서 정해요.

**새로 생긴 것**

- **다른 탭에 일 맡기기.** 1번 탭에서 "2번 세션에 이거 검색시켜서 결과 받아 줘"처럼 같은 프로젝트의 다른 탭에 일을 부탁할 수 있어요. 나비가 요청과 필요한 배경을 보내면, 2번 탭에 "‹제목›에서 온 요청"이 붙고 일하는 과정이 그 탭에 보여요. 끝나면 답이 1번 탭에 "‹제목›의 답"으로 돌아오고, 나비가 하던 일을 이어가요.
  - 기다리는 동안 1번 탭은 잠기지 않아요. 답이 왔을 때 1번 탭이 바쁘면 끝날 때까지(최대 30분) 기다렸다 들어가요.
  - 다른 탭의 요청을 받은 탭은 그 일을 또 넘기지 못해서, 요청이 탭 사이를 돌지 않아요. 설정 → 나비 → 참가자에서 끌 수 있어요.

**나아진 것**

- **참가자 권한을 수준으로 골라요.** 도구를 하나씩 넣는 대신 도구 없음 · 읽기만 · 쓰기까지 · 중요 권한 · 모든 권한 중에서 골라요. 카드마다 이 기기에서 들어가는 도구를 볼 수 있어요.
  - 고른 수준 안의 도구는 묻지 않고 실행하고, 밖의 도구는 어느 참가자인지 밝히고 먼저 물어요. 한 번 허용한 도구는 그 참가자에게 다시 묻지 않아요. 편집기에서 언제든 거둘 수 있어요.
  - "도구를 쓸 때마다 나에게 묻기"를 켜면 읽기까지 모든 호출을 묻고, 허용을 기억하지 않아요. 도구를 하나씩 고르는 방식은 "직접 고르기(고급)"에 남아 있어요. 이미 만든 참가자는 전과 똑같이 동작해요.

## 1.46.1 — 2026-10-19

### en

A little breathing room between naby's bubbles.

**Fixed**

- **Bubbles no longer touch.** When naby answers in several bubbles in one turn, they now have a small gap between them, and a bubble after a tool or subagent row has one too. The gap under the name line is unchanged.

### ko

나비 말풍선 사이에 숨 쉴 틈을 줬어요.

**고친 것**

- **말풍선이 서로 붙지 않아요.** 나비가 한 턴에 말풍선을 여러 개 내면 그 사이에 작은 간격이 생겨요. 도구 호출이나 서브에이전트 줄 다음 말풍선도 마찬가지예요. 이름 줄 아래 간격은 그대로예요.

## 1.46.0 — 2026-10-19

### en

naby now suggests participants when it sees the same specialist work coming back, and the light-mode user bubble is easier on the eyes.

**New**

- **Participant suggestions.** After a chat has a few messages, naby reads it in the background and, only when one kind of specialist work keeps coming back (three times or more), suggests a participant for it. A suggestion appears as a dashed chip next to the + in the roster. A registered participant can be added or dismissed right there; a new one opens Settings with the draft filled in, where you choose "Save and add to this chat", "Save only" or "Discard".
  - Nothing is saved or used in a turn until you approve it. Drafts carry no tools, MCP servers or skills.
  - Existing chats are looked at too, a few at a time, newest first. One short model call per analysis, billed to your provider. Turn it off in Settings → naby → Participants.

**Improved**

- **Softer user bubble in light mode.** The vivid violet was tiring on long messages. It is now a calmer violet with the same white text contrast.

**Fixed**

- **Removed the "Sessions" label** under each project in the sidebar. The session list speaks for itself.

### ko

같은 전문 작업이 반복되면 나비가 참가자를 추천해요. 라이트 모드의 사용자 말풍선도 눈이 덜 아프게 바꿨어요.

**새로 생긴 것**

- **참가자 추천.** 대화가 몇 번 오가면 나비가 뒤에서 대화를 읽고, 한 가지 전문 작업이 세 번 이상 반복될 때만 그 일을 맡을 참가자를 추천해요. 추천은 명단의 + 옆에 점선 칩으로 보여요. 이미 등록된 참가자는 그 자리에서 추가하거나 무시하고, 새 참가자는 설정이 초안으로 채워져 열려요. 거기서 "저장하고 대화에 추가", "저장만", "버리기"를 골라요.
  - 승인하기 전에는 아무것도 저장되지 않고 어떤 대화에도 들어가지 않아요. 초안에는 도구·MCP 서버·스킬이 없어요.
  - 이미 있던 대화도 최근 것부터 조금씩 살펴봐요. 분석 한 번에 짧은 모델 호출 한 번이고, 비용은 내 프로바이더로 나가요. 설정 → 나비 → 참가자에서 끌 수 있어요.

**나아진 것**

- **라이트 모드 사용자 말풍선이 차분해졌어요.** 긴 메시지에서 보라색이 너무 강했어요. 흰 글자 대비는 그대로 두고 색만 낮췄어요.

**고친 것**

- **사이드바의 "세션" 라벨을 뺐어요.** 프로젝트 아래 세션 목록은 라벨 없이도 알 수 있어요.

## 1.45.0 — 2026-10-16

### en

Ask naby to create a participant — it drafts one, you approve.

**New**

- **Create participants in the chat.** Say "make me a translator participant that keeps a plain tone" and naby drafts the name, description, instructions and guardrail. An approval card lets you edit the name, handle, description and avatar, then "Create and add to this chat" or "Create only". naby can also propose edits to an existing participant the same way.
  - Drafts never carry tools, MCP servers, skills or memory beyond this chat. To widen a participant, use Settings → naby → Participants.
  - This always asks. No policy rule, "always allow" or full-access mode skips the card.

### ko

나비에게 참가자를 만들어 달라고 하면 초안을 짜 주고, 승인하면 저장돼요.

**새로 생긴 것**

- **대화에서 참가자 만들기.** "담백한 톤의 번역가 참가자 만들어 줘"라고 하면 나비가 이름·설명·지시·가드레일 초안을 짜요. 승인 카드에서 이름·핸들·설명·아바타를 고친 뒤 "만들고 대화에 추가"나 "만들기만"을 눌러요. 기존 참가자의 지시를 고치는 제안도 같은 방식이에요.
  - 초안에는 도구·MCP 서버·스킬이 없고 기억도 이 대화 안에서만이에요. 넓히려면 설정 → 나비 → 참가자에서 바꿔요.
  - 항상 물어봐요. 정책 규칙이나 "항상 허용", 전체 허용 모드로도 카드를 건너뛰지 않아요.

## 1.44.1 — 2026-10-16

### en

naby is back in the picture: a face, a bubble, and a fixed seat in every chat.

**Improved**

- **naby has an avatar.** A small butterfly drawn for the app, used in the roster, on naby's bubbles, in the thinking bubble, in Settings, and on proposal and routing chips.

**Fixed**

- **naby's bubble is back.** 1.44.0 rendered naby's replies as plain text. They are a card again, with naby's name on top.
- **naby always shows in the roster.** The participant roster in the header was hidden until you added a participant. It now always shows naby first, plus the + button.

### ko

나비가 다시 보여요. 얼굴도, 말풍선도, 대화마다 자기 자리도요.

**나아진 것**

- **나비에게 아바타가 생겼어요.** 앱용으로 그린 작은 나비예요. 명단, 나비 말풍선, 생각 중 말풍선, 설정, 제안 카드와 라우팅 칩에 같은 얼굴로 나와요.

**고친 것**

- **나비 말풍선이 돌아왔어요.** 1.44.0에서 나비의 답이 평문으로 나왔어요. 다시 카드 모양이고 위에 이름이 붙어요.
- **명단에 나비가 항상 보여요.** 헤더의 참가자 명단이 참가자를 추가하기 전에는 숨어 있었어요. 이제 나비가 늘 맨 앞에 있고 + 버튼이 같이 있어요.

## 1.44.0 — 2026-10-16

### en

Add participants to a chat — agents that talk like people, led by naby — plus a new look.

**New**

- **Participants.** Settings → naby → Participants lets you create agents with their own identity, instructions, knowledge, guardrails, MCP servers, skills and model. Add one to a chat from the roster in the header or the @ menu. naby reads every message first and hands it to the right participant, who answers directly in the chat. Mention one with @name to skip naby's check.
- **naby proposes.** When a registered participant fits but is not in the chat, naby asks you before adding it — an approval card in the app, and on Telegram if that is where you take approvals. Decline once and naby won't ask again in that session.
- **Routing view.** A toggle in the header shows who naby handed off to and why; the activity log records tokens per speaker.
- **Import and export.** Bring in a Claude Code subagent (.md), a naby sidecar file, or a SillyTavern character card (JSON or PNG). The preview shows exactly what comes in and what does not. Export any participant as .md + sidecar.

**Improved**

- **New look.** Violet accent, lighter surfaces and rounder cards in both light and dark themes. Status colors are consistent across every panel.
- **Safety limits.** At most 5 participants per chat, 6 speeches per message and 3 naby↔participant round-trips; Stop ends the whole round. Participants never talk to each other, do not receive your memories by default, and cannot bypass tool approvals.

### ko

사람처럼 대화에 참여하는 에이전트를 나비가 이끌어요. 화면 모양도 새로워졌어요.

**새로 생긴 것**

- **참가자.** 설정 → 나비 → 참가자에서 정체성·지시·지식·가드레일·MCP 서버·스킬·모델을 가진 에이전트를 만들어요. 헤더의 참가자 명단이나 @ 메뉴에서 대화에 넣어요. 모든 메시지는 나비가 먼저 읽고 맞는 참가자에게 넘기고, 참가자가 채팅에 직접 답해요. @이름으로 부르면 나비의 확인 없이 바로 가요.
- **나비의 제안.** 등록된 참가자가 맞겠는데 대화에 없으면 나비가 먼저 물어봐요. 앱의 승인 카드로, 텔레그램에서 승인을 받는 설정이면 거기서도요. 한 번 거절하면 그 대화에서는 다시 묻지 않아요.
- **라우팅 보기.** 헤더의 토글을 켜면 나비가 누구에게 왜 넘겼는지 보여요. 활동 로그에는 발언자별 토큰이 남아요.
- **가져오기·내보내기.** Claude Code 서브에이전트(.md), naby 사이드카 파일, SillyTavern 캐릭터 카드(JSON·PNG)를 들여와요. 미리보기에서 무엇이 들어오고 무엇이 빠지는지 그대로 보여요. 참가자는 .md + 사이드카로 내보내요.

**나아진 것**

- **새 모양.** 보라 강조색, 밝은 표면, 둥근 카드로 라이트·다크 둘 다 바뀌었어요. 상태 색이 모든 패널에서 같아요.
- **안전장치.** 대화당 참가자 5명, 메시지당 발언 6회, 나비↔참가자 왕복 3회까지예요. 정지를 누르면 라운드 전체가 멈춰요. 참가자끼리는 말하지 않고, 기본으로 내 기억을 받지 않으며, 도구 승인을 건너뛸 수 없어요.

## 1.43.0 — 2026-10-13

### en

Connect Notion, Linear, Asana and Sentry with a browser sign-in — no keys to copy.

**New**

- **Quick connect.** Settings → Connections now lists Notion, Linear, Asana and Sentry above your MCP servers. Click "Connect", sign in in the browser, and their tools are ready in the next turn on either engine. The same row lets you cancel a pending sign-in, disconnect, or sign in again when a login expires.
- **Sign-in for any remote MCP.** When you add a remote MCP by URL without headers, naby checks the server first. If it supports browser sign-in you get a sign-in button; if not, naby asks you to add a token header instead.
  - MCP servers suggested in chat go through the same check when you approve them.

**Improved**

- **Removing a signed-in MCP server also deletes its stored sign-in.** Signed-in servers show their status and a "Sign in again" button in the list.

### ko

Notion, Linear, Asana, Sentry를 키 없이 브라우저 로그인으로 연결해요.

**새로 생긴 것**

- **바로 연결.** 설정 → 연결의 MCP 목록 위에 Notion, Linear, Asana, Sentry가 나와요. "연결"을 누르고 브라우저에서 로그인하면 다음 턴부터 두 엔진 모두에서 도구를 쓸 수 있어요. 같은 줄에서 진행 중인 로그인을 취소하거나, 연결을 끊거나, 로그인이 만료됐을 때 다시 로그인할 수 있어요.
- **어떤 원격 MCP든 로그인으로 연결해요.** 헤더 없이 URL로 원격 MCP를 추가하면 naby가 먼저 서버를 확인해요. 브라우저 로그인을 지원하면 로그인 버튼이 나오고, 지원하지 않으면 헤더에 토큰을 넣으라고 알려 줘요.
  - 채팅에서 제안된 MCP 서버도 승인할 때 같은 확인을 거쳐요.

**나아진 것**

- **로그인한 MCP 서버를 지우면 저장된 로그인 정보도 함께 지워져요.** 로그인한 서버는 목록에서 연결 상태와 "다시 로그인" 버튼을 보여 줘요.

## 1.42.1 — 2026-10-13

### en

The notes for the last three releases were missing from this window.

**Fixed**

- **"What changed" covers 1.40.0 to 1.42.0 again.** Those releases shipped without notes, so this window stayed silent after each update. Their entries are now here. If you already updated to 1.42.0, open Settings → About → "What changed" to read all three.
- **A release can no longer ship without notes.** The release build now stops before building anything if this window has no entry for the new version.

### ko

지난 릴리스 세 번의 변경 내용이 이 창에 빠져 있었어요.

**고친 것**

- **1.40.0부터 1.42.0까지의 변경 내용을 다시 볼 수 있어요.** 세 릴리스 모두 변경 내용 없이 나가서 업데이트해도 이 창이 뜨지 않았어요. 이제 세 버전의 내용이 모두 들어 있어요. 이미 1.42.0으로 업데이트했다면 설정 → 정보 → "변경 내용 보기"에서 세 버전을 모두 읽을 수 있어요.
- **변경 내용 없이는 릴리스가 나가지 않아요.** 새 버전의 변경 내용이 이 창에 없으면 릴리스 빌드가 시작 전에 멈춰요.

## 1.42.0 — 2026-10-13

### en

Opening a project starts where you work, not in your home folder.

**New**

- **Favorite folders.** Clicking "Open project" now first shows your favorite folders and the folder you opened last, then "Browse other folder…". Picking one opens the folder chooser inside that folder.
  - Add favorites in Settings → General → "Default project folder" (up to 10), or with the star next to the last opened folder in the menu.
  - A favorite on a drive that is not connected is hidden from the menu but kept in Settings.
- **Default project folder.** Set one in the same place. "Browse other folder…" starts there; without one it starts next to the last folder you opened, and otherwise in your home folder.

**Fixed**

- **The folder chooser outside the desktop app** no longer passes paths through a shell command, so a folder name with quotes in it can no longer break or run anything.

### ko

프로젝트를 열 때 홈 폴더가 아니라 작업하던 곳에서 시작해요.

**새로 생긴 것**

- **즐겨찾기 폴더.** "프로젝트 열기"를 누르면 즐겨찾기 폴더와 마지막으로 연 폴더가 먼저 나오고, 그 아래에 "다른 폴더 찾아보기…"가 있어요. 목록에서 고르면 폴더 선택창이 그 폴더 안에서 열려요.
  - 즐겨찾기는 설정 → 일반 → "프로젝트 기본 폴더"에서 추가해요(최대 10개). 목록에서 마지막으로 연 폴더 옆의 별을 눌러도 추가돼요.
  - 연결되지 않은 드라이브에 있는 즐겨찾기는 목록에서만 숨기고 설정에는 남겨 둬요.
- **프로젝트 기본 폴더.** 같은 곳에서 정해요. "다른 폴더 찾아보기…"가 거기서 시작하고, 정하지 않았으면 마지막으로 연 폴더 옆에서, 그것도 없으면 홈 폴더에서 시작해요.

**고친 것**

- **데스크톱 앱 밖에서 여는 폴더 선택창**이 더는 경로를 셸 명령에 넣지 않아요. 폴더 이름에 따옴표가 있어도 명령이 깨지거나 실행되지 않아요.

## 1.41.0 — 2026-10-12

### en

The org harness is always on, approvals ask once, and the trust meter counts fairly.

**Improved**

- **The org harness is required.** The on/off checkbox in Settings → Harness is gone. If you had turned it off, it is on again after this update. It only stops when the Skill Hub key is missing or rejected; you can still turn individual skills off.
- **One approval prompt per tool call.** When an org hook and naby's own policy both want to ask about the same call, you see a single prompt. A second prompt appears only when a hook changed the call and the change itself needs your OK.
- **Org skills can use the cic token on the Claude engine too.** The token you entered in naby now reaches skills that need it on either engine.
- **The trust meter shows its calibration.** It tells you whether naby's confidence has been too high, too low or about right. It is display only and does not change growth. Actions you have not reviewed yet are left out of the score and shown separately.

**Fixed**

- **Engine limits no longer count as tripwires.** A tool the engine cannot run (such as backgrounding through Bash) was being counted as a safety refusal and held the persona back. Only real safety refusals count now, so some personas move up a stage after this update.
- **Agent screen.**
  - Saving an agent no longer drops its tool restrictions.
  - The quick-growth button is back in place.
  - A description that showed in English now shows in Korean.

### ko

조직 하네스가 항상 켜지고, 승인은 한 번만 묻고, 신뢰 지표가 공정하게 세요.

**나아진 것**

- **조직 하네스가 필수가 됐어요.** 설정 → 하네스의 켜기/끄기 체크박스를 없앴어요. 꺼 두셨다면 업데이트 후 다시 켜져요. Skill Hub 키가 없거나 거부될 때만 멈추고, 스킬은 하나씩 끌 수 있어요.
- **도구 호출 하나에 승인 창은 하나예요.** 조직 훅과 naby 정책이 같은 호출을 확인하려 하면 창이 한 번만 떠요. 훅이 호출 내용을 바꿔서 그 변경을 따로 확인받아야 할 때만 두 번째 창이 떠요.
- **Claude 엔진에서도 조직 스킬이 cic 토큰을 써요.** naby에 입력한 토큰이 어느 엔진에서든 필요한 스킬에 전달돼요.
- **신뢰 지표에 보정 판정이 나와요.** naby의 확신이 너무 높았는지, 낮았는지, 적절했는지 보여 줘요. 표시만 하고 성장에는 영향을 주지 않아요. 아직 확인하지 않은 일은 점수에서 빼고 따로 보여 줘요.

**고친 것**

- **엔진 기능 제한을 트립와이어로 세지 않아요.** Bash 백그라운드 실행처럼 엔진이 못 하는 일이 안전 거부로 세어져 페르소나 성장을 막고 있었어요. 이제 진짜 안전 거부만 세요. 그래서 업데이트 후 한 단계 올라가는 페르소나가 있어요.
- **에이전트 화면.**
  - 에이전트를 저장해도 도구 제한이 풀리지 않아요.
  - 빠른 성장 버튼이 제자리로 돌아왔어요.
  - 영어로 나오던 설명이 한국어로 나와요.

## 1.40.0 — 2026-10-08

### en

naby now follows the altimedia-harness org harness from Skill Hub.

**New**

- **Org harness.** naby downloads and verifies the org harness package from Skill Hub, loads its skills when a task needs them, and runs its approved hooks. Usage metrics are sent with naby as the client.
- **Atlassian sign-in.** One Atlassian sign-in covers the org skills. If it expires, you have 7 days before skills that need it stop.
- **Updates.** naby checks for a new harness version every 6 hours and shows a popup when one is installed.
- **Connection status bar.** A bar under the chat input shows whether Skill Hub and Atlassian are connected.

### ko

naby가 Skill Hub의 altimedia-harness 조직 하네스를 따라가요.

**새로 생긴 것**

- **조직 하네스.** naby가 Skill Hub에서 조직 하네스 패키지를 받아 검증하고, 작업에 필요할 때 스킬을 불러오고, 허용된 훅을 실행해요. 사용 지표는 naby 이름으로 보내요.
- **Atlassian 로그인.** Atlassian에 한 번 로그인하면 조직 스킬 전체에 쓰여요. 로그인이 만료돼도 7일 동안은 그 스킬을 계속 쓸 수 있어요.
- **업데이트.** 6시간마다 새 하네스 버전을 확인하고, 설치되면 팝업으로 알려 줘요.
- **연결 상태 표시줄.** 채팅 입력창 아래에서 Skill Hub와 Atlassian이 연결돼 있는지 보여 줘요.

## 1.39.2 — 2026-10-02

### en

No more leftover MCP server processes, and a way to start a tab over.

**New**

- **Clear context.** Right-click a conversation tab and choose "Clear context" to start that tab over with an empty conversation — the same as Claude Code's \`/clear\`. The previous conversation is not deleted; it stays in your session history.

**Fixed**

- **MCP servers no longer pile up.** Every turn starts the MCP servers you have turned on and closes them when it ends. A server launched through a wrapper such as \`uvx\` (for example the Atlassian one) survived that close, so one \`uv\` + \`python\` pair was left behind per turn for as long as naby ran, slowly eating memory. naby now closes them the way the MCP spec says to — closing their input first, then asking, then insisting — so they end with the turn.

### ko

남아 쌓이던 MCP 서버 프로세스가 사라지고, 탭을 새로 시작할 수 있어요.

**새로 생긴 것**

- **컨텍스트 지우기.** 대화 탭을 우클릭하고 "컨텍스트 지우기"를 고르면 그 탭이 빈 대화로 다시 시작해요. Claude Code의 \`/clear\`와 같아요. 이전 대화는 지워지지 않고 세션 기록에 남아요.

**고친 것**

- **MCP 서버가 더는 쌓이지 않아요.** 턴마다 켜 둔 MCP 서버를 띄우고 턴이 끝나면 닫는데, \`uvx\`처럼 다른 프로그램을 거쳐 뜨는 서버(예: Atlassian)는 닫히지 않고 남았어요. 그래서 naby가 켜져 있는 동안 턴마다 \`uv\`와 \`python\`이 한 쌍씩 쌓여 메모리를 차지했어요. 이제 MCP 스펙이 정한 순서대로 닫아서 턴과 함께 끝나요.

## 1.39.1 — 2026-10-02

### en

Background agents can use their tools again, and answers stay in your language.

**Fixed**

- **Background agents are no longer "refused by the user".** When the main reply finished while a background agent was still working, every tool that agent called next — web search, opening a page — was refused on the spot, with words that read as if you had declined it. No prompt was ever shown. naby now keeps the connection to the Claude engine open until every background agent is done, so their tools run normally.
- **Answers stay in the language you wrote in.** In long turns full of English tool output and agent reports, replies could drift into English. Every turn now tells the model to answer in your language from the start, and naby's language check also catches a paragraph that is followed straight away by an agent's report.
- **Polishing no longer changes how politely naby speaks.** The final restyle could turn a polite answer into the plain "~다" form. It now keeps the answer's own politeness level and refuses a rewrite that changes it.

### ko

백그라운드 에이전트가 다시 도구를 쓰고, 답이 쓰신 언어 그대로 나와요.

**고친 것**

- **백그라운드 에이전트가 더는 "사용자가 거부했다"고 멈추지 않아요.** 메인 답변이 끝났는데 백그라운드 에이전트가 아직 일하고 있으면, 그 뒤에 부른 웹 검색·페이지 열기가 모두 그 자리에서 거부됐어요. 거부 문구도 마치 사용자가 거절한 것처럼 나왔지만, 허용을 묻는 창은 한 번도 뜨지 않았어요. 이제 백그라운드 에이전트가 모두 끝날 때까지 Claude 엔진과의 연결을 열어 둬서 도구가 정상으로 실행돼요.
- **답이 쓰신 언어로 나와요.** 영어 도구 출력과 에이전트 보고가 많이 쌓인 긴 턴에서는 답이 영어로 흘러가곤 했어요. 이제 매 턴 처음부터 쓰신 언어로 답하라고 모델에게 알려 주고, 바로 뒤에 에이전트 보고가 붙은 문단도 언어 검사로 잡아내요.
- **다듬는 과정에서 말투가 바뀌지 않아요.** 마지막 다듬기가 존댓말 답을 "~다" 말투로 바꾸는 일이 있었어요. 이제 원래 답의 말투를 그대로 지키고, 말투를 바꾼 결과는 쓰지 않아요.

## 1.39.0 — 2026-09-28

### en

Opus now means Claude Opus 5.5.

**New**

- **Opus 5.5 is the Opus model.** Picking Opus — or letting Auto pick it — now runs Claude Opus 5.5, with its 1M-token window by default. The built-in Claude engine was updated to a newer Agent SDK, which is where the list of models comes from.

**Fixed**

- **Auto keeps opus on a 1M window.** The newer model list names Opus without the \`[1m]\` suffix. Auto now reads the window from the model each entry resolves to, so long conversations stay on Opus instead of drifting to Fable.
- **Opus 5.5 is priced and named correctly.** Token stats show "Opus 5.5" at its own rates ($4 / $20 per million tokens, $0.20 cached), not at Opus 5 prices.

### ko

이제 Opus를 고르면 Claude Opus 5.5가 답해요.

**새로 생긴 것**

- **Opus가 Opus 5.5로 바뀌었어요.** Opus를 직접 고르거나 Auto가 고르면 Claude Opus 5.5가 돌아가고, 기본 창은 1M 토큰이에요. 모델 목록을 알려 주는 내장 Claude 엔진(Agent SDK)을 새 버전으로 올렸어요.

**고친 것**

- **Auto가 opus의 1M 창을 그대로 지켜요.** 새 모델 목록은 Opus 이름에 \`[1m]\` 표식을 붙이지 않아요. 이제 Auto는 각 항목이 실제로 가리키는 모델에서 창 크기를 읽어서, 긴 대화가 Fable로 옮겨 가지 않고 Opus에 남아요.
- **Opus 5.5의 이름과 가격이 맞게 나와요.** 토큰 통계가 Opus 5 가격이 아니라 "Opus 5.5"의 가격(100만 토큰당 입력 $4 / 출력 $20, 캐시 $0.20)으로 보여 줘요.

## 1.38.1 — 2026-09-22

### en

The context gauge reads the window you are actually on again.

**Fixed**

- **A 1M-context conversation no longer reads as nearly full.** On the long-context tier the gauge was dividing by 200k, so a roomy conversation showed \`97% (194k/200k)\` in red and offered to continue in a new tab when it was in fact about a fifth full. It started when subagents moved to a cheaper model: a turn that bills two models reports its window under the name naby asked for (\`claude-opus-5[1m]\`) while the answer comes back under the plain name (\`claude-opus-5\`), and the two never matched. The gauge now matches them, and falls back to the tier you asked for when the model that answered is the same one.

### ko

컨텍스트 게이지가 실제로 쓰고 있는 창을 다시 제대로 읽어요.

**고친 것**

- **1M 대화가 거의 찬 것처럼 보이던 문제.** 긴 컨텍스트 티어에서 게이지가 200k로 나눠서, 사실 5분의 1쯤 찬 대화가 빨간 \`97% (194k/200k)\`로 뜨고 새 탭에서 이어가라고 권했어요. 서브에이전트를 더 싼 모델로 돌리기 시작하면서 생긴 일이에요. 모델을 두 개 쓴 턴은 창 크기를 naby가 요청한 이름(\`claude-opus-5[1m]\`)으로 보고하는데 답은 표식 없는 이름(\`claude-opus-5\`)으로 와서, 둘이 한 번도 맞지 않았거든요. 이제 두 이름을 맞춰 보고, 답한 모델이 요청한 모델과 같으면 요청한 티어를 분모로 써요.

## 1.38.0 — 2026-09-16

### en

Auto never answers the conversation with Haiku, and it reads what you ask, not how long it is.

**Improved**

- **Short questions that need real thinking go up.** "왜 이렇게 동작해?" or "how does the router pick a tier" goes to Opus even when it is ten words long, and so does a message that names a function or variable and asks about it. The chip's tooltip says "a question that needs deeper reasoning".
- **Scripts, batch jobs and surveys stay on Sonnet.** Asking for a script, a bulk rename, a summary or a survey of where something is used is routed to Sonnet even when the wording says "build" or "make". The tooltip says "a script, batch or survey task". A diagnosis ("why does the script fail?") still goes to Opus.
- **Delegation asks for verifiable reports.** naby is told that a subagent runs on a smaller model, so it gives one narrow task at a time, says exactly what to return, and checks the cited paths before building on the report.

**Fixed**

- **Short chat stays on Sonnet.** Auto used to send a short message to Haiku, which dropped naby's voice and answered from fragments of the conversation. Sonnet is now the floor for the conversation itself; Haiku is only used by the \`explorer\` subagent, which gets a fully spelled-out task and returns a fixed-format report.

### ko

Auto가 대화를 Haiku에 맡기지 않고, 길이가 아니라 무엇을 물었는지로 모델을 골라요.

**나아진 것**

- **짧아도 깊이 생각해야 하는 질문은 올라가요.** "왜 이렇게 동작해?"나 "how does the router pick a tier"는 열 단어여도 Opus로 가고, 함수나 변수 이름을 짚어 묻는 메시지도 그래요. 칩 툴팁에 "깊은 사고가 필요한 질문"이라고 나와요.
- **스크립트·일괄 작업·조사는 Sonnet에 남아요.** 스크립트, 일괄 이름 바꾸기, 요약, 어디서 쓰이는지 조사하는 요청은 "만들어"·"build"가 있어도 Sonnet으로 가요. 툴팁에 "스크립트·일괄·조사 작업"이라고 나와요. 진단("스크립트 왜 실패해?")은 여전히 Opus예요.
- **위임할 때 확인 가능한 보고를 요구해요.** naby는 서브에이전트가 더 작은 모델로 돈다는 걸 알고, 한 번에 좁은 과제 하나만 주고, 무엇을 돌려줄지 적어 주고, 보고에 인용된 경로를 열어 확인한 뒤에 써요.

**고친 것**

- **짧은 대화도 Sonnet이 답해요.** Auto가 짧은 메시지를 Haiku에 보내면 naby의 말투가 사라지고 대화의 단편만 보고 답했어요. 이제 대화 자체는 Sonnet이 바닥이에요. Haiku는 \`explorer\` 서브에이전트만 써요. 과제를 다 적어 받고 정해진 형식으로만 보고하는 자리예요.

## 1.37.0 — 2026-09-14

### en

Auto picks a model per request, and cheap subagents keep the conversation light.

**New**

- **Auto in the model picker.** Choose Auto and naby picks Haiku, Sonnet, Opus or Fable for each request: a short chat goes to Haiku, code changes to Opus, plan mode and design questions to Fable, everything else to Sonnet. The chip shows what was chosen, and its tooltip says why. A long conversation keeps its model so the prompt cache stays warm, a model whose window is too small is never picked, and when the Opus or 5-hour limit is nearly used up the pick steps down to Sonnet.
- **Two built-in subagents.** \`explorer\` (Haiku, read-only) searches files and returns paths and line numbers; \`implementer\` (Sonnet) makes a fully specified code change. naby is told to delegate multi-file reading to \`explorer\` so the main conversation stays small. Both appear in the harness list and can be turned off.
- **A subagent block names its model.** The block title now reads "Subagent · explorer · haiku", so you can see which model actually answered.
- **Environment variables that change the engine are visible.** Settings lists variables like \`CLAUDE_CODE_SUBAGENT_MODEL\` from your shell environment, with what each one does. Tokens and keys are shown as "set", never their value.

**Improved**

- An \`@explorer …\` line delegates the step to that subagent instead of pasting its instructions into the main conversation.

### ko

Auto가 요청마다 모델을 고르고, 값싼 서브에이전트가 대화를 가볍게 지켜줘요.

**새로 생긴 것**

- **모델 선택에 Auto가 생겼어요.** Auto를 고르면 naby가 요청마다 Haiku·Sonnet·Opus·Fable 중 하나를 골라요. 짧은 대화는 Haiku, 코드 변경은 Opus, 플랜 모드와 설계 질문은 Fable, 나머지는 Sonnet이에요. 칩에 고른 모델이 보이고 툴팁이 이유를 말해줘요. 긴 대화는 프롬프트 캐시가 유지되도록 모델을 바꾸지 않고, 창이 작은 모델은 고르지 않으며, Opus 한도나 5시간 한도가 거의 차면 Sonnet으로 한 단계 내려요.
- **내장 서브에이전트 둘이 들어왔어요.** \`explorer\`(Haiku, 읽기 전용)는 파일을 찾아 경로와 줄 번호로 답하고, \`implementer\`(Sonnet)는 완전히 명세된 코드 변경을 맡아요. naby는 여러 파일을 읽는 일을 \`explorer\`에 맡기라고 안내받아서 메인 대화가 작게 유지돼요. 둘 다 하네스 목록에 보이고 끌 수 있어요.
- **서브에이전트 블록에 모델이 보여요.** 제목이 "Subagent · explorer · haiku"처럼 나와서 실제로 어느 모델이 답했는지 알 수 있어요.
- **엔진 동작을 바꾸는 환경변수가 보여요.** 설정에 셸 환경의 \`CLAUDE_CODE_SUBAGENT_MODEL\` 같은 변수와 그 효과가 나와요. 토큰과 키는 값 대신 "set"으로만 보여요.

**나아진 것**

- \`@explorer …\`로 부른 줄은 그 지시를 메인 대화에 붙여 넣는 대신 서브에이전트에 위임해요.

## 1.36.5 — 2026-09-09

### en

The background-jobs list shows this project's work, and tidies itself.

**Improved**

- **With a project open, only that project's jobs are listed.** Another project's background work no longer appears under a divider in the same list — it is hidden entirely, so it cannot be mistaken for the project you are in. On the home view, with no project open, every project's jobs are still shown, grouped by project. The count on the button stays the total, and says how many of them belong to this project.
- **Finished jobs clear themselves.** A job that succeeded leaves the list at once. One that failed or was stopped lingers a few minutes — long enough to notice — and then clears on its own, instead of piling up.

### ko

백그라운드 작업 목록이 이 프로젝트 것만 보여주고, 스스로 정리돼요.

**나아진 것**

- **프로젝트를 열면 그 프로젝트의 작업만 나와요.** 다른 프로젝트의 백그라운드 작업이 같은 목록에 구분선으로 섞여 나오지 않고 아예 숨겨져요. 지금 있는 프로젝트 것으로 착각할 일이 없어요. 프로젝트를 열지 않은 홈 화면에서는 예전처럼 모든 프로젝트의 작업을 프로젝트별로 묶어 보여줘요. 버튼의 숫자는 전체 개수 그대로이고, 그중 이 프로젝트 것이 몇 개인지 알려줘요.
- **끝난 작업이 스스로 사라져요.** 성공한 작업은 목록에서 곧바로 빠지고, 실패했거나 멈춘 작업은 몇 분만 — 눈치챌 만큼 — 남았다가 저절로 지워져요. 쌓이지 않아요.

## 1.36.4 — 2026-09-09

### en

Your Claude accounts, told apart and switched in a click.

**New**

- **Switch Claude accounts from the chat bar.** The account chip's menu now lists every Claude sign-in you keep — this computer's, and each one you have added — with the one in use marked. Click another to switch to it. If you have not added a second account yet, "Add an account" signs one in from right here, in its own browser flow.
- **Switching no longer waits for the answer to finish.** Picking an account while a reply is still being written used to be refused. It is accepted now, with a calm note that the new account answers from the next turn. Removing the account that is answering still waits, because that one is not safe mid-answer.

**Improved**

- **Every account shows who it is.** Both in settings and in the chat-bar chip, each account is named by its email — including "this computer's sign-in" — so two accounts on the same plan are no longer indistinguishable. An account that is signed in but was showing "not signed in yet" now says who it is, and re-checks itself when the settings open. Each row also has its own "Check again".

### ko

Claude 계정을, 서로 구분하고 한 번에 전환해요.

**새로 생긴 것**

- **채팅 바에서 Claude 계정을 바꿔요.** 계정 칩 메뉴에 갖고 있는 Claude 로그인이 모두 나와요 — 이 컴퓨터 것과, 추가한 계정 각각이요. 사용 중인 계정이 표시되고, 다른 걸 누르면 바로 전환돼요. 아직 두 번째 계정이 없으면 "계정 추가"로 여기서 바로 로그인할 수 있어요.
- **전환할 때 답변이 끝나길 기다리지 않아요.** 답이 작성되는 중에 계정을 고르면 예전에는 거절했어요. 이제는 받아들이고, "이 계정은 다음 턴부터 답한다"고 조용히 알려 줘요. 지금 답하고 있는 계정을 삭제하는 것은 답변 중에 안전하지 않아서 여전히 기다려요.

**나아진 것**

- **모든 계정이 누구인지 보여줘요.** 설정에서도 채팅 바 칩에서도 계정마다 이메일로 표시해요 — "이 컴퓨터의 로그인"까지요. 같은 플랜의 두 계정을 이제 구분할 수 있어요. 로그인은 됐는데 "아직 로그인하지 않음"으로 보이던 계정이 이제 누구인지 말하고, 설정을 열면 스스로 다시 확인해요. 행마다 "다시 확인"도 있어요.

## 1.36.3 — 2026-09-09

### en

Background work is sorted by project, and a wait that is still going says so.

**Improved**

- **The background-jobs list is grouped by project.** Jobs from the project you have open come first, marked "This project"; every other project's jobs sit under their own folder name. Until now one flat list mixed a server job from one project into the view of another, and it read as "something is running here" when nothing was — or the other way round. The number on the button is still the total, so you can tell work is going on somewhere even when none of it is here.

**Fixed**

- **A job that is still waiting no longer says "outcome not recorded".** When the model started a long wait — a Monitor watching a log, a backgrounded command — and then went on talking, the block for that wait dropped to "outcome not recorded" the moment the next sentence began, while the turn kept going for minutes. It now shows "running" with the elapsed time for as long as the turn is actually alive, so "generating…" has something on screen to explain it. Once the turn is over, an unreported job still says so honestly.

### ko

백그라운드 작업이 프로젝트별로 묶이고, 아직 기다리는 중이면 그렇다고 말해요.

**나아진 것**

- **백그라운드 작업 목록이 프로젝트별로 묶여요.** 지금 열어 둔 프로젝트의 작업이 "이 프로젝트" 표시와 함께 맨 위에 오고, 다른 프로젝트의 작업은 각자 폴더 이름 아래에 모여요. 지금까지는 한 목록에 다 섞여 있어서, 다른 프로젝트가 서버에 걸어 둔 작업이 이 프로젝트에서 도는 것처럼 읽혔어요. 버튼의 숫자는 여전히 전체 개수라서, 여기엔 없어도 어딘가에서 일이 돌고 있다는 건 알 수 있어요.

**고친 것**

- **아직 기다리는 중인 작업이 "상태가 기록되지 않았습니다"로 떨어지지 않아요.** 모델이 긴 대기를 걸고(로그를 지켜보는 Monitor, 백그라운드로 보낸 명령) 이어서 말을 계속하면, 그 대기의 블록이 다음 문장이 시작되는 순간 "기록되지 않음"으로 바뀌었어요. 턴은 몇 분씩 더 살아 있는데도요. 이제 턴이 실제로 살아 있는 동안은 "진행 중"과 경과 시간을 보여 줘서, "생성 중…"이 왜 계속되는지 화면에서 알 수 있어요. 턴이 끝난 뒤 결과를 못 들은 작업은 지금처럼 솔직하게 모른다고 말해요.

## 1.36.2 — 2026-09-04

### en

The conversation keeps following the answer.

**Fixed**

- **The transcript no longer comes unstuck on its own.** Every so often, after you sent a message, the view stopped at the top of the reply and you had to scroll down to read it. The list was mistaking its own scroll for yours: when a large chunk landed in the same instant it moved to the bottom, it concluded you had scrolled up to read history and stopped following. It now tells the two apart by direction — only a scroll UP is you — so it keeps following unless you actually scroll up. Scrolling up to read still leaves the view exactly where you put it.
- **The "new response" jump lands.** Clicking the chip while the answer was still growing could stop short and detach again; it now finishes the jump and then follows.

### ko

대화창이 답을 계속 따라가요.

**고친 것**

- **대화창이 혼자 멈추던 문제를 고쳤어요.** 가끔 메시지를 보내면 답의 첫머리에서 화면이 멈춰서 스크롤을 내려야 읽을 수 있었어요. 앱이 스스로 내린 스크롤을 사용자가 올린 것으로 잘못 봤기 때문이에요. 맨 아래로 옮기는 순간에 큰 덩어리가 같이 도착하면 "위로 올려서 읽는 중"이라고 판단하고 따라가기를 멈췄어요. 이제 방향으로 구분해요. 위로 올린 것만 사용자의 뜻으로 보니까, 직접 올리지 않는 한 계속 따라가요. 위로 올려서 읽을 때는 지금처럼 화면을 건드리지 않아요.
- **"새 응답" 칩이 끝까지 내려가요.** 답이 자라는 중에 칩을 누르면 중간에 멈추고 다시 떨어지는 경우가 있었어요. 이제 끝까지 내려간 뒤 따라가요.

## 1.36.1 — 2026-09-03

### en

The background-work button is always there now, and the toolbar buttons say what they are.

**Fixed**

- **The background-work button no longer hides.** It used to appear only after a job had run at least once, and while idle it looked like a clock — so on a fresh install, or on Windows after a restart, it read as missing. It is now always in the top-right row, drawn as an activity line when nothing is running, and the list it opens says so when it is empty. The spinner and count while something runs are unchanged.
- **Hovering a toolbar button shows its name.** The top-right buttons — file browser, git panel, reload, token statistics, background work — had tooltips that the Windows build did not show. They now use the same tooltip as the rest of the app.

### ko

백그라운드 작업 버튼이 항상 보이고, 상단 버튼에 마우스를 올리면 이름이 나와요.

**고친 것**

- **백그라운드 작업 버튼이 숨지 않아요.** 작업을 한 번이라도 돌린 뒤에야 나타났고, 쉬는 동안에는 시계 모양이라 새로 설치했거나 Windows에서 다시 켠 뒤에는 없는 것처럼 보였어요. 이제 오른쪽 위 줄에 항상 있어요. 도는 게 없으면 활동선 모양이고, 눌러 보면 비어 있다고 알려줘요. 작업이 돌 때의 회전 표시와 개수는 그대로예요.
- **상단 버튼에 마우스를 올리면 이름이 보여요.** 파일 브라우저, Git 패널, 새로고침, 토큰 통계, 백그라운드 작업 버튼의 설명이 Windows에서는 뜨지 않았어요. 이제 앱의 다른 곳과 같은 툴팁을 써요.

## 1.36.0 — 2026-09-03

### en

The newest Claude is on the list, and the app stops asking for a developer key.

**New**

- **Claude Fable 5.1 in the model picker.** The list comes from the Claude sign-in itself, and the copy of the Agent SDK inside the app only knew models up to Fable 5. It is updated, so a sign-in that has Fable 5.1 now shows it — and the cost and context figures know the new model too, rather than going blank.

**Improved**

- **Developer mode is gone, because it is the only mode.** The Claude and ChatGPT subscription sign-ins used to stay locked in an installed build until a key was typed into Settings. This app is a single-user development tool, so that door is removed: both sign-ins are simply available. (Set NABY_ENABLE_CHATGPT_OAUTH=0 in the environment to keep the ChatGPT one off.)

**Fixed**

- **A helper's words no longer show up as naby's answer.** When naby delegates part of a task to a sub-agent, that agent narrates as it works — "I'll start by examining…", "I've been blocked, so I'm stopping here". Those lines used to land in the middle of naby's own reply. They now appear inside the sub-agent's block, where you can expand them if you want them.

### ko

최신 Claude 모델이 목록에 나오고, 개발자 키를 묻지 않아요.

**새로 생긴 것**

- **모델 선택에 Claude Fable 5.1이 나와요.** 모델 목록은 Claude 로그인에서 가져오는데, 앱 안의 Agent SDK가 Fable 5까지만 알고 있었어요. 새 버전으로 올려서 Fable 5.1을 쓸 수 있는 로그인이면 목록에 보여요. 비용과 컨텍스트 숫자도 새 모델을 알아서 빈칸이 되지 않아요.

**나아진 것**

- **개발 모드가 없어졌어요. 이 앱은 원래 개발용이니까요.** 설치본에서는 Claude·ChatGPT 구독 로그인이 잠겨 있어서 설정에서 키를 입력해야 열렸어요. 혼자 쓰는 개발 도구에 그 문은 필요 없어서 없앴어요. 두 로그인 모두 그냥 쓸 수 있어요. (ChatGPT 쪽을 끄고 싶으면 환경변수 NABY_ENABLE_CHATGPT_OAUTH=0을 주면 돼요.)

**고친 것**

- **보조 에이전트가 한 말이 나비의 답처럼 보이지 않아요.** 나비가 일의 일부를 보조 에이전트에 맡기면 그 에이전트가 일하면서 말을 해요. "먼저 파일부터 살펴볼게요", "막혀서 여기서 멈출게요" 같은 것들이요. 이 말이 나비의 답 한가운데 섞여 나왔어요. 이제 보조 에이전트 칸 안에 들어가고, 펼치면 볼 수 있어요.

## 1.35.0 — 2026-09-02

### en

Work that keeps running after naby answers is now something you can see.

**New**

- **A background-work indicator in the toolbar.** When naby starts something long — a build, a deploy, an encode — a spinner appears at the top right with how many are going. Click it for the list: what each one runs, how long it has been at it, and how the recent ones ended. It survives switching tabs, switching conversations and restarting the app, because it reads the job store rather than the conversation.
- **A job you left running says whether it is alive.** The list shows when each one last printed something, which is the difference between "still working" and "stuck".

**Fixed**

- **A running job no longer reports "outcome not recorded" while it is still running.** The block in the conversation used to go quiet when the TURN ended rather than when the JOB ended — so a two-hour encode looked finished, and unrecorded, minutes after it started. It now answers from the job store, which outlives the conversation.
- **The jobs naby can actually report on now show up.** There were two ways to start background work and only one of them could ever come back and tell you the result — and it was the one that left no trace on screen. Long work now always takes the path that reports, and that path is the one you can see.
- **Reading a long job's output gives you the recent end, not the first minute.** A chatty job used to fill its log and stop, after which naby kept re-reading the same early lines and reasonably concluded nothing was happening.
- **Restarting the app no longer leaves dots pulsing for work that ended.** A conversation interrupted by a crash or an update stayed marked "running" forever. Those are now cleared at startup, and a job that was running when the app closed is marked as having an unknown outcome instead of pretending to still be watched.

### ko

나비가 대답한 뒤에도 계속 도는 작업이 이제 눈에 보여요.

**새로 생긴 것**

- **오른쪽 위에 작업 표시가 생겼어요.** 빌드, 배포, 인코딩처럼 오래 걸리는 것을 나비가 시작하면 표시가 돌면서 몇 개가 도는지 알려 줘요. 눌러 보면 목록이 나와요. 무엇을 돌리는지, 얼마나 됐는지, 최근 것들은 어떻게 끝났는지 보여 줘요. 탭을 옮기든, 대화를 바꾸든, 앱을 다시 켜든 그대로 있어요. 대화가 아니라 작업 기록을 읽으니까요.
- **돌고 있는 작업이 살아 있는지 알 수 있어요.** 마지막으로 뭔가를 출력한 게 언제인지 보여 줘요. 계속 일하는 중인지, 멈춰 있는지를 가르는 정보예요.

**고친 것**

- **도는 중인데 "결과 기록 없음"이라고 하던 문제를 고쳤어요.** 대화 안의 작업 표시가 **작업이 끝날 때**가 아니라 **턴이 끝날 때** 꺼졌어요. 그래서 두 시간짜리 인코딩이 시작 몇 분 만에 끝난 것처럼 보였어요. 이제 대화보다 오래 남는 작업 기록에서 답을 가져와요.
- **결과를 알려줄 수 있는 작업이 화면에 나와요.** 백그라운드로 돌리는 방법이 두 가지였는데, 끝나고 결과를 말해 줄 수 있는 쪽은 하나뿐이었어요. 그런데 화면에 흔적이 남는 건 반대쪽이었어요. 이제 오래 걸리는 일은 항상 알려주는 쪽으로 가고, 그쪽이 눈에 보이는 쪽이에요.
- **긴 작업의 출력을 읽으면 최근 것이 나와요.** 출력이 많은 작업은 기록이 꽉 차면 거기서 멈췄어요. 그래서 나비가 몇 번을 다시 읽어도 초반 몇 줄만 보고 "아무 일도 없다"고 판단했어요.
- **앱을 다시 켜도 끝난 작업 표시가 남지 않아요.** 앱이 갑자기 닫히면 그때 진행 중이던 대화가 계속 "실행 중"으로 남아 점이 깜빡였어요. 이제 시작할 때 정리해요. 앱이 닫힐 때 돌고 있던 작업은 결과를 모른다고 표시하고, 지켜보는 척하지 않아요.

## 1.34.1 — 2026-09-02

### en

Two things in the new git panel that did not work as they looked.

**Fixed**

- **"Ask naby about this" reaches the conversation again.** It said "open a conversation first" to people who had one open behind the diff — and it could never have done anything else, because the message box only accepts text while its own tab is the one in front. The button now brings that conversation forward and puts the question in it, ready for you to send.
- **A diff you leave open keeps up with the file.** It used to show the file as it was the moment you clicked, so editing it again — or letting naby edit it — changed nothing on screen until you pressed refresh. It now follows along in a fraction of a second, whether the change came from you, from naby, or from a terminal. Staging a file counts too: those lines leave the diff as soon as they are staged.
  - A commit's diff is left alone on purpose. A commit cannot change, so there is nothing to keep up with.

### ko

새로 생긴 git 패널에서 보이는 것과 다르게 동작하던 두 가지를 고쳤어요.

**고친 것**

- **"나비에게 물어보기"가 대화를 다시 찾아가요.** 대화를 열어 둔 채로 눌러도 "대화를 먼저 열어 주세요"라고 했어요. 사실 그럴 수밖에 없었어요. 메시지 상자는 자기 탭이 앞에 있을 때만 글을 받거든요. 이제 그 대화를 앞으로 가져오면서 질문을 넣어 줘요. 보내기만 하시면 돼요.
- **열어 둔 변경 내용이 파일을 따라가요.** 예전에는 누른 순간의 모습 그대로 멈춰 있어서, 파일을 또 고치거나 나비가 고쳐도 새로고침을 누르기 전까지는 화면이 그대로였어요. 이제 0.2초쯤이면 따라와요. 직접 고치든, 나비가 고치든, 터미널에서 바꾸든 마찬가지예요. 파일을 스테이지에 올려도 그 줄들이 바로 빠져요.
  - 커밋의 변경 내용은 일부러 그대로 둬요. 커밋은 바뀌지 않으니 따라갈 것이 없어요.

## 1.34.0 — 2026-09-02

### en

The right panel gains a git view: what changed, where your branch is, and the history as a graph.

**New**

- **A git panel, behind the branch icon at the top right.** It sits beside the file browser and the two take turns in the same space, so the conversation is never squeezed between them. It shows the files you have changed, which branch you are on and how far ahead or behind its remote it is, your branches, and the history drawn as a graph with the branch lines coloured.
- **Click a changed file, or any commit, to read the diff.** It opens in a tab next to the conversation rather than in a box on top of it — so you can look at the change and ask naby about it at the same time. There is a button on the diff that writes the question for you.
- **The panel has no buttons that change anything, on purpose.** Committing, pulling, pushing and sorting out a conflict are things you ask naby for in a sentence, and the panel writes that sentence into the message box for you to send. Half the job in buttons and half in questions would only leave you guessing which was which.

**Fixed**

- **Work you do outside the app shows up straight away.** Running \`git fetch\`, \`git push\`, \`git branch\` or \`git tag\` in a terminal — or letting naby run them — used to leave the panel showing numbers that were true a minute ago, because none of those touch the files the app was watching. They now arrive in about a fifth of a second, whoever ran them.

### ko

오른쪽 패널에 git 보기가 생겼어요. 뭐가 바뀌었는지, 지금 어느 브랜치인지, 이력이 어떻게 갈라졌는지 보여 줘요.

**새로 생긴 것**

- **오른쪽 위 브랜치 아이콘을 누르면 git 패널이 열려요.** 파일 목록과 같은 자리를 번갈아 써요. 둘이 동시에 뜨지 않으니 대화가 양쪽에 끼이지 않아요. 바꾼 파일, 지금 브랜치와 원격보다 얼마나 앞서거나 뒤처졌는지, 브랜치 목록, 그리고 갈래마다 색이 다른 커밋 그래프를 보여 줘요.
- **바뀐 파일이나 커밋을 누르면 무엇이 달라졌는지 볼 수 있어요.** 대화 위를 덮는 창이 아니라 옆 탭으로 열려요. 그래서 변경을 보면서 그 자리에서 나비에게 물어볼 수 있어요. 물어볼 말을 대신 써 주는 버튼도 있어요.
- **이 패널에는 저장소를 바꾸는 버튼이 없어요. 일부러 그렇게 했어요.** 커밋하고, 받아오고, 올리고, 충돌을 푸는 일은 나비에게 말로 시키면 돼요. 패널은 그 말을 메시지 상자에 대신 적어 주고, 보내는 건 직접 하시면 돼요. 절반은 버튼으로 절반은 말로 하면 어느 쪽인지 매번 헷갈리니까요.

**고친 것**

- **앱 밖에서 한 작업도 바로 보여요.** 터미널에서 \`git fetch\`, \`git push\`, \`git branch\`, \`git tag\`를 치거나 나비가 대신 실행하면, 예전에는 패널이 한참 전 숫자를 그대로 보여 줬어요. 그 명령들은 앱이 지켜보던 파일을 건드리지 않았거든요. 이제 누가 실행하든 0.2초쯤 뒤에 반영돼요.

## 1.33.0 — 2026-08-31

### en

A new tab is one keystroke, and carrying a conversation onward says that it is working.

**New**

- **Cmd+T opens a new tab — Ctrl+T on Windows and Linux.** The `+` button's tooltip names whichever key your own machine uses, and so do the numbered hints on the tabs: they used to say ⌘ everywhere, including on Windows.

**Fixed**

- **"Continue in a new tab" shows that it is working.** It takes a few seconds, because naby is summarising the conversation you are carrying over — and until now nothing said so. The tab grows a spinner, the menu item says what is happening, and a second click is refused rather than quietly starting a second conversation with a second summary behind it. A failure now says it failed, instead of leaving you looking at a menu that closed and did nothing.
- **The model list names the models you actually have.** The app carried two copies of the Claude Agent SDK and used the older one, so the picker still said "Sonnet 4.6" where the current one says "Sonnet 5" and "Opus 5 with 1M context". Both copies are now the same, current version.
  - The list is also refreshed the moment you install a new build. It was remembered for a day at a time, which meant an upgrade could go on showing the previous version's model names until that day ran out.

### ko

새 탭이 단축키 하나로 열리고, 대화를 이어갈 때 지금 일하는 중이라고 말해 줘요.

**새로 생긴 것**

- **Cmd+T로 새 탭을 열어요. 윈도우와 리눅스는 Ctrl+T예요.** `+` 버튼 툴팁이 이 기계에서 실제로 쓰는 키를 알려 줘요. 탭에 붙은 번호 힌트도 마찬가지예요. 예전에는 윈도우에서도 ⌘라고 적혀 있었어요.

**고친 것**

- **"새 탭에서 이어가기"가 지금 작업 중이라고 알려 줘요.** 넘겨받을 대화를 나비가 요약하느라 몇 초가 걸리는데, 그동안 아무 말이 없었어요. 이제 그 탭에 스피너가 돌고, 메뉴 항목이 무슨 일이 벌어지는지 말해 주고, 두 번째 클릭은 거절돼요. 예전에는 그 두 번째 클릭이 요약을 하나 더 만들면서 대화도 하나 더 만들었어요. 실패하면 실패했다고 말해 줘요. 메뉴만 닫히고 아무 일도 없던 예전과 달라요.
- **모델 목록이 실제로 쓸 수 있는 모델을 말해요.** 앱 안에 Claude Agent SDK가 두 벌 들어 있었고 그중 오래된 쪽을 쓰고 있었어요. 그래서 지금은 "Sonnet 5", "Opus 5 with 1M context"라고 부르는 것을 목록은 아직 "Sonnet 4.6"이라고 적고 있었어요. 이제 두 벌이 같은 최신 버전이에요.
  - 새 빌드를 설치하면 목록도 그 자리에서 갱신돼요. 예전에는 하루 단위로 기억해 둬서, 업데이트를 해도 그 하루가 지나기 전까지는 지난 버전의 모델 이름이 계속 보일 수 있었어요.

## 1.32.0 — 2026-08-27

### en

What you ask for now outranks what naby worked out on its own.

**New**

- Agree to a memory right where naby proposes it. When naby notes something down, the note itself offers to remember it — no trip to settings to find a row you just watched being written. Settings still works exactly as before.

**Improved**

- Something you told naby beats something naby inferred. Memory was ranked by where it applied, so a fact naby had worked out from a project's code could quietly overrule an instruction you gave in words — and repeating yourself would not have helped, because the repeat landed in the same lower-ranked place. Who said it now comes first.
- Agreeing to a memory is what makes it yours. Confirming a suggestion used to change only whether it was in use, not whose word it carried, so you could agree to "answer in Korean" and still lose to something naby had guessed.
- naby no longer copies how you type. It used to measure your writing — how your sentences end, how long they run — and correct its own answers toward that. But how you type an instruction and how you want to be answered are different things: someone who types "커밋 푸시 릴리즈 배포" and has asked for polite answers was being steered back toward their own shorthand. How naby speaks is something you tell it, not something it measures.
  - Which LANGUAGE it answers in is still checked. That one is read from what you just wrote, not inferred from a sample of your habits.

### ko

이제 부탁하신 것이 나비가 혼자 알아낸 것보다 우선해요.

**새로 생긴 것**

- 나비가 제안한 그 자리에서 바로 기억시킬 수 있어요. 나비가 무언가를 적어 두면 그 기록이 "기억할까요?"를 물어봐요. 방금 눈앞에서 쓰인 항목을 찾으러 설정까지 가지 않아도 돼요. 설정에서 하던 방식도 그대로예요.

**나아진 것**

- 직접 말씀하신 것이 나비의 추측을 이겨요. 기억이 "어디에 적용되나"로 줄을 서다 보니, 나비가 프로젝트 코드에서 알아낸 것이 말씀으로 주신 지시를 조용히 덮곤 했어요. 다시 말씀하셔도 같은 낮은 자리에 떨어져서 소용이 없었고요. 이제 "누가 말했나"를 먼저 봐요.
- 동의하시는 것이 곧 그 기억을 사용자 것으로 만들어요. 예전에는 제안에 동의해도 "쓰이는지"만 바뀌고 "누구 말인지"는 그대로였어요. 그래서 "한국어로 답한다"에 동의해도 나비의 추측에 지곤 했어요.
- 나비가 사용자의 문체를 따라 하지 않아요. 예전에는 사용자가 쓰는 문장의 어미와 길이를 재서 자기 답을 거기에 맞췄어요. 그런데 지시를 입력하는 방식과 답변받고 싶은 방식은 다른 얘기예요. "커밋 푸시 릴리즈 배포"처럼 쓰면서 공손한 답변을 원하신 분은 오히려 자기 축약체 쪽으로 끌려가고 있었어요. 나비가 어떻게 말할지는 사용자가 정해 주시는 것이지 나비가 재는 게 아니에요.
  - 어느 **언어**로 답할지는 계속 봐요. 그건 습관을 표본으로 추론한 게 아니라 방금 쓰신 글에서 읽는 것이니까요.

## 1.31.2 — 2026-08-26

### en

The conversation a project opens on actually appears.

**Fixed**

- **Opening a project shows the conversation, not an empty chat.** 1.31.1 fixed half of this; the half that mattered was still there. The transcript was requested once, at the moment the chat first appeared — and a tab does not know which conversation it is on yet at that moment, because the session it resumes is picked up a fraction of a second later. It now waits for the session and then loads it.
  - This is why the history used to turn up only after you started typing: sending a message was the one thing that told the chat which session it was on.

### ko

프로젝트를 열면 그 대화가 실제로 보여요.

**고친 것**

- **프로젝트를 열면 대화가 보여요. 빈 채팅이 아니라요.** 1.31.1에서 절반만 고쳐졌고, 정작 중요한 절반이 남아 있었어요. 대화 내역을 채팅이 처음 뜨는 순간에 딱 한 번 요청했는데, 그 순간에는 탭이 아직 자기가 어느 대화인지 몰라요. 이어받을 세션은 그보다 아주 조금 뒤에 정해지거든요. 이제 세션이 정해질 때까지 기다렸다가 불러와요.
  - 예전에 뭔가 입력해야 그제서야 내역이 나타난 이유가 이거예요. 메시지를 보내는 게 채팅에게 자기 세션을 알려 주는 유일한 방법이었어요.

## 1.31.1 — 2026-08-26

### en

Four things that were quietly telling you the wrong thing.

**Fixed**

- **The what's-new popup comes back.** It had gone silent for good on some machines: the app was reading Electron's version number instead of its own, writing that to disk, and then finding that no release could ever be newer than it. The number is fixed, and a watermark that could not have come from this app is no longer believed — so installations already stuck on one repair themselves.
- **A tab that opens on a conversation shows it.** After an upgrade your session was there but looked empty until you switched tabs and came back. The history was only fetched when a tab was switched TO, and the first tab of a launch is never switched to — it is already there.
- **"Rate Limited" goes away when it is over.** It marked the moment a request was turned away and then nothing ever cleared it, so it sat there in red beside a plan chip reading 16%. It now expires when the reset time passes, and a completed turn clears it immediately.
- **A busy server no longer reads as a spent plan.** When a request is retried because the server is under load, it now says so — and says outright that it is not your usage limit. Retrying was always happening; it was describing itself in English, in developer's terms.

### ko

조용히 틀린 얘기를 하고 있던 네 가지를 고쳤어요.

**고친 것**

- **변경 사항 팝업이 다시 떠요.** 어떤 컴퓨터에서는 영영 안 뜨는 상태였어요. 앱이 자기 버전 대신 Electron의 버전을 읽어 디스크에 적어 뒀는데, 그 숫자보다 큰 릴리즈가 나올 수 없어서요. 숫자를 바로잡았고, 이 앱이 남겼을 리 없는 기록은 더 이상 믿지 않아요. 이미 그 상태인 설치도 알아서 회복돼요.
- **대화를 이어받은 탭에 대화가 보여요.** 업그레이드 뒤에 세션은 있는데 비어 보이다가, 다른 탭에 갔다 오면 그제서야 보였어요. 히스토리를 "탭으로 전환할 때"만 불러왔는데, 앱을 켤 때 첫 탭은 전환되는 일이 없거든요. 이미 거기 있으니까요.
- **"Rate Limited" 표시가 끝나면 사라져요.** 요청이 거절당한 순간을 표시해 놓고 지우는 곳이 없어서, 옆에 플랜 16%가 떠 있는데도 빨갛게 남아 있었어요. 이제 리셋 시각이 지나면 사라지고, 턴이 한 번 성공하면 바로 사라져요.
- **서버가 붐비는 걸 사용량 초과로 읽지 않아요.** 서버가 붐벼서 다시 보내는 중일 때 그렇다고 말해 주고, 사용량 한도 때문이 아니라고 분명히 밝혀요. 다시 보내는 동작은 원래 하고 있었는데, 영어로 개발자 말투로 설명하고 있었어요.

## 1.31.0 — 2026-08-26

### en

The file panel works like a file manager, and it shows you what has changed.

**New**

- Changed files are coloured, and so is every folder above them — a collapsed folder still tells you something inside it moved. Modified, added, deleted, untracked and conflicted each look different, and hovering any of them says which.
  - A project with **no git repository** is not left blank: it shows what has changed since you opened it, in a colour of its own, and the tooltip says that is the baseline. There is no commit to compare against, so the app says which comparison it is making rather than letting you guess.
  - Colours keep themselves up to date. A \`git add\` or \`commit\` you run in a terminal changes nothing in your files, so nothing used to notice it — that is now watched for separately, and the colours follow.
- Rows can be selected: click one, ⌘/Ctrl-click to add another, shift-click for a range.
- Copy, cut and paste — with ⌘/Ctrl-C, X and V, or from the right-click menu. A cut moves nothing until you paste it, so you can change your mind, and the rows waiting to move are dimmed.
- Drag rows onto a folder to move them there; hold Alt/Option to copy instead. Dropping onto the empty space below the tree moves them to the top of the project.
- Alt-drag a row out of the app to hand the files to Finder or Explorer.

**Changed**

- ⌘/Ctrl-click on a row now adds it to the selection instead of putting \`@path\` in the message box. In a file tree that gesture means one thing to everybody. To reference a file in a message, drag the row into the box, or use **Copy path** in the right-click menu.

### ko

파일 패널이 탐색기처럼 동작하고, 무엇이 바뀌었는지 보여줘요.

**새로 생긴 것**

- 바뀐 파일에 색이 붙고, 그 위 폴더에도 붙어요. 접어 둔 폴더도 안에서 뭔가 움직였다는 걸 알려줘요. 수정·추가·삭제·추적 안 됨·충돌이 각각 다르게 보이고, 위에 올리면 무엇인지 알려줘요.
  - **git 저장소가 아닌 프로젝트**도 비워 두지 않아요. 프로젝트를 연 뒤에 바뀐 파일을 따로 구분되는 색으로 보여주고, 그게 기준이라고 툴팁에 적어요. 견줄 커밋이 없으니 무엇과 견주는 중인지 앱이 밝히는 거예요.
  - 색은 알아서 최신을 유지해요. 터미널에서 \`git add\`나 \`commit\`을 해도 파일 자체는 그대로라 예전에는 아무도 눈치채지 못했는데, 이제 그쪽도 따로 지켜보고 색이 따라가요.
- 행을 선택할 수 있어요. 클릭하면 하나, ⌘/Ctrl-클릭으로 추가, shift-클릭으로 범위예요.
- 복사·잘라내기·붙여넣기가 돼요. ⌘/Ctrl-C, X, V 또는 우클릭 메뉴로요. 잘라내기는 붙여넣기 전까지 아무것도 옮기지 않아서 마음을 바꿀 수 있고, 옮길 예정인 행은 흐리게 보여요.
- 행을 폴더 위로 끌면 옮겨져요. Alt/Option을 누르고 있으면 복사예요. 트리 아래 빈 곳에 놓으면 프로젝트 맨 위로 옮겨져요.
- Alt를 누른 채 앱 밖으로 끌면 Finder나 탐색기로 파일이 건네져요.

**달라진 것**

- 행을 ⌘/Ctrl-클릭하면 이제 메시지 상자에 \`@경로\`를 넣는 대신 선택에 추가돼요. 파일 트리에서 이 동작은 누구에게나 한 가지 뜻이라서요. 메시지에 파일을 언급하려면 행을 상자로 끌거나 우클릭 메뉴의 **경로 복사**를 쓰세요.

## 1.30.0 — 2026-08-25

### en

Projects open where you left off, and a file path in a message is something you can click.

**New**

- A file path naby writes out is now a link. Click it and the document opens in a tab beside the conversation, so you no longer have to select the path, copy it and leave the app to read what was just written for you. It works for paths anywhere on your machine, not only inside the open project.
  - Only documents (\`.md\`, \`.markdown\`, \`.txt\`) become links, and only a path written out on its own — a link someone typed by hand is never turned into a file link, so what a link says is always where it goes.
- naby writes paths out in full now, instead of shortening your home folder to \`~\`, so the path it hands you is the one you can click.

**Changed**

- Opening a project puts you back in the conversation you were last in. It used to start an empty chat every time, which meant a project full of work greeted you with a blank page and a name you had never seen. Projects with no sessions yet still open on a fresh chat.
  - Your other sessions are exactly where they were — this opens one tab, it does not rebuild an old layout.

### ko

프로젝트를 열면 하던 대화로 돌아가고, 메시지 속 파일 경로를 눌러서 바로 열 수 있어요.

**새로 생긴 것**

- 나비가 알려 준 파일 경로가 링크가 됐어요. 누르면 대화 옆에 문서가 열려요. 경로를 긁어서 복사하고 앱 밖으로 나가지 않아도, 방금 만들어 준 문서를 그 자리에서 읽을 수 있어요. 열어 둔 프로젝트 안이 아니어도 돼요.
  - 문서(\`.md\`, \`.markdown\`, \`.txt\`)만, 그리고 경로가 그대로 적혀 있을 때만 링크가 돼요. 누군가 직접 써 넣은 링크는 파일 링크로 바뀌지 않아요. 그래서 링크에 적힌 곳이 곧 열리는 곳이에요.
- 나비가 홈 폴더를 \`~\`로 줄이지 않고 경로를 끝까지 적어 줘요. 받은 경로를 그대로 누를 수 있게요.

**달라진 것**

- 프로젝트를 열면 마지막에 있던 대화가 그대로 떠요. 예전에는 열 때마다 빈 대화가 시작돼서, 작업이 쌓인 프로젝트가 빈 화면과 처음 보는 이름으로 사람을 맞았어요. 아직 대화가 없는 프로젝트는 예전처럼 새 대화로 열려요.
  - 다른 대화들은 있던 자리에 그대로 있어요. 탭 하나를 여는 것이지 예전 배치를 되살리는 게 아니에요.

## 1.29.0 — 2026-08-24

### en

The bar under the conversation shows what you can act on, and explains every figure it shows.

**New**

- Hover any figure in that bar and it says what it is. Turn input, output and the dollar amount had no explanation at all — they were numbers you either already understood or did not.
- **Cache hit** now says what it is made of: how much was read from the cache, how much was written to it this turn, and how much was sent uncached. What the cache holds is described in words, because which parts of it were reused is not something the API reports — so the tooltip states the three totals it can actually measure and does not guess at the rest.

**Changed**

- The bar is shorter by default. It keeps your plan usage, how full the conversation is, and any refusal — the three you can do something about. Turn input, output, cache hit and cost move behind a **+4** control at the right end, and one click brings them all back for good: the choice is remembered app-wide and survives a restart.
- A turn with none of those three to report now draws no bar at all, instead of a row of figures nobody asked for.

### ko

대화 아래 줄이 손쓸 수 있는 것만 보여 주고, 보여 주는 수치는 전부 스스로를 설명해요.

**새로 생긴 것**

- 그 줄의 어떤 수치든 위에 올리면 무엇인지 알려 줘요. 턴 입력과 출력과 금액은 설명이 아예 없어서, 알던 사람만 알던 숫자였어요.
- **캐시 적중**이 무엇으로 이루어졌는지 말해 줘요. 캐시에서 읽은 양, 이번 턴에 캐시에 기록한 양, 캐시 없이 보낸 양이에요. 캐시에 무엇이 담기는지는 문장으로 설명해요. 그 안에서 어느 부분이 재사용됐는지는 API가 알려 주지 않아서, 실제로 잴 수 있는 세 수치만 말하고 나머지는 짐작하지 않아요.

**달라진 것**

- 줄이 기본적으로 짧아졌어요. 플랜 사용량과 대화가 얼마나 찼는지와 거절당한 사실만 남겨요. 셋 다 손쓸 수 있는 것들이에요. 턴 입력·출력·캐시 적중·비용은 오른쪽 끝 **+4** 버튼 뒤로 들어가고, 한 번 누르면 계속 펼쳐진 채로 있어요. 이 선택은 앱 전체에 적용되고 앱을 껐다 켜도 남아요.
- 남길 것이 셋 다 없는 턴에서는 줄 자체가 그려지지 않아요. 아무도 찾지 않는 숫자만 남은 줄을 띄우지 않아요.

## 1.28.0 — 2026-08-24

### en

New sessions get a name you can read, and the sessions you could not close now close.

**New**

- A new session is called something like \`0824-1530-otter\` instead of a random id. Once the conversation has content the title comes from what you talked about, as before, and a name you type yourself is never overwritten.

**Fixed**

- A session with no project can be closed. Its ✕ was disabled because the delete went through a project-shaped request; sessions like these are created by ordinary use, so they had been accumulating with no way to remove them.
  - Closing one now also clears it from any window that had it open, which the old path could not do.
- The ✕ in **Recent sessions** is no longer hidden behind the preview panel. The panel was anchored inside the row, so hovering to reach the button was what covered it.
- The usage row no longer says the same thing twice. "Approaching Limit" repeated the weekly figure and its countdown; only an actual refusal is called out now.

### ko

새 세션에 읽을 수 있는 이름이 붙고, 닫을 수 없던 세션이 닫혀요.

**새로 생긴 것**

- 새 세션 이름이 난수 대신 \`0824-1530-otter\` 같은 형태예요. 대화가 시작되면 예전처럼 내용에서 제목을 뽑아 오고, 직접 지은 이름은 덮어쓰지 않아요.

**고친 것**

- 프로젝트가 없는 세션도 닫을 수 있어요. 삭제 요청이 프로젝트 단위로만 만들어져 있어서 ✕가 잠겨 있었는데, 이런 세션은 평소 사용 중에도 생기다 보니 지울 방법 없이 쌓이고 있었어요.
  - 이제 닫으면 그 세션을 열어 둔 창에서도 함께 정리돼요. 예전 경로로는 그게 안 됐어요.
- **최근 세션**의 ✕가 미리보기 패널에 가리지 않아요. 패널이 행 안쪽을 기준으로 열려서, 버튼을 누르러 다가가는 동작이 버튼을 덮고 있었어요.
- 사용량 줄이 같은 말을 두 번 하지 않아요. "Approaching Limit"이 주간 수치와 남은 시간을 그대로 반복했는데, 이제는 실제로 거절당했을 때만 알려 줘요.

## 1.27.0 — 2026-08-24

### en

How much of your plan is left, without asking.

**New**

- The bar under the conversation shows your Claude plan's 5-hour and weekly usage, each with the time until it resets. It is there before you send anything, and it refreshes when a turn finishes.
  - Per-model windows, when your account reports them, are in the tooltip rather than crowding the row.
  - Nothing is shown when the figure cannot be read. An absent number is not a zero.
- Hovering a row in **Recent sessions** reveals an ✕ on the right that closes that session in one click.
  - It deletes the conversation rather than hiding the row, and the tooltip says so.

### ko

플랜을 얼마나 썼는지, 물어보지 않아도 보여요.

**새로 생긴 것**

- 대화 아래 표시줄에 Claude 플랜의 5시간·주간 사용량이 남은 시간과 함께 떠요. 아무것도 보내지 않아도 보이고, 턴이 끝날 때마다 갱신돼요.
  - 계정이 모델별 사용량까지 알려주면 그건 툴팁에 넣어요. 한 줄에 다 늘어놓으면 읽기 어렵거든요.
  - 값을 읽지 못하면 아예 표시하지 않아요. 모르는 값을 0으로 적지는 않아요.
- **최근 세션** 목록에서 행에 마우스를 올리면 오른쪽에 ✕가 나타나고, 한 번 누르면 그 세션이 닫혀요.
  - 목록에서 감추는 게 아니라 대화가 삭제되며, 툴팁에도 그렇게 적혀 있어요.

## 1.26.1 — 2026-08-24

### en

The popup this is written in now actually appears.

**Improved**

- These notes are grouped into what is new, what improved and what was fixed, rather than one flat list.

**Fixed**

- After an update, this popup opens by itself on the first launch. In 1.26.0 it stayed silent for everyone: an installation with no record of a previous version was read as a brand-new one, and a brand-new user is told nothing on purpose. A fresh install is now told apart from an existing one by what was already on disk before the app started.
- The 1.26.0 entry was truncated. A code fence opened inside a bullet swallowed everything after it, so part of that release went unmentioned.

### ko

이 글이 담긴 팝업이 이제 진짜로 떠요.

**나아진 것**

- 안내를 새로 생긴 것 / 나아진 것 / 고친 것으로 묶어서 보여줘요. 예전처럼 한 덩어리로 늘어놓지 않아요.

**고친 것**

- 업데이트한 뒤 처음 켤 때 이 팝업이 저절로 열려요. 1.26.0에서는 아무에게도 뜨지 않았어요. 이전 버전 기록이 없는 설치를 새로 깐 것으로 읽었는데, 새로 까신 분께는 일부러 아무것도 알리지 않거든요. 이제는 앱이 켜지기 전에 디스크에 무엇이 있었는지를 보고 처음 설치인지 아닌지 가려내요.
- 1.26.0 안내가 중간에 잘려 있었어요. 목록 안에서 코드 블록이 열리는 바람에 뒤 내용을 통째로 삼켜서, 그 릴리즈 내용 일부가 안 보였어요.

## 1.26.0 — 2026-08-21

### en

Diagrams render, and the app tells you what changed.

**New**

- A \`mermaid\` code block draws as a diagram in the markdown viewer. Flowcharts, sequence diagrams and the rest, in the app's own font so Korean labels read properly.
- This popup. After an update, naby shows what changed on the first launch.
  - Reopen it any time from **Settings → Update**.

**Improved**

- A document tab is marked apart from a chat tab in the strip, because closing one deletes a conversation and closing the other only puts a file away.

### ko

다이어그램이 그려지고, 무엇이 바뀌었는지 앱이 알려줘요.

**새로 생긴 것**

- 마크다운 뷰어에서 \`mermaid\` 코드 블록이 다이어그램으로 그려져요. 순서도든 시퀀스 다이어그램이든 앱 글꼴로 그리니까 한글 라벨도 제대로 보여요.
- 이 팝업이요. 업데이트한 뒤 처음 켤 때 무엇이 바뀌었는지 알려줘요.
  - **설정 → 업데이트**에서 언제든 다시 열 수 있어요.

**나아진 것**

- 탭 목록에서 문서 탭이 대화 탭과 구분돼요. 대화 탭을 닫으면 대화가 지워지지만, 문서 탭을 닫아도 파일은 그대로 남거든요.

## 1.25.0 — 2026-08-21

### en

Telegram stays awake with you, and the pile of notifications is gone.

**Improved**

- Telegram keeps answering while your screen is locked or the screensaver is up. It stops only when the machine actually sleeps or powers off.
- Coming back to your desk after several runs have finished shows **one** notification carrying a count, instead of a stack of identical banners.

**Fixed**

- A Telegram poll that hangs no longer takes the whole channel down silently with it.

### ko

자리를 비운 사이에도 텔레그램은 깨어 있고, 알림은 쌓이지 않아요.

**나아진 것**

- 화면이 잠기거나 화면 보호기가 떠 있어도 텔레그램이 계속 답해요. 기기가 진짜로 잠자기에 들어가거나 꺼질 때만 멈춰요.
- 자리를 비운 사이에 여러 대화가 끝나도 알림은 **하나만** 떠요. 같은 배너가 쌓이는 대신 개수를 세어서 보여줘요.

**고친 것**

- 텔레그램 폴링 하나가 멈춰도 채널 전체가 조용히 죽지 않아요.

## 1.24.1 — 2026-08-20

### en

One line, to finish what 1.24.0 started.

**Fixed**

- The window really does reopen at its size now. 1.24.0 saved and resolved the size correctly and then opened at the primary display's size, so anyone whose window was larger than their laptop screen saw no memory of it at all.

### ko

1.24.0이 다 하지 못한 일을 마무리한 짧은 업데이트예요.

**고친 것**

- 창이 정말로 원래 크기로 다시 열려요. 1.24.0은 크기를 제대로 저장하고도 주 디스플레이 크기로 열어서, 노트북 화면보다 큰 창을 쓰던 분에게는 아무것도 기억하지 못하는 것처럼 보였어요.

## 1.24.0 — 2026-08-20

### en

Windows that remember, and documents that stay open.

**New**

- The app reopens at the size and place you left it, including maximized and full screen.
  - A window restored onto a display that is no longer connected falls back to a normal first-launch window, rather than opening somewhere you cannot reach.
- A markdown document can be attached as a tab instead of a modal, so it stays open beside the conversation you opened it to help with.

**Improved**

- The quick-question popup can be resized, and its composer now sizes to the popup instead of to the whole window.

### ko

창은 크기를 기억하고, 문서는 열어 둔 채로 남아요.

**새로 생긴 것**

- 앱이 마지막으로 두었던 크기와 위치로 다시 열려요. 최대화와 전체 화면도 기억해요.
  - 지금은 연결되어 있지 않은 디스플레이에 있던 창은, 손이 닿지 않는 곳에 열리는 대신 첫 실행과 똑같은 창으로 돌아와요.
- 마크다운 문서를 모달 대신 탭으로 붙일 수 있어요. 문서를 열어 둔 채로 보던 대화를 이어가면 돼요.

**나아진 것**

- 빠른 질문 팝업의 크기를 조절할 수 있어요. 입력창도 전체 창이 아니라 팝업 크기에 맞춰져요.

## 1.23.0 — 2026-08-20

### en

Ask without derailing the session, and see the pictures.

**New**

- Selecting text in a reply opens a throwaway popup conversation, instead of injecting the question into the transcript you were reading.
  - The popup can be dragged out of the way, or promoted into a real tab if the side question turns out to matter.

**Improved**

- Telegram names the project on every message, and reports tool calls while it works.
- The file browser reflects changes made outside it.
- Each finished turn says how long it took and when it ended.

**Fixed**

- The markdown viewer shows local images. In 1.22 it could not show a single one.

### ko

보던 대화를 흐트러뜨리지 않고 묻고, 그림도 봐요.

**새로 생긴 것**

- 답변에서 텍스트를 골라 물으면, 보던 대화 기록에 질문이 끼어드는 대신 일회용 팝업 대화가 열려요.
  - 팝업은 옆으로 끌어 둘 수 있고, 이야기가 길어지면 정식 탭으로 올릴 수도 있어요.

**나아진 것**

- 텔레그램이 모든 메시지에 프로젝트 이름을 붙이고, 일하는 동안 도구 호출을 알려줘요.
- 파일 탐색기가 앱 밖에서 생긴 변경을 반영해요.
- 턴이 끝날 때마다 얼마나 걸렸고 언제 끝났는지 알려줘요.

**고친 것**

- 마크다운 뷰어가 로컬 이미지를 보여줘요. 1.22에서는 한 장도 뜨지 않았어요.

## 1.22.0 — 2026-08-20

### en

Open that survives Windows, and Open With.

**New**

- **Open With…** joins the right-click menu on macOS and Windows, for files whose default association is wrong.

**Fixed**

- The file browser's **Open** and **Reveal** no longer depend on the Electron bridge — the local server launches them where the bridge is dark, which is what restored these items on Windows.
  - The Reveal label now names the file manager you actually have.

### ko

Windows에서도 살아남는 열기, 그리고 연결 프로그램.

**새로 생긴 것**

- **연결 프로그램으로 열기…**가 macOS와 Windows의 오른쪽 클릭 메뉴에 들어왔어요. 기본 연결 프로그램이 잘못 잡힌 파일에 쓰면 돼요.

**고친 것**

- 파일 탐색기의 **열기**와 **위치 보기**가 더 이상 Electron 브리지에 기대지 않아요. 브리지가 없는 곳에서는 로컬 서버가 대신 실행해요. Windows에서 이 항목들이 다시 살아난 이유예요.
  - 위치 보기 항목은 지금 쓰는 파일 관리자의 이름을 그대로 말해 줘요.
`;
