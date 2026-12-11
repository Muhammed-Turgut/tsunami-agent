# Warm faster-whisper process for dictation.js: loads the model once, then turns recorded speech into text.
# argv: [model name or path, language]. stdin: one JSON object per line, {"id": <int>, "path": "<raw s16le 16 kHz mono file>"}.
# stdout: one JSON object per line, {"id": <int>, "text": "..."} or {"id": <int>, "error": "..."};
# {"ready": true} once the model is loaded.
import json
import sys

import numpy as np
from faster_whisper import WhisperModel


def main():
    model_name = sys.argv[1] if len(sys.argv) > 1 else "small"
    language = sys.argv[2] if len(sys.argv) > 2 else "tr"
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    out = sys.stdout
    out.write(json.dumps({"ready": True}) + "\n")
    out.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = int(req["id"])
            path = str(req["path"])
        except (ValueError, KeyError, TypeError):
            continue
        try:
            audio = np.fromfile(path, dtype="<i2").astype(np.float32) / 32768.0
            segments, _ = model.transcribe(audio, language=language, beam_size=5, vad_filter=True)
            text = " ".join(s.text.strip() for s in segments).strip()
            res = {"id": rid, "text": text}
        except Exception as e:  # one bad recording must not kill the warm process
            res = {"id": rid, "error": str(e)}
        out.write(json.dumps(res, ensure_ascii=False) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
