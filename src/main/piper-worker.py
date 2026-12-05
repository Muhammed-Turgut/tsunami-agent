# Warm Piper process for voice.js: loads the model once, then turns text into raw audio on request.
# stdin: one JSON object per line, {"id": <uint32>, "text": "...", "length_scale": <float, optional>}.
# stdout: frames of [uint32 id][uint32 length][length bytes of s16le mono PCM]; length 0 ends request id.
import json
import struct
import sys

try:
    from piper_tts import PiperVoice, SynthesisConfig
except ImportError:  # piper-tts < 1.9
    from piper import PiperVoice, SynthesisConfig


def main():
    model = sys.argv[1]
    length_scale = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
    voice = PiperVoice.load(model)
    config = SynthesisConfig(length_scale=length_scale)
    out = sys.stdout.buffer
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = int(req["id"]) & 0xFFFFFFFF
            text = str(req.get("text", ""))
            scale = float(req.get("length_scale") or length_scale)
            scale = min(3.0, max(0.3, scale))
        except (ValueError, KeyError, TypeError):
            continue
        try:
            config.length_scale = scale
            for chunk in voice.synthesize(text, syn_config=config):
                data = chunk.audio_int16_bytes
                out.write(struct.pack("<II", rid, len(data)))
                out.write(data)
                out.flush()
        except Exception as e:  # one bad sentence must not kill the warm process
            print(f"piper-worker: {e}", file=sys.stderr, flush=True)
        out.write(struct.pack("<II", rid, 0))
        out.flush()


if __name__ == "__main__":
    main()
