"""Build a small benchmark from public human recordings in the test splits."""

import argparse
import csv
import io
import json
import re
import subprocess
import tarfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen


FLEURS = "https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data"


def save_clip(output, group, clip_id, text, audio, source):
    name = f"{group}-{clip_id}.wav"
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", "pipe:0", "-ac", "1",
         "-ar", "16000", "-c:a", "pcm_s16le", str(output / name)],
        input=audio, check=True,
    )
    return {"group": group, "id": clip_id, "file": name, "text": text, "source": source}


def fleurs(output, language, group, limit):
    with urlopen(f"{FLEURS}/{language}/test.tsv", timeout=40) as response:
        rows = csv.reader(io.TextIOWrapper(response, encoding="utf-8"), delimiter="\t", quoting=csv.QUOTE_NONE)
        metadata = {row[1]: (row[0], row[2]) for row in rows if 32000 <= int(row[5]) <= 320000}

    entries, sentences = [], set()
    with urlopen(f"{FLEURS}/{language}/audio/test.tar.gz", timeout=40) as response:
        with tarfile.open(fileobj=response, mode="r|gz") as archive:
            for member in archive:
                filename = Path(member.name).name
                if not member.isfile() or filename not in metadata:
                    continue
                sentence, transcript = metadata[filename]
                if sentence in sentences:
                    continue
                sentences.add(sentence)
                with archive.extractfile(member) as audio:
                    entries.append(save_clip(output, group, Path(filename).stem, transcript,
                                             audio.read(), f"google/fleurs/{language}/test"))
                if len(entries) == limit:
                    return entries
    raise ValueError(f"FLEURS {language} 可用录音少于 {limit} 条")


def ascend(output, limit):
    def page(offset):
        query = urlencode({"dataset": "CAiRE/ASCEND", "config": "main", "split": "test",
                           "offset": offset, "length": 100})
        with urlopen(f"https://datasets-server.huggingface.co/rows?{query}", timeout=40) as response:
            return json.load(response)

    first = page(0)
    with ThreadPoolExecutor(max_workers=4) as pool:
        pages = [first, *pool.map(page, range(100, first["num_rows_total"], 100))]
    by_speaker = defaultdict(list)
    for batch in pages:
        for item in batch["rows"]:
            row = item["row"]
            text = row["transcription"]
            # 排除纯中文加口头填充词的录音，保留有实际英文词的混说句。
            words = set(re.findall(r"[a-z]+", text.lower())) - {"um", "uh", "eh", "ah", "er", "mm", "oh"}
            if row["language"] != "mixed" or not 2 <= row["duration"] <= 20 or not words:
                continue
            if "[UNK]" in text.upper() or not re.search(r"[\u3400-\u9fff]", text):
                continue
            by_speaker[row["original_speaker_id"]].append((row["id"], text, row["audio"][0]["src"]))

    entries = []
    for index in range(limit):
        for speaker, recordings in sorted(by_speaker.items()):
            if index < len(recordings):
                entries.append((*recordings[index], speaker))
            if len(entries) == limit:
                break
        if len(entries) == limit:
            break
    if len(entries) != limit:
        raise ValueError(f"ASCEND 可用混说录音少于 {limit} 条")

    def get_clip(entry):
        clip_id, text, url, speaker = entry
        with urlopen(url, timeout=40) as audio:
            return {**save_clip(output, "mixed", clip_id, text, audio.read(), "CAiRE/ASCEND/main/test"),
                    "speaker": speaker}

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(get_clip, entries))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--per-group", type=int, default=20)
    args = parser.parse_args()
    if not 1 <= args.per_group <= 30:
        parser.error("--per-group 须为 1 至 30")
    args.output.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        batches = [pool.submit(fleurs, args.output, "cmn_hans_cn", "zh", args.per_group),
                   pool.submit(fleurs, args.output, "ja_jp", "ja", args.per_group),
                   pool.submit(ascend, args.output, args.per_group)]
        entries = [entry for batch in batches for entry in batch.result()]
    manifest = args.output / "manifest.json"
    manifest.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(entries)} 条录音写入 {manifest}")


if __name__ == "__main__":
    main()
