#!/usr/bin/env python3
"""Rawi Studio sidecar: open text-to-speech models on this computer, behind a small local HTTP API.

Rawi starts this script from its own virtual environment (<data>/sidecar/venv) and talks to it on
127.0.0.1 with a random token (env RAWI_SIDECAR_TOKEN, required on every request). Standard library only;
the engines import their own packages lazily, so `--engines dummy` runs on a bare Python >= 3.10.

API (JSON unless noted; errors are {"error": {"message": ...}}):
  GET    /health            engines (installed, loaded), device, busy
  GET    /voices            built-in speakers of the enabled engines + cloned reference voices
  POST   /synthesize        {text, engine, voice?, language?, speed?, seed?, exaggeration?, cfg_weight?,
                             temperature?} -> audio/wav
  POST   /clone             {name, audio_base64, language?, filename?, transcript?} -> the new voice
  POST   /convert           {audio_base64, voice? | target_base64?} -> audio/wav: the same performance in
                            another voice (needs the chatterbox engine)
  POST   /dialect           {audio_base64} -> {labels: [{label, score}]} (needs the dialect engine)
  DELETE /voices/<id>       remove a cloned voice

Engines (APIs checked 2026-12-10 against the official READMEs, sources and PyPI metadata):
  chatterbox  Resemble AI Chatterbox Multilingual (pip chatterbox-tts==0.1.7; code and weights MIT; the project
              is archived since August 2026). ChatterboxMultilingualTTS.from_pretrained(device) then
              generate(text, language_id, audio_prompt_path=None, exaggeration=0.5, cfg_weight=0.5,
              temperature=0.8) -> torch tensor (1, n) at model.sr (24 kHz). 23 languages incl. Arabic; zero-shot
              cloning from a reference clip (it uses the first 10 s). No speed argument (we time-stretch with
              librosa, one of its dependencies) and at most 1000 speech tokens per call (we split long text into
              sentences). Its output always carries Resemble's imperceptible Perth watermark.
  silma       SILMA AI SILMA TTS v1 (pip silma-tts==1.0.5, 2026-03-14; code MIT, weights silma-ai/silma-tts
              Apache-2.0; an F5-TTS model, 150M parameters). SilmaTTS(device=..., hf_cache_dir=...,
              enable_normalizer=..., force_tashkeel=...) then infer(ref_file, ref_text, gen_text, speed=1.0,
              seed=None, normalize_numbers=..., force_tashkeel=...) -> (wav numpy, 24000, spectrogram). Arabic (MSA)
              and English; every voice is a reference clip plus its exact transcript (at most 8.05 s: longer clips are
              cut and re-transcribed with Whisper large-v3-turbo, a 1.6 GB download, which we never trigger).
              Text without tashkeel gets it from CATT (catt-tashkeel 1.0.2, Apache-2.0, ONNX, downloads ~0.2 GB once).
              Its NeMo number normaliser needs pynini (wheels for Linux x86_64 only), so silma-tts is installed with
              --no-deps, NeMo is replaced by a stub, and numbers are spelled with num2words. The voice bundled in the
              package (ar.ref.24k.wav) is "do not use commercially" per the README, so it is never used; the built-in
              voice is "silma-ref-voice-commercial.wav" (added 2026-11-20, commit acf5a9c), downloaded once and
              checked by SHA-256.
  kokoro      hexgrad Kokoro-82M (pip kokoro==0.9.4, Python < 3.13; code and weights Apache-2.0).
              KPipeline(lang_code, repo_id='hexgrad/Kokoro-82M', device=...)(text, voice=..., speed=...) yields
              (graphemes, phonemes, audio) chunks at 24 kHz. No Arabic, no cloning.
  dummy       A sine tone, for tests and demos. Needs nothing.

Usage: python rawi_sidecar.py --engines chatterbox,kokoro --data <dir> [--port 0]
Prints one line `RAWI_SIDECAR_READY {"port": N}` once it listens.
       python rawi_sidecar.py --check <engine>   imports the engine's packages (exit 0 when they load).
"""

from __future__ import annotations

import argparse
import base64
import hmac
import importlib.util
import io
import json
import math
import os
import re
import secrets
import shutil
import sys
import tempfile
import threading
import time
import wave
from array import array
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.0.0"
MAX_BODY = 80 * 1024 * 1024  # clone samples arrive base64-encoded
MIN_SAMPLE_SECONDS = 3.0
CHUNK_CHARS = 300  # Chatterbox stops at 1000 speech tokens (about 40 s); long text goes sentence by sentence


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# ----------------------------------------------------------------------------- audio helpers


