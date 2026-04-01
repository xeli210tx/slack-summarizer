# SlackSummarizer — Setup Guide

AI-powered Slack conversation summarizer. Type `/summarize` → select channel + date range → get a structured AI summary posted back to the channel.

---

## Prerequisites

- Node.js 18+ installed
- A Slack workspace where you can install apps (user-installed apps must be allowed)
- OpenAI API key (or MiniMax) for AI summarization

---

## Step 1 — Create the Slack App

1. Go to **https://api.slack.com/apps** → **Create New App** → **From an app manifest**
2. Select your workspace
3. Copy the contents of `slack-app.json` and paste it into the JSON editor
4. Click **Next** → **Create**
5. Review the permissions → **Install to Workspace**

After installing, you'll get:
- **Bot User OAuth Token** (`xoxb-...`) — copy from *OAuth & Permissions → Bot User OAuth Token*
- **Signing Secret** — copy from *Basic Information → Signing Secret*

---

## Step 2 — Configure AI

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Edit `.env` and add your credentials:

```env
SLACK_BOT_TOKEN=xoxb-your-bot-token
SLACK_SIGNING_SECRET=your-signing-secret
OPENAI_API_KEY=sk-your-openai-key
AI_MODEL=gpt-4o-mini
```

**Getting an OpenAI key:** https://platform.openai.com/api-keys

---

## Step 3 — Run It

```bash
npm install
npm start
```

You should see: `SlackSummarizer running on port 3000`

For local testing with ngrok:
```bash
ngrok http 3000
```
Then update your Slack app's request URLs to use the ngrok HTTPS URL.

---

## Step 4 — Update Slack App URLs

In your Slack app settings (*Event Subscriptions* and *Interactivity*):

1. Go to **Event Subscriptions** → Enable Events → set Request URL to:
   ```
   https://your-domain.com/slack/events
   ```
2. Go to **Interactivity** → Enable Interactivity → set Request URL to:
   ```
   https://your-domain.com/slack/events
   ```

---

## Step 5 — Deploy (Recommended for Production)

### Option A: Railway (Easiest — Free Tier)
1. Sign up at https://railway.app
2. New Project → Deploy from GitHub → connect repo
3. Add Environment Variables from `.env`
4. Railway auto-detects Node.js → deploys
5. Copy deployment URL (e.g., `https://slack-summarizer.up.railway.app`)
6. Update Slack app URLs to use this URL

### Option B: Render
1. Sign up at https://render.com
2. New → Web Service → connect repo
3. Build command: `npm install`, Start command: `npm start`
4. Add environment variables
5. Deploy → copy URL

### Option C: DigitalOcean App Platform (~$5/mo)
1. Create App → GitHub repo
2. Add environment variables
3. Deploy

---

## How to Use

1. In any Slack channel, type: `/summarize`
2. A modal opens — select:
   - **Channel** to summarize
   - **Start date** (optional — defaults to last 7 days)
   - **End date** (optional)
   - **Include threads** (optional)
   - **Include reactions** (optional)
3. Click **Summarize**
4. Bot posts the summary back into the channel in ~30-60 seconds

---

## Troubleshooting

**"App not installed" error?**
→ The workspace may require admin approval for user-installed apps. Check *Admin > Workspace Settings > Permissions* or ask your Slack admin.

**"No messages found"?**
→ Try a wider date range. The bot can only read messages posted after it was installed.

** ngrok local dev:**
```bash
ngrok http 3000
# Use the https://xxxx.ngrok.io URL in Slack app settings
```

---

## Architecture

```
Slack Channel
    │
    │ /summarize command
    ▼
Slack App Manifest
    │
    ▼
Bolt.js Server (Express)
    │
    ├──► Slack API (fetch messages)
    │
    ├──► AI (GPT-4o-mini / MiniMax) → structured summary
    │
    ▼
Summary posted to channel (Block Kit)
```
