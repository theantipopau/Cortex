# Cortex in Home Assistant: the JARVIS voice and assistant

Home Assistant becomes your personal assistant: you talk to it from the Home Assistant phone app (or a voice speaker), it knows your weather, calendar and home, and it answers in the Cortex JARVIS voice. Cortex is one of its tools, so you can ask what Claude and Freebuff are doing.

Everything here is free: Home Assistant (no Nabu Casa needed), Google Gemini's free tier, Groq's free tier for speech-to-text, and Kokoro on your PC for the voice.

| Piece | Runs on | Cost |
| --- | --- | --- |
| Speech-to-text | Cortex, using your speech service (Groq Whisper) | Free tier |
| The brain (answers, briefing) | Google Gemini in Home Assistant | Free tier |
| Weather, calendar, home | Home Assistant | Free |
| Cortex status, jobs, news headlines | Cortex tools | Free |
| The JARVIS voice | Kokoro + the JARVIS effect, on your PC | Free |

**Your PC must be on with Cortex running** for the voice and the Cortex tools.

> On Gemini's free tier, Google may use your prompts and answers to improve its products. Don't ask it anything you'd keep private.

## 1. In Cortex (Settings)

1. **Voice**: install the neural voice and pick a voice (George is the default). Leave **JARVIS style** on for the effect.
2. **Voice**: make sure there's a Groq key (or a local speech server). That's how Cortex hears you.
3. **Connections**: Home Assistant must be connected. Cortex only lets that machine use its voice and tools.
4. **Remote access**: tick **JARVIS voice for Home Assistant** and **Cortex tools for Home Assistant's AI**. Copy the **Cortex tools URL**.

## 2. Gemini (the brain)

1. Get a free API key at Google AI Studio (aistudio.google.com, then "Get API key"). Don't add billing to its Google Cloud project, so it stays free.
2. In Home Assistant: **Settings, Devices & services, Add integration, Google Gemini**. Paste the key.

## 3. Cortex in Home Assistant

1. **Add integration, Wyoming Protocol**. Host: your PC's IP (Cortex shows it, e.g. 192.168.50.5). Port: `10300`. Home Assistant finds "cortex-speech" and "cortex-jarvis".
2. **Add integration, Model Context Protocol Client**. Paste the Cortex tools URL.

## 4. The assistant

1. **Settings, Voice assistants, Add assistant**. Name it **JARVIS**.
   - Conversation agent: **Google Gemini**. Turn on "Prefer handling commands locally" if you like fast light switching.
   - Speech-to-text: **cortex-speech**. Text-to-speech: **cortex-jarvis**, voice **bm_george** (or lewis, daniel, fable).
2. Open the Gemini conversation agent's options (the cog next to it under Devices & services):
   - **AI tools**: tick **Assist** (device control) **and** the Cortex MCP server.
   - **Instructions**: paste the text below.
3. **Expose** your weather entity and calendars to Assist: **Settings, Voice assistants, Expose**. The assistant can only see what's exposed.
4. Make **JARVIS** the preferred assistant.

### Instructions for the Gemini agent

Replace YOUR_NAME with your name.

```
You are JARVIS: a calm, dry-witted British AI butler for YOUR_NAME's home and their AI coding team (Cortex).
Speak as if aloud: short sentences, no lists, no markdown, no emoji, numbers rounded. Address them as "Sir" now and then, not in every sentence.
For anything about Cortex, Claude, Freebuff, Copilot, coding jobs or the PC (CPU, GPU, disk), use the Cortex tools (cortex_status, cortex_jobs).
Cortex is read-only for you: you can report on it but never start, stop or change anything there.

When YOUR_NAME says "good morning" (or asks for their briefing), give the morning briefing in this order, about 60 to 90 seconds spoken:
1. A one-line greeting with the day and date.
2. Today's weather from the weather entity: now, the high, rain chance, and anything to prepare for.
3. Today's calendar events, with times. If there are none, say the day is clear.
4. Three or four news headlines from news_headlines, one short sentence each.
5. What Cortex did overnight and what it is doing now (cortex_status, cortex_jobs): name the workers, say what finished and what failed, and mention any decision waiting for them.
6. Anything wrong at home: devices unavailable, low batteries, doors or windows open.
End with one short, dry closing line.

Today is {{ now().strftime('%A %d %B %Y') }} and the time is {{ now().strftime('%H:%M') }}.
```

## 5. On your phone

- Install the **Home Assistant** app and sign in to your Home Assistant.
- **Android**: in the app, Settings, Companion app, set Home Assistant as the **default digital assistant**. Long-press the home button to talk.
- **iPhone**: add the Home Assistant **Assist** shortcut to your home screen, Action button or Siri ("Hey Siri, Assist").
- Say "good morning", or ask "what's Cortex up to?", "did Freebuff finish?", "how's the PC?"

Away from home, the app works through however you already reach Home Assistant remotely. Cortex's voice and tools stay on your home network; Home Assistant uses them from inside.

## Troubleshooting

- **No voice / silence**: in Cortex, Settings, Voice, check the neural voice is installed. The first answer after a restart can take a few seconds while the voice model loads.
- **"Cortex speech" errors**: the Groq key is missing or Groq's free limit is used up for now.
- **Home Assistant can't connect to port 10300 or 5392**: Windows Firewall may ask the first time Cortex opens them. Allow on **Private** networks only.
- **Wrong machine**: Cortex lets in only the Home Assistant host from Settings, Connections. If Home Assistant changed IP, reconnect it there.
- **The tools URL leaked**: press **New URL** in Cortex and paste the new one into Home Assistant.
- **News**: ABC News (Australia) top stories by default. To change feeds, add `"feeds": ["https://..."]` to `ha-tools.json` in Cortex's data folder.
