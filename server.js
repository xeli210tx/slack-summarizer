require('dotenv').config();
const { App } = require('@slack/bolt');
const http = require('http');
const axios = require('axios');

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  signingSecret: process.env.SLACK_SIGNING_SECRET,
  socketMode: false,
  logLevel: 'info'
});

// ─── HEALTH CHECK ──────────────────────────────────────────────────────────────
const healthServer = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }));
  } else {
    res.writeHead(404);
    res.end();
  }
});

// ─── SLASH COMMAND ────────────────────────────────────────────────────────────
app.command('/summarize', async ({ command, client, ack }) => {
  await ack();
  
  try {
    await client.views.open({
      trigger_id: command.trigger_id,
      view: {
        type: 'modal',
        callback_id: 'summarize_form',
        title: { type: 'plain_text', text: 'Summarize Channel' },
        submit: { type: 'plain_text', text: 'Summarize' },
        close: { type: 'plain_text', text: 'Cancel' },
        blocks: [
          {
            type: 'input',
            block_id: 'channel_block',
            label: { type: 'plain_text', text: 'Channel to summarize' },
            element: {
              type: 'channels_select',
              action_id: 'channel_select',
              placeholder: { type: 'plain_text', text: 'Select a channel' }
            }
          },
          {
            type: 'section',
            block_id: 'date_info',
            text: { type: 'mrkdwn', text: '*Date range*\nLeave blank to summarize the last 7 days. Or specify exact dates below.' }
          },
          {
            type: 'input',
            block_id: 'start_date_block',
            label: { type: 'plain_text', text: 'Start date (optional)' },
            element: {
              type: 'datepicker',
              action_id: 'start_date',
              placeholder: { type: 'plain_text', text: 'Select start date' }
            },
            optional: true
          },
          {
            type: 'input',
            block_id: 'end_date_block',
            label: { type: 'plain_text', text: 'End date (optional)' },
            element: {
              type: 'datepicker',
              action_id: 'end_date',
              placeholder: { type: 'plain_text', text: 'Select end date' }
            },
            optional: true
          },
          {
            type: 'section',
            block_id: 'options_block',
            text: { type: 'mrkdwn', text: '*Options*' },
            accessory: {
              type: 'checkboxes',
              action_id: 'options',
              options: [
                { text: { type: 'plain_text', text: 'Include threaded replies' }, value: 'threads' },
                { text: { type: 'plain_text', text: 'Include reactions' }, value: 'reactions' }
              ]
            }
          }
        ]
      }
    });
  } catch (err) {
    console.error('Modal open error:', err);
  }
});

