# Integrations cookbook

Recipes for using what Rawi Studio makes, and for driving Rawi from other tools. Every recipe uses
only what ships with Rawi: the export manifest, the local API, MCP and webhooks.

- [Export manifest](#export-manifest)
- [Web: play clips and highlight words](#web-play-clips-and-highlight-words)
- [Unity](#unity)
- [Godot 4](#godot-4)
- [Flutter / React Native](#flutter--react-native)
- [Use Rawi as an OpenAI TTS server](#use-rawi-as-an-openai-tts-server)
- [Scripts and CI over the REST API](#scripts-and-ci-over-the-rest-api)
- [Webhooks: n8n, Zapier, Make, your server](#webhooks)
- [AI agents over MCP](#ai-agents-over-mcp)

## Export manifest

Export (preset web, mobile, unity, godot or master) writes the clips and, with `manifest: json`, a
`manifest.json` next to them:

```json
{
  "project": "Kids Stories",
  "generatedAt": "2026-12-10T12:00:00.000Z",
  "clips": [
    {
      "key": "intro",
      "file": "intro.ogg",
      "text": "مرحبا يا أصدقاء!",
      "tashkeel": "مَرْحَبًا يَا أَصْدِقَاءُ!",
      "durationMs": 1830,
      "provider": "elevenlabs",
      "voice": "…",
      "words": [{ "word": "مرحبا", "start": 0.05, "end": 0.62 }]
    }
  ]
}
```

`words` (seconds) is present only when the take has word timings and the export does not trim
silence (the master preset), because trimming shifts the times. The web preset writes
`voices.js` instead: `window.VOICES = ["intro", …]`, for plain pages without a build step.

## Web: play clips and highlight words

```js
const manifest = await (await fetch('/audio/voice/manifest.json')).json();
const clips = Object.fromEntries(manifest.clips.map((c) => [c.key, c]));

export function say(key, onWord) {
  const clip = clips[key];
  const audio = new Audio(`/audio/voice/${clip.file}`);
  if (clip.words && onWord) {
    audio.ontimeupdate = () => {
      const t = audio.currentTime;
      const i = clip.words.findIndex((w) => t >= w.start && t < w.end);
      if (i >= 0) onWord(i, clip.words[i]);
    };
  }
  return audio.play();
}
```

Use the `ogg` (Opus) format for the smallest files on the web; Safari 17+ plays it. For older Safari,
export MP3.

## Unity

Export with the **unity** preset into `Assets/Resources/Voice`. Unity imports the WAV files as
AudioClips; the manifest is a TextAsset.

```csharp
using System;
using System.Collections.Generic;
using UnityEngine;

[Serializable] public class RawiWord { public string word; public float start; public float end; }
[Serializable] public class RawiClip { public string key; public string file; public string text; public int durationMs; public RawiWord[] words; }
[Serializable] public class RawiManifest { public string project; public RawiClip[] clips; }

public class Voice : MonoBehaviour
{
    public AudioSource source;
    readonly Dictionary<string, RawiClip> clips = new();

    void Awake()
    {
        var json = Resources.Load<TextAsset>("Voice/manifest");
        foreach (var c in JsonUtility.FromJson<RawiManifest>(json.text).clips) clips[c.key] = c;
    }

    public RawiClip Say(string key)
    {
        var clip = clips[key];
        source.clip = Resources.Load<AudioClip>("Voice/" + System.IO.Path.GetFileNameWithoutExtension(clip.file));
        source.Play();
        return clip; // clip.text for subtitles, clip.words for lip-sync or karaoke
    }
}
```

## Godot 4

Export with the **godot** preset (Ogg Vorbis) into `res://voice`.

```gdscript
extends AudioStreamPlayer

var clips := {}

func _ready() -> void:
    var data = JSON.parse_string(FileAccess.get_file_as_string("res://voice/manifest.json"))
    for c in data["clips"]:
        clips[c["key"]] = c

func say(key: String) -> Dictionary:
    var clip = clips[key]
    stream = load("res://voice/" + clip["file"])
    play()
    return clip
```

## Flutter / React Native

Export with the **mobile** preset (M4A/AAC, small and native on iOS and Android) into the app's
assets folder, bundle `manifest.json`, and play `clip.file` with your audio player of choice
(`just_audio`, `expo-av`, `react-native-track-player`). Keys stay the same across languages when you
use **Translate** (Studio tab), so `assets/voice/ar/intro.m4a` and `assets/voice/en/intro.m4a` line up:
export each language's project into its own folder.

## Use Rawi as an OpenAI TTS server

Turn on **Connect → Local API**, copy the token, and point any OpenAI client at Rawi. You get Rawi's
key rotation, model fallbacks, caching and every provider behind one endpoint. `voice` is a name from
your voice library (or `provider:voiceId`).

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:3917/v1", api_key="<Rawi API token>")
with client.audio.speech.with_streaming_response.create(
    model="tts-1", voice="Narrator", input="مرحبا بكم", response_format="mp3"
) as r:
    r.stream_to_file("hello.mp3")
```

Requests count toward the API limits in Settings (characters per call and per day).

## Scripts and CI over the REST API

The full description is at `http://127.0.0.1:3917/openapi.json` (import it into Postman, Insomnia or
an OpenAPI generator). A typical CI step that voices new strings of an app and exports them:

```sh
API=http://127.0.0.1:3917/v1
H=(-H "Authorization: Bearer $RAWI_TOKEN" -H "Content-Type: application/json")
curl -s "${H[@]}" -X POST $API/projects/my-app/import \
  -d "$(jq -n --rawfile c src/i18n/ar.json '{content: $c, format: "json"}')"
curl -s "${H[@]}" -X POST $API/projects/my-app/estimate -d '{"onlyMissing":true}'
curl -s "${H[@]}" -X POST $API/projects/my-app/generate -d '{"onlyMissing":true}'
curl -s "${H[@]}" -X POST $API/projects/my-app/export -d '{"preset":"web","dir":"public/audio/voice"}'
```

Edits over the API are versioned like any other. Name a checkpoint at each release, and next time ask which
lines changed since (`keys`):

```sh
curl -s "${H[@]}" -X POST $API/projects/my-app/checkpoints -d '{"name":"1.4.0"}'
curl -s "${H[@]}" $API/projects/my-app/checkpoints/1.4.0
curl -s "${H[@]}" -X POST $API/projects/my-app/undo -d '{}'
```

The models on this computer (Settings → Models on this computer) work over the API too, free: hear every take back,
approve the best ones, find a sound, clean a take:

```sh
curl -s "${H[@]}" $API/local-models
curl -s "${H[@]}" -X POST $API/projects/my-app/best -d '{"approve":true}'
curl -s "${H[@]}" -X POST $API/sounds/search -d '{"query":"heavy wooden door closing"}'
curl -s "${H[@]}" -X POST $API/takes/$TAKE/clean -d '{}'
```

Without the app running, `pnpm rawi serve` starts the same API from a terminal or a CI machine
(`RAWI_API_TOKEN` sets the token, `RAWI_DATA_DIR` the data folder).

## Webhooks

Add a webhook in **Connect → Webhooks** (or `pnpm rawi webhook add <url> --events generation.completed`).
Each delivery is a JSON POST:

```json
{
  "id": "…",
  "event": "generation.completed",
  "at": "2026-12-10T12:00:00Z",
  "data": { "projectId": "…", "project": "my-app", "generated": 12, "reused": 30, "failed": [], "chars": 840 }
}
```

Verify the signature (Node):

```js
import crypto from 'node:crypto';

function verify(req, rawBody, secret) {
  const ts = req.headers['x-rawi-timestamp'];
  if (Math.abs(Date.now() - Number(ts)) > 5 * 60_000) return false; // too old
  const want = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')}`;
  const got = String(req.headers['x-rawi-signature'] ?? '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
```

- **n8n**: a Webhook node (POST, raw body) → a Code node with the check above → Slack/Email/Git.
- **Zapier / Make**: "Catch Hook" with the URL they give you. Their URLs are public, so the signature is
  what proves the call came from your Rawi.
- Events: `generation.completed`, `take.approved`, `export.completed`, `qa.completed`,
  `translation.completed`, `assemble.completed`, `voice.created`, `crowd.pulled`.

## AI agents over MCP

**Connect → AI tools** adds Rawi to Claude Code, Claude Desktop, Cursor, VS Code / Copilot, Windsurf,
Codex, Gemini CLI, Zed, Cline, LM Studio, Goose, Continue, Junie, opencode, Kiro and Warp. Things to ask:

- "Import `src/i18n/ar.json` into my-app, voice only the missing lines with the Narrator voice, check
  them, and export with the web preset into `public/audio`."
- "Dub `~/Videos/lesson1.mp4` into English with a calm female voice, then give me the dubbed video."
  (prompt `dub_video`)
- "Turn `~/Books/tales.epub` into an audiobook with chapters." (prompt `narrate_book`)
- "Add UI sounds and a calm menu music loop to the kids-game project." (prompt `sound_design`)

- "Read the kids-game script, suggest the sound effects it needs, add the ones I pick and make three versions of each."
- "Check every take with the free local engine, then approve the best take of each line."
- "Make a checkpoint, then rename the Rabbit to Hare in every line and show me what changed."

Agents can only see projects with the agent switch on (Project tab), and paid work is capped per call
and per day (Settings).
