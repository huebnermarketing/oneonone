# Meeting recording options

This app supports **In person** and **Over Zoom** meeting types. Below are practical options for recording and how they fit with the app.

---

## 1. **In-app browser recording (current)**

- **How it works:** The reporter opens the meeting page and clicks **Start recording**. The browser captures the reporter’s microphone; audio is uploaded to S3, then transcribed (Whisper) and summarized (GPT) in the app.
- **Remote meetings (Google Meet / Zoom in a browser tab):** tick **Include call audio (remote meeting)** before Start. The browser asks which tab to share — pick the Meet/Zoom tab and keep **Also share tab audio** ticked. The app mixes the remote person’s voice (tab audio) with the reporter’s mic into one recording. Only audio is kept; the shared picture is never recorded. If sharing stops mid-call the recorder keeps the mic and shows a warning.
  - Chrome and Edge only (Safari/Firefox can’t share tab audio). The Zoom **desktop app** isn’t a tab — on Windows share the entire screen with **Share system audio**; on Mac use the Zoom web client or upload the Zoom recording afterwards.
  - Headphones give the cleanest result (no echo of the remote voice into the mic).
  - The setting is remembered per browser.
- **Best for:** In-person meetings, and browser-based Meet/Zoom calls with call audio on.
- **Pros:** No extra signup, already built in, transcript and summary live in the app.
- **Cons:** Quality depends on device and environment; user must keep the meeting page open and grant mic (and tab-share) access.

---

## 1b. **Upload a recording / add a transcript (fallback)**

On the meeting page, under **Not recorded here?**:

- **Upload a recording** — any audio/video file (mp3, m4a, wav, webm, ogg, mp4, mov, mkv…) up to 500 MB / 180 min, e.g. a Zoom or Meet recording or a phone voice memo. Uploaded in 8 MB chunks, the server extracts the audio (ffmpeg → Opus WebM) and runs transcription + analysis like an in-app recording.
- **Add transcript** — paste text or load a `.txt`, `.vtt`, `.srt` or `.md` file (Meet/Zoom/Fathom/Otter exports). Timestamps and cue numbers are stripped, speaker tags kept; at least 30 words. Goes straight to analysis (no audio playback).
- Either option replaces a failed or abandoned recording on that meeting; a finished (COMPLETED) recording must be deleted first.

---

## 2. **Zoom Cloud Recording**

- **How it works:** Host records the Zoom meeting in Zoom (cloud or local). After the call, the host downloads the recording and uses **Upload a recording** on the meeting page (section 1b) so it goes through the same transcription/summary pipeline.
- **Best for:** Remote Zoom one-on-ones where you want Zoom’s native recording and then to bring the result into this app.
- **Pros:** Full Zoom audio (all participants), reliable, no need to keep the app tab open during the call.
- **Cons:** Manual download + upload step.

---

## 3. **Fathom direct integration (recommended for Zoom one-on-ones)**

- **How it works:** This app has a **Fathom webhook** that receives transcript, summary, and action items from [Fathom](https://fathom.video) when a meeting ends. You add the webhook URL in Fathom; when someone runs a one-on-one over Zoom with Fathom in the call, Fathom sends the data to the app and it is attached to the matching meeting automatically.
- **Best for:** Zoom one-on-ones where you have a paid Fathom account. No one has to click “record” in the app; Fathom records and transcribes, and the app gets the transcript and summary automatically.
- **Pros:** Fully automated; high-quality Fathom transcript and AI summary; matching by Zoom meeting ID (if you paste the Zoom link on the meeting) or by date + participant emails.
- **Setup:** See [FATHOM_ZOOM_SETUP.md](./FATHOM_ZOOM_SETUP.md) for step-by-step.

---

## Recommendation

- **Easiest today:** Keep using **in-app recording** for in-person or simple calls where one person’s mic is enough.
- **Best for Zoom-only (automated):** Use **Fathom** and the built-in webhook so transcripts and summaries appear in the app automatically after each Zoom one-on-one.
- **Remote calls in a browser:** in-app recording with **Include call audio** on.
- **Missed or external recording:** **Upload a recording** (Zoom/Meet file, phone memo) or **Add transcript** on the meeting page.