// ─── MODAL SUBMIT ─────────────────────────────────────────────────────────────
app.view('summarize_form', async ({ ack, body, client }) => {
  await ack();
  
  const stateValues = body.view.state.values;
  const channelId = stateValues.channel_block?.channel_select?.selected_channel;
  const startDate = stateValues.start_date_block?.start_date?.selected_date;
  const endDate = stateValues.end_date_block?.end_date?.selected_date;
  const options = stateValues.options_block?.options?.selected_options?.map(o => o.value) || [];
  const includeThreads = options.includes('threads');
  const includeReactions = options.includes('reactions');
  
  if (!channelId) {
    await client.chat.postMessage({
      channel: body.user.id,
      text: '❌ Please select a channel before summarizing.'
    });
    return;
  }
  
  const end = endDate ? new Date(endDate + 'T23:59:59') : new Date();
  const start = startDate 
    ? new Date(startDate + 'T00:00:00') 
    : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  
  const userId = body.user.id;
  
  let channelName = channelId;
  try {
    const info = await client.conversations.info({ channel: channelId });
    channelName = info.channel.name;
  } catch {}
  
  // Post processing message
  let responseMsg;
  try {
    responseMsg = await client.chat.postMessage({
      channel: channelId,
      text: `⏳ Summarizing #${channelName} from ${formatDate(start)} to ${formatDate(end)}...`,
      blocks: [{
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `⏳ *Summarizing #${channelName}*\n${formatDate(start)} → ${formatDate(end)}\n\n_Gathering messages..._`
        }
      }]
    });
  } catch (err) {
    console.error('Post error:', err);
    return;
  }
  
  // Fetch all messages in date range
  let allMessages = [];
  let cursor = undefined;
  
  try {
    do {
      const result = await client.conversations.history({
        channel: channelId,
        oldest: Math.floor(start.getTime() / 1000).toString(),
        latest: Math.floor(end.getTime() / 1000).toString(),
        limit: 200,
        cursor: cursor
      });
      
      allMessages = allMessages.concat(result.messages);
      cursor = result.response_metadata?.next_cursor;
    } while (cursor && allMessages.length < 3000);
  } catch (err) {
    console.error('Fetch error:', err);
    await updateMessage(client, responseMsg.channel, responseMsg.ts, `❌ Error fetching messages: ${err.message}`);
    return;
  }
  
  // Filter to user messages only
  allMessages = allMessages.filter(m => m.type === 'message' && !m.subtype && !m.bot_id);
  
  if (allMessages.length === 0) {
    await updateMessage(client, responseMsg.channel, responseMsg.ts, 
      `❌ No messages found in #${channelName} for the selected date range.`);
    return;
  }
  
  // Fetch thread replies if requested
  if (includeThreads) {
    const threadIds = allMessages.filter(m => m.reply_count > 0).map(m => m.ts).slice(0, 30);
    for (const ts of threadIds) {
      try {
        const replies = await client.conversations.replies({
          channel: channelId, ts,
          oldest: Math.floor(start.getTime() / 1000).toString(),
          latest: Math.floor(end.getTime() / 1000).toString(),
          limit: 30
        });
        if (replies.messages?.length > 1) {
          allMessages = allMessages.concat(replies.messages.slice(1));
        }
      } catch {}
    }
  }
  
  // Deduplicate
  const seen = new Set();
  allMessages = allMessages.filter(m => {
    if (seen.has(m.ts)) return false;
    seen.add(m.ts);
    return true;
  });
  
  // Sort oldest first
  allMessages.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
  
  await updateMessage(client, responseMsg.channel, responseMsg.ts,
    `⏳ *Summarizing #${channelName}*\n${formatDate(start)} → ${formatDate(end)}\n\n_Found ${allMessages.length} messages. Analyzing with AI..._`);
  
  // Summarize with AI
  let summary;
  try {
    summary = await summarizeWithAI(allMessages, includeReactions);
  } catch (err) {
    console.error('AI error:', err);
    await updateMessage(client, responseMsg.channel, responseMsg.ts,
      `❌ AI summarization failed: ${err.message}\n\n_Make sure your OPENAI_API_KEY or MINIMAX_API_KEY is set._`);
    return;
  }
  
  // Post final summary
  await postSummary(client, responseMsg.channel, responseMsg.ts, summary, {
    channelName, messageCount: allMessages.length,
    startDate: formatDate(start), endDate: formatDate(end), requestedBy: userId
  });
});

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function formatDate(d) {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

async function summarizeWithAI(messages, includeReactions) {
  const text = messages.map(m => {
    const t = new Date(parseFloat(m.ts) * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    let line = `[${t}] ${m.user || '?'}: ${m.text || ''}`;
    if (includeReactions && m.reactions?.length) {
      line += ' ' + m.reactions.map(r => `:${r.name}:(${r.count})`).join(' ');
    }
    return line;
  }).join('\n');
  
  const prompt = `You are a Slack conversation analyst. Analyze these messages and produce a structured JSON summary.

Return ONLY a raw JSON object (no markdown code blocks, no explanation):

{
  "tldr": "2-3 sentence TL;DR of the main discussion and outcome",
  "speakers": [
    { "name": "UserID or Name", "messages": 12, "words": 450, "emoji": "👍" }
  ],
  "decisions": [
    { "text": "What was agreed/decided", "context": "Brief context" }
  ],
  "actionItems": [
    { "task": "Task description", "person": "Name or @handle", "deadline": "When mentioned or null" }
  ],
  "threads": [
    { "topic": "Unresolved discussion topic", "context": "What's still open" }
  ],
  "keyPoints": [
    "Important point worth noting"
  ]
}

Rules: speakers ordered by message count, max 5 speakers shown. decisions = explicit agreements. actionItems = assigned tasks. threads = discussed but not resolved. keyPoints = important info. Empty = []. Be specific.

MESSAGES:
${text.substring(0, 10000)}`;

  // Try MiniMax first
  if (process.env.MINIMAX_API_KEY) {
    try {
      const res = await axios.post('https://api.minimax.chat/v1/text/chatcompletion_pro', {
        model: 'MiniMax-Text-01',
        messages: [{ role: 'user', content: prompt }]
      }, {
        headers: { 'Authorization': `Bearer ${process.env.MINIMAX_API_KEY}`, 'Content-Type': 'application/json' }
      });
      let c = (res.data.choices?.[0]?.message?.content || '').replace(/^```json\s*/i, '').replace(/```$/, '').trim();
      return JSON.parse(c);
    } catch {}
  }
  
  // Fallback to OpenAI
  if (!process.env.OPENAI_API_KEY) throw new Error('No AI API key configured');
  const res = await axios.post('https://api.openai.com/v1/chat/completions', {
    model: process.env.AI_MODEL || 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.3
  }, {
    headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }
  });
  let c = (res.data.choices?.[0]?.message?.content || '').replace(/^```json\s*/i, '').replace(/```$/, '').trim();
  return JSON.parse(c);
}

async function updateMessage(client, channel, ts, text) {
  try {
    await client.chat.update({ channel, ts, text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] });
  } catch (e) { console.error('Update error:', e); }
}