def wav_bytes(samples, sample_rate: int) -> bytes:
    """Mono float samples in [-1, 1] (list, array, numpy or torch) -> 16-bit PCM WAV."""
    if hasattr(samples, "detach"):  # torch tensor
        samples = samples.detach().float().cpu().numpy()
    if hasattr(samples, "reshape"):  # numpy
        import numpy as np

        pcm = (np.clip(samples.reshape(-1), -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    else:
        pcm = array("h", (int(max(-1.0, min(1.0, s)) * 32767) for s in samples))
        if sys.byteorder == "big":
            pcm.byteswap()
        pcm = pcm.tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm)
    return buf.getvalue()


def wav_seconds(data: bytes) -> float | None:
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    except Exception:
        return None


def has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def pick_device() -> str:
    forced = os.environ.get("RAWI_SIDECAR_DEVICE")
    if forced:
        return forced
    if not has_module("torch"):
        return "cpu"
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def seed_everything(seed) -> None:
    if seed is None:
        return
    import random

    random.seed(int(seed))
    if has_module("numpy"):
        import numpy as np

        np.random.seed(int(seed) % (2**32))
    if has_module("torch"):
        import torch

        torch.manual_seed(int(seed))


# ----------------------------------------------------------------------------- engines


class Engine:
    data = ""  # the sidecar's data folder, set by Sidecar
    id = ""
    label = ""
    module = ""  # importable when installed
    license = ""
    clone = False
    languages: list[str] = []

    def __init__(self) -> None:
        self.model = None

    def installed(self) -> bool:
        return has_module(self.module) if self.module else True

    def builtin_voices(self) -> list[dict]:
        return []

    def default_voice(self) -> str:
        return ""

    def load(self, device: str) -> None:
        pass

    def check(self) -> None:
        """Import the engine's packages (rawi_sidecar.py --check); raises when they do not load."""
        if self.module:
            importlib.import_module(self.module)

    def synthesize(self, text: str, voice: dict | None, req: dict, device: str) -> tuple[object, int]:
        raise NotImplementedError


class DummyEngine(Engine):
    id = "dummy"
    label = "Test tone (dummy)"
    license = "MIT (Rawi Studio)"
    clone = True
    languages = ["ar", "en"]
    TONES = {"low": 220.0, "high": 440.0}

    def builtin_voices(self):
        return [{"id": f"dummy:{k}", "name": f"Tone {k} ({int(f)} Hz)", "engine": self.id, "kind": "builtin"}
                for k, f in self.TONES.items()]

    def default_voice(self):
        return "dummy:low"

    def load(self, device):
        self.model = True

    def synthesize(self, text, voice, req, device):
        sr = 24000
        if voice and voice.get("kind") == "clone":
            freq = 200.0 + (int(voice["id"][-4:], 16) % 400)
        else:
            freq = self.TONES.get((voice or {}).get("id", "dummy:low").split(":")[-1], 220.0)
        speed = float(req.get("speed") or 1.0)
        seconds = max(0.4, min(10.0, len(text) * 0.06 / max(0.25, speed)))
        n = int(sr * seconds)
        fade = int(sr * 0.02)
        out = []
        for i in range(n):
            env = min(1.0, i / fade, (n - i) / fade)
            out.append(0.3 * env * math.sin(2 * math.pi * freq * i / sr))
        return out, sr


class ChatterboxEngine(Engine):
    id = "chatterbox"
    label = "Chatterbox Multilingual (Resemble AI)"
    module = "chatterbox"
    license = "MIT"
    clone = True
    # SUPPORTED_LANGUAGES of chatterbox.mtl_tts (23 languages), checked 2026-12-10.
    languages = ["ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl",
                 "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh"]

    def builtin_voices(self):
        return [{"id": "chatterbox:default", "name": "Chatterbox default voice", "engine": self.id,
                 "kind": "builtin"}]

    def default_voice(self):
        return "chatterbox:default"

    def load(self, device):
        if self.model is not None:
            return
        need_watermarker()
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        # 0.1.7 maps the CUDA-saved checkpoints to the CPU itself on cpu / mps.
        self.model = ChatterboxMultilingualTTS.from_pretrained(device=device)

    def synthesize(self, text, voice, req, device):
        import numpy as np

        language = (req.get("language") or "").lower().split("-")[0] or guess_language(text)
        if language not in self.languages:
            raise ApiError(400, f"Chatterbox does not speak '{language}'. Languages: {', '.join(self.languages)}")
        kwargs = {}
        if voice and voice.get("kind") == "clone":
            kwargs["audio_prompt_path"] = voice["path"]
        for key in ("exaggeration", "cfg_weight", "temperature"):
            if req.get(key) is not None:
                kwargs[key] = max(0.0, min(2.0, float(req[key])))
        sr = int(self.model.sr)
        pause = np.zeros(int(sr * 0.25), dtype="float32")
        parts = []
        for chunk in split_text(text, CHUNK_CHARS):
            wav = self.model.generate(chunk, language, **kwargs)
            parts.extend([wav.detach().float().cpu().numpy().reshape(-1), pause])
        audio = np.concatenate(parts[:-1])
        speed = float(req.get("speed") or 1.0)
        if abs(speed - 1.0) > 0.01:
            import librosa

            audio = librosa.effects.time_stretch(audio, rate=max(0.5, min(2.0, speed)))
        return audio, sr


    # chatterbox.vc.ChatterboxVC (same package and weights, checked 2026-12-25): generate(audio, target_voice_path)
    # keeps the words, timing and feeling of the recording and changes who says it.
    def convert(self, source: str, target: str | None, device: str) -> tuple[object, int]:
        import librosa
        import numpy as np
        import soundfile

        if getattr(self, "vc", None) is None:
            need_watermarker()
            from chatterbox.vc import ChatterboxVC

            self.vc = ChatterboxVC.from_pretrained(device)
        audio, sr = librosa.load(source, sr=24000)
        parts = []
        with tempfile.TemporaryDirectory(prefix="rawi-vc-") as tmp:
            for i, piece in enumerate(split_audio(audio, sr, 24.0)):
                file = os.path.join(tmp, f"{i}.wav")
                soundfile.write(file, piece, sr)
                out = self.vc.generate(file, target_voice_path=target)
                parts.append(out.detach().float().cpu().numpy().reshape(-1))
        return np.concatenate(parts), int(self.vc.sr)


def need_watermarker() -> None:
    """Installs from before 2026-12-25 lack setuptools, which Chatterbox needs to mark its audio."""
    import perth

    if perth.PerthImplicitWatermarker is None:
        raise ApiError(503, "Chatterbox is not complete. Choose Repair for it in Settings > Local models.")


class DialectEngine(Engine):
    """HuBERT fine-tuned on ADI17 and QASR (Apache-2.0), checked 2026-12-25 on its model card."""

    id = "dialect"
    label = "Arabic dialect check"
    module = "transformers"
    license = "Apache-2.0"
    languages = ["ar"]
    REPO = "IbrahimAmin/hubert-arabic-spoken-dialect-classifier"
    REVISION = "428745539b9f99a94310c971b9a87591939c5cad"

    def load(self, device):
        if self.model is not None:
            return
        from transformers import HubertForSequenceClassification, Wav2Vec2FeatureExtractor

        self.features = Wav2Vec2FeatureExtractor.from_pretrained(self.REPO, revision=self.REVISION)
        # safetensors only: the repository also holds a pickle file, which must never be loaded.
        self.model = HubertForSequenceClassification.from_pretrained(
            self.REPO, revision=self.REVISION, use_safetensors=True).eval()

    def classify(self, samples) -> list[dict]:
        import torch

        inputs = self.features(samples, sampling_rate=16000, return_tensors="pt")
        with torch.no_grad():
            p = self.model(**inputs).logits.softmax(-1)[0].tolist()
        labels = self.model.config.id2label
        return sorted(({"label": labels[i], "score": round(v, 5)} for i, v in enumerate(p)),
                      key=lambda x: -x["score"])

    def synthesize(self, text, voice, req, device):
        raise ApiError(400, "The dialect check does not speak.")


class KokoroEngine(Engine):
    id = "kokoro"
    label = "Kokoro 82M (hexgrad)"
    module = "kokoro"
    license = "Apache-2.0"
    clone = False
    # lang_code letters of KPipeline. Japanese and Chinese need extra misaki packages, so they are left out.
    LANG = {"en-us": "a", "en": "a", "en-gb": "b", "es": "e", "fr": "f", "hi": "h", "it": "i", "pt": "p"}
    languages = ["en", "en-gb", "es", "fr", "hi", "it", "pt"]
    # voices/*.pt of hexgrad/Kokoro-82M (first letter = language, second = gender), without ja / zh.
    VOICES = ["af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova",
              "af_river", "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam",
              "am_michael", "am_onyx", "am_puck", "am_santa", "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
              "bm_daniel", "bm_fable", "bm_george", "bm_lewis", "ef_dora", "em_alex", "em_santa", "ff_siwis",
              "hf_alpha", "hf_beta", "hm_omega", "hm_psi", "if_sara", "im_nicola", "pf_dora", "pm_alex",
              "pm_santa"]
    VOICE_LANG = {"a": "en", "b": "en-gb", "e": "es", "f": "fr", "h": "hi", "i": "it", "p": "pt"}

    def __init__(self):
        super().__init__()
        self.pipelines: dict = {}
        self.device = "cpu"

    def builtin_voices(self):
        return [{"id": f"kokoro:{v}", "name": f"Kokoro {v}", "engine": self.id, "kind": "builtin",
                 "language": self.VOICE_LANG.get(v[0])} for v in self.VOICES]

    def default_voice(self):
        return "kokoro:af_heart"

    def load(self, device):
        import kokoro  # noqa: F401  (fails early when it is not installed)

        self.device = device
        self.model = True

    def pipeline(self, code: str):
        if code not in self.pipelines:
            from kokoro import KPipeline

            # 82M parameters run fast on the CPU; 0.9.4 never picks MPS itself, so neither do we.
            dev = "cuda" if self.device == "cuda" else "cpu"
            self.pipelines[code] = KPipeline(lang_code=code, repo_id="hexgrad/Kokoro-82M", device=dev)
        return self.pipelines[code]

    def synthesize(self, text, voice, req, device):
        if voice and voice.get("kind") == "clone":
            raise ApiError(400, "Kokoro cannot use cloned voices. Choose the Chatterbox or SILMA model for them.")
        name = (voice or {}).get("id", self.default_voice()).split(":", 1)[-1]
        language = (req.get("language") or "").lower()
        code = self.LANG.get(language) or self.LANG.get(language.split("-")[0]) or name[0]
        if code not in self.VOICE_LANG:
            raise ApiError(400, f"Kokoro does not speak '{language or name}'. It has no Arabic voices.")
        import numpy as np

        chunks = [np.asarray(audio.detach().cpu() if hasattr(audio, "detach") else audio, dtype="float32")
                  for _, _, audio in self.pipeline(code)(text, voice=name, speed=float(req.get("speed") or 1.0))
                  if audio is not None]
        if not chunks:
            raise ApiError(500, "Kokoro returned no audio.")
        return np.concatenate(chunks), 24000


class SilmaEngine(Engine):
    id = "silma"
    label = "SILMA TTS (SILMA AI)"
    module = "silma_tts"
    license = "Apache-2.0 weights, MIT code"
    clone = True
    languages = ["ar", "en"]
    MAX_REF_SECONDS = 8.0  # silma_tts cuts longer references at 8.05 s and then transcribes them with Whisper
    # SILMA's reference voice for commercial use (README, "License" 3.), pinned to the commit that added it.
    VOICE_URL = ("https://raw.githubusercontent.com/SILMA-AI/silma-tts/acf5a9cce775710d2ab06d20d2b336940cee3641/"
                 "src/silma_tts/infer/ref_audio_samples/silma-ref-voice-commercial.wav")
    VOICE_SHA256 = "1c2e349fe42bf562932c00a51001e94970d3c210128e6a1ade89bb18148bd6ec"
    VOICE_TEXT = "ويدقق النظر في القرآن الكريم وسائر الكتب السماوية ويتبع مسالك الرسل العظام عليهم الصلاة والسلام."

    def builtin_voices(self):
        return [{"id": "silma:commercial", "name": "SILMA reference voice (Arabic)", "engine": self.id,
                 "kind": "builtin", "language": "ar"}]

    def default_voice(self):
        return "silma:commercial"

    @staticmethod
    def stub_nemo() -> None:
        """silma_tts imports NeMo's Normalizer at module level; without pynini that import fails. We never use it."""
        try:
            importlib.import_module("nemo_text_processing.text_normalization.normalize")
            return
        except Exception:
            pass
        import types

        names = ["nemo_text_processing", "nemo_text_processing.text_normalization",
                 "nemo_text_processing.text_normalization.normalize"]
        for n in names:
            sys.modules[n] = types.ModuleType(n)

        class Normalizer:  # noqa: D401  stand-in, never constructed (enable_normalizer=False)
            def __init__(self, *args, **kwargs):
                raise RuntimeError("NeMo text normalisation is not installed.")

        sys.modules[names[-1]].Normalizer = Normalizer

    def check(self):
        self.stub_nemo()
        importlib.import_module("silma_tts.api")
        importlib.import_module("num2words")

    def models_dir(self) -> str:
        return os.environ.get("HF_HOME") or os.path.join(self.data or ".", "models")

    def load(self, device):
        if self.model is not None:
            return
        self.stub_nemo()
        from silma_tts.api import SilmaTTS

        self.model = SilmaTTS(device=device, hf_cache_dir=os.path.join(self.models_dir(), "hub"),
                              enable_normalizer=False, force_tashkeel=True)

    def builtin_reference(self) -> str:
        folder = os.path.join(self.models_dir(), "silma")
        path = os.path.join(folder, "silma-ref-voice-commercial.wav")
        if os.path.isfile(path):
            return path
        import hashlib
        import ssl
        import urllib.request

        os.makedirs(folder, exist_ok=True)
        try:
            import certifi  # installed with requests; Python builds without system certificates need it

            ctx = ssl.create_default_context(cafile=certifi.where())
        except ImportError:
            ctx = ssl.create_default_context()
        with urllib.request.urlopen(self.VOICE_URL, timeout=60, context=ctx) as r:
            data = r.read(5 * 1024 * 1024)
        if hashlib.sha256(data).hexdigest() != self.VOICE_SHA256:
            raise ApiError(502, "The SILMA reference voice did not download correctly (checksum mismatch).")
        with open(path + ".part", "wb") as f:
            f.write(data)
        os.replace(path + ".part", path)
        return path

    def reference(self, voice: dict | None) -> tuple[str, str]:
        """(clip trimmed of edge silence, transcript): what SILMA clones from."""
        if voice and voice.get("kind") == "clone":
            text = (voice.get("transcript") or "").strip()
            if not text:
                raise ApiError(400, f"SILMA needs the words spoken in the sample of '{voice.get('name')}'. Clone the "
                               "voice again and type what is said in the recording (3-8 seconds of speech).")
            source, out = voice["path"], os.path.join(os.path.dirname(voice["path"]), "silma-ref.wav")
        else:
            source = self.builtin_reference()
            text, out = self.VOICE_TEXT, source[:-4] + ".trimmed.wav"
        if not os.path.isfile(out) or os.path.getmtime(out) < os.path.getmtime(source):
            samples, sr = trim_silence(source)
            with open(out, "wb") as f:
                f.write(wav_bytes(samples, sr))
        with open(out, "rb") as f:
            seconds = wav_seconds(f.read()) or 0.0
        if seconds > self.MAX_REF_SECONDS + 0.05:
            raise ApiError(400, f"SILMA clones from at most {self.MAX_REF_SECONDS:.0f} seconds of speech; the sample of "
                           f"'{(voice or {}).get('name')}' has {seconds:.1f} s. Clone it again from a shorter recording "
                           "with its transcript.")
        return out, text

    def synthesize(self, text, voice, req, device):
        language = (req.get("language") or "").lower().split("-")[0] or guess_language(text)
        if language not in self.languages:
            raise ApiError(400, f"SILMA speaks Arabic and English, not '{language}'.")
        ref_file, ref_text = self.reference(voice)
        text = spell_numbers(text, language)
        # SILMA adds tashkeel (CATT) only to text that has none, and never when Rawi says the line holds Quran.
        tashkeel = req.get("tashkeel") is not False and not re.search(r"[ً-ْ]", text)
        seed = req.get("seed")
        wav, sr, _ = self.model.infer(ref_file=ref_file, ref_text=ref_text, gen_text=text,
                                      speed=max(0.5, min(2.0, float(req.get("speed") or 1.0))),
                                      seed=None if seed is None else int(seed) % (2**32),
                                      normalize_numbers=False, force_tashkeel=tashkeel,
                                      show_info=lambda *a, **k: None)
        return wav, int(sr)


def trim_silence(path: str, threshold_db: float = -42.0, margin: float = 0.15):
    """Mono float samples of a WAV without its leading and trailing silence (10 ms frames under threshold)."""
    import numpy as np
    import soundfile as sf

    audio, sr = sf.read(path, dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    frame = max(1, sr // 100)
    n = len(audio) // frame
    if n == 0:
        return audio, sr
    rms = np.sqrt((audio[: n * frame].reshape(n, frame) ** 2).mean(axis=1) + 1e-12)
    loud = np.nonzero(20 * np.log10(rms) > threshold_db)[0]
    if not len(loud):
        return audio, sr
    pad = int(margin * sr)
    return audio[max(0, loud[0] * frame - pad): min(len(audio), (loud[-1] + 1) * frame + pad)], sr


NUMBER = re.compile(r"[0-9٠-٩۰-۹]+(?:[.,٫٬][0-9٠-٩۰-۹]+)*")


def spell_numbers(text: str, language: str) -> str:
    """Digits (Western, Arabic-Indic, Persian) as words, in place of SILMA's NeMo normaliser."""
    if not NUMBER.search(text):
        return text
    from num2words import num2words

    digits = str.maketrans("٠١٢٣٤٥٦٧٨٩"
                           "۰۱۲۳۴۵۶۷۸۹", "0123456789" * 2)

    def say(m: re.Match) -> str:
        raw = m.group(0).translate(digits).replace("٬", ",").replace("٫", ".")
        if re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", raw):
            raw = raw.replace(",", "")  # thousands separators
        elif "," in raw:
            return m.group(0)  # a list such as 1,2,3: leave it
        try:
            if language != "ar":
                return num2words(float(raw) if "." in raw else int(raw), lang="en")
            whole, _, frac = raw.partition(".")
            words = num2words(int(whole), lang="ar")
            if frac:  # 3.5 -> "ثلاثة فاصلة خمسة"; 3.05 -> "... فاصلة صفر خمسة"
                lead = len(frac) - len(frac.lstrip("0"))
                rest = [num2words(int(frac), lang="ar")] if frac.strip("0") else []
                words += " فاصلة " + " ".join(["صفر"] * (lead or (0 if rest else 1)) + rest)
            return re.sub(r"(^|\s)و\s+", r"\1و", words)  # num2words writes "و ستة": the conjunction joins the word
        except Exception:
            return m.group(0)

    return NUMBER.sub(say, text)


def split_text(text: str, limit: int) -> list[str]:
    """Sentences (Arabic and Latin punctuation) packed into chunks of at most `limit` characters."""
    sentences = [s.strip() for s in re.split(r"(?<=[.!?\u061F\u06D4\u2026])\s+|\n+", text) if s.strip()]
    chunks: list[str] = []
    for s in sentences:
        while len(s) > limit:  # one very long sentence: cut at the last comma or space before the limit
            cut = max(s.rfind("\u060C", 0, limit), s.rfind(",", 0, limit), s.rfind(" ", 0, limit))
            cut = cut + 1 if cut > limit // 3 else limit
            chunks.append(s[:cut].strip())
            s = s[cut:].strip()
        if chunks and len(chunks[-1]) + 1 + len(s) <= limit:
            chunks[-1] += " " + s
        elif s:
            chunks.append(s)
    return chunks or [text]


def split_audio(audio, sr: int, limit: float) -> list:
    """Pieces of at most `limit` seconds, cut at the quietest moment of each piece's last third."""
    import numpy as np

    pieces = []
    size = int(limit * sr)
    hop = sr // 50
    while len(audio) > size:
        start = size * 2 // 3
        level = [float(np.square(audio[i:i + hop]).sum()) for i in range(start, size - hop, hop)]
        cut = start + int(np.argmin(level)) * hop + hop // 2
        pieces.append(audio[:cut])
        audio = audio[cut:]
    pieces.append(audio)
    return pieces


def guess_language(text: str) -> str:
    return "ar" if re.search(r"[؀-ۿݐ-ݿࢠ-ࣿ]", text) else "en"


ENGINES = {e.id: e for e in (ChatterboxEngine, SilmaEngine, KokoroEngine, DialectEngine, DummyEngine)}


# ----------------------------------------------------------------------------- state


def wav_field(req: dict, name: str) -> bytes:
    try:
        data = base64.b64decode(str(req.get(name) or ""), validate=True)
    except Exception:
        raise ApiError(400, f"{name} is not valid base64.") from None
    if wav_seconds(data) is None:
        raise ApiError(400, f"{name} must be a WAV file.")
    return data


class Sidecar:
    def __init__(self, engine_ids: list[str], data: str):
        unknown = [e for e in engine_ids if e not in ENGINES]
        if unknown:
            raise SystemExit(f"Unknown engine(s): {', '.join(unknown)}. Known: {', '.join(ENGINES)}")
        self.engines = {e: ENGINES[e]() for e in engine_ids}
        for engine in self.engines.values():
            engine.data = data
        self.voices_dir = os.path.join(data, "voices")
        os.makedirs(self.voices_dir, exist_ok=True)
        self.lock = threading.Lock()
        self.busy = False
        self._device = None

    @property
    def device(self) -> str:
        if self._device is None:
            self._device = pick_device()
        return self._device

    def health(self) -> dict:
        return {
            "ok": True,
            "version": VERSION,
            "python": sys.version.split()[0],
            "device": self.device,
            "busy": self.busy,
            "engines": [
                {"id": e.id, "label": e.label, "installed": e.installed(), "loaded": e.model is not None,
                 "clone": e.clone, "languages": e.languages, "license": e.license}
                for e in self.engines.values()
            ],
        }

    def cloned(self) -> list[dict]:
        out = []
        for vid in sorted(os.listdir(self.voices_dir)):
            meta_file = os.path.join(self.voices_dir, vid, "meta.json")
            if not os.path.isfile(meta_file):
                continue
            with open(meta_file, encoding="utf-8") as f:
                meta = json.load(f)
            meta.update({"id": vid, "kind": "clone", "path": os.path.join(self.voices_dir, vid, "sample.wav")})
            out.append(meta)
        return out

    def voices(self) -> list[dict]:
        out = []
        for e in self.engines.values():
            out.extend(e.builtin_voices())
        for v in self.cloned():
            out.append({k: v.get(k) for k in ("id", "name", "language", "kind", "created")})
        return out

    def find_voice(self, vid: str) -> dict | None:
        if not vid:
            return None
        for e in self.engines.values():
            for v in e.builtin_voices():
                if v["id"] == vid:
                    return v
        if re.fullmatch(r"clone-[0-9a-f]{8,32}", vid):
            for v in self.cloned():
                if v["id"] == vid:
                    return v
        raise ApiError(404, f"Unknown voice '{vid}'.")

    def synthesize(self, req: dict) -> bytes:
        text = str(req.get("text") or "").strip()
        if not text:
            raise ApiError(400, "No text to say.")
        engine_id = req.get("engine") or next(iter(self.engines))
        engine = self.engines.get(engine_id)
        if engine is None:
            raise ApiError(400, f"Engine '{engine_id}' is not enabled. Enabled: {', '.join(self.engines)}")
        if not engine.installed():
            raise ApiError(503, f"{engine.label} is not installed. Install it in Rawi (Settings > Local models).")
        voice = self.find_voice(str(req.get("voice") or "")) or self.find_voice(engine.default_voice())
        if voice and voice.get("kind") == "builtin" and voice.get("engine") != engine.id:
            raise ApiError(400, f"Voice '{voice['id']}' belongs to {voice['engine']}, not {engine.id}.")
        with self.lock:
            self.busy = True
            try:
                engine.load(self.device)
                seed_everything(req.get("seed"))
                samples, sr = engine.synthesize(text, voice, req, self.device)
            finally:
                self.busy = False
        return wav_bytes(samples, sr)

    def engine_for(self, engine_id: str) -> Engine:
        engine = self.engines.get(engine_id)
        if engine is None or not engine.installed():
            raise ApiError(503, f"{ENGINES[engine_id].label} is not installed. Install it in Rawi (Settings > Local models).")
        return engine

    def convert(self, req: dict) -> bytes:
        source = wav_field(req, "audio_base64")
        if "dummy" in self.engines and "chatterbox" not in self.engines:  # tests: the recording comes back
            return source
        engine = self.engine_for("chatterbox")
        with tempfile.TemporaryDirectory(prefix="rawi-convert-") as tmp:
            src = os.path.join(tmp, "source.wav")
            with open(src, "wb") as f:
                f.write(source)
            target = None  # Chatterbox's own voice
            if req.get("target_base64"):
                target = os.path.join(tmp, "target.wav")
                with open(target, "wb") as f:
                    f.write(wav_field(req, "target_base64"))
            elif req.get("voice"):
                voice = self.find_voice(str(req["voice"]))
                if voice and voice.get("kind") == "clone":
                    target = voice["path"]
                elif voice and voice.get("id") != "chatterbox:default":
                    raise ApiError(400, "Choose a cloned voice or the Chatterbox default voice.")
            with self.lock:
                self.busy = True
                try:
                    samples, sr = engine.convert(src, target, self.device)
                finally:
                    self.busy = False
        return wav_bytes(samples, sr)

    def dialect(self, req: dict) -> dict:
        data = wav_field(req, "audio_base64")
        engine = self.engine_for("dialect")
        import numpy as np

        with wave.open(io.BytesIO(data), "rb") as w:
            if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (16000, 1, 2):
                raise ApiError(400, "The audio must be 16 kHz mono 16-bit WAV.")
            samples = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32") / 32768.0
        if len(samples) < 16000:
            raise ApiError(400, "The recording is too short to tell.")
        with self.lock:
            self.busy = True
            try:
                engine.load(self.device)
                return {"labels": engine.classify(samples)}
            finally:
                self.busy = False

    def clone(self, req: dict) -> dict:
        name = str(req.get("name") or "").strip()[:120]
        if not name:
            raise ApiError(400, "Give the voice a name.")
        try:
            data = base64.b64decode(str(req.get("audio_base64") or ""), validate=True)
        except Exception:
            raise ApiError(400, "audio_base64 is not valid base64.") from None
        seconds = wav_seconds(data)
        if seconds is None:
            raise ApiError(400, "The sample must be a WAV file.")
        if seconds < MIN_SAMPLE_SECONDS:
            raise ApiError(400, f"The sample is too short ({seconds:.1f} s). About 10 seconds of clear speech works best.")
        vid = f"clone-{secrets.token_hex(6)}"
        folder = os.path.join(self.voices_dir, vid)
        os.makedirs(folder)
        with open(os.path.join(folder, "sample.wav"), "wb") as f:
            f.write(data)
        meta = {"name": name, "language": req.get("language") or None, "seconds": round(seconds, 2),
                "transcript": str(req.get("transcript") or "")[:2000] or None, "created": int(time.time())}
        with open(os.path.join(folder, "meta.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False)
        return {"id": vid, "kind": "clone", **meta}

    def delete(self, vid: str) -> None:
        if not re.fullmatch(r"clone-[0-9a-f]{8,32}", vid):
            raise ApiError(400, "Only cloned voices can be deleted.")
        folder = os.path.join(self.voices_dir, vid)
        if not os.path.isdir(folder):
            raise ApiError(404, f"Unknown voice '{vid}'.")
        shutil.rmtree(folder)


# ----------------------------------------------------------------------------- HTTP


def make_handler(app: Sidecar, token: str, port_ref: list[int]):
    class Handler(BaseHTTPRequestHandler):
        server_version = f"rawi-sidecar/{VERSION}"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # quiet: Rawi reads stderr for errors only
            pass

        def send_json(self, status: int, body) -> None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            if status >= 400:  # its body may be unread, and would be taken for the next request
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(data)

        def guard(self) -> None:
            host = (self.headers.get("Host") or "").lower()
            if host not in (f"127.0.0.1:{port_ref[0]}", f"localhost:{port_ref[0]}"):
                raise ApiError(403, "Wrong Host header.")
            auth = self.headers.get("Authorization") or ""
            given = auth[7:] if auth.startswith("Bearer ") else ""
            if not hmac.compare_digest(given.encode(), token.encode()):
                raise ApiError(401, "Missing or wrong sidecar token.")

        def body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                raise ApiError(413, "Request too large.")
            raw = self.rfile.read(n) if n else b"{}"
            try:
                data = json.loads(raw or b"{}")
            except ValueError:
                raise ApiError(400, "Body is not JSON.") from None
            if not isinstance(data, dict):
                raise ApiError(400, "Body must be a JSON object.")
            return data

        def handle_any(self, method: str) -> None:
            try:
                self.guard()
                path = self.path.split("?", 1)[0].rstrip("/") or "/"
                if method == "GET" and path == "/health":
                    return self.send_json(200, app.health())
                if method == "GET" and path == "/voices":
                    return self.send_json(200, {"voices": app.voices()})
                if method == "POST" and path in ("/synthesize", "/convert"):
                    audio = (app.synthesize if path == "/synthesize" else app.convert)(self.body())
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(audio)))
                    self.end_headers()
                    self.wfile.write(audio)
                    return None
                if method == "POST" and path == "/dialect":
                    return self.send_json(200, app.dialect(self.body()))
                if method == "POST" and path == "/clone":
                    return self.send_json(200, app.clone(self.body()))
                if method == "DELETE" and path.startswith("/voices/"):
                    app.delete(path[len("/voices/"):])
                    return self.send_json(200, {"ok": True})
                raise ApiError(404, f"No route {method} {path}")
            except ApiError as e:
                self.send_json(e.status, {"error": {"message": e.message}})
            except Exception as e:  # engine failures: report, keep serving
                print(f"rawi-sidecar: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
                self.send_json(500, {"error": {"message": f"{type(e).__name__}: {e}"}})

        def do_GET(self):
            self.handle_any("GET")

        def do_POST(self):
            self.handle_any("POST")

        def do_DELETE(self):
            self.handle_any("DELETE")

    return Handler


def watch_parent(pid: int, server: ThreadingHTTPServer) -> None:
    """Quit when the program that started us is gone (it crashed or was killed)."""
    while True:
        time.sleep(3)
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            server.shutdown()
            return
        except PermissionError:
            pass


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Rawi Studio local model sidecar")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=0, help="0 picks a free port")
    ap.add_argument("--engines", default="chatterbox", help="comma-separated: " + ", ".join(ENGINES))
    ap.add_argument("--data", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
    ap.add_argument("--check", metavar="ENGINE", help="import an engine's packages and exit")
    args = ap.parse_args(argv)
    if args.check:
        if args.check not in ENGINES:
            raise SystemExit(f"Unknown engine: {args.check}")
        ENGINES[args.check]().check()
        print(f"{args.check}: ok")
        return
    if args.host not in ("127.0.0.1", "localhost"):
        raise SystemExit("The sidecar only listens on 127.0.0.1.")
    token = os.environ.get("RAWI_SIDECAR_TOKEN", "")
    if len(token) < 16:
        raise SystemExit("Set RAWI_SIDECAR_TOKEN (16+ characters).")
    app = Sidecar([e.strip() for e in args.engines.split(",") if e.strip()], args.data)
    port_ref = [0]
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(app, token, port_ref))
    server.daemon_threads = True
    port_ref[0] = server.server_address[1]
    parent = int(os.environ.get("RAWI_SIDECAR_PARENT_PID") or 0)
    if parent:
        threading.Thread(target=watch_parent, args=(parent, server), daemon=True).start()
    print("RAWI_SIDECAR_READY " + json.dumps({"port": port_ref[0], "version": VERSION}), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
