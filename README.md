# GenUI-HCI: Emotion- and gaze-adaptive Generative UI

An HCI course project. A bus-ticket booking app ("GreenBus") teaches each task through an **instruction interface that an LLM generates in real time**. The app reads the user's facial emotion and eye gaze through the webcam. When the interface doesn't seem to work for them, it generates a new one.

## How it works
1. **Sensing (in the browser, video never leaves the device)**
   - Facial expression: [face-api.js](https://github.com/vladmandic/face-api) (happy, neutral, sad, angry, fearful, disgusted, surprised)
   - Eye gaze: [WebGazer.js](https://webgazer.cs.brown.edu/), calibrated by following a moving dot
2. **Adaptation policy**
   | Signal | Action |
   |---|---|
   | Neutral face for 10 s | Generate a new interface (the system decides by itself) |
   | Negative face (angry/sad/disgusted/fearful) for 2.5 s | Generate a new interface aimed at the frustration |
   | Gaze on the instructions under 30% of an 8 s window | Generate a new interface with the key facts first |
   | Happy face | Pause and suggest "Keep this style" |
   | User clicks "Try another" | Generate a new interface |
3. **Generative UI.** The task, the real app data, the live signals, and the earlier designs (with why each was replaced) are sent to **Google Gemini (free tier)**. The model returns a JSON UI spec built from 12 components (steps, flow diagram, bus chart, seat hint, worked example, FAQ, checklist, …) plus a theme (palette, font size, density, layout) and a one-line **rationale**. The browser renders it. The next design starts generating in the background before the timer ends, which hides the wait.
4. **Study flow (for each task)**
   - Up to **5 generated designs**. The user keeps one, or design 5 becomes final.
   - The user then does the booking on a fixed UI. The instructions can be reopened.
   - The booking is **scored automatically**: route, date, passengers, correct bus, seat type, payment.
   - Task 1 and Task 2 repeat this process.
5. **Data export.** `results.csv` has one row per task: chosen design, designs seen, reading time, task time, score, and reopens. `events.csv` has every emotion change, generation and step.

If no AI is available, the app uses 5 built-in instruction styles: summary, step-by-step, worked example, visual, and walkthrough.

## Run locally
Requires Node 18 or later. No npm install needed.
```powershell
$env:GEMINI_API_KEY="your-free-key"   # https://aistudio.google.com/apikey
node dev-server.js                         # open http://localhost:8000 in Chrome
```
For fully offline use, install [Ollama](https://ollama.com), run `ollama pull llama3.2`, then run `node dev-server.js` without a key.

## Deploy (Vercel, free)
Import this GitHub repo at vercel.com and add the environment variable `GEMINI_API_KEY`. Static files are served from the repo root, and `api/generate-ui.js` and `api/health.js` run as serverless functions.

## Files
| File | Purpose |
|---|---|
| `public/index.html`, `public/style.css` | Page and styles |
| `public/app.js` | Sensing, adaptation policy, GenUI renderer, booking flow, scoring, logging |
| `lib/genui.js` | LLM prompt, UI-spec schema, Gemini/Ollama calls, validation |
| `api/*.js` | Vercel serverless functions |
| `dev-server.js` | Local server (not used on Vercel) |

## Privacy and limitations
- Webcam video is processed only in the browser. Only emotion labels and scores, gaze percentages and task info are sent to the LLM.
- Webcam eye tracking is accurate to roughly 100–200 px.
- Facial expressions are an indirect measure of whether someone likes an interface.
- Generation takes a few seconds on free models.