async function postSummary(client, channel, ts, summary, meta) {
  const blocks = [
    { type: 'divider' },
    {
      type: 'section', text: { type: 'mrkdwn',
        text: `📋 *Conversation Summary*\n#${meta.channelName} · ${meta.startDate} → ${meta.endDate}\n${meta.messageCount} messages analyzed`
      }
    },
    { type: 'divider' },
    { type: 'section', text: { type: 'mrkdwn', text: `*TL;DR*\n${summary.tldr || 'No summary available.'}` } },
    { type: 'divider' }
  ];
  
  if (summary.speakers?.length) {
    const speakerLines = summary.speakers.slice(0, 6).map(s => 
      `• *${s.name}* ${s.emoji || ''} — ${s.messages} msgs`
    ).join('\n');
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `👥 *Participants*\n${speakerLines}` } });
  }
  
  if (summary.decisions?.length) {
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: `✅ *Decisions (${summary.decisions.length})*` } });
    summary.decisions.slice(0, 5).forEach(d => {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `• ${d.text}${d.context ? `\n  _${d.context}_` : ''}` } });
    });
  }
  
  if (summary.actionItems?.length) {
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: `⏭ *Action Items (${summary.actionItems.length})*` } });
    summary.actionItems.slice(0, 5).forEach(a => {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `• ${a.task}${a.person ? `\n  👤 ${a.person}` : ''}${a.deadline ? ` · ⏰ ${a.deadline}` : ''}` } });
    });
  }
  
  if (summary.threads?.length) {
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: `🔶 *Unresolved (${summary.threads.length})*` } });
    summary.threads.slice(0, 3).forEach(t => {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `• *${t.topic}*\n  ${t.context || ''}` } });
    });
  }
  
  if (summary.keyPoints?.length) {
    const points = summary.keyPoints.slice(0, 5).map(p => `• ${p}`).join('\n');
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: `💡 *Key Points*\n${points}` } });
  }
  
  blocks.push(
    { type: 'divider' },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `Summarized by SlackSummarizer · Requested by <@${meta.requestedBy}>` }] }
  );
  
  try {
    await client.chat.postMessage({
      channel, thread_ts: ts,
      text: `📋 Summary of #${meta.channelName} (${meta.messageCount} messages)`,
      blocks
    });
  } catch (e) { console.error('Post error:', e); }
}

// ─── START ────────────────────────────────────────────────────────────────────
(async () => {
  const port = process.env.PORT || 3000;
  
  healthServer.listen(port, () => console.log(`Health: http://localhost:${port}/health`));
  
  await app.start({ port });
  console.log(`SlackSummarizer running on port ${port}`);
})();
