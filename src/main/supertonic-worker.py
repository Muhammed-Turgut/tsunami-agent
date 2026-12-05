# Warm Supertonic process for voice.js: loads the model once, then turns text into raw audio on request.
# One process serves every agent: each request names its own built-in voice (M1..M5, F1..F5).
# The first start downloads the model (~400 MB) into ~/.cache/supertonic3 (SUPERTONIC_CACHE_DIR overrides).
# stdin: one JSON object per line, {"id": <uint32>, "text": "...", "voice": "M1", "speed": <float, optional>}.
# stdout: frames of [uint32 id][uint32 length][length bytes of s16le mono PCM, 44100 Hz]; length 0 ends request id.
import json
import struct
import sys

import numpy as np
from supertonic import TTS

LANG = "tr"
DEFAULT_VOICE = "M1"
STEPS = 8  # quality 5..12; 8 is the library default


def main():
    tts = TTS(auto_download=True)
    if int(tts.sample_rate) != 44100:  # voice.js plays at 44100 Hz
        print(f"supertonic-worker: unexpected sample rate {tts.sample_rate}", file=sys.stderr, flush=True)
    processor = tts.model.text_processor
    styles = {}
    out = sys.stdout.buffer
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = int(req["id"]) & 0xFFFFFFFF
            text = str(req.get("text", ""))
            voice = str(req.get("voice") or DEFAULT_VOICE)
            speed = min(2.0, max(0.7, float(req.get("speed") or 1.05)))
        except (ValueError, KeyError, TypeError):
            continue
        try:
            # Characters the model cannot read would fail the whole sentence: they are dropped instead.
            _, bad = processor.validate_text(text)
            if bad:
                text = "".join(" " if c in bad else c for c in text)
            text = " ".join(text.split())
            if text:
                if voice not in styles:
                    styles[voice] = tts.get_voice_style(voice if voice in tts.voice_style_names else DEFAULT_VOICE)
                wav, _ = tts.synthesize(text, voice_style=styles[voice], total_steps=STEPS, speed=speed, lang=LANG)
                data = (np.clip(wav[0], -1.0, 1.0) * 32767).astype("<i2").tobytes()
            if text and data:
                out.write(struct.pack("<II", rid, len(data)))
                out.write(data)
                out.flush()
        except Exception as e:  # one bad sentence must not kill the warm process
            print(f"supertonic-worker: {e}", file=sys.stderr, flush=True)
        out.write(struct.pack("<II", rid, 0))
        out.flush()


if __name__ == "__main__":
    main()
