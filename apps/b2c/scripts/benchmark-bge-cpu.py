"""Measure dense BGE embeddings on synthetic bilingual text only."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import resource
import socket
import subprocess
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("runner", type=Path)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("--samples", type=int, choices=range(1, 6), default=5)
    parser.add_argument("--request-timeout", type=int, choices=range(15, 181), default=120)
    args = parser.parse_args()
    if not args.runner.is_absolute() or not args.artifact.is_absolute():
        parser.error("provide absolute local paths")
    with args.artifact.open("rb") as model:
        if hashlib.file_digest(model, "sha256").hexdigest() != args.sha256:
            raise SystemExit("artifact hash mismatch")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    # Never send local benchmark input through an environment proxy.
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def send(path, payload=None, timeout=60):
        data = None if payload is None else json.dumps(payload).encode()
        request = urllib.request.Request(origin + path, data=data, headers={"Content-Type": "application/json"})
        with client.open(request, timeout=timeout) as response:
            return json.load(response)

    began = time.monotonic()
    child = subprocess.Popen(
        [str(args.runner), "--model", str(args.artifact), "--host", "127.0.0.1", "--port", str(port),
         "--n-gpu-layers", "0", "--threads", "2", "--threads-batch", "2", "--ctx-size", "8192",
         "--batch-size", "8192", "--ubatch-size", "8192", "--parallel", "1", "--embedding", "--pooling", "cls",
         "--no-webui"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    rows = []
    try:
        while True:
            if child.poll() is not None or time.monotonic() - began > 60:
                raise RuntimeError("BGE local startup failed")
            try:
                if send("/health", timeout=1).get("status") == "ok":
                    break
            except (OSError, urllib.error.URLError):
                time.sleep(0.15)
        cold_ms = round((time.monotonic() - began) * 1000)
        for locale, phrase in [
            ("en", "They ended a tense call. A neutral reply can suggest a time and respect their space. "),
            ("ko", "말다툼 후 통화가 끝났다. 상대가 원할 때만 가능한 시간을 한 번 제안하고 기다린다. "),
        ]:
            for length in (100, 500, 1500):
                text = (phrase * (1 + length // len(phrase)))[:length]
                for batch in (1, 8):
                    durations = []
                    errors = 0
                    for round_number in range(args.samples):
                        inputs = [text[:length - 4] + f"{round_number:02}{index:02}" for index in range(batch)]
                        start = time.monotonic()
                        try:
                            result = send("/v1/embeddings", {"model": "bge-m3", "input": inputs,
                                                            "encoding_format": "float"}, timeout=args.request_timeout)
                            vectors = [row["embedding"] for row in result["data"]]
                            if len(vectors) != batch or any(len(v) != 1024 or not all(map(math.isfinite, v)) for v in vectors):
                                raise ValueError("invalid dense embedding")
                            durations.append(round((time.monotonic() - start) * 1000))
                        except (OSError, ValueError, KeyError):
                            errors += 1
                            # End this cell on a failed request so repeated timeouts cannot dominate the run.
                            break
                    durations.sort()
                    row = {"locale": locale, "chars": length, "batch": batch, "samples": len(durations), "errors": errors,
                           "p50Ms": durations[math.ceil(len(durations) * .5) - 1] if durations else None,
                           "p95Ms": durations[math.ceil(len(durations) * .95) - 1] if durations else None}
                    rows.append(row)
                    print(json.dumps({"measurement": row}), flush=True)
        status_path = Path(f"/proc/{child.pid}/status")
        peak = next((int(line.split()[1]) for line in status_path.read_text().splitlines() if line.startswith("VmHWM:")), None) if status_path.is_file() else None
    finally:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    print(json.dumps({"artifactSha256": args.sha256, "threads": 2, "coldStartMs": cold_ms, "peakRssKiB": peak,
                      "cpuSeconds": round(usage.ru_utime + usage.ru_stime, 2), "measurements": rows}))
    if any(row["errors"] for row in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
