#!/usr/bin/env python3
"""Harness Editor: 再 transcribe スクリプト。

mlx-whisper / openai-whisper のうちインストール済みを自動判別して
transcribe を実行し、進捗を stdout に JSON Lines で出力する。

使い方:
    python3 transcribe.py --video <path/main.mp4> --out <path/transcript.json>
                          [--params <path/transcribe_params.json>]
                          [--mock-backend]
"""
import argparse
import json
import os
import sys
import time


def emit(event: dict) -> None:
    """1 イベント = 1 JSON Lines 行。即時 flush でサーバへ届ける。"""
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


DEFAULT_PARAMS = {
    "language": "ja",
    "condition_on_previous_text": False,
    "temperature": 0.0,
    "compression_ratio_threshold": 2.4,
    "logprob_threshold": -1.0,
    "no_speech_threshold": 0.45,
    "word_timestamps": True,
    "initial_prompt": (
        "ゴルフレッスンの解説動画です。"
        "ドリル名: ゆる素振り、零式、壱の型、弐の型、フォロービタ止め、"
        "スプリットハンド、クロスハンド、クッション投げ。"
        "専門用語: スイング、テークバック、ハンドファースト、クラブ、重心、"
        "加速ポイント、当て感、脱力。"
    ),
}


def load_params(path: str | None) -> dict:
    """params ファイルを読み、デフォルトとマージして返す。"""
    if path:
        try:
            with open(path, "r", encoding="utf-8") as f:
                user = json.load(f)
            if not isinstance(user, dict):
                raise ValueError("params は object である必要があります")
        except Exception as e:
            emit({"phase": "failed",
                  "error": {"code": "params-invalid", "message": f"params ファイルが読めません: {e}"}})
            sys.exit(1)
    else:
        user = {}
    return {**DEFAULT_PARAMS, **user}


def run_mock(out_path: str) -> int:
    """テスト用の固定出力。SME_TRANSCRIBE_MOCK_DELAY_MS でスリープを入れて
    キャンセルテストを可能にする（env 未設定なら 0 = 即時完了）。"""
    delay_ms = int(os.environ.get("SME_TRANSCRIBE_MOCK_DELAY_MS", "0"))
    emit({"phase": "loading-model"})
    if delay_ms:
        time.sleep(delay_ms / 1000 / 2)
    emit({"phase": "analyzing", "percent": 50})
    if delay_ms:
        time.sleep(delay_ms / 1000 / 2)
    emit({"phase": "writing"})
    payload = {
        "engine": "mock",
        "language": "ja",
        "duration_ms": 116000,
        "words": [
            {"text": "ゆる", "start": 500, "end": 800, "confidence": 0.9},
            {"text": "素振り", "start": 800, "end": 1200, "confidence": 0.9},
        ],
        "segments": [
            {"text": "ゆる素振り", "start": 500, "end": 1200},
        ],
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    emit({"phase": "completed"})
    return 0


def detect_backend() -> str | None:
    """利用可能な whisper backend 名を返す（mlx-whisper > openai-whisper の順）。

    import は ImportError 以外（壊れた依存・ネイティブ拡張のロード失敗等）でも
    失敗しうるので Exception を広く捕捉して次の backend へフォールバックする。
    resolvePython.ts の probe（実 import で判定）と挙動を揃える。
    """
    try:
        import mlx_whisper  # noqa: F401
        return "mlx-whisper"
    except Exception:
        pass
    try:
        import whisper  # noqa: F401
        return "openai-whisper"
    except Exception:
        pass
    return None


def run_mlx(video: str, out_path: str, params: dict) -> int:
    import mlx_whisper

    emit({"phase": "loading-model"})
    # mlx-whisper は path_or_hf_repo で URL/ローカルパスを直指定
    model = params.pop("model", None) or "mlx-community/whisper-large-v3-mlx"

    emit({"phase": "analyzing"})
    result = mlx_whisper.transcribe(video, path_or_hf_repo=model, **params)

    emit({"phase": "writing"})
    write_transcript(out_path, result, engine="mlx-whisper")
    emit({"phase": "completed"})
    return 0


def run_openai(video: str, out_path: str, params: dict) -> int:
    import whisper

    emit({"phase": "loading-model"})
    model_name = params.pop("model", None) or "large-v3"
    model = whisper.load_model(model_name)

    emit({"phase": "analyzing"})
    # openai-whisper は initial_prompt が日本語の場合 fp16 警告が出るが結果に影響なし
    result = model.transcribe(video, **params)

    emit({"phase": "writing"})
    write_transcript(out_path, result, engine="openai-whisper")
    emit({"phase": "completed"})
    return 0


def write_transcript(out_path: str, result: dict, engine: str) -> None:
    """mlx / openai 両方の result を Harness Editor が読める形へ整形して保存。

    両 backend の result は { text, language, segments: [{ start, end, text, words: [...] }] } 形式。
    Harness Editor は transcript.json をトップレベル `words` / `segments` 配列で読む。
    """
    segments_in = result.get("segments", [])
    words_out = []
    segments_out = []
    for seg in segments_in:
        # 時刻は秒 → ms 変換
        s_start = int(round(float(seg.get("start", 0)) * 1000))
        s_end = int(round(float(seg.get("end", 0)) * 1000))
        segments_out.append({
            "text": seg.get("text", "").strip(),
            "start": s_start,
            "end": s_end,
        })
        for w in seg.get("words", []) or []:
            # mlx: { word, start, end, probability }
            # openai: { word, start, end, probability }（同形式）
            text = (w.get("word") or w.get("text") or "").strip()
            if text == "":
                continue
            words_out.append({
                "text": text,
                "start": int(round(float(w.get("start", 0)) * 1000)),
                "end": int(round(float(w.get("end", 0)) * 1000)),
                "confidence": float(w.get("probability", 0.0)),
            })

    duration_ms = segments_out[-1]["end"] if segments_out else 0
    payload = {
        "engine": engine,
        "language": result.get("language", "ja"),
        "duration_ms": duration_ms,
        "text": result.get("text", "").strip(),
        "words": words_out,
        "segments": segments_out,
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


VOICE_MLX_MODEL = "mlx-community/whisper-large-v3-turbo"


def voice_model(backend: str, params: dict) -> str:
    """音声での指示は速い turbo を使う。手元に無ければ取りに行かず、動画と同じモデルにする。"""
    if backend == "mlx-whisper":
        try:
            from huggingface_hub import snapshot_download
            snapshot_download(repo_id=VOICE_MLX_MODEL, local_files_only=True)
            return VOICE_MLX_MODEL
        except Exception:
            return params.get("model") or "mlx-community/whisper-large-v3-mlx"
    cached = os.path.join(os.path.expanduser("~"), ".cache", "whisper", "large-v3-turbo.pt")
    return "turbo" if os.path.exists(cached) else (params.get("model") or "large-v3")


def serve(mock: bool, params_path: str | None = None) -> int:
    """音声での指示用の常駐モード。モデルを 1 回だけ読み込み、stdin の 1 行 = 1 依頼
    {"id", "wav", "params"} を順に文字にして {"id", "text", "prompt"}（失敗は {"id", "error"}）を返す。
    読み込みが終わったら {"phase": "ready"} を出す。stdin が閉じたら終わる。
    params_path は文字起こし設定。turbo が手元に無い時に、そこで指定したモデルを使う（無ければ既定）。"""
    if mock:
        emit({"phase": "ready", "model": "mock"})
        transcribe_one = lambda wav, params: {"text": "ゆる素振り"}
    else:
        backend = detect_backend()
        if backend is None:
            emit({"phase": "failed",
                  "error": {"code": "no-whisper-backend",
                            "message": "mlx-whisper も openai-whisper も import できません"}})
            return 1
        try:
            settings = load_params(params_path if params_path and os.path.exists(params_path) else None)
            model = voice_model(backend, settings)
            if backend == "mlx-whisper":
                import mlx_whisper
                import numpy as np
                # 1 秒の無音で読み込みと初回の準備を済ませる（mlx-whisper はモデルをプロセス内に保持する）
                mlx_whisper.transcribe(np.zeros(16000, dtype=np.float32), path_or_hf_repo=model, language="ja")
                transcribe_one = lambda wav, params: mlx_whisper.transcribe(wav, path_or_hf_repo=model, **params)
            else:
                import whisper
                loaded = whisper.load_model(model)
                transcribe_one = lambda wav, params: loaded.transcribe(wav, **params)
        except Exception as e:
            emit({"phase": "failed", "error": {"code": "unknown", "message": f"{type(e).__name__}: {e}"}})
            return 1
        emit({"phase": "ready", "model": model})

    delay_ms = int(os.environ.get("SME_TRANSCRIBE_MOCK_DELAY_MS", "0")) if mock else 0
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except Exception:
            continue
        request_id = request.get("id")
        try:
            user = request.get("params") or {}
            if not isinstance(user, dict):
                raise ValueError("params は object である必要があります")
            params = {**DEFAULT_PARAMS, **user, "word_timestamps": False}
            params.pop("model", None)
            if not os.path.isfile(request.get("wav") or ""):
                raise FileNotFoundError(f"録音が見つかりません: {request.get('wav')}")
            if delay_ms:
                time.sleep(delay_ms / 1000)
            result = transcribe_one(request["wav"], params)
            text = (result.get("text") or "").strip() or "".join(
                (s.get("text") or "").strip() for s in result.get("segments", []) or [])
            emit({"id": request_id, "text": text, "prompt": params.get("initial_prompt") or ""})
        except Exception as e:
            emit({"id": request_id, "error": {"code": "unknown", "message": f"{type(e).__name__}: {e}"}})
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", required=False)
    ap.add_argument("--out", required=False)
    ap.add_argument("--params", required=False)
    ap.add_argument("--mock-backend", action="store_true")
    ap.add_argument("--detect-backend", action="store_true",
                    help="利用可能 backend を 1 行出力して exit する（テスト・診断用）")
    ap.add_argument("--serve", action="store_true",
                    help="音声での指示用に常駐し、stdin の依頼を順に文字にする")
    args = ap.parse_args()

    if args.serve:
        return serve(args.mock_backend, args.params)

    if args.detect_backend:
        backend = detect_backend()
        if backend is None:
            emit({"phase": "failed",
                  "error": {"code": "no-whisper-backend",
                            "message": "mlx-whisper も openai-whisper も import できません"}})
            return 1
        sys.stdout.write(backend + "\n")
        sys.stdout.flush()
        return 0

    if not args.video or not args.out:
        emit({"phase": "failed", "error": {"code": "video-not-found", "message": "--video と --out が必要です"}})
        return 1

    if args.mock_backend:
        return run_mock(args.out)

    backend = detect_backend()
    if backend is None:
        emit({"phase": "failed",
              "error": {"code": "no-whisper-backend",
                        "message": "mlx-whisper も openai-whisper も import できません"}})
        return 1

    params = load_params(args.params)

    # サブプロセスの未捕捉例外は failed イベントに変換して exit 1
    try:
        if backend == "mlx-whisper":
            return run_mlx(args.video, args.out, params)
        else:
            return run_openai(args.video, args.out, params)
    except FileNotFoundError as e:
        emit({"phase": "failed", "error": {"code": "video-not-found", "message": str(e)}})
        return 1
    except Exception as e:
        emit({"phase": "failed", "error": {"code": "unknown", "message": f"{type(e).__name__}: {e}"}})
        return 1


if __name__ == "__main__":
    sys.exit(main())
